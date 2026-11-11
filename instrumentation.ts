/** 서버 프로세스가 시작될 때 Next.js가 한 번 호출한다. */
export async function register() {
  // 이 조건 안에 import를 둬야 Edge 번들에서 fs 같은 Node 모듈이 빠진다.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startServerTasks } = await import("./instrumentation-node");
    await startServerTasks();
  }
}
