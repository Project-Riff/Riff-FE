import { NextResponse } from "next/server";
import { getJob } from "@/src/server/ryff/job-store";
import {
  cancelScheduledPublish,
  nextPublishSlot,
  publishJobToInstagram,
  scheduleJobPublish,
} from "@/src/server/ryff/instagram-publish";

export const dynamic = "force-dynamic";

type Body = {
  action?: "publish" | "schedule" | "slot" | "cancel";
  scheduledAt?: number;
  accountId?: string;
  force?: boolean;
};

/**
 * 인스타 게시 제어.
 * - publish: 바로 게시 (백그라운드로 돌고, 진행 상황은 GET /api/jobs/:id의 artifacts.instagramPublish로 확인)
 * - schedule: scheduledAt(ms)에 게시 예약
 * - slot: 다음 게시 시간대에 예약
 * - cancel: 예약 취소
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const job = await getJob(id);

  if (!job) {
    return NextResponse.json({ error: "작업을 찾을 수 없습니다." }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as Body;
  const action = body.action ?? "publish";

  try {
    if (action === "cancel") {
      await cancelScheduledPublish(id);
    } else {
      if (job.stage !== "done") {
        return NextResponse.json({ error: "영상 생성이 끝난 뒤에 올릴 수 있습니다." }, { status: 409 });
      }

      if (action === "publish") {
        void publishJobToInstagram(id, { force: body.force === true, accountId: body.accountId }).catch(
          (error) => console.error("[API instagram] publish failed:", error),
        );
        // 상태가 uploading으로 바뀔 시간을 조금 준다.
        await new Promise((resolve) => setTimeout(resolve, 300));
      } else if (action === "schedule") {
        await scheduleJobPublish(id, Number(body.scheduledAt), body.accountId);
      } else if (action === "slot") {
        await scheduleJobPublish(
          id,
          nextPublishSlot(Date.now(), body.accountId || job.artifacts?.instagramPublish?.accountId || job.storeInfo?.instagramAccountId),
          body.accountId,
        );
      }
    }

    const updated = await getJob(id);
    return NextResponse.json({ ok: true, instagramPublish: updated?.artifacts?.instagramPublish ?? null });
  } catch (error) {
    const updated = await getJob(id);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "인스타 처리 실패",
        instagramPublish: updated?.artifacts?.instagramPublish ?? null,
      },
      { status: 400 },
    );
  }
}
