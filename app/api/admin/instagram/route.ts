import { NextResponse } from "next/server";
import { listJobsFromDisk } from "@/src/server/ryff/job-store";
import { listAccounts, toPublicAccount } from "@/src/server/ryff/instagram-accounts";
import {
  defaultPublishMode,
  isInstagramConfigured,
  nextPublishSlot,
} from "@/src/server/ryff/instagram-publish";
import { getQueueSnapshot } from "@/src/server/ryff/job-queue";

export const dynamic = "force-dynamic";

/** 인스타 관리 화면 데이터: 계정, 예약·게시 목록과 성과, 대기열 */
export async function GET() {
  const { accounts, defaultAccountId } = listAccounts();

  const posts = listJobsFromDisk()
    .filter((job) => job.artifacts?.instagramPublish?.status)
    .map((job) => ({
      jobId: job.id,
      createdAt: job.createdAt,
      title: job.analysis?.title || job.storeInfo?.thumbnailTitle || job.sourceName || job.id,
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
    nextSlot: nextPublishSlot(),
    defaultAccountId,
    accounts: accounts.map(toPublicAccount),
    posts,
    queue: getQueueSnapshot(),
  });
}
