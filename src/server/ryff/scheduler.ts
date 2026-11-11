/**
 * 서버 안에서 도는 주기 작업.
 * - 1분마다: 예약 시간이 된 릴스 게시
 * - 6시간마다: 게시된 릴스 성과(조회·좋아요·저장 등) 수집
 * - 하루 한 번: 인스타 토큰 갱신(+만료 임박 알림), 디스크·Blob 정리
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

  every(
    "디스크·Blob 정리",
    24 * 60 * MINUTE,
    async () => {
      // RYFF_AUTO_CLEANUP=off면 자동 정리를 쉰다. (관리 화면의 "지금 정리"는 그대로 동작)
      if (process.env.RYFF_AUTO_CLEANUP === "off") return;
      const { runCleanup } = await import("./cleanup");
      const report = await runCleanup();
      if (report.files || report.blobs) {
        console.log(
          `[scheduler] 정리: ${(report.freedBytes / 1024 / 1024).toFixed(0)}MB, 파일 ${report.files}개, Blob ${report.blobs}개`,
        );
      }
    },
    10 * MINUTE,
  );

  console.log("[scheduler] 예약 게시·성과 수집·토큰 갱신·정리 시작");
}
