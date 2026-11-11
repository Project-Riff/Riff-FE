import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeJob, useTempCwd, writeJob } from "./helpers";

// 실제 파이프라인 대신 시간이 걸리는 가짜를 넣고, 동시에 몇 개가 도는지 기록한다.
const trace = vi.hoisted(() => ({ running: 0, maxRunning: 0, order: [] as string[], fail: new Set<string>() }));

vi.mock("@/src/server/ryff/pipeline", () => ({
  runRealPipeline: async (jobId: string) => {
    const { patchJob } = await import("@/src/server/ryff/job-store");
    trace.running += 1;
    trace.maxRunning = Math.max(trace.maxRunning, trace.running);
    trace.order.push(jobId);
    await new Promise((resolve) => setTimeout(resolve, 40));
    trace.running -= 1;
    if (trace.fail.has(jobId)) throw new Error("렌더링 실패");
    await patchJob(jobId, { stage: "done", progress: 100 });
  },
}));

let tmp: ReturnType<typeof useTempCwd>;

beforeEach(() => {
  tmp = useTempCwd();
  vi.resetModules();
  delete (globalThis as { __ryffQueue?: unknown }).__ryffQueue;
  Object.assign(trace, { running: 0, maxRunning: 0, order: [], fail: new Set() });
  delete process.env.RYFF_QUEUE_CONCURRENCY;
  delete process.env.TELEGRAM_BOT_TOKEN;
});
afterEach(() => tmp.restore());

async function runJobs(ids: string[]) {
  const queue = await import("@/src/server/ryff/job-queue");
  const finished: Array<[string, boolean]> = [];
  const allDone = new Promise<void>((resolve) =>
    queue.onJobFinished((id, ok) => {
      finished.push([id, ok]);
      if (finished.length === ids.length) resolve();
    }),
  );
  ids.forEach((id) => writeJob(makeJob({ id, stage: "uploaded", progress: 5 })));
  for (const id of ids) await queue.enqueueJob(id);
  await allDone;
  return { queue, finished };
}

describe("작업 대기열", () => {
  it("기본은 한 번에 하나씩, 넣은 순서대로 만든다", async () => {
    const { finished } = await runJobs(["job_a1", "job_b2", "job_c3"]);
    expect(trace.maxRunning).toBe(1);
    expect(trace.order).toEqual(["job_a1", "job_b2", "job_c3"]);
    expect(finished.every(([, ok]) => ok)).toBe(true);
  });

  it("RYFF_QUEUE_CONCURRENCY=2면 두 개씩 동시에", async () => {
    process.env.RYFF_QUEUE_CONCURRENCY = "2";
    await runJobs(["job_a1", "job_b2", "job_c3", "job_d4"]);
    expect(trace.maxRunning).toBe(2);
  });

  it("하나가 실패해도 다음 작업은 계속 만든다", async () => {
    trace.fail.add("job_b2");
    const { finished } = await runJobs(["job_a1", "job_b2", "job_c3"]);
    expect(finished).toEqual([["job_a1", true], ["job_b2", false], ["job_c3", true]]);
  });

  it("서버 재시작 후 대기 중(queued)이던 작업을 만든 순서대로 다시 넣는다", async () => {
    writeJob(makeJob({ id: "job_old2", stage: "queued", createdAt: 2000 }));
    writeJob(makeJob({ id: "job_old1", stage: "queued", createdAt: 1000 }));
    writeJob(makeJob({ id: "job_done", stage: "done", createdAt: 500 }));
    const queue = await import("@/src/server/ryff/job-queue");
    const done = new Promise<void>((resolve) => {
      let n = 0;
      queue.onJobFinished(() => {
        if ((n += 1) === 2) resolve();
      });
    });
    expect(await queue.restoreQueue()).toBe(2);
    await done;
    expect(trace.order).toEqual(["job_old1", "job_old2"]);
  });
});
