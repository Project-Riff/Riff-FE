import { randomBytes } from "crypto";
import { getJob, listJobsFromDisk, patchJob, pushJobLog } from "./job-store";
import { notifyAdmin, publicBaseUrl } from "./admin-notify";
import type { Job, ReviewInfo } from "./types";

/**
 * 고객 확인 링크.
 *
 * 매장 사장님께 /review/<token> 링크를 보내면 로그인 없이 영상·본문을 보고
 * [승인] 또는 [수정 요청]을 누를 수 있다.
 * - 승인 대기/수정 요청 상태인 작업은 예약 시간이 되어도 게시하지 않는다.
 * - 승인하면 예약이 있으면 그대로, 없으면 다음 게시 시간대에 예약한다.
 */

export function reviewPath(token: string) {
  return `/review/${token}`;
}

export function reviewUrl(token: string) {
  return `${publicBaseUrl()}${reviewPath(token)}`;
}

/** 승인을 기다리는 중이면 게시를 막는다. */
export function isBlockedByReview(job: Job) {
  const status = job.artifacts?.review?.status;
  return status === "pending" || status === "changes_requested";
}

export async function createReview(jobId: string) {
  const job = await getJob(jobId);
  if (!job) throw new Error("작업을 찾을 수 없습니다.");
  if (job.stage !== "done") throw new Error("영상이 완성된 뒤에 확인 링크를 만들 수 있습니다.");

  const existing = job.artifacts?.review;
  if (existing?.status === "pending") return existing;
  if (existing?.status === "changes_requested") {
    // 수정 반영 후 같은 링크로 다시 확인 요청
    const again: ReviewInfo = { token: existing.token, status: "pending", createdAt: Date.now() };
    await patchJob(jobId, { artifacts: { review: again } });
    await pushJobLog(jobId, job.stage, job.progress, "고객 확인 다시 요청");
    return again;
  }

  const review: ReviewInfo = {
    token: randomBytes(18).toString("base64url"),
    status: "pending",
    createdAt: Date.now(),
  };
  await patchJob(jobId, { artifacts: { review } });
  await pushJobLog(jobId, job.stage, job.progress, "고객 확인 링크 생성");
  return review;
}

export async function cancelReview(jobId: string) {
  const job = await getJob(jobId);
  if (!job?.artifacts?.review) return;
  await patchJob(jobId, { artifacts: { review: undefined } });
  await pushJobLog(jobId, job.stage, job.progress, "고객 확인 링크 취소");
}

export function findJobByReviewToken(token: string) {
  if (!token || token.length < 16) return undefined;
  return listJobsFromDisk().find((job) => job.artifacts?.review?.token === token);
}

export async function decideReview(token: string, decision: "approve" | "changes", comment?: string) {
  const job = findJobByReviewToken(token);
  if (!job?.artifacts?.review) throw new Error("링크가 만료됐거나 잘못됐습니다.");
  if (job.artifacts.instagramPublish?.status === "published") {
    throw new Error("이미 게시된 영상입니다.");
  }

  const trimmed = comment?.trim().slice(0, 1000) || undefined;
  const review: ReviewInfo = {
    ...job.artifacts.review,
    status: decision === "approve" ? "approved" : "changes_requested",
    decidedAt: Date.now(),
    comment: trimmed,
  };
  await patchJob(job.id, { artifacts: { review } });

  const title = job.analysis?.title || job.sourceName || job.id;

  if (decision === "approve") {
    await pushJobLog(job.id, job.stage, job.progress, "고객 승인");
    const { scheduleJobPublish, nextPublishSlot } = await import("./instagram-publish");
    const info = job.artifacts.instagramPublish;
    let when = info?.scheduledAt;
    if (info?.status !== "scheduled") {
      const accountId = info?.accountId || job.storeInfo?.instagramAccountId;
      when = (await scheduleJobPublish(job.id, nextPublishSlot(Date.now(), accountId)))?.scheduledAt;
    }
    await notifyAdmin(
      `고객 승인: ${title}\n${when ? `${new Date(when).toLocaleString("ko-KR")}에 게시돼요.` : ""}${trimmed ? `\n메모: ${trimmed}` : ""}`,
    );
  } else {
    await pushJobLog(job.id, job.stage, job.progress, `고객 수정 요청: ${trimmed ?? ""}`);
    await notifyAdmin(`고객 수정 요청: ${title}\n${trimmed ?? "(내용 없음)"}\n게시를 보류했어요.`);
  }

  return review;
}
