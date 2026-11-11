import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeJob, useTempCwd, writeFile, writeJob } from "./helpers";

const DAY = 86_400_000;
let tmp: ReturnType<typeof useTempCwd>;

beforeEach(() => {
  tmp = useTempCwd();
  vi.resetModules();
  delete (globalThis as { __ryffQueue?: unknown }).__ryffQueue;
  delete process.env.BLOB_READ_WRITE_TOKEN;
});
afterEach(() => tmp.restore());

function seed(id: string, ageDays: number, extra: Parameters<typeof makeJob>[0] | object = {}) {
  writeJob(makeJob({ id, createdAt: Date.now() - ageDays * DAY, ...extra }));
  writeFile(`storage/jobs/${id}/source.mp4`, 5000);
  writeFile(`storage/jobs/${id}/clips/clip_1.mp4`, 3000);
  writeFile(`storage/jobs/${id}/analysis.json`, 10);
  writeFile(`public/ryff-jobs/${id}/final.mp4`, 4000);
  writeFile(`public/ryff-jobs/${id}/overlay-source.mp4`, 2000);
  writeFile(`public/ryff-jobs/${id}/thumbnail_0.jpg`, 100);
}
const exists = (rel: string) => fs.existsSync(path.join(process.cwd(), rel));

describe("디스크 정리", () => {
  it("7일 지난 작업은 원본·중간 파일만 지우고 완성본·컷편집본·썸네일은 남긴다", async () => {
    seed("job_week", 8);
    const { runCleanup } = await import("@/src/server/ryff/cleanup");
    const report = await runCleanup();
    expect(exists("storage/jobs/job_week/source.mp4")).toBe(false);
    expect(exists("storage/jobs/job_week/clips")).toBe(false);
    expect(exists("storage/jobs/job_week/analysis.json")).toBe(true);
    expect(exists("public/ryff-jobs/job_week/final.mp4")).toBe(true);
    expect(exists("public/ryff-jobs/job_week/overlay-source.mp4")).toBe(true);
    expect(exists("public/ryff-jobs/job_week/thumbnail_0.jpg")).toBe(true);
    expect(report.freedBytes).toBe(8000);
  });

  it("게시 후 30일 지나면 완성본·컷편집본도 지운다", async () => {
    seed("job_old", 40, {
      artifacts: { instagramPublish: { status: "published", publishedAt: Date.now() - 31 * DAY } },
    });
    const { runCleanup } = await import("@/src/server/ryff/cleanup");
    await runCleanup();
    expect(exists("public/ryff-jobs/job_old/final.mp4")).toBe(false);
    expect(exists("public/ryff-jobs/job_old/overlay-source.mp4")).toBe(false);
    expect(exists("public/ryff-jobs/job_old/thumbnail_0.jpg")).toBe(true);
  });

  it("예약 중·고객 승인 대기 작업과 최근 작업은 건드리지 않는다", async () => {
    seed("job_sched", 100, { artifacts: { instagramPublish: { status: "scheduled", scheduledAt: Date.now() + DAY } } });
    seed("job_review", 100, { artifacts: { review: { token: "x".repeat(24), status: "pending", createdAt: 0 } } });
    seed("job_new", 1);
    const { runCleanup } = await import("@/src/server/ryff/cleanup");
    const report = await runCleanup();
    expect(report.files).toBe(0);
    for (const id of ["job_sched", "job_review", "job_new"]) {
      expect(exists(`storage/jobs/${id}/source.mp4`)).toBe(true);
    }
  });

  it("미리보기(dryRun)는 아무것도 지우지 않는다", async () => {
    seed("job_week", 8);
    const { runCleanup } = await import("@/src/server/ryff/cleanup");
    const report = await runCleanup({ dryRun: true });
    expect(report.freedBytes).toBe(8000);
    expect(exists("storage/jobs/job_week/source.mp4")).toBe(true);
  });
});
