"use client";

import {
  AlertTriangle,
  CalendarClock,
  Link2,
  CheckCircle2,
  Clipboard,
  Instagram,
  Loader2,
  Pencil,
  Save,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { InstagramPublishResponse, JobResponse } from "./useShortformPipeline";

type AccountOption = { id: string; name: string; username?: string };

type Overview = {
  configured: boolean;
  defaultAccountId?: string;
  accounts: AccountOption[];
  nextSlot: number;
};

function fmt(ms?: number) {
  if (!ms) return "-";
  return new Date(ms).toLocaleString("ko-KR", {
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toLocalInputValue(ms: number) {
  const d = new Date(ms - new Date().getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}

/**
 * 인스타 본문 확인·수정 + 게시/예약.
 * 스튜디오 화면과 모바일 화면이 함께 쓴다.
 */
export default function InstagramPublishPanel({
  job,
  compact = false,
}: {
  job: JobResponse;
  compact?: boolean;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [info, setInfo] = useState<InstagramPublishResponse | undefined>(
    job.artifacts?.instagramPublish,
  );
  const [caption, setCaption] = useState(job.artifacts?.instagramCaption ?? "");
  const [draft, setDraft] = useState(caption);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const [pickedTime, setPickedTime] = useState("");
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [review, setReview] = useState(job.artifacts?.review);
  const [reviewCopied, setReviewCopied] = useState(false);

  // 다른 작업으로 바뀌면 상태를 새로 잡는다.
  useEffect(() => {
    setInfo(job.artifacts?.instagramPublish);
    setReview(job.artifacts?.review);
    setCaption(job.artifacts?.instagramCaption ?? "");
    setDraft(job.artifacts?.instagramCaption ?? "");
    setEditing(false);
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id]);

  // 파이프라인이 끝나며 새로 생긴 본문·게시 상태 반영 (편집 중이 아닐 때만)
  useEffect(() => {
    if (!editing && job.artifacts?.instagramCaption !== undefined) {
      setCaption(job.artifacts.instagramCaption);
      setDraft(job.artifacts.instagramCaption);
    }
    if (job.artifacts?.instagramPublish) setInfo(job.artifacts.instagramPublish);
    if (job.artifacts?.review) setReview(job.artifacts.review);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.artifacts?.instagramCaption, job.artifacts?.instagramPublish?.status, job.artifacts?.review?.status]);

  useEffect(() => {
    fetch("/api/admin/instagram", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Overview | null) => {
        if (!data) return;
        setOverview(data);
        setAccountId((current) => current || data.defaultAccountId || data.accounts[0]?.id || "");
      })
      .catch(() => {});
  }, []);

  const refreshJob = useCallback(async () => {
    const res = await fetch(`/api/jobs/${job.id}?ts=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return undefined;
    const data = (await res.json()) as JobResponse;
    setInfo(data.artifacts?.instagramPublish);
    setReview(data.artifacts?.review);
    return data.artifacts?.instagramPublish;
  }, [job.id]);

  // 게시 진행 중이면 3초마다 상태 확인
  useEffect(() => {
    const active = info?.status === "uploading" || info?.status === "processing";
    if (!active) return;
    pollRef.current = setTimeout(() => void refreshJob(), 3000);
    return () => {
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, [info, refreshJob]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/jobs/${job.id}/instagram`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: accountId || undefined, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.instagramPublish !== undefined) setInfo(data.instagramPublish ?? undefined);
      if (!res.ok) setError(data.error || "처리하지 못했어요.");
      setShowPicker(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const reviewAction = async (method: "POST" | "DELETE") => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/jobs/${job.id}/review`, { method });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "처리하지 못했어요.");
      setReview(method === "POST" ? data.review : undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const reviewLink = review ? `${window.location.origin}/review/${review.token}` : "";

  const saveCaption = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/jobs/${job.id}/caption`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caption: draft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "저장하지 못했어요.");
      setCaption(data.instagramCaption ?? draft);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했어요.");
    } finally {
      setSaving(false);
    }
  };

  const status = info?.status;
  const reelsCheck = job.artifacts?.reelsCheck;
  const published = status === "published";
  const inFlight = status === "uploading" || status === "processing";
  const jobDone = job.stage === "done";
  const canPublish =
    jobDone && !published && !inFlight && !busy && !editing && reelsCheck?.ok !== false;
  const noAccount = overview !== null && overview.accounts.length === 0;

  const button =
    "inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-3 text-[12px] font-medium disabled:opacity-40";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      {editing ? (
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={2200}
          className={[
            "studio-scroll w-full flex-1 resize-none rounded-[14px] border border-[#ffcfb0] bg-white p-3 text-[12px] leading-5 text-[#333] outline-none",
            compact ? "min-h-[220px]" : "min-h-[160px]",
          ].join(" ")}
        />
      ) : (
        <pre
          className={[
            "studio-scroll min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words rounded-[14px] border border-[#f0f0f0] bg-[#fafafa] p-3 font-[inherit] text-[12px] leading-5 text-[#555]",
            compact ? "max-h-[260px]" : "",
          ].join(" ")}
        >
          {caption || (jobDone ? "본문이 없어요. 게시할 때 자동으로 만들어요." : "영상이 완성되면 본문이 여기에 나와요.")}
        </pre>
      )}

      <div className="grid grid-cols-2 gap-2">
        {editing ? (
          <>
            <button
              type="button"
              onClick={() => {
                setDraft(caption);
                setEditing(false);
              }}
              className={`${button} border border-[#ededed] text-[#111]`}
            >
              <X className="h-3.5 w-3.5" /> 취소
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={saveCaption}
              className={`${button} bg-[#ff7a2f] text-white`}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              저장 ({draft.length}/2200)
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={!caption}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(caption);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1600);
                } catch {}
              }}
              className={`${button} border border-[#ededed] text-[#111]`}
            >
              {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <Clipboard className="h-3.5 w-3.5" />}
              {copied ? "복사됨" : "복사"}
            </button>
            <button
              type="button"
              disabled={published || inFlight || !jobDone}
              onClick={() => {
                setDraft(caption);
                setEditing(true);
              }}
              className={`${button} border border-[#ededed] text-[#111]`}
            >
              <Pencil className="h-3.5 w-3.5" /> 본문 수정
            </button>
          </>
        )}
      </div>

      {reelsCheck && (!reelsCheck.ok || reelsCheck.warnings.length > 0) && !published ? (
        <div
          className={[
            "rounded-[12px] px-3 py-2 text-[11px] leading-4",
            reelsCheck.ok ? "bg-[#fffaf0] text-[#8a6a1a]" : "bg-[#fff4f4] text-red-600",
          ].join(" ")}
        >
          <p className="mb-0.5 inline-flex items-center gap-1 font-medium">
            <AlertTriangle className="h-3.5 w-3.5" />
            {reelsCheck.ok ? "릴스 규격 참고" : "릴스 규격에 맞지 않아 게시할 수 없어요"}
          </p>
          {[...reelsCheck.errors, ...reelsCheck.warnings].map((line) => (
            <p key={line}>· {line}</p>
          ))}
        </div>
      ) : null}

      {jobDone && !published ? (
        review ? (
          <div className="rounded-[12px] border border-[#ededed] px-3 py-2 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                고객 확인 ·{" "}
                {review.status === "pending"
                  ? "승인 대기"
                  : review.status === "approved"
                    ? "승인됨"
                    : "수정 요청"}
              </span>
              <div className="flex gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(reviewLink);
                      setReviewCopied(true);
                      setTimeout(() => setReviewCopied(false), 1600);
                    } catch {}
                  }}
                  className="underline"
                >
                  {reviewCopied ? "복사됨" : "링크 복사"}
                </button>
                {review.status !== "approved" ? (
                  <button type="button" disabled={busy} onClick={() => reviewAction("DELETE")} className="text-[#999] underline">
                    취소
                  </button>
                ) : null}
              </div>
            </div>
            {review.status === "changes_requested" ? (
              <>
                <p className="mt-1 whitespace-pre-wrap text-[#a24a12]">“{review.comment}”</p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => reviewAction("POST")}
                  className="mt-1.5 text-[11px] underline"
                >
                  고친 뒤 다시 확인 요청
                </button>
              </>
            ) : review.status === "pending" ? (
              <p className="mt-0.5 text-[11px] text-[#999]">승인 전에는 예약 시간이 와도 올라가지 않아요.</p>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            disabled={busy || inFlight || editing}
            onClick={() => reviewAction("POST")}
            className={`${button} w-full border border-[#ededed] text-[#111]`}
          >
            <Link2 className="h-3.5 w-3.5" /> 고객 확인 링크 만들기
          </button>
        )
      ) : null}

      {overview && overview.accounts.length > 1 && !published ? (
        <select
          value={accountId}
          onChange={(event) => setAccountId(event.target.value)}
          className="h-9 w-full rounded-full border border-[#ededed] bg-white px-3 text-[12px] text-[#111]"
        >
          {overview.accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
              {account.username ? ` (@${account.username})` : ""}
            </option>
          ))}
        </select>
      ) : null}

      {published ? (
        <a
          href={info?.permalink || "https://www.instagram.com/"}
          target="_blank"
          rel="noreferrer"
          className={`${button} w-full bg-emerald-600 text-white`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" /> 인스타에 게시됨 · 보기
        </a>
      ) : inFlight ? (
        <div className={`${button} w-full bg-[#111] text-white`}>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {status === "uploading" ? "영상 올리는 중…" : "인스타가 처리하는 중… (1~3분)"}
        </div>
      ) : (
        <>
          {status === "scheduled" ? (
            <div className="flex items-center justify-between gap-2 rounded-[12px] bg-[#fff6ef] px-3 py-2 text-[12px] text-[#a24a12]">
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5" /> {fmt(info?.scheduledAt)} 게시 예약
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => act({ action: "cancel" })}
                className="text-[11px] underline"
              >
                예약 취소
              </button>
            </div>
          ) : null}

          <button
            type="button"
            disabled={!canPublish || noAccount}
            onClick={() => {
              if (window.confirm("이 영상과 본문을 지금 인스타 릴스로 게시할까요?")) {
                void act({ action: "publish" });
              }
            }}
            className={`${button} w-full bg-[#111] text-white`}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Instagram className="h-3.5 w-3.5" />}
            {status === "scheduled" ? "예약 말고 지금 게시" : "지금 인스타 릴스로 게시"}
          </button>

          {status !== "scheduled" ? (
            showPicker ? (
              <div className="flex flex-col gap-2 rounded-[12px] border border-[#ededed] p-2">
                <input
                  type="datetime-local"
                  value={pickedTime}
                  min={toLocalInputValue(Date.now() + 5 * 60000)}
                  onChange={(event) => setPickedTime(event.target.value)}
                  className="h-9 w-full rounded-full border border-[#ededed] px-3 text-[12px]"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPicker(false)}
                    className={`${button} border border-[#ededed] text-[#111]`}
                  >
                    닫기
                  </button>
                  <button
                    type="button"
                    disabled={!pickedTime || busy}
                    onClick={() => act({ action: "schedule", scheduledAt: new Date(pickedTime).getTime() })}
                    className={`${button} bg-[#ff7a2f] text-white`}
                  >
                    이 시간에 예약
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!canPublish || noAccount}
                  onClick={() => act({ action: "slot" })}
                  className={`${button} border border-[#ededed] text-[#111]`}
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  {overview ? `${fmt(overview.nextSlot)} 예약` : "다음 시간대 예약"}
                </button>
                <button
                  type="button"
                  disabled={!canPublish || noAccount}
                  onClick={() => {
                    setPickedTime(toLocalInputValue(overview?.nextSlot ?? Date.now() + 3600000));
                    setShowPicker(true);
                  }}
                  className={`${button} border border-[#ededed] text-[#111]`}
                >
                  시간 직접 고르기
                </button>
              </div>
            )
          ) : null}
        </>
      )}

      {noAccount ? (
        <p className="text-[11px] leading-4 text-[#999]">
          게시하려면 먼저{" "}
          <a href="/admin/instagram" className="underline">
            인스타 관리
          </a>
          에서 계정을 연결해주세요.
        </p>
      ) : null}
      {error || (status === "error" && info?.error) ? (
        <p className="text-[11px] leading-4 text-red-500">{error || info?.error}</p>
      ) : null}
    </div>
  );
}
