import { NextResponse } from "next/server";
import { refreshAllInsights } from "@/src/server/ryff/instagram-publish";

export const dynamic = "force-dynamic";

/** 게시된 릴스 성과를 지금 다시 가져온다. (평소에는 6시간마다 자동) */
export async function POST() {
  try {
    const count = await refreshAllInsights();
    return NextResponse.json({ ok: true, count });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
