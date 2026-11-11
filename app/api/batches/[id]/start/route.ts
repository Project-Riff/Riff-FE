import { NextResponse } from "next/server";
import { readBatch, runBatch } from "@/src/server/ryff/batch";

/** 올린 영상들을 가게별로 자동 분류하고 가게마다 작업을 만든다. (백그라운드) */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const batch = readBatch(id);
  if (!batch) return NextResponse.json({ error: "일괄 작업을 찾을 수 없습니다." }, { status: 404 });
  const retryable = batch.stage === "error" && !(batch.groups ?? []).length;
  if (batch.stage !== "uploading" && !retryable) return NextResponse.json({ ok: true, stage: batch.stage });
  if (batch.files.length === 0) return NextResponse.json({ error: "올린 영상이 없습니다." }, { status: 409 });
  void runBatch(id);
  return NextResponse.json({ ok: true });
}
