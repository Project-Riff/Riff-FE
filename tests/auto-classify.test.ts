import { describe, expect, it } from "vitest";
import { normalizeGroups } from "@/src/server/ryff/auto-classify";
import { parseIso6709 } from "@/lib/batch-grouping";

describe("AI 가게 분류 응답 검증", () => {
  it("영상 10개 → 3곳: 정상 응답을 정리한다", () => {
    const groups = normalizeGroups(
      {
        groups: [
          { videos: [3, 1, 2, 4], placeName: "혜화 돈까스", contentType: "restaurant", summary: "돈까스" },
          { videos: [5, 6, 7], placeName: "", contentType: "cafe?", summary: "" },
          { videos: [10, 8, 9], placeName: "의정부 고깃집", contentType: "restaurant", summary: "" },
        ],
      },
      10,
    );
    expect(groups?.map((g) => g.videos)).toEqual([[1, 2, 3, 4], [5, 6, 7], [8, 9, 10]]);
    expect(groups?.[1].contentType).toBe("restaurant"); // 모르는 종류는 음식점으로
  });

  it.each([
    ["빠진 영상", { groups: [{ videos: [1, 2] }] }],
    ["중복된 영상", { groups: [{ videos: [1, 2] }, { videos: [2, 3] }] }],
    ["범위 밖 번호", { groups: [{ videos: [1, 2, 3, 4] }] }],
    ["형식 오류", { nope: true }],
  ])("%s → 다시 묻도록 null", (_, raw) => {
    expect(normalizeGroups(raw, 3)).toBeNull();
  });

  it("촬영 위치 문자열 읽기", () => {
    expect(parseIso6709("+37.5665+126.9780+012.345/")).toEqual({ lat: 37.5665, lon: 126.978 });
    expect(parseIso6709("+00.0000+000.0000/")).toBeUndefined();
  });
});

describe("AI 분류를 못 할 때", () => {
  const clip = (index: number, extra: object = {}) => ({ index, path: "/x", name: `v${index}.mp4`, durationSec: 20, ...extra });

  it("촬영 정보도 없으면 한 덩어리로 합치지 않고 멈춘다", async () => {
    delete process.env.GEMINI_API_KEY;
    const { classifyClips, ClassifyError } = await import("@/src/server/ryff/auto-classify");
    await expect(classifyClips([clip(0), clip(1), clip(2)], "/tmp")).rejects.toBeInstanceOf(ClassifyError);
  });

  it("촬영 위치가 있으면 그걸로 나눈다", async () => {
    delete process.env.GEMINI_API_KEY;
    const { classifyClips } = await import("@/src/server/ryff/auto-classify");
    const result = await classifyClips(
      [clip(0, { lat: 37.58, lon: 127.0 }), clip(1, { lat: 37.6563, lon: 127.0632 }), clip(2, { lat: 37.5801, lon: 127.0001 })],
      "/tmp",
    );
    expect(result.method).toBe("metadata");
    expect(result.groups.map((g) => g.videos)).toEqual([[1, 3], [2]]);
  });
});
