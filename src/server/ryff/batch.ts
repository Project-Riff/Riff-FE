import fs from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { Readable } from "stream";
import { classifyClips, probeClip, type ClipInfo } from "./auto-classify";
import { createJobFromLocalFiles } from "./job-factory";
import { enqueueJob } from "./job-queue";
import { sanitizeFilename } from "./utils";
import type { PublishMode } from "./types";

/**
 * 자동 분류 일괄 작업.
 * 영상을 전부 올리면(uploading) → 가게별로 자동 분류(classifying) → 가게마다 작업을 만들어 대기열에(done)
 * 상태는 storage/batches/<id>/batch.json, 올린 영상은 같은 폴더의 files/에 둔다.
 */

export type BatchGroup = {
  name: string;
  summary: string;
  contentType: string;
  files: string[];
  jobId?: string;
};

export type Batch = {
  id: string;
  createdAt: number;
  updatedAt: number;
  stage: "uploading" | "classifying" | "done" | "error";
  message?: string;
  error?: string;
  files: string[];
  options: { publishMode?: PublishMode; instagramAccountId?: string };
  method?: "ai" | "metadata" | "single";
  groups?: BatchGroup[];
};

const ROOT = () => path.join(process.cwd(), "storage", "batches");

export function isValidBatchId(id: string) {
  return /^b_[A-Za-z0-9_-]{8,32}$/.test(id);
}

function batchDir(id: string) {
  return path.join(ROOT(), id);
}

export function readBatch(id: string): Batch | undefined {
  if (!isValidBatchId(id)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(path.join(batchDir(id), "batch.json"), "utf-8")) as Batch;
  } catch {
    return undefined;
  }
}

function writeBatch(batch: Batch) {
  const dir = batchDir(batch.id);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "batch.json");
  fs.writeFileSync(`${target}.tmp`, JSON.stringify({ ...batch, updatedAt: Date.now() }, null, 2));
  fs.renameSync(`${target}.tmp`, target);
}

function patchBatch(id: string, patch: Partial<Batch>) {
  const batch = readBatch(id);
  if (!batch) return undefined;
  const next = { ...batch, ...patch };
  writeBatch(next);
  return next;
}

export function createBatch(options: Batch["options"]) {
  const batch: Batch = {
    id: `b_${randomBytes(8).toString("hex")}`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    stage: "uploading",
    files: [],
    options,
  };
  fs.mkdirSync(path.join(batchDir(batch.id), "files"), { recursive: true });
  writeBatch(batch);
  return batch;
}

/** 업로드 스트림을 files/에 저장한다. 같은 이름이 있으면 번호를 붙인다. */
export async function saveBatchFile(id: string, originalName: string, body: ReadableStream<Uint8Array>) {
  const batch = readBatch(id);
  if (!batch) throw new Error("일괄 작업을 찾을 수 없습니다.");
  if (batch.stage !== "uploading") throw new Error("이미 분류를 시작한 작업입니다.");

  const safe = sanitizeFilename(originalName || "video.mp4");
  const ext = path.extname(safe) || ".mp4";
  const base = path.basename(safe, ext);
  let name = `${base}${ext}`;
  for (let n = 2; batch.files.includes(name); n += 1) name = `${base}_${n}${ext}`;

  const target = path.join(batchDir(id), "files", name);
  await new Promise<void>((resolve, reject) => {
    const writer = fs.createWriteStream(target);
    const reader = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
    reader.on("error", reject);
    writer.on("error", reject);
    writer.on("finish", () => resolve());
    reader.pipe(writer);
  });

  // 동시에 여러 파일이 올라와도 목록이 덮어써지지 않게 저장 직전에 다시 읽는다.
  const latest = readBatch(id)!;
  writeBatch({ ...latest, files: [...latest.files, name] });
  return name;
}

/** 분류 → 가게별 작업 생성 → 대기열. 오래 걸리므로 백그라운드로 돈다. */
export async function runBatch(id: string) {
  const batch = readBatch(id);
  // 분류에서 실패한 일괄 작업(아직 가게별 작업을 하나도 안 만든 것)은 다시 돌릴 수 있다.
  const retryable = batch?.stage === "error" && !(batch.groups ?? []).length;
  if (!batch || (batch.stage !== "uploading" && !retryable)) return;
  if (batch.files.length === 0) {
    patchBatch(id, { stage: "error", error: "올린 영상이 없습니다." });
    return;
  }

  patchBatch(id, {
    stage: "classifying",
    error: undefined,
    message: `영상 ${batch.files.length}개를 보고 가게별로 나누는 중`,
  });

  try {
    const dir = batchDir(id);
    const clips: ClipInfo[] = [];
    for (const [index, name] of batch.files.entries()) {
      clips.push(await probeClip(path.join(dir, "files", name), index, name));
    }

    const result = await classifyClips(clips, dir);
    const groups: BatchGroup[] = [];

    for (const [gi, group] of result.groups.entries()) {
      const members = group.videos
        .map((n) => clips[n - 1])
        // 촬영 시각이 있으면 찍은 순서대로
        .sort((a, b) => (a.time ?? a.index) - (b.time ?? b.index));
      const name = group.placeName || `가게 ${gi + 1}`;

      const job = await createJobFromLocalFiles(
        members.map((clip) => ({ path: clip.path, name: clip.name })),
        {
          storeName: name,
          contentType: group.contentType,
          publishMode: batch.options.publishMode,
          instagramAccountId: batch.options.instagramAccountId,
        },
        { origin: "studio" },
      );
      await enqueueJob(job.id);
      groups.push({
        name,
        summary: group.summary,
        contentType: group.contentType,
        files: members.map((clip) => clip.name),
        jobId: job.id,
      });
      patchBatch(id, { groups, method: result.method });
    }

    fs.rmSync(path.join(dir, "frames"), { recursive: true, force: true });
    patchBatch(id, {
      stage: "done",
      method: result.method,
      groups,
      message: `${batch.files.length}개 영상 → ${groups.length}곳${result.note ? ` (${result.note})` : ""}`,
    });

    const { notifyAdmin } = await import("./admin-notify");
    await notifyAdmin(
      `영상 ${batch.files.length}개를 ${groups.length}곳으로 나눠 만들기 시작했어요\n${groups.map((group) => `• ${group.name}: ${group.files.length}개`).join("\n")}`,
    );
  } catch (error) {
    console.error(`[batch] ${id} 실패:`, error);
    patchBatch(id, { stage: "error", error: error instanceof Error ? error.message : String(error) });
  }
}
