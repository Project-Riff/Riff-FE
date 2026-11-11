import fs from "fs";
import path from "path";
import { del } from "@vercel/blob";
import { listJobsFromDisk, patchJob } from "./job-store";
import { getQueueSnapshot } from "./job-queue";
import type { Job } from "./types";

/**
 * 디스크·Blob 정리. 하루 한 번 스케줄러가 돌리고, 관리 화면에서 미리보기/즉시 실행할 수 있다.
 *
 * 남기는 것: status.json, logs, analysis·자막·컷 정보 같은 작은 파일, 썸네일
 * 지우는 것:
 *  - 원본·중간 파일(원본 영상, clips, body/overlay, TTS 등): 만든 지 RYFF_KEEP_SOURCE_DAYS(기본 7)일
 *  - 완성 영상(final.mp4)과 컷편집본(overlay-source.mp4): 게시된 것은 RYFF_KEEP_FINAL_DAYS(기본 30)일,
 *    게시 안 한 것은 RYFF_KEEP_UNPUBLISHED_DAYS(기본 90)일
 *    단, 예약·게시 중·고객 승인 대기인 작업은 건드리지 않는다.
 *  - 인스타 게시용 Blob 사본: 게시 1일 뒤 (인스타는 컨테이너 생성 때 이미 영상을 가져감)
 *  - 상태 파일 없는 빈 작업 폴더, 텔레그램 수신함의 하루 지난 파일
 */

const DAY = 24 * 60 * 60 * 1000;
const STORAGE_ROOT = () => path.join(process.cwd(), "storage", "jobs");
const PUBLIC_ROOT = () => path.join(process.cwd(), "public", "ryff-jobs");
const INBOX = () => path.join(process.cwd(), "storage", "telegram", "inbox");

const MEDIA_EXT = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".wav", ".mp3", ".m4a", ".aac"]);
const HEAVY_DIRS = new Set(["clips", "source-parts", "thumbnail_temp"]);
// overlay-source.mp4는 "컷편집본"(자막·나레이션·워터마크 없는 영상) 다운로드용이라 완성 영상과 같이 지운다.
const PUBLIC_INTERMEDIATE = new Set(["narration.wav"]);

function days(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export type CleanupReport = {
  dryRun: boolean;
  freedBytes: number;
  files: number;
  jobs: number;
  blobs: number;
  details: string[];
};

function sizeOf(target: string): number {
  try {
    const stat = fs.statSync(target);
    if (!stat.isDirectory()) return stat.size;
    return fs.readdirSync(target).reduce((sum, name) => sum + sizeOf(path.join(target, name)), 0);
  } catch {
    return 0;
  }
}

export function diskUsage() {
  return {
    storageBytes: sizeOf(STORAGE_ROOT()),
    publicBytes: sizeOf(PUBLIC_ROOT()),
  };
}

function isProtected(job: Job, busy: Set<string>) {
  const status = job.artifacts?.instagramPublish?.status;
  const review = job.artifacts?.review?.status;
  return (
    busy.has(job.id) ||
    status === "scheduled" ||
    status === "uploading" ||
    status === "processing" ||
    review === "pending" ||
    review === "changes_requested"
  );
}

export async function runCleanup({ dryRun = false, now = Date.now() } = {}): Promise<CleanupReport> {
  const report: CleanupReport = { dryRun, freedBytes: 0, files: 0, jobs: 0, blobs: 0, details: [] };
  const queue = getQueueSnapshot();
  const busy = new Set([...queue.runningAll, ...queue.pending]);

  const remove = (target: string) => {
    if (!fs.existsSync(target)) return 0;
    const size = sizeOf(target);
    if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
    report.freedBytes += size;
    report.files += 1;
    return size;
  };

  const keepSource = days("RYFF_KEEP_SOURCE_DAYS", 7) * DAY;
  const keepFinal = days("RYFF_KEEP_FINAL_DAYS", 30) * DAY;
  const keepUnpublished = days("RYFF_KEEP_UNPUBLISHED_DAYS", 90) * DAY;

  const jobs = listJobsFromDisk();
  const known = new Set(jobs.map((job) => job.id));

  for (const job of jobs) {
    const age = now - job.createdAt;
    const finished = job.stage === "done" || job.stage === "error" || job.stage === "uploaded";
    if (!finished || isProtected(job, busy)) continue;

    let touched = 0;
    const storageDir = path.join(STORAGE_ROOT(), job.id);
    const publicDir = path.join(PUBLIC_ROOT(), job.id);

    // 1) 원본·중간 파일
    if (age >= keepSource && !job.artifacts?.cleanup?.intermediatesDeletedAt) {
      if (fs.existsSync(storageDir)) {
        for (const name of fs.readdirSync(storageDir)) {
          const full = path.join(storageDir, name);
          const isDir = fs.statSync(full).isDirectory();
          if ((isDir && HEAVY_DIRS.has(name)) || (!isDir && MEDIA_EXT.has(path.extname(name).toLowerCase()))) {
            touched += remove(full);
          }
        }
      }
      for (const name of PUBLIC_INTERMEDIATE) touched += remove(path.join(publicDir, name));
      if (!dryRun) {
        await patchJob(job.id, {
          artifacts: { cleanup: { ...job.artifacts?.cleanup, intermediatesDeletedAt: now } },
        });
      }
    }

    // 2) 완성 영상
    const publishedAt = job.artifacts?.instagramPublish?.publishedAt;
    const finalDue = publishedAt ? now - publishedAt >= keepFinal : age >= keepUnpublished;
    if (finalDue && job.stage === "done" && !job.artifacts?.cleanup?.finalDeletedAt) {
      touched += remove(path.join(publicDir, "final.mp4"));
      touched += remove(path.join(publicDir, "overlay-source.mp4"));
      if (!dryRun) {
        await patchJob(job.id, {
          artifacts: { cleanup: { ...(job.artifacts?.cleanup ?? {}), intermediatesDeletedAt: job.artifacts?.cleanup?.intermediatesDeletedAt ?? now, finalDeletedAt: now } },
        });
      }
    }

    if (touched > 0) {
      report.jobs += 1;
      report.details.push(`${job.id} ${(touched / 1024 / 1024).toFixed(1)}MB`);
    }
  }

  // 3) 상태 파일 없는 빈 작업 폴더 (하루 지난 것)
  for (const root of [STORAGE_ROOT(), PUBLIC_ROOT()]) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      if (known.has(name)) continue;
      const full = path.join(root, name);
      try {
        if (fs.statSync(full).isDirectory() && now - fs.statSync(full).mtimeMs > DAY) {
          remove(full);
          report.details.push(`고아 폴더 ${path.relative(process.cwd(), full)}`);
        }
      } catch {}
    }
  }

  // 4) 끝난 일괄 작업 폴더 (영상은 작업으로 옮겨졌고 상태 파일만 남음) — 7일 지난 것
  const batches = path.join(process.cwd(), "storage", "batches");
  if (fs.existsSync(batches)) {
    for (const name of fs.readdirSync(batches)) {
      const full = path.join(batches, name);
      try {
        if (now - fs.statSync(full).mtimeMs > 7 * DAY) remove(full);
      } catch {}
    }
  }

  // 5) 텔레그램 수신함 잔여 파일
  if (fs.existsSync(INBOX())) {
    for (const name of fs.readdirSync(INBOX())) {
      const full = path.join(INBOX(), name);
      try {
        if (now - fs.statSync(full).mtimeMs > DAY) remove(full);
      } catch {}
    }
  }

  // 6) Blob 사본
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    for (const job of jobs) {
      const info = job.artifacts?.instagramPublish;
      if (!info?.videoUrl || info.blobsDeletedAt) continue;
      const ready =
        (info.status === "published" && now - (info.publishedAt ?? now) > DAY) ||
        (info.status === "error" && now - (info.updatedAt ?? now) > 2 * DAY);
      if (!ready) continue;

      const urls = [info.videoUrl, info.coverUrl].filter((url): url is string => Boolean(url));
      report.blobs += urls.length;
      report.details.push(`Blob ${job.id} (${urls.length}개)`);
      if (dryRun) continue;
      try {
        await del(urls);
        await patchJob(job.id, { artifacts: { instagramPublish: { ...info, blobsDeletedAt: now } } });
      } catch (error) {
        console.error(`[cleanup] Blob 삭제 실패 job=${job.id}:`, error);
      }
    }
  }

  return report;
}
