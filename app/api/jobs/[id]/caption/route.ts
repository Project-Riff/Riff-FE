import { NextResponse } from "next/server";
import { getJob, patchJob } from "@/src/server/ryff/job-store";

/** 게시 전에 인스타 본문을 사람이 고친다. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const job = await getJob(id);

  if (!job) {
    return NextResponse.json({ error: "작업을 찾을 수 없습니다." }, { status: 404 });
  }
  if (job.artifacts?.instagramPublish?.status === "published") {
    return NextResponse.json({ error: "이미 게시된 본문은 여기서 바꿀 수 없습니다." }, { status: 409 });
  }

  const body = (await request.json().catch(() => ({}))) as { caption?: unknown };
  if (typeof body.caption !== "string") {
    return NextResponse.json({ error: "caption이 필요합니다." }, { status: 400 });
  }
  const caption = body.caption.replace(/\r\n/g, "\n").trim();
  if (caption.length > 2200) {
    return NextResponse.json({ error: "인스타 본문은 2,200자까지 가능합니다." }, { status: 400 });
  }

  const updated = await patchJob(id, { artifacts: { instagramCaption: caption } });
  return NextResponse.json({ ok: true, instagramCaption: updated?.artifacts?.instagramCaption });
}
