import { describe, expect, it } from "vitest";
import { nextPublishSlot } from "@/src/server/ryff/instagram-publish";
import { learnSlots, MIN_POSTS } from "@/src/server/ryff/best-time";

const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();
const SLOTS = [
  { hour: 12, minute: 0 },
  { hour: 18, minute: 30 },
];

describe("nextPublishSlot — 다음 게시 시간대", () => {
  it("오늘 남은 가장 가까운 시간대", () => {
    expect(nextPublishSlot(at(11, 12, 5), undefined, SLOTS)).toBe(at(11, 18, 30));
  });
  it("10분 안으로 임박한 시간대는 건너뛴다", () => {
    expect(nextPublishSlot(at(11, 18, 25), undefined, SLOTS)).toBe(at(12, 12, 0));
  });
  it("오늘 시간대가 다 지났으면 내일 첫 시간대", () => {
    expect(nextPublishSlot(at(11, 23), undefined, SLOTS)).toBe(at(12, 12, 0));
  });
});

describe("learnSlots — 계정별 최적 시간대", () => {
  const now = at(30, 9);
  it(`게시물이 ${MIN_POSTS}개 미만이면 학습하지 않는다`, () => {
    const samples = Array.from({ length: MIN_POSTS - 1 }, (_, i) => ({ publishedAt: at(1 + i, 19), score: 100 }));
    expect(learnSlots(samples, now)).toBeNull();
  });

  it("조회수 중앙값이 높은 시간대 2개를 고른다 (2회 이상 게시된 시간대만)", () => {
    const samples = [
      ...[1, 2, 3].map((d) => ({ publishedAt: at(d, 19), score: 5000 })),
      ...[4, 5, 6].map((d) => ({ publishedAt: at(d, 12), score: 3000 })),
      ...[7, 8].map((d) => ({ publishedAt: at(d, 9), score: 200 })),
      { publishedAt: at(9, 22), score: 99999 }, // 한 번뿐인 시간대는 제외
    ];
    const learned = learnSlots(samples, now);
    expect(learned?.slots).toEqual([
      { hour: 12, minute: 0 },
      { hour: 19, minute: 0 },
    ]);
  });

  it("게시 3일이 안 된 릴스는 아직 조회수가 안정되지 않아 빼고 센다", () => {
    const fresh = Array.from({ length: 10 }, () => ({ publishedAt: now - 3600_000, score: 1000 }));
    expect(learnSlots(fresh, now)).toBeNull();
  });
});
