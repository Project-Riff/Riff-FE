import { listJobsFromDisk } from "./job-store";

/**
 * 계정별 최적 게시 시간대 학습.
 *
 * 게시 후 3일 이상 지나 조회수가 어느 정도 안정된 릴스만 쓴다.
 * 게시 시각(서버 시간 기준 '시')별로 조회수 중앙값을 내고, 게시가 2번 이상 있었던
 * 시간대 중 상위 2개를 고른다. 표본이 MIN_POSTS개 미만이면 학습하지 않고
 * 기본 시간대(INSTAGRAM_PUBLISH_SLOTS)를 쓴다.
 */

export const MIN_POSTS = 8;
const SETTLE_MS = 3 * 24 * 60 * 60 * 1000;

export type Slot = { hour: number; minute: number };

export type PostSample = { publishedAt: number; score: number };

export type LearnedSlots = {
  slots: Slot[];
  sampleSize: number;
  /** 시간대별 중앙 조회수 (표시용) */
  byHour: Array<{ hour: number; median: number; count: number }>;
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 순수 함수 — 테스트 대상 */
export function learnSlots(samples: PostSample[], now = Date.now()): LearnedSlots | null {
  const settled = samples.filter((sample) => now - sample.publishedAt >= SETTLE_MS && sample.score > 0);
  if (settled.length < MIN_POSTS) return null;

  const groups = new Map<number, number[]>();
  for (const sample of settled) {
    const hour = new Date(sample.publishedAt).getHours();
    groups.set(hour, [...(groups.get(hour) ?? []), sample.score]);
  }

  const byHour = [...groups.entries()]
    .map(([hour, scores]) => ({ hour, median: median(scores), count: scores.length }))
    .sort((a, b) => b.median - a.median);

  const eligible = byHour.filter((entry) => entry.count >= 2);
  if (eligible.length === 0) return null;

  const slots = eligible
    .slice(0, 2)
    .map((entry) => ({ hour: entry.hour, minute: 0 }))
    .sort((a, b) => a.hour - b.hour);

  return { slots, sampleSize: settled.length, byHour };
}

export function getLearnedSlots(accountId?: string) {
  if (!accountId) return null;
  const samples: PostSample[] = [];

  for (const job of listJobsFromDisk()) {
    const info = job.artifacts?.instagramPublish;
    if (info?.status !== "published" || info.accountId !== accountId || !info.publishedAt) continue;
    const score = info.insights?.views ?? info.insights?.reach;
    if (score === undefined) continue;
    samples.push({ publishedAt: info.publishedAt, score });
  }

  return learnSlots(samples);
}

export function countSettledSamples(accountId: string) {
  let count = 0;
  for (const job of listJobsFromDisk()) {
    const info = job.artifacts?.instagramPublish;
    if (
      info?.status === "published" &&
      info.accountId === accountId &&
      info.publishedAt &&
      Date.now() - info.publishedAt >= SETTLE_MS &&
      (info.insights?.views ?? info.insights?.reach)
    ) {
      count += 1;
    }
  }
  return count;
}
