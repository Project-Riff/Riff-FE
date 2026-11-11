import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // 대기열·정리 테스트가 process.cwd()를 임시 폴더로 바꾸므로 파일 단위로 격리한다.
    pool: "forks",
    testTimeout: 20000,
  },
});
