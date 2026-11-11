import { execFile } from "child_process";
import fs from "fs";
import { promisify } from "util";
import type { ReelsCheckResult } from "./types";

const execFileAsync = promisify(execFile);

/**
 * 인스타 릴스 업로드 규격 검사.
 *
 * Graph API는 규격이 안 맞는 영상을 컨테이너 처리 단계에서야 ERROR로 돌려준다.
 * 자동 게시 전에 미리 걸러서 "모르는 사이에 게시 실패"를 막는다.
 * 기준: Instagram Content Publishing API의 Reels 사양
 *  - 컨테이너 MP4/MOV, 영상 H.264/HEVC, 오디오 AAC
 *  - 길이 3초 ~ 15분, 최대 300MB, 가로 최대 1920px, 23~60fps
 *  - 비율 0.01:1 ~ 10:1 (권장 9:16)
 */

export interface ReelsProbe {
  formatName?: string;
  durationSec: number;
  sizeBytes: number;
  video?: { codec?: string; width?: number; height?: number; fps?: number };
  audio?: { codec?: string; sampleRate?: number; channels?: number };
}

const MB = 1024 * 1024;

function parseFps(rate?: string) {
  if (!rate) return undefined;
  const [num, den] = rate.split("/").map(Number);
  if (!num) return undefined;
  return den ? num / den : num;
}

export async function probeForReels(filePath: string): Promise<ReelsProbe> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
    { maxBuffer: 10 * MB },
  );
  const parsed = JSON.parse(stdout) as {
    format?: { format_name?: string; duration?: string; size?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      sample_rate?: string;
      channels?: number;
    }>;
  };

  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  const audio = parsed.streams?.find((stream) => stream.codec_type === "audio");

  return {
    formatName: parsed.format?.format_name,
    durationSec: Number(parsed.format?.duration ?? 0),
    sizeBytes: Number(parsed.format?.size ?? fs.statSync(filePath).size),
    video: video
      ? {
          codec: video.codec_name,
          width: video.width,
          height: video.height,
          fps: parseFps(video.avg_frame_rate) ?? parseFps(video.r_frame_rate),
        }
      : undefined,
    audio: audio
      ? { codec: audio.codec_name, sampleRate: Number(audio.sample_rate) || undefined, channels: audio.channels }
      : undefined,
  };
}

/** 규격 판정 (순수 함수 — 테스트 대상) */
export function validateReelsSpec(probe: ReelsProbe): Omit<ReelsCheckResult, "checkedAt"> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const format = probe.formatName ?? "";
  if (!/mp4|mov/.test(format)) errors.push(`영상 형식이 MP4/MOV가 아닙니다 (${format || "알 수 없음"})`);

  if (!Number.isFinite(probe.durationSec) || probe.durationSec < 3) {
    errors.push(`영상이 너무 짧습니다 (${probe.durationSec.toFixed(1)}초, 최소 3초)`);
  } else if (probe.durationSec > 15 * 60) {
    errors.push(`영상이 너무 깁니다 (${Math.round(probe.durationSec)}초, 최대 15분)`);
  }

  if (probe.sizeBytes > 300 * MB) {
    errors.push(`파일이 너무 큽니다 (${(probe.sizeBytes / MB).toFixed(0)}MB, 최대 300MB)`);
  }

  const video = probe.video;
  if (!video) {
    errors.push("영상 트랙이 없습니다");
  } else {
    if (!["h264", "hevc"].includes(video.codec ?? "")) {
      errors.push(`영상 코덱이 H.264/HEVC가 아닙니다 (${video.codec ?? "알 수 없음"})`);
    }
    if (!video.width || !video.height) {
      errors.push("영상 해상도를 읽지 못했습니다");
    } else {
      if (video.width > 1920) errors.push(`가로 해상도가 너무 큽니다 (${video.width}px, 최대 1920px)`);
      const ratio = video.width / video.height;
      if (ratio < 0.01 || ratio > 10) errors.push(`화면 비율이 허용 범위를 벗어났습니다 (${video.width}x${video.height})`);
      else if (Math.abs(ratio - 9 / 16) > 0.02) {
        warnings.push(`세로 9:16이 아닙니다 (${video.width}x${video.height}). 릴스 탭에서 잘릴 수 있어요`);
      }
    }
    if (video.fps !== undefined && (video.fps < 23 || video.fps > 60)) {
      errors.push(`프레임 레이트가 23~60fps 범위를 벗어났습니다 (${video.fps.toFixed(1)}fps)`);
    }
  }

  if (!probe.audio) {
    warnings.push("소리가 없습니다");
  } else {
    if (probe.audio.codec !== "aac") errors.push(`오디오 코덱이 AAC가 아닙니다 (${probe.audio.codec ?? "알 수 없음"})`);
    if (probe.audio.sampleRate && probe.audio.sampleRate > 48000) {
      errors.push(`오디오 샘플레이트가 너무 높습니다 (${probe.audio.sampleRate}Hz, 최대 48kHz)`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

export async function checkReels(filePath: string): Promise<ReelsCheckResult> {
  try {
    const probe = await probeForReels(filePath);
    return { ...validateReelsSpec(probe), checkedAt: Date.now() };
  } catch (error) {
    return {
      ok: false,
      errors: [`영상 정보를 읽지 못했습니다: ${error instanceof Error ? error.message : error}`],
      warnings: [],
      checkedAt: Date.now(),
    };
  }
}
