import { NextResponse } from "next/server";
import { listJobsFromDisk } from "@/src/server/ryff/job-store";
import { listAccounts, toPublicAccount } from "@/src/server/ryff/instagram-accounts";
import {
  defaultPublishMode,
  isInstagramConfigured,
  nextPublishSlot,
} from "@/src/server/ryff/instagram-publish";
import { getQueueSnapshot } from "@/src/server/ryff/job-queue";
import { countSettledSamples, getLearnedSlots, MIN_POSTS } from "@/src/server/ryff/best-time";
import { reviewPath } from "@/src/server/ryff/review";
import { publicBaseUrl } from "@/src/server/ryff/admin-notify";

export const dynamic = "force-dynamic";

/** 인스타 관리 화면 데이터: 계정, 예약·게시 목록과 성과, 대기열 */
export async function GET() {
  const { accounts, defaultAccountId } = listAccounts();

  const jobs = listJobsFromDisk();

  const reviews = jobs
    .filter((job) => job.artifacts?.review && job.artifacts.instagramPublish?.status !== "published")
    .map((job) => ({
      jobId: job.id,
      title: [job.storeInfo?.storeName, job.analysis?.title || job.storeInfo?.thumbnailTitle || job.sourceName || job.id].filter(Boolean).join(" · "),
      thumbnailUrl: job.artifacts?.thumbnailUrl,
      path: reviewPath(job.artifacts!.review!.token),
      status: job.artifacts!.review!.status,
      comment: job.artifacts!.review!.comment,
      createdAt: job.artifacts!.review!.createdAt,
      decidedAt: job.artifacts!.review!.decidedAt,
    }));

  const posts = jobs
    .filter((job) => job.artifacts?.instagramPublish?.status)
    .map((job) => ({
      jobId: job.id,
      createdAt: job.createdAt,
      title: [job.storeInfo?.storeName, job.analysis?.title || job.storeInfo?.thumbnailTitle || job.sourceName || job.id].filter(Boolean).join(" · "),
      thumbnailUrl: job.artifacts?.thumbnailUrl,
      finalUrl: job.artifacts?.finalUrl,
      origin: job.origin,
      publish: { ...job.artifacts!.instagramPublish!, videoUrl: undefined },
    }));

  return NextResponse.json({
    configured: isInstagramConfigured(),
    blobConfigured: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    defaultPublishMode: defaultPublishMode(),
    nextSlot: nextPublishSlot(Date.now(), defaultAccountId),
    defaultAccountId,
    publicBaseUrl: publicBaseUrl(),
    accounts: accounts.map((account) => {
      const learned = getLearnedSlots(account.id);
      return {
        ...toPublicAccount(account),
        bestTime: learned
          ? { slots: learned.slots, sampleSize: learned.sampleSize, byHour: learned.byHour }
          : { slots: null, sampleSize: countSettledSamples(account.id), needed: MIN_POSTS },
      };
    }),
    reviews,
    posts,
    queue: getQueueSnapshot(),
  });
}
