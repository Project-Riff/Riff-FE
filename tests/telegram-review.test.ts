import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeJob, useTempCwd, writeJob } from "./helpers";

let tmp: ReturnType<typeof useTempCwd>;
beforeEach(() => {
  tmp = useTempCwd();
  vi.resetModules();
  delete process.env.INSTAGRAM_ACCESS_TOKEN;
  delete process.env.TELEGRAM_BOT_TOKEN;
});
afterEach(() => tmp.restore());

describe("텔레그램 캡션 → 매장 정보", () => {
  it("키: 값 줄을 읽고, 키 없는 줄은 강조할 점에 합친다", async () => {
    const { parseCaption } = await import("@/src/server/ryff/telegram-bot");
    expect(parseCaption("종류: 카페\n주소: 서울 노원구 상계동\n영업시간: 매일 10-22시\n게시: 바로\n크로플 맛집\n특징: 디저트")).toEqual({
      contentType: "restaurant",
      address: "서울 노원구 상계동",
      businessHours: "매일 10-22시",
      publishMode: "now",
      strengths: "디저트 / 크로플 맛집",
    });
  });

  it("게시: 고객 → 고객 확인 모드, 종류: 스포츠 → 행사", async () => {
    const { parseCaption } = await import("@/src/server/ryff/telegram-bot");
    expect(parseCaption("게시: 고객\n종류: 스포츠 행사")).toEqual({ publishMode: "review", contentType: "event" });
  });
});

describe("고객 확인 링크", () => {
  it("승인 전에는 게시를 막고, 수정 요청 후 다시 요청하면 같은 링크로 대기 상태가 된다", async () => {
    writeJob(makeJob({ id: "job_rev", storeInfo: {} }));
    const review = await import("@/src/server/ryff/review");
    const created = await review.createReview("job_rev");
    const { getJob } = await import("@/src/server/ryff/job-store");

    expect(review.isBlockedByReview((await getJob("job_rev"))!)).toBe(true);
    expect(review.findJobByReviewToken(created.token)?.id).toBe("job_rev");
    expect(review.findJobByReviewToken("short")).toBeUndefined();

    await review.decideReview(created.token, "changes", "첫 장면 바꿔주세요");
    let job = (await getJob("job_rev"))!;
    expect(job.artifacts?.review?.status).toBe("changes_requested");
    expect(review.isBlockedByReview(job)).toBe(true);

    const again = await review.createReview("job_rev");
    expect(again.token).toBe(created.token);
    job = (await getJob("job_rev"))!;
    expect(job.artifacts?.review?.status).toBe("pending");
  });

  it("잘못된 작업 ID로는 조회하지도, 폴더를 만들지도 않는다", async () => {
    const { getJob } = await import("@/src/server/ryff/job-store");
    expect(await getJob("../../etc")).toBeUndefined();
    expect(await getJob("nope_nope_nope")).toBeUndefined();
    const fs = await import("fs");
    expect(fs.existsSync("storage/jobs/nope_nope_nope")).toBe(false);
  });
});
