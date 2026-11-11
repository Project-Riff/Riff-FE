import { NextResponse } from "next/server";
import { saveBatchFile } from "@/src/server/ryff/batch";
import { isAdminRequest } from "@/lib/admin-auth";

/** 영상 한 개 업로드 (본문 = 파일 그대로, 이름은 x-source-name 헤더) */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  // 미들웨어를 거치지 않는 경로라 여기서 직접 확인한다. (본문 10MB 잘림 방지)
  if (!(await isAdminRequest(request))) {
    return NextResponse.json({ error: "관리자 로그인이 필요합니다." }, { status: 401 });
  }
  const { id } = await params;
  if (!request.body) return NextResponse.json({ error: "파일이 없습니다." }, { status: 400 });
  try {
    const name = await saveBatchFile(id, decodeURIComponent(request.headers.get("x-source-name") || "video.mp4"), request.body);
    return NextResponse.json({ ok: true, name });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
