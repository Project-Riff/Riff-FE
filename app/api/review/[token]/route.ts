import { NextResponse } from "next/server";
import { decideReview, findJobByReviewToken } from "@/src/server/ryff/review";
import { finalizeCaption } from "@/src/server/ryff/instagram-publish";

export const dynamic = "force-dynamic";

/**
 * 고객 확인 화면용 공개 API. 로그인 없이 링크의 토큰으로만 접근한다.
 * 고객에게 필요한 것만 내려준다 (작업 ID·로그·계정 정보는 주지 않음).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const job = findJobByReviewToken(token);
  if (!job?.artifacts?.review) {
    return NextResponse.json({ error: "링크가 만료됐거나 잘못됐습니다." }, { status: 404 });
  }

  const info = job.artifacts.instagramPublish;
  return NextResponse.json({
    title: job.analysis?.title || job.storeInfo?.thumbnailTitle || "새 릴스",
    videoUrl: job.artifacts.cleanup?.finalDeletedAt ? undefined : job.artifacts.finalUrl,
    thumbnailUrl: job.artifacts.thumbnailUrl,
    caption: job.artifacts.instagramCaption ? finalizeCaption(job.artifacts.instagramCaption, job) : "",
    review: {
      status: job.artifacts.review.status,
      decidedAt: job.artifacts.review.decidedAt,
      comment: job.artifacts.review.comment,
    },
    published: info?.status === "published",
    permalink: info?.status === "published" ? info.permalink : undefined,
    scheduledAt: info?.status === "scheduled" ? info.scheduledAt : undefined,
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const body = (await request.json().catch(() => ({}))) as { decision?: string; comment?: string };
  if (body.decision !== "approve" && body.decision !== "changes") {
    return NextResponse.json({ error: "잘못된 요청입니다." }, { status: 400 });
  }
  if (body.decision === "changes" && !body.comment?.trim()) {
    return NextResponse.json({ error: "어떤 부분을 고칠지 적어주세요." }, { status: 400 });
  }
  try {
    const review = await decideReview(token, body.decision, body.comment);
    return NextResponse.json({ ok: true, status: review.status });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
