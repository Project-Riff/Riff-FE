import fs from "fs";
import path from "path";
import { Job, JobLog, Stage } from "./types";
import { now } from "./utils";


const jobs = new Map<string, Job>();

function normalizeJob(job: Job): Job {
  return {
    ...job,
    logs: Array.isArray(job.logs) ? job.logs : [],
    artifacts: job.artifacts ?? {},
    progress: Number.isFinite(job.progress) ? job.progress : 0,
    updatedAt: job.updatedAt ?? now(),
  };
}

function stripLogs(job: Job): Job {
  const { logs, ...rest } = job;
  return rest;
}

function readJobLogs(logsPath: string, fallbackLogs?: JobLog[]) {
  if (!fs.existsSync(logsPath)) {
    return Array.isArray(fallbackLogs) ? fallbackLogs : [];
  }

  const raw = fs.readFileSync(logsPath, "utf-8").trim();

  if (!raw) {
    return [];
  }

  const logs: JobLog[] = [];

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed) {
      continue;
    }

    try {
      logs.push(JSON.parse(trimmed) as JobLog);
    } catch (error) {
      console.error("[job-store] readJobLogs parse error:", error);
    }
  }

  return logs;
}

function appendJobLog(logsPath: string, log: JobLog) {
  fs.mkdirSync(path.dirname(logsPath), { recursive: true });
  fs.appendFileSync(logsPath, `${JSON.stringify(log)}\n`, "utf-8");
}

function writeJobLogs(logsPath: string, logs: JobLog[]) {
  fs.mkdirSync(path.dirname(logsPath), { recursive: true });
  const content = logs.map((log) => JSON.stringify(log)).join("\n");
  fs.writeFileSync(logsPath, content ? `${content}\n` : "", "utf-8");
}

export function listJobs() {
  const all: Job[] = [];

  for (const job of jobs.values()) {
    all.push(normalizeJob(job));
  }

  return all.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * 상태·로그 파일 경로. 작업 폴더만 만든다.
 * (ensureJobDirs는 clips 같은 하위 폴더까지 만들어서, 정리 작업이 지운 폴더가 되살아났다)
 */
function jobFiles(id: string, create = true) {
  const jobRoot = path.join(process.cwd(), "storage", "jobs", id);
  if (create) fs.mkdirSync(jobRoot, { recursive: true });
  return {
    statusPath: path.join(jobRoot, "status.json"),
    logsPath: path.join(jobRoot, "logs.jsonl"),
  };
}

/** 작업 ID 형식. 경로에 쓰이므로 ../ 같은 값이 들어오지 않게 막는다. */
export function isValidJobId(id: string) {
  return /^[A-Za-z0-9_-]{6,64}$/.test(id);
}

export async function getJob(id: string) {
  if (!isValidJobId(id)) return undefined;

  try {
    // 조회만 할 때는 폴더를 만들지 않는다. (없는 ID로 조회해도 빈 폴더가 생기던 문제)
    const { statusPath, logsPath } = jobFiles(id, false);

    if (fs.existsSync(statusPath)) {
      const raw = fs.readFileSync(statusPath, "utf-8");
      const parsed = JSON.parse(raw) as Job;
      const normalized = normalizeJob({
        ...parsed,
        logs: readJobLogs(logsPath, parsed.logs),
      });

      jobs.set(id, normalized);
      return normalized;
    }

    const cached = jobs.get(id);
    return cached ? normalizeJob(cached) : undefined;
  } catch (error) {
    console.error("[job-store] getJob error:", error);

    const cached = jobs.get(id);
    return cached ? normalizeJob(cached) : undefined;
  }
}

export async function saveJob(job: Job) {
  const normalized = normalizeJob(job);

  jobs.set(normalized.id, normalized);
  await persistJob(normalized);

  return normalized;
}

export async function patchJob(id: string, patch: Partial<Job>) {
  const prev = await getJob(id);

  if (!prev) {
    return undefined;
  }

  const next: Job = normalizeJob({
    ...prev,
    ...patch,

    updatedAt: now(),

    artifacts: {
      ...(prev.artifacts ?? {}),
      ...(patch.artifacts ?? {}),
    },

    analysis: patch.analysis ?? prev.analysis,
    logs: patch.logs ?? prev.logs ?? [],
    storeInfo: patch.storeInfo ?? prev.storeInfo,
    resumeFrom: patch.resumeFrom ?? prev.resumeFrom,

    message:
      Object.prototype.hasOwnProperty.call(patch, "message")
        ? patch.message
        : prev.message,

    error:
      Object.prototype.hasOwnProperty.call(patch, "error")
        ? patch.error
        : prev.error,
  });

  if (patch.logs) {
    const { logsPath } = jobFiles(id);
    writeJobLogs(logsPath, next.logs ?? []);
  }

  jobs.set(id, next);
  await persistJob(next);

  return next;
}

export async function pushJobLog(
  id: string,
  stage: Stage,
  progress: number,
  message?: string,
) {
  const job = await getJob(id);

  if (!job) {
    return undefined;
  }

  const currentLogs = Array.isArray(job.logs) ? job.logs : [];
  const safeProgress = Math.max(0, Math.min(100, progress));
  const logEntry: JobLog = {
    t: now() - job.createdAt,
    stage,
    progress: safeProgress,
    message,
  };

  const nextLogs = [
    ...currentLogs,
    logEntry,
  ];

  const next: Job = normalizeJob({
    ...job,
    stage,
    progress: safeProgress,
    message,
    updatedAt: now(),
    logs: nextLogs,
  });

  const { logsPath } = jobFiles(id);
  appendJobLog(logsPath, logEntry);

  jobs.set(id, next);
  await persistJob(next);

  return next;
}

async function persistJob(job: Job) {
  const { statusPath } = jobFiles(job.id);
  const normalized = normalizeJob(job);
  const statusOnly = stripLogs(normalized);

  fs.mkdirSync(path.dirname(statusPath), { recursive: true });

  const tempPath = `${statusPath}.tmp`;

  fs.writeFileSync(tempPath, JSON.stringify(statusOnly, null, 2), "utf-8");
  fs.renameSync(tempPath, statusPath);
}

const IN_PROGRESS_STAGES: Stage[] = [
  "compressing",
  "probing",
  "analyzing",
  "cutting",
  "tts",
  "rendering",
];

/**
 * 파이프라인은 서버 프로세스 안에서만 돈다. 서버가 꺼지면 작업이 멈춘 채
 * "렌더링 중" 같은 상태로 영원히 남으므로, 서버가 켜질 때 한 번 실패로 바꿔
 * 다시 실행할 수 있게 한다. (업로드만 끝난 작업은 건드리지 않는다.)
 */
export async function markInterruptedJobs() {
  const storageRoot = path.join(process.cwd(), "storage", "jobs");

  if (!fs.existsSync(storageRoot)) {
    return 0;
  }

  let count = 0;

  for (const id of fs.readdirSync(storageRoot)) {
    const statusPath = path.join(storageRoot, id, "status.json");

    if (!fs.existsSync(statusPath)) continue;

    try {
      const job = JSON.parse(fs.readFileSync(statusPath, "utf-8")) as Job;

      if (!IN_PROGRESS_STAGES.includes(job.stage)) continue;

      const message =
        "서버가 재시작되어 작업이 중단됐습니다. 다시 실행해주세요.";

      await patchJob(id, { stage: "error", error: message, message });
      await pushJobLog(id, "error", job.progress ?? 0, message);
      count += 1;
    } catch (error) {
      console.error(`[job-store] 중단 작업 정리 실패 job=${id}:`, error);
    }
  }

  return count;
}

/** 디스크에 저장된 모든 작업의 상태(로그 제외). 메모리 캐시에 없는 예전 작업까지 읽는다. */
export function listJobsFromDisk(): Job[] {
  const storageRoot = path.join(process.cwd(), "storage", "jobs");

  if (!fs.existsSync(storageRoot)) return [];

  const result: Job[] = [];

  for (const id of fs.readdirSync(storageRoot)) {
    const statusPath = path.join(storageRoot, id, "status.json");

    if (!fs.existsSync(statusPath)) continue;

    try {
      result.push(normalizeJob(JSON.parse(fs.readFileSync(statusPath, "utf-8")) as Job));
    } catch (error) {
      console.error(`[job-store] status 읽기 실패 job=${id}:`, error);
    }
  }

  return result.sort((a, b) => b.createdAt - a.createdAt);
}
