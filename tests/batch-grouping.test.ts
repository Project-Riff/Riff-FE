import { describe, expect, it } from "vitest";
import { distanceMeters, groupItems } from "@/lib/batch-grouping";

const t = (h: number, m = 0) => new Date(2026, 10, 11, h, m).getTime();
// 서울 세 곳: 연남동, 성수동, 상계동
const YN = { lat: 37.5622, lon: 126.9255 };
const SS = { lat: 37.5446, lon: 127.0557 };
const SG = { lat: 37.6563, lon: 127.0632 };
const near = (p: { lat: number; lon: number }, dLat = 0.0004) => ({ lat: p.lat + dLat, lon: p.lon });

describe("groupItems — 여러 매장 영상 자동 묶기", () => {
  it("영상 10개를 촬영 위치로 3곳으로 나눈다", () => {
    const items = [
      { key: "a1", time: t(11), ...YN }, { key: "a2", time: t(11, 5), ...near(YN) }, { key: "a3", time: t(11, 9), ...near(YN, -0.0005) },
      { key: "b1", time: t(13), ...SS }, { key: "b2", time: t(13, 2), ...near(SS) }, { key: "b3", time: t(13, 7), ...SS }, { key: "b4", time: t(13, 9), ...near(SS, 0.001) },
      { key: "c1", time: t(16), ...SG }, { key: "c2", time: t(16, 3), ...near(SG) }, { key: "c3", time: t(16, 8), ...SG },
    ];
    const result = groupItems([...items].reverse());
    expect(result.method).toBe("location");
    expect(result.groups).toEqual([["a1", "a2", "a3"], ["b1", "b2", "b3", "b4"], ["c1", "c2", "c3"]]);
    expect(result.unassigned).toEqual([]);
  });

  it("위치 없는 영상은 시간이 가까운 매장에 붙이고, 둘 다 없으면 미분류", () => {
    const result = groupItems([
      { key: "a1", time: t(11), ...YN }, { key: "a2", time: t(11, 5), ...YN },
      { key: "b1", time: t(15), ...SS }, { key: "b2", time: t(15, 4), ...SS },
      { key: "x", time: t(15, 10) },
      { key: "y" },
    ]);
    expect(result.groups[1]).toContain("x");
    expect(result.unassigned).toEqual(["y"]);
  });

  it("위치가 없으면 촬영 시간 60분 공백으로 나눈다", () => {
    const result = groupItems([
      { key: "1", time: t(10) }, { key: "2", time: t(10, 20) },
      { key: "3", time: t(12) }, { key: "4", time: t(12, 30) },
      { key: "5", time: t(18) },
    ]);
    expect(result.method).toBe("time");
    expect(result.groups).toEqual([["1", "2"], ["3", "4"], ["5"]]);
  });

  it("정보가 없으면 자동으로 묶지 않는다", () => {
    expect(groupItems([{ key: "a" }, { key: "b" }])).toEqual({ method: "none", groups: [], unassigned: ["a", "b"] });
  });

  it("거리 계산 (연남동↔성수동 약 11.6km)", () => {
    expect(distanceMeters(YN, SS)).toBeGreaterThan(11_000);
    expect(distanceMeters(YN, SS)).toBeLessThan(12_500);
  });
});
