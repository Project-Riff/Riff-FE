import { NextResponse } from "next/server";
import { getJob } from "@/src/server/ryff/job-store";
import { cancelReview, createReview, reviewPath, reviewUrl } from "@/src/server/ryff/review";

export const dynamic = "force-dynamic";

/** 고객 확인 링크 만들기 (이미 있으면 그대로 돌려준다) */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const review = await createReview(id);
    return NextResponse.json({ ok: true, review, path: reviewPath(review.token), url: reviewUrl(review.token) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

/** 고객 확인 링크 취소 (게시 보류 해제) */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!(await getJob(id))) return NextResponse.json({ error: "작업을 찾을 수 없습니다." }, { status: 404 });
  await cancelReview(id);
  return NextResponse.json({ ok: true });
}
