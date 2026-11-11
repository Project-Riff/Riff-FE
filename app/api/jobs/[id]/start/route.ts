import { NextResponse } from "next/server";
import { getJob } from "@/src/server/ryff/job-store";
import { enqueueJob } from "@/src/server/ryff/job-queue";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const job = await getJob(id);

  if (!job) {
    return NextResponse.json({ error: "job not found" }, { status: 404 });
  }

  // 바로 돌리지 않고 대기열에 넣는다. 렌더링은 한 번에 하나씩 처리된다.
  await enqueueJob(id);

  return NextResponse.json({ ok: true });
}
