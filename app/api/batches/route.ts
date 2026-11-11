import { NextResponse } from "next/server";
import { createBatch } from "@/src/server/ryff/batch";
import type { PublishMode } from "@/src/server/ryff/types";

/** 자동 분류 일괄 작업 만들기. 이어서 /files로 영상을 올리고 /start로 시작한다. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { publishMode?: string; instagramAccountId?: string };
  const modes = ["manual", "now", "slot", "review"];
  const batch = createBatch({
    publishMode: modes.includes(body.publishMode ?? "") ? (body.publishMode as PublishMode) : undefined,
    instagramAccountId: body.instagramAccountId || undefined,
  });
  return NextResponse.json({ id: batch.id });
}
