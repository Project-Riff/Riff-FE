import { NextResponse } from "next/server";
import { readBatch } from "@/src/server/ryff/batch";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const batch = readBatch(id);
  if (!batch) return NextResponse.json({ error: "일괄 작업을 찾을 수 없습니다." }, { status: 404 });
  return NextResponse.json(batch, { headers: { "Cache-Control": "no-store" } });
}
