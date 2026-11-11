import { NextResponse } from "next/server";

/**
 * 공유 대상(share_target) 대비용. 보통은 서비스워커가 이 요청을 가로채지만,
 * 서비스워커가 아직 설치되지 않았으면 여기로 들어오므로 업로드 화면으로 돌려보낸다.
 */
export async function POST(request: Request) {
  return NextResponse.redirect(new URL("/admin/m?share_failed=1", request.url), 303);
}

export async function GET(request: Request) {
  return NextResponse.redirect(new URL("/admin/m", request.url));
}
