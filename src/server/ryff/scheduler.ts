/**
 * 서버 안에서 도는 주기 작업.
 * - 1분마다: 예약 시간이 된 릴스 게시
 * - 6시간마다: 게시된 릴스 성과(조회·좋아요·저장 등) 수집
 * - 하루 한 번: 인스타 토큰 갱신
 *
 * 맥 한 대를 서버로 쓰는 구조라 별도 cron 없이 Next 서버 프로세스 안에서 돌린다.
 */

const MINUTE = 60 * 1000;
const g = globalThis as typeof globalThis & { __ryffSchedulerStarted?: boolean };

function every(label: string, intervalMs: number, task: () => Promise<unknown>, initialDelayMs = 0) {
  let running = false;

  const run = async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } catch (error) {
      console.error(`[scheduler] ${label} 실패:`, error);
    } finally {
      running = false;
    }
  };

  setTimeout(() => {
    void run();
    setInterval(() => void run(), intervalMs).unref?.();
  }, initialDelayMs).unref?.();
}

export function startScheduler() {
  if (g.__ryffSchedulerStarted) return;
  g.__ryffSchedulerStarted = true;

  every(
    "예약 게시",
    MINUTE,
    async () => {
      const { publishDueScheduled } = await import("./instagram-publish");
      const count = await publishDueScheduled();
      if (count) console.log(`[scheduler] 예약 게시 ${count}건 처리`);
    },
    20 * 1000,
  );

  every(
    "성과 수집",
    6 * 60 * MINUTE,
    async () => {
      const { refreshAllInsights } = await import("./instagram-publish");
      const count = await refreshAllInsights();
      if (count) console.log(`[scheduler] 성과 수집 ${count}건`);
    },
    2 * MINUTE,
  );

  every(
    "토큰 갱신",
    24 * 60 * MINUTE,
    async () => {
      const { refreshTokensIfNeeded } = await import("./instagram-token");
      const count = await refreshTokensIfNeeded();
      if (count) console.log(`[scheduler] 인스타 토큰 ${count}개 갱신`);
    },
    5 * MINUTE,
  );

  console.log("[scheduler] 예약 게시·성과 수집·토큰 갱신 시작");
}
