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
  running: Set<string>;
  listeners: FinishedListener[];
};

const g = globalThis as typeof globalThis & { __ryffQueue?: QueueState };
const state: QueueState = (g.__ryffQueue ??= { pending: [], running: new Set(), listeners: [] });
// 예전 형태(running: string)로 남아 있던 개발 서버 상태 보정
if (!(state.running instanceof Set)) state.running = new Set();

/**
 * 동시에 만들 개수. 렌더링(Remotion)은 메모리를 많이 써서 8GB 맥에서는 1이 안전하다.
 * 메모리가 넉넉하면 .env.local의 RYFF_QUEUE_CONCURRENCY로 올린다.
 */
export function queueConcurrency() {
  const value = Number(process.env.RYFF_QUEUE_CONCURRENCY);
  return Number.isInteger(value) && value >= 1 && value <= 4 ? value : 1;
}

function waitingNote(position: number) {
  return position <= 0 ? "곧 시작" : `앞에 ${position}개 대기 중`;
}

async function refreshWaitingMessages() {
  for (const [index, id] of state.pending.entries()) {
    await patchJob(id, { message: `대기열: ${waitingNote(index)}` });
  }
}

export function onJobFinished(listener: FinishedListener) {
  state.listeners.push(listener);
}

export function getQueueSnapshot() {
  const runningAll = [...state.running];
  return { running: runningAll[0], runningAll, pending: [...state.pending], concurrency: queueConcurrency() };
}

export async function enqueueJob(jobId: string) {
  if (state.running.has(jobId) || state.pending.includes(jobId)) return;

  const job = await getJob(jobId);
  if (!job) throw new Error("job not found");

  state.pending.push(jobId);
  // 빈 자리가 있으면 바로 시작, 없으면 앞에 기다리는 작업 수
  const freeSlots = Math.max(0, queueConcurrency() - state.running.size);
  const ahead = Math.max(0, state.pending.length - freeSlots);
  await patchJob(jobId, {
    stage: "queued",
    message: `대기열: ${waitingNote(ahead)}`,
    error: undefined,
  });
  await pushJobLog(jobId, "queued", job.progress ?? 5, `대기열에 추가 (${waitingNote(ahead)})`);

  pump();
}

/** 빈 자리만큼 대기 작업을 꺼내 실행한다. */
function pump() {
  while (state.running.size < queueConcurrency() && state.pending.length > 0) {
    const jobId = state.pending.shift()!;
    state.running.add(jobId);
    void runOne(jobId).finally(() => {
      state.running.delete(jobId);
      void refreshWaitingMessages();
      pump();
    });
  }
  void refreshWaitingMessages();
}

async function runOne(jobId: string) {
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
  }

  if (!ok) {
    const job = await getJob(jobId);
    const { notifyAdmin } = await import("./admin-notify");
    // 텔레그램으로 들어온 작업은 그 채팅에 이미 실패를 알리므로 그 채팅은 뺀다.
    await notifyAdmin(
      `영상 만들기 실패: ${job?.sourceName ?? jobId}\n${job?.error || job?.message || "알 수 없는 오류"}`,
      { exceptChatId: job?.telegramChatId },
    );
  }

  for (const listener of state.listeners) {
    try {
      await listener(jobId, ok);
    } catch (error) {
      console.error("[job-queue] finished listener error:", error);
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
