"use client";

import { CheckCircle2, Film, Loader2, Plus, RotateCcw, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ADDRESS_DISPLAY_OPTIONS,
  CONTENT_TYPES,
  DEFAULT_ADDRESS_DISPLAY_ID,
  DEFAULT_CONTENT_TYPE_ID,
  PUBLISH_MODE_OPTIONS,
  getContentType,
} from "@/lib/shortform-options";
import { DEFAULT_THUMBNAIL_FONT_ID } from "@/lib/thumbnail-fonts";
import InstagramPublishPanel from "./InstagramPublishPanel";
import { STAGE_LABELS, type JobResponse } from "./useShortformPipeline";

const LAST_JOB_KEY = "ryff-mobile-last-job";

type Form = {
  contentType: string;
  address: string;
  addressDisplay: string;
  businessHours: string;
  subtitle: string;
  strengths: string;
  publishMode: string;
  instagramAccountId: string;
};

function readLastJob() {
  try {
    return localStorage.getItem(LAST_JOB_KEY) || "";
  } catch {
    return "";
  }
}
function writeLastJob(id: string) {
  try {
    if (id) localStorage.setItem(LAST_JOB_KEY, id);
    else localStorage.removeItem(LAST_JOB_KEY);
  } catch {}
}

/** XHR로 올려야 업로드 진행률을 볼 수 있다. (fetch는 업로드 진행률을 안 준다) */
function uploadWithProgress(file: File, headers: Record<string, string>, onProgress: (ratio: number) => void) {
  return new Promise<{ jobId: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/local-upload");
    Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let data: { jobId?: string; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data.jobId) resolve({ jobId: data.jobId });
      else if (xhr.status === 401) reject(new Error("로그인이 풀렸어요. 다시 로그인해주세요."));
      else reject(new Error(data.error || `업로드 실패 (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("네트워크 오류로 업로드하지 못했어요."));
    xhr.send(file);
  });
}

export default function MobileUploadPage() {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [form, setForm] = useState<Form>({
    contentType: DEFAULT_CONTENT_TYPE_ID,
    address: "",
    addressDisplay: DEFAULT_ADDRESS_DISPLAY_ID,
    businessHours: "",
    subtitle: "",
    strengths: "",
    publishMode: "manual",
    instagramAccountId: "",
  });
  const [accounts, setAccounts] = useState<Array<{ id: string; label: string }>>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadText, setUploadText] = useState("");
  const [uploadRatio, setUploadRatio] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [jobId, setJobId] = useState("");
  const [job, setJob] = useState<JobResponse | null>(null);

  const set = (key: keyof Form, value: string) => setForm((prev) => ({ ...prev, [key]: value }));

  // 서비스워커 등록 (홈 화면 추가 + 공유 대상)
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/admin-sw.js", { scope: "/admin/" }).catch(() => {});
    }
  }, []);

  // 계정·기본 게시 방식
  useEffect(() => {
    fetch("/api/admin/instagram", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        setAccounts(
          (data.accounts ?? []).map((account: { id: string; name: string; username?: string }) => ({
            id: account.id,
            label: account.username ? `${account.name} (@${account.username})` : account.name,
          })),
        );
        setForm((prev) => ({
          ...prev,
          publishMode: data.defaultPublishMode ?? prev.publishMode,
          instagramAccountId: prev.instagramAccountId || data.defaultAccountId || "",
        }));
      })
      .catch(() => {});
  }, []);

  // 다른 앱에서 공유로 들어온 영상 꺼내기
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("share_failed")) {
      setNotice("공유를 받지 못했어요. 이 화면을 한 번 연 뒤 다시 공유해주세요.");
    }
    if (!params.get("shared") || !("caches" in window)) return;

    (async () => {
      const cache = await caches.open("ryff-share");
      const shared: File[] = [];
      for (const request of await cache.keys()) {
        const res = await cache.match(request);
        if (!res) continue;
        if (request.url.endsWith("/__shared/text")) {
          const text = await res.text();
          if (text) setForm((prev) => ({ ...prev, strengths: prev.strengths || text }));
        } else {
          const blob = await res.blob();
          const name = decodeURIComponent(res.headers.get("X-File-Name") || "shared.mp4");
          shared.push(new File([blob], name, { type: blob.type || "video/mp4" }));
        }
        await cache.delete(request);
      }
      if (shared.length) {
        setFiles(shared);
        setNotice(`공유한 영상 ${shared.length}개를 가져왔어요.`);
      }
      window.history.replaceState(null, "", "/admin/m");
    })().catch(() => {});
  }, []);

  // 마지막 작업 이어 보기
  useEffect(() => {
    const last = readLastJob();
    if (last && !new URLSearchParams(window.location.search).get("shared")) setJobId(last);
  }, []);

  const loadJob = useCallback(async (id: string) => {
    const res = await fetch(`/api/jobs/${id}?ts=${Date.now()}`, { cache: "no-store" });
    if (res.status === 404) {
      writeLastJob("");
      setJobId("");
      return null;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as JobResponse;
    setJob(data);
    return data;
  }, []);

  // 진행 상황 폴링
  useEffect(() => {
    if (!jobId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;

    const tick = async () => {
      const data = await loadJob(jobId).catch(() => null);
      if (stopped) return;
      if (data && (data.stage === "done" || data.stage === "error")) return;
      timer = setTimeout(tick, 2500);
    };
    void tick();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobId, loadJob]);

  const submit = async () => {
    if (!files.length) return setError("영상을 골라주세요.");
    setError("");
    setUploading(true);

    const storeInfo = {
      address: form.address,
      addressDisplay: form.addressDisplay,
      businessHours: form.businessHours,
      subtitle: form.subtitle,
      strengths: form.strengths,
      thumbnailTitle: "",
      thumbnailFont: DEFAULT_THUMBNAIL_FONT_ID,
      contentType: form.contentType,
      sourceAudio: "on",
      sfx: "on",
      subtitleCorrections: "",
      publishMode: form.publishMode,
      instagramAccountId: form.instagramAccountId || undefined,
    };

    try {
      let createdJobId = "";
      const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
      let doneBytes = 0;

      for (const [index, file] of files.entries()) {
        setUploadText(files.length > 1 ? `영상 ${index + 1}/${files.length} 올리는 중` : "영상 올리는 중");
        const result = await uploadWithProgress(
          file,
          {
            "Content-Type": file.type || "application/octet-stream",
            "x-raw-video-upload": "1",
            "x-source-name": encodeURIComponent(file.name),
            "x-resume-from": "full",
            "x-store-info": encodeURIComponent(JSON.stringify(storeInfo)),
            "x-file-size": String(file.size),
            "x-part-total": String(files.length),
            ...(createdJobId ? { "x-append-job-id": createdJobId } : {}),
          },
          (ratio) => setUploadRatio((doneBytes + ratio * file.size) / totalBytes),
        );
        doneBytes += file.size;
        createdJobId ||= result.jobId;
      }

      setUploadText("만들기 요청 중");
      const startRes = await fetch(`/api/jobs/${createdJobId}/start`, { method: "POST" });
      if (!startRes.ok) throw new Error("만들기를 시작하지 못했어요.");

      writeLastJob(createdJobId);
      setJob(null);
      setJobId(createdJobId);
      setFiles([]);
      setNotice("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "업로드하지 못했어요.");
    } finally {
      setUploading(false);
      setUploadRatio(0);
      setUploadText("");
    }
  };

  const reset = () => {
    writeLastJob("");
    setJobId("");
    setJob(null);
    setError("");
  };

  const input =
    "h-11 w-full rounded-[12px] border border-[#ededed] bg-white px-3 text-[15px] text-[#111] outline-none focus:border-[#ffcfb0]";
  const label = "mb-1 block text-[12px] font-medium text-[#777]";

  // ---- 진행/결과 화면 ----
  if (jobId) {
    const stage = job?.stage ?? "queued";
    const done = stage === "done";
    const failed = stage === "error";

    return (
      <main className="mx-auto flex w-full max-w-[480px] flex-col gap-4 px-4 py-5 text-[#111]">
        <div className="flex items-center justify-between">
          <h1 className="font-[var(--font-serif)] text-[20px]">
            {done ? "완성됐어요" : failed ? "만들지 못했어요" : "만드는 중"}
          </h1>
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#ededed] px-3 text-[13px]"
          >
            <Plus className="h-4 w-4" /> 새 영상
          </button>
        </div>

        {!done ? (
          <div className="rounded-[16px] border border-[#f0f0f0] p-4">
            <div className="mb-2 flex items-center justify-between text-[13px]">
              <span className="inline-flex items-center gap-2">
                {failed ? null : <Loader2 className="h-4 w-4 animate-spin text-[#ff7a2f]" />}
                {STAGE_LABELS[stage] ?? stage}
              </span>
              <span className="text-[#999]">{job?.progress ?? 0}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-[#f3f3f3]">
              <div
                className={failed ? "h-full bg-red-400" : "h-full bg-[#ff7a2f] transition-all"}
                style={{ width: `${job?.progress ?? 0}%` }}
              />
            </div>
            <p className="mt-2 text-[12px] leading-5 text-[#777]">
              {failed ? job?.error || job?.message : job?.message || "잠시만 기다려주세요."}
            </p>
            {!failed ? (
              <p className="mt-1 text-[11px] text-[#aaa]">이 화면을 닫아도 계속 만들어져요. 다시 열면 이어서 보여드려요.</p>
            ) : null}
          </div>
        ) : null}

        {done && job?.artifacts?.finalUrl ? (
          <video
            src={job.artifacts.finalUrl}
            controls
            playsInline
            poster={job.artifacts.thumbnailUrl}
            className="aspect-[9/16] w-full rounded-[16px] bg-black object-contain"
          />
        ) : null}

        {done && job?.artifacts?.finalUrl && !job.artifacts.cleanup?.finalDeletedAt ? (
          <div className="grid grid-cols-2 gap-2">
            <a
              href={job.artifacts.finalUrl}
              download="완성본.mp4"
              className="inline-flex h-10 items-center justify-center rounded-full bg-[#111] text-[13px] text-white"
            >
              완성본 받기
            </a>
            {job.artifacts.bodyUrl ? (
              <a
                href={job.artifacts.bodyUrl}
                download="컷편집본.mp4"
                className="inline-flex h-10 items-center justify-center rounded-full border border-[#ededed] text-[13px]"
              >
                컷편집본 (자막·음성 없음)
              </a>
            ) : null}
          </div>
        ) : null}

        {done && job ? (
          <section className="rounded-[16px] border border-[#f0f0f0] p-3">
            <h2 className="mb-2 text-[14px] font-medium">인스타 본문 · 게시</h2>
            <InstagramPublishPanel job={job} compact />
          </section>
        ) : null}

        {failed ? (
          <button
            type="button"
            onClick={async () => {
              await fetch(`/api/jobs/${jobId}/start`, { method: "POST" });
              setJob(null);
              const id = jobId;
              setJobId("");
              setTimeout(() => setJobId(id), 0);
            }}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111] text-[14px] text-white"
          >
            <RotateCcw className="h-4 w-4" /> 다시 만들기
          </button>
        ) : null}
      </main>
    );
  }

  // ---- 업로드 화면 ----
  return (
    <main className="mx-auto flex w-full max-w-[480px] flex-col gap-4 px-4 py-5 text-[#111]">
      <div>
        <h1 className="font-[var(--font-serif)] text-[22px]">영상 올리기</h1>
        <p className="mt-1 text-[13px] text-[#777]">찍은 영상을 고르면 릴스로 만들어 드려요.</p>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="video/*"
        multiple
        className="hidden"
        onChange={(event) => {
          setFiles((prev) => [...prev, ...Array.from(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />

      {files.length === 0 ? (
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-2 rounded-[18px] border-2 border-dashed border-[#ffcfb0] bg-[#fffaf6] text-[#ff7a2f]"
        >
          <Upload className="h-7 w-7" />
          <span className="text-[15px] font-medium">영상 고르기</span>
          <span className="text-[12px] text-[#c27a4a]">여러 개를 고르면 하나로 합쳐요</span>
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          {files.map((file, index) => (
            <div
              key={`${file.name}-${index}`}
              className="flex items-center gap-3 rounded-[14px] border border-[#f0f0f0] px-3 py-2.5"
            >
              <Film className="h-5 w-5 shrink-0 text-[#ff7a2f]" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px]">{file.name}</p>
                <p className="text-[11px] text-[#999]">{(file.size / 1024 / 1024).toFixed(1)}MB</p>
              </div>
              <button
                type="button"
                disabled={uploading}
                onClick={() => setFiles((prev) => prev.filter((_, i) => i !== index))}
                className="p-1 text-[#999]"
                aria-label="빼기"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-[#ededed] text-[13px]"
          >
            <Plus className="h-4 w-4" /> 영상 더 넣기
          </button>
        </div>
      )}

      {notice ? <p className="rounded-[12px] bg-[#f4fbf6] px-3 py-2 text-[12px] text-emerald-700">{notice}</p> : null}

      <div className="flex flex-col gap-3">
        <label>
          <span className={label}>영상 종류</span>
          <select value={form.contentType} onChange={(e) => set("contentType", e.target.value)} className={input}>
            {CONTENT_TYPES.map((type) => (
              <option key={type.id} value={type.id}>
                {type.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className={label}>주소</span>
          <input value={form.address} onChange={(e) => set("address", e.target.value)} placeholder="예: 서울 노원구 상계동" className={input} />
        </label>
        {form.address ? (
          <label>
            <span className={label}>주소 표시</span>
            <select value={form.addressDisplay} onChange={(e) => set("addressDisplay", e.target.value)} className={input}>
              {ADDRESS_DISPLAY_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          <span className={label}>영업시간 (선택)</span>
          <input value={form.businessHours} onChange={(e) => set("businessHours", e.target.value)} placeholder="매일 11:00-21:00, 월 휴무" className={input} />
        </label>
        <label>
          <span className={label}>부제 (선택)</span>
          <input value={form.subtitle} onChange={(e) => set("subtitle", e.target.value)} placeholder="짧은 소개" className={input} />
        </label>
        <label>
          <span className={label}>강조할 점 (선택)</span>
          <input
            value={form.strengths}
            onChange={(e) => set("strengths", e.target.value)}
            placeholder={getContentType(form.contentType).placeholder}
            className={input}
          />
        </label>
        <label>
          <span className={label}>인스타 게시</span>
          <select value={form.publishMode} onChange={(e) => set("publishMode", e.target.value)} className={input}>
            {PUBLISH_MODE_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {accounts.length > 1 ? (
          <label>
            <span className={label}>인스타 계정</span>
            <select value={form.instagramAccountId} onChange={(e) => set("instagramAccountId", e.target.value)} className={input}>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {error ? <p className="text-[13px] text-red-500">{error}</p> : null}

      <button
        type="button"
        disabled={uploading || files.length === 0}
        onClick={submit}
        className="sticky bottom-4 inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#ff7a2f] text-[15px] font-medium text-white shadow-[0_10px_24px_rgba(255,122,47,0.3)] disabled:opacity-50"
      >
        {uploading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            {uploadText} {Math.round(uploadRatio * 100)}%
          </>
        ) : (
          <>
            <CheckCircle2 className="h-4 w-4" /> 릴스 만들기
          </>
        )}
      </button>
    </main>
  );
}
