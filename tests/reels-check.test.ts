import { describe, expect, it } from "vitest";
import { validateReelsSpec, type ReelsProbe } from "@/src/server/ryff/reels-check";

const good: ReelsProbe = {
  formatName: "mov,mp4,m4a,3gp,3g2,mj2",
  durationSec: 20,
  sizeBytes: 20 * 1024 * 1024,
  video: { codec: "h264", width: 1080, height: 1920, fps: 30 },
  audio: { codec: "aac", sampleRate: 48000, channels: 2 },
};

describe("validateReelsSpec — 릴스 규격", () => {
  it("우리 파이프라인 결과물(1080x1920 H.264/AAC 30fps)은 통과", () => {
    expect(validateReelsSpec(good)).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it.each([
    ["너무 짧음", { durationSec: 2 }],
    ["너무 김", { durationSec: 16 * 60 }],
    ["300MB 초과", { sizeBytes: 301 * 1024 * 1024 }],
    ["코덱", { video: { ...good.video, codec: "vp9" } }],
    ["가로 1920 초과", { video: { ...good.video, width: 2160, height: 3840 } }],
    ["프레임", { video: { ...good.video, fps: 15 } }],
    ["오디오 코덱", { audio: { codec: "opus" } }],
    ["형식", { formatName: "matroska,webm" }],
  ] as Array<[string, Partial<ReelsProbe>]>)("%s → 게시 불가", (_, patch) => {
    const result = validateReelsSpec({ ...good, ...patch });
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("가로 영상·무음은 경고만 (게시는 가능)", () => {
    const result = validateReelsSpec({ ...good, video: { ...good.video, width: 1920, height: 1080 }, audio: undefined });
    expect(result.ok).toBe(true);
    expect(result.warnings).toHaveLength(2);
  });
});
