import fs from "fs";
import os from "os";
import path from "path";
import type { Job } from "@/src/server/ryff/types";

/** process.cwd()를 임시 폴더로 바꿔 storage/·public/ 쓰기가 실제 프로젝트에 닿지 않게 한다. */
export function useTempCwd() {
  const original = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ryff-test-"));
  process.chdir(dir);
  return {
    dir,
    restore() {
      process.chdir(original);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function makeJob(partial: Partial<Job> & { id: string }): Job {
  return {
    createdAt: Date.now(),
    updatedAt: Date.now(),
    stage: "done",
    progress: 100,
    artifacts: {},
    ...partial,
  };
}

/** status.json을 직접 써서 디스크에 작업을 만든다. */
export function writeJob(job: Job) {
  const dir = path.join(process.cwd(), "storage", "jobs", job.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(job));
  return dir;
}

export function writeFile(rel: string, bytes = 1024) {
  const full = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.alloc(bytes));
  return full;
}
