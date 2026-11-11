import { NextResponse } from "next/server";
import { diskUsage, runCleanup } from "@/src/server/ryff/cleanup";

export const dynamic = "force-dynamic";

/** 디스크 사용량과 지금 정리하면 얼마나 비워지는지 (실제로 지우지 않음) */
export async function GET() {
  const preview = await runCleanup({ dryRun: true });
  return NextResponse.json({ usage: diskUsage(), preview });
}

/** 지금 정리 실행 (평소에는 하루 한 번 자동) */
export async function POST() {
  const report = await runCleanup();
  return NextResponse.json({ usage: diskUsage(), report });
}
