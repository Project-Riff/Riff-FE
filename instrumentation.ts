/** 서버 프로세스가 시작될 때 Next.js가 한 번 호출한다. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  try {
    const { markInterruptedJobs } = await import("@/src/server/ryff/job-store");
    const count = await markInterruptedJobs();

    if (count > 0) {
      console.log(`[startup] 중단된 쇼츠 작업 ${count}개를 실패로 표시했습니다.`);
    }
  } catch (error) {
    console.error("[startup] 중단 작업 정리 실패:", error);
  }
}
