import fs from "fs";
import path from "path";
import { ensureJobDirs } from "./local-paths";
import { saveJob } from "./job-store";
import { createJobId, now, sanitizeFilename } from "./utils";
import { DEFAULT_THUMBNAIL_FONT_ID } from "@/lib/thumbnail-fonts";
import { DEFAULT_ADDRESS_DISPLAY_ID, DEFAULT_CONTENT_TYPE_ID } from "@/lib/shortform-options";
import type { Job, StoreInfo } from "./types";

/** 스튜디오 화면과 같은 기본값. 텔레그램처럼 일부만 입력하는 경로에서 쓴다. */
export function withStoreDefaults(info: StoreInfo = {}): StoreInfo {
  return {
    address: "",
    subtitle: "",
    strengths: "",
    thumbnailTitle: "",
    thumbnailFont: DEFAULT_THUMBNAIL_FONT_ID,
    contentType: DEFAULT_CONTENT_TYPE_ID,
    addressDisplay: DEFAULT_ADDRESS_DISPLAY_ID,
    sourceAudio: "on",
    sfx: "on",
    subtitleCorrections: "",
    ...Object.fromEntries(Object.entries(info).filter(([, value]) => value !== undefined)),
  };
}

/**
 * 서버에 이미 있는 영상 파일(텔레그램에서 내려받은 파일 등)로 작업을 만든다.
 * 파일은 작업 폴더로 옮긴다. 여러 개면 /api/local-upload처럼 sourceParts로 넣어
 * 파이프라인이 하나로 합치게 한다.
 */
export async function createJobFromLocalFiles(
  files: Array<{ path: string; name: string }>,
  storeInfo: StoreInfo,
  extra: Pick<Job, "origin" | "telegramChatId"> = {},
) {
  if (files.length === 0) throw new Error("영상 파일이 없습니다.");

  const jobId = createJobId();
  const paths = ensureJobDirs(jobId);
  const isMultiPart = files.length > 1;
  const moved: Array<{ path: string; name: string }> = [];

  if (isMultiPart) fs.mkdirSync(paths.sourcePartsDir, { recursive: true });

  files.forEach((file, index) => {
    const name = sanitizeFilename(file.name);
    const ext = name.split(".").pop() || "mp4";
    const target = isMultiPart
      ? path.join(paths.sourcePartsDir, `original_${index + 1}.${ext}`)
      : paths.sourceOriginalPath.replace(/\.mp4$/, `.${ext}`);
    try {
      fs.renameSync(file.path, target);
    } catch {
      fs.copyFileSync(file.path, target);
      fs.rmSync(file.path, { force: true });
    }
    moved.push({ path: target, name });
  });

  const first = moved[0];
  const job: Job = {
    id: jobId,
    stage: "uploaded",
    progress: 5,
    message: isMultiPart ? `영상 ${moved.length}개 업로드 완료` : "업로드 완료",
    createdAt: now(),
    updatedAt: now(),
    sourceName: isMultiPart ? `${first.name} 외 ${moved.length - 1}개` : first.name,
    sourcePath: first.path,
    sourceParts: isMultiPart ? moved : undefined,
    storeInfo: withStoreDefaults(storeInfo),
    resumeFrom: "full",
    origin: extra.origin,
    telegramChatId: extra.telegramChatId,
    artifacts: { sourcePath: first.path, sourceOriginalPath: first.path },
    logs: [{ t: 0, stage: "uploaded", progress: 5, message: "업로드 완료" }],
  };

  await saveJob(job);
  return job;
}
