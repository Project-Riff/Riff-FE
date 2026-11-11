/** Node 서버에서만 실행되는 시작 작업. instrumentation.ts가 Node 런타임일 때만 불러온다. */
export async function startServerTasks() {
  try {
    const { markInterruptedJobs } = await import("./src/server/ryff/job-store");
    const count = await markInterruptedJobs();

    if (count > 0) {
      console.log(`[startup] 중단된 쇼츠 작업 ${count}개를 실패로 표시했습니다.`);
    }
  } catch (error) {
    console.error("[startup] 중단 작업 정리 실패:", error);
  }

  // 텔레그램 봇은 대기열의 완료 알림을 받아야 하므로 대기열 복구보다 먼저 켠다.
  try {
    const { startTelegramBot } = await import("./src/server/ryff/telegram-bot");
    startTelegramBot();
  } catch (error) {
    console.error("[startup] 텔레그램 봇 시작 실패:", error);
  }

  try {
    const { restoreQueue } = await import("./src/server/ryff/job-queue");
    const count = await restoreQueue();

    if (count > 0) {
      console.log(`[startup] 대기 중이던 쇼츠 작업 ${count}개를 다시 대기열에 넣었습니다.`);
    }
  } catch (error) {
    console.error("[startup] 대기열 복구 실패:", error);
  }

  try {
    const { startScheduler } = await import("./src/server/ryff/scheduler");
    startScheduler();
  } catch (error) {
    console.error("[startup] 스케줄러 시작 실패:", error);
  }
}
