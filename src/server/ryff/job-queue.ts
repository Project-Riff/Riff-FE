import { getJob, listJobsFromDisk, patchJob, pushJobLog } from "./job-store";

/**
 * 쇼츠 작업 대기열.
 *
 * ffmpeg·Remotion 렌더링은 CPU를 거의 다 쓰므로 한 번에 하나씩만 돌린다.
 * 대기 중인 작업은 stage "queued"로 디스크에 남아 있어서, 서버가 재시작되면
 * restoreQueue()가 순서대로 다시 넣는다.
 */

type FinishedListener = (jobId: string, ok: boolean) => void | Promise<void>;

type QueueState = {
  pending: string[];
  running?: string;
  listeners: FinishedListener[];
};

const g = globalThis as typeof globalThis & { __ryffQueue?: QueueState };
const state: QueueState = (g.__ryffQueue ??= { pending: [], listeners: [] });

function concurrencyNote(position: number) {
  return position <= 0 ? "곧 시작" : `앞에 ${position}개 대기 중`;
}

async function refreshWaitingMessages() {
  for (const [index, id] of state.pending.entries()) {
    await patchJob(id, { message: `대기열: ${concurrencyNote(index + (state.running ? 1 : 0))}` });
  }
}

export function onJobFinished(listener: FinishedListener) {
  state.listeners.push(listener);
}

export function getQueueSnapshot() {
  return { running: state.running, pending: [...state.pending] };
}

export async function enqueueJob(jobId: string) {
  if (state.running === jobId || state.pending.includes(jobId)) return;

  const job = await getJob(jobId);
  if (!job) throw new Error("job not found");

  state.pending.push(jobId);
  const ahead = state.pending.length - 1 + (state.running ? 1 : 0);
  await patchJob(jobId, {
    stage: "queued",
    message: `대기열: ${concurrencyNote(ahead)}`,
    error: undefined,
  });
  await pushJobLog(jobId, "queued", job.progress ?? 5, `대기열에 추가 (${concurrencyNote(ahead)})`);

  void drain();
}

async function drain() {
  if (state.running) return;

  while (state.pending.length > 0) {
    const jobId = state.pending.shift()!;
    state.running = jobId;
    await refreshWaitingMessages();

    let ok = false;
    try {
      // pipeline이 무거운 모듈(ffmpeg·remotion)을 불러오므로 실제 실행할 때 import한다.
      const { runRealPipeline } = await import("./pipeline");
      await pushJobLog(jobId, "uploaded", 7, "파이프라인 시작");
      await runRealPipeline(jobId);
      ok = (await getJob(jobId))?.stage === "done";
    } catch (error) {
      const job = await getJob(jobId);
      await pushJobLog(
        jobId,
        "error",
        job?.progress ?? 0,
        error instanceof Error ? error.message : "pipeline error",
      );
    } finally {
      state.running = undefined;
    }

    for (const listener of state.listeners) {
      try {
        await listener(jobId, ok);
      } catch (error) {
        console.error("[job-queue] finished listener error:", error);
      }
    }
  }
}

/** 서버 시작 시 대기 중이던 작업을 만든 순서대로 다시 넣는다. */
export async function restoreQueue() {
  const waiting = listJobsFromDisk()
    .filter((job) => job.stage === "queued")
    .sort((a, b) => a.createdAt - b.createdAt);

  for (const job of waiting) {
    await enqueueJob(job.id);
  }
  return waiting.length;
}
