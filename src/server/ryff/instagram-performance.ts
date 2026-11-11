import { listJobsFromDisk } from "./job-store";
import type { InstagramPublishInfo } from "./types";

/**
 * 같은 계정에서 반응이 좋았던 게시물 본문. 다음 본문을 쓸 때 참고 예시로 넣는다.
 * 조회수(없으면 도달) 순, 성과가 3개 이상 쌓였을 때만 쓴다.
 */
export function getTopPerformingCaptions(accountId: string | undefined, limit = 2) {
  const scored = listJobsFromDisk()
    .map((job) => job.artifacts?.instagramPublish)
    .filter(
      (info): info is InstagramPublishInfo =>
        info?.status === "published" &&
        Boolean(info.caption) &&
        Boolean(info.insights) &&
        (!accountId || info.accountId === accountId),
    )
    .map((info) => ({
      caption: info.caption!,
      score: info.insights?.views ?? info.insights?.reach ?? 0,
      insights: info.insights!,
    }));

  if (scored.length < 3) return [];
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}
