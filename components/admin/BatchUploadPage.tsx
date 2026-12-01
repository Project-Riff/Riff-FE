"use client";

import Link from "next/link";
import { ChevronDown, Download, Film, Loader2, RotateCcw, Sparkles, Store, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PUBLISH_MODE_OPTIONS, getContentType } from "@/lib/shortform-options";
import InstagramPublishPanel from "./InstagramPublishPanel";
import { STAGE_LABELS, type JobResponse } from "./useShortformPipeline";

const BATCH_KEY = "ryff-auto-batches";

type BatchJob = { jobId: string; name: string };
type BatchGroup = { name: string; summary: string; contentType: string; files: string[]; jobId?: string };
type Batch = {
  id: string;
  createdAt: number;
  stage: "uploading" | "classifying" | "done" | "error";
  message?: string;
  error?: string;
  files: string[];
  method?: "ai" | "metadata" | "single";
  groups?: BatchGroup[];
};

function readSaved(): string[] {
  try {
    return JSON.parse(localStorage.getItem(BATCH_KEY) || "[]");
  } catch {
    return [];
  }
}
function save(ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(BATCH_KEY, JSON.stringify(ids.slice(0, 10)));
    else localStorage.removeItem(BATCH_KEY);
  } catch {}
}

function uploadToBatch(batchId: string, file: File, onProgress: (ratio: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/batches/${batchId}/files`);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-source-name", encodeURIComponent(file.name));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      if (xhr.status === 401) return reject(new Error("로그인이 풀렸어요. 다시 로그인해주세요."));
      let message = `업로드 실패 (${xhr.status})`;
      try {
        message = JSON.parse(xhr.responseText).error || message;
      } catch {}
      reject(new Error(`${file.name}: ${message}`));
    };
    xhr.onerror = () => reject(new Error("네트워크 오류로 업로드하지 못했어요."));
    xhr.send(file);
  });
}

// ---------------------------------------------------------------------------

function JobCard({ entry, job }: { entry: BatchJob; job?: JobResponse }) {
  const [open, setOpen] = useState(false);
  const stage = job?.stage ?? "queued";
  const done = stage === "done";
  const failed = stage === "error";
  const cleanUrl = job?.artifacts?.bodyUrl;
  const finalDeleted = Boolean(job?.artifacts?.cleanup?.finalDeletedAt);

  return (
    <div className="rounded-[16px] border border-[#f0f0f0] bg-white p-3">
      <div className="flex items-center gap-3">
        {done && job?.artifacts?.thumbnailUrl ? (
          <img src={job.artifacts.thumbnailUrl} alt="" className="h-16 w-12 shrink-0 rounded-[8px] object-cover" />
        ) : (
          <div className="flex h-16 w-12 shrink-0 items-center justify-center rounded-[8px] bg-[#fafafa] text-[#ccc]">
            {failed ? "!" : <Loader2 className="h-4 w-4 animate-spin" />}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium">{entry.name}</p>
          <p className={failed ? "line-clamp-3 break-words text-[12px] text-red-500" : "truncate text-[12px] text-[#777]"} title={failed ? job?.error || job?.message : undefined}>
            {done ? job?.analysis?.title || "완성" : failed ? job?.error || job?.message : `${STAGE_LABELS[stage] ?? stage} · ${job?.message ?? ""}`}
          </p>
          {!done && !failed ? (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#f3f3f3]">
              <div className="h-full bg-[#ff7a2f] transition-all" style={{ width: `${job?.progress ?? 0}%` }} />
            </div>
          ) : null}
        </div>
      </div>

      {done && !finalDeleted ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {job?.artifacts?.finalUrl ? (
            <a
              href={job.artifacts.finalUrl}
              download={`${entry.name}_완성본.mp4`}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-[#111] px-3 text-[12px] text-white"
            >
              <Download className="h-3.5 w-3.5" /> 완성본
            </a>
          ) : null}
          {cleanUrl ? (
            <a
              href={cleanUrl}
              download={`${entry.name}_컷편집본.mp4`}
              title="자막·나레이션·워터마크 없는 영상"
              className="inline-flex h-8 items-center gap-1 rounded-full border border-[#ededed] px-3 text-[12px]"
            >
              <Download className="h-3.5 w-3.5" /> 컷편집본 (자막·음성 없음)
            </a>
          ) : null}
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="inline-flex h-8 items-center gap-1 rounded-full border border-[#ededed] px-3 text-[12px]"
          >
            미리보기·게시 <ChevronDown className={`h-3.5 w-3.5 transition ${open ? "rotate-180" : ""}`} />
          </button>
        </div>
      ) : null}

      {open && done && job ? (
        <div className="mt-3 grid gap-3 md:grid-cols-[220px_1fr]">
          {job.artifacts?.finalUrl ? (
            <video
              src={job.artifacts.finalUrl}
              poster={job.artifacts.thumbnailUrl}
              controls
              playsInline
              className="aspect-[9/16] w-full rounded-[12px] bg-black object-contain"
            />
          ) : null}
          <InstagramPublishPanel job={job} compact />
        </div>
      ) : null}

      {failed ? (
        <button
          type="button"
          onClick={() => fetch(`/api/jobs/${entry.jobId}/start`, { method: "POST" })}
          className="mt-2 inline-flex h-8 items-center gap-1 rounded-full border border-[#ededed] px-3 text-[12px]"
        >
          <RotateCcw className="h-3.5 w-3.5" /> 다시 만들기
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------

function BatchView({ batchId, onRemove }: { batchId: string; onRemove: () => void }) {
  const [batch, setBatch] = useState<Batch | null>(null);
  const [jobs, setJobs] = useState<Record<string, JobResponse>>({});
  const [missing, setMissing] = useState(false);

  const tick = useCallback(async () => {
    const res = await fetch(`/api/batches/${batchId}`, { cache: "no-store" }).catch(() => null);
    if (res?.status === 404) {
      setMissing(true);
      return true;
    }
    if (!res?.ok) return false;
    const data = (await res.json()) as Batch;
    setBatch(data);

    const ids = (data.groups ?? []).map((group) => group.jobId).filter((id): id is string => Boolean(id));
    const results = await Promise.all(
      ids.map(async (id) => {
        const r = await fetch(`/api/jobs/${id}?ts=${Date.now()}`, { cache: "no-store" }).catch(() => null);
        return r?.ok ? ((await r.json()) as JobResponse) : null;
      }),
    );
    setJobs((prev) => {
      const next = { ...prev };
      results.forEach((job) => {
        if (job) next[job.id] = job;
      });
      return next;
    });
    const settled = data.stage === "error" || (data.stage === "done" && results.every((job) => job && (job.stage === "done" || job.stage === "error")));
    return settled;
  }, [batchId]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      const settled = await tick();
      if (!stopped) timer = setTimeout(loop, settled ? 20000 : 2500);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [tick]);

  if (missing) return null;
  if (!batch) {
    return (
      <div className="flex h-20 items-center justify-center rounded-[16px] border border-[#f0f0f0] text-[#999]">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const groups = batch.groups ?? [];
  const doneCount = groups.filter((group) => group.jobId && jobs[group.jobId]?.stage === "done").length;

  return (
    <section className="grid min-w-0 grid-cols-1 gap-2 rounded-[18px] bg-[#fafafa] p-3">
      <div className="flex items-start justify-between gap-2 px-1">
        <div className="min-w-0">
          <p className="text-[14px] font-medium">
            {batch.stage === "classifying"
              ? `영상 ${batch.files.length}개를 보고 가게별로 나누는 중…`
              : batch.stage === "error"
                ? "나누지 못했어요"
                : batch.stage === "uploading"
                  ? `영상 올리는 중 (${batch.files.length}개 받음)`
                  : `영상 ${batch.files.length}개 → ${groups.length}곳 · 완성 ${doneCount}/${groups.length}`}
          </p>
          <p className="break-words text-[11px] text-[#999]">
            {new Date(batch.createdAt).toLocaleString("ko-KR")}
            {batch.method === "ai" ? " · AI가 영상 내용으로 분류" : batch.method === "metadata" ? " · 촬영 위치·시간으로 분류" : ""}
            {batch.stage === "error" && groups.length ? ` · ${batch.error}` : ""}
          </p>
        </div>
        <button type="button" onClick={onRemove} className="p-1 text-[#bbb]" aria-label="목록에서 빼기">
          <X className="h-4 w-4" />
        </button>
      </div>

      {batch.stage === "error" && groups.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[#fff4f4] px-3 py-3 text-[12px] text-red-600">
          <span className="min-w-0 break-words">{batch.error}</span>
          <button
            type="button"
            onClick={async () => {
              await fetch(`/api/batches/${batchId}/start`, { method: "POST" });
              void tick();
            }}
            className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-3 text-[12px] text-[#111]"
          >
            <RotateCcw className="h-3.5 w-3.5" /> 다시 분류
          </button>
        </div>
      ) : null}

      {batch.stage === "classifying" ? (
        <div className="flex items-center gap-2 rounded-[14px] bg-white px-3 py-3 text-[12px] text-[#777]">
          <Sparkles className="h-4 w-4 text-[#ff7a2f]" /> 간판·인테리어·메뉴·그릇을 보고 같은 가게끼리 묶고 있어요.
        </div>
      ) : null}

      {groups.map((group) => (
        <div key={group.jobId ?? group.name} className="grid min-w-0 grid-cols-1 gap-1">
          <div className="flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-[#777]">
            <Store className="h-3.5 w-3.5 text-[#ff7a2f]" />
            <span className="font-medium text-[#111]">{group.name}</span>
            <span>· {getContentType(group.contentType).label}</span>
            {group.summary ? <span>· {group.summary}</span> : null}
          </div>
          <div className="flex flex-wrap gap-1 px-1">
            {group.files.map((file) => (
              <span key={file} className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] text-[#555]">
                <Film className="h-3 w-3" /> {file}
              </span>
            ))}
          </div>
          {group.jobId ? <JobCard entry={{ jobId: group.jobId, name: group.name }} job={jobs[group.jobId]} /> : null}
        </div>
      ))}
    </section>
  );
}

/** 여러 가게 영상을 섞어 넣으면 AI가 가게별로 나눠 가게마다 릴스 하나씩 만든다. */
export default function BatchUploadPage() {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [publishMode, setPublishMode] = useState("manual");
  const [accounts, setAccounts] = useState<Array<{ id: string; label: string }>>([]);
  const [accountId, setAccountId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [error, setError] = useState("");
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    setBatchIds(readSaved());
    fetch("/api/admin/instagram", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        setPublishMode(data.defaultPublishMode ?? "manual");
        setAccountId(data.defaultAccountId ?? "");
        setAccounts(
          (data.accounts ?? []).map((account: { id: string; name: string; username?: string }) => ({
            id: account.id,
            label: account.username ? `${account.name} (@${account.username})` : account.name,
          })),
        );
      })
      .catch(() => {});
  }, []);

  const addFiles = (list: FileList | File[]) => {
    const incoming = Array.from(list).filter(
      (file) => file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(file.name),
    );
    setFiles((prev) => [...prev, ...incoming]);
    setError("");
  };

  const submit = async () => {
    if (!files.length) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publishMode, instagramAccountId: accountId || undefined }),
      });
      if (!res.ok) throw new Error(res.status === 401 ? "로그인이 풀렸어요." : "시작하지 못했어요.");
      const { id } = (await res.json()) as { id: string };

      const total = files.reduce((sum, file) => sum + file.size, 0) || 1;
      let done = 0;
      for (const [index, file] of files.entries()) {
        await uploadToBatch(id, file, (ratio) =>
          setProgressText(`영상 ${index + 1}/${files.length} 올리는 중 ${Math.round(((done + ratio * file.size) / total) * 100)}%`),
        );
        done += file.size;
      }

      setProgressText("가게별로 나누기 시작");
      const start = await fetch(`/api/batches/${id}/start`, { method: "POST" });
      if (!start.ok) throw new Error("분류를 시작하지 못했어요.");

      const next = [id, ...readSaved().filter((saved) => saved !== id)];
      save(next);
      setBatchIds(next);
      setFiles([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "업로드하지 못했어요.");
    } finally {
      setSubmitting(false);
      setProgressText("");
    }
  };

  const totalMb = files.reduce((sum, file) => sum + file.size, 0) / 1024 / 1024;
  const select =
    "h-10 w-full rounded-[12px] border border-[#ededed] bg-white px-3 text-[14px] text-[#111] outline-none focus:border-[#ffcfb0]";

  return (
    <main className="mx-auto grid w-full max-w-[860px] grid-cols-1 gap-4 px-4 py-5 text-[#111] md:px-7">
      <div>
        <h1 className="font-[var(--font-serif)] text-[24px] tracking-[-0.02em]">빠르게 만들기</h1>
        <p className="mt-1 text-[13px] text-[#777]">
          영상을 몇 개든 그냥 전부 넣으세요. 가게가 여러 곳 섞여 있어도 AI가 알아서 나눠서 가게마다 릴스를 하나씩 완성해요.
        </p>
        <p className="mt-1 text-[12px] text-[#999]">
          자막·썸네일·소리 같은 걸 처음부터 직접 정하고 싶으면{" "}
          <Link href="/admin/shortform-studio" className="text-[#ff7a2f] underline underline-offset-2">
            세세하게 만들기
          </Link>
          로 가세요.
        </p>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="video/*"
        multiple
        className="hidden"
        onChange={(event) => {
          if (event.target.files) addFiles(event.target.files);
          event.target.value = "";
        }}
      />

      <button
        type="button"
        disabled={submitting}
        onClick={() => fileRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          addFiles(event.dataTransfer.files);
        }}
        className={[
          "flex min-h-[150px] w-full flex-col items-center justify-center gap-2 rounded-[18px] border-2 border-dashed text-[#ff7a2f] transition",
          dragOver ? "border-[#ff7a2f] bg-[#fff0e6]" : "border-[#ffcfb0] bg-[#fffaf6]",
        ].join(" ")}
      >
        <Upload className="h-6 w-6" />
        <span className="text-[15px] font-medium">영상 전부 넣기</span>
        <span className="text-[12px] text-[#c27a4a]">끌어다 놓거나 눌러서 고르기 · 가게 여러 곳 섞여도 돼요</span>
      </button>

      {files.length ? (
        <div className="grid gap-1.5">
          <p className="px-1 text-[12px] text-[#777]">
            영상 {files.length}개 · {totalMb.toFixed(0)}MB
          </p>
          <div className="flex flex-wrap gap-1.5">
            {files.map((file, index) => (
              <span key={`${file.name}-${index}`} className="inline-flex items-center gap-1 rounded-full bg-[#f5f5f5] py-1 pl-2.5 pr-1 text-[12px]">
                <Film className="h-3.5 w-3.5 text-[#ff7a2f]" /> {file.name}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setFiles((prev) => prev.filter((_, i) => i !== index))}
                  className="rounded-full p-0.5 text-[#aaa] hover:bg-white"
                  aria-label="빼기"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>

          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <label>
              <span className="mb-1 block text-[11px] font-medium text-[#777]">완성되면 인스타</span>
              <select value={publishMode} onChange={(e) => setPublishMode(e.target.value)} className={select}>
                {PUBLISH_MODE_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {accounts.length > 1 ? (
              <label>
                <span className="mb-1 block text-[11px] font-medium text-[#777]">인스타 계정</span>
                <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={select}>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={submit}
            className="mt-2 inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#ff7a2f] text-[15px] font-medium text-white shadow-[0_10px_24px_rgba(255,122,47,0.3)] disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> {progressText || "올리는 중"}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" /> 알아서 나눠서 만들기
              </>
            )}
          </button>
        </div>
      ) : null}

      {error ? <p className="text-[13px] text-red-500">{error}</p> : null}

      {batchIds.map((id) => (
        <BatchView
          key={id}
          batchId={id}
          onRemove={() => {
            const next = batchIds.filter((saved) => saved !== id);
            save(next);
            setBatchIds(next);
          }}
        />
      ))}

      {batchIds.length ? (
        <p className="text-[11px] text-[#999]">
          가게마다 순서대로 하나씩 만들어요. 이 화면을 닫아도 계속 만들어지고, 다시 열면 이어서 보여드려요.
        </p>
      ) : null}
    </main>
  );
}
