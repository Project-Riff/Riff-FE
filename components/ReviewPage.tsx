"use client";

import { CalendarClock, CheckCircle2, ExternalLink, Loader2, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type ReviewData = {
  title: string;
  videoUrl?: string;
  thumbnailUrl?: string;
  caption: string;
  review: { status: "pending" | "approved" | "changes_requested"; decidedAt?: number; comment?: string };
  published: boolean;
  permalink?: string;
  scheduledAt?: number;
};

function fmt(ms?: number) {
  if (!ms) return "";
  return new Date(ms).toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 고객(매장 사장님)이 로그인 없이 릴스를 보고 승인/수정 요청하는 화면 */
export default function ReviewPage({ token }: { token: string }) {
  const [data, setData] = useState<ReviewData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<"view" | "changes">("view");
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const res = await fetch(`/api/review/${token}`, { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) setLoadError(body.error || "링크를 열 수 없어요.");
    else setData(body);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (decision: "approve" | "changes") => {
    setSending(true);
    setError("");
    try {
      const res = await fetch(`/api/review/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, comment }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "보내지 못했어요.");
      setMode("view");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "보내지 못했어요.");
    } finally {
      setSending(false);
    }
  };

  if (loadError) {
    return (
      <main className="mx-auto flex min-h-[60vh] max-w-[480px] items-center justify-center px-4 pt-24 text-center text-[15px] text-[#777]">
        {loadError}
      </main>
    );
  }
  if (!data) {
    return (
      <main className="flex min-h-[60vh] items-center justify-center pt-24 text-[#999]">
        <Loader2 className="h-5 w-5 animate-spin" />
      </main>
    );
  }

  const status = data.review.status;

  return (
    <main className="mx-auto flex w-full max-w-[480px] flex-col gap-4 px-4 pb-10 pt-24 text-[#111]">
      <div>
        <p className="text-[12px] font-medium text-[#ff7a2f]">릴스 게시 전 확인</p>
        <h1 className="mt-1 font-[var(--font-serif)] text-[22px] leading-snug">{data.title}</h1>
      </div>

      {data.published ? (
        <div className="flex items-center justify-between gap-2 rounded-[14px] bg-[#f4fbf6] px-4 py-3 text-[14px] text-emerald-700">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" /> 인스타에 게시됐어요
          </span>
          {data.permalink ? (
            <a href={data.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
              보기 <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : null}
        </div>
      ) : status === "approved" ? (
        <div className="rounded-[14px] bg-[#f4fbf6] px-4 py-3 text-[14px] text-emerald-700">
          <p className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-4 w-4" /> 승인해 주셨어요. 감사합니다!
          </p>
          {data.scheduledAt ? (
            <p className="mt-1 inline-flex items-center gap-1.5 text-[13px]">
              <CalendarClock className="h-3.5 w-3.5" /> {fmt(data.scheduledAt)}에 올라가요.
            </p>
          ) : null}
        </div>
      ) : status === "changes_requested" ? (
        <div className="rounded-[14px] bg-[#fff6ef] px-4 py-3 text-[14px] text-[#a24a12]">
          <p className="font-medium">수정 요청을 받았어요. 고쳐서 다시 보내드릴게요.</p>
          {data.review.comment ? <p className="mt-1 whitespace-pre-wrap text-[13px]">“{data.review.comment}”</p> : null}
        </div>
      ) : null}

      {data.videoUrl ? (
        <video
          src={data.videoUrl}
          poster={data.thumbnailUrl}
          controls
          playsInline
          className="aspect-[9/16] w-full rounded-[18px] bg-black object-contain"
        />
      ) : (
        <p className="rounded-[14px] bg-[#fafafa] px-4 py-6 text-center text-[13px] text-[#999]">영상이 보관 기간이 지나 삭제됐어요.</p>
      )}

      <section className="rounded-[16px] border border-[#f0f0f0] p-4">
        <h2 className="mb-2 text-[13px] font-medium text-[#777]">인스타 본문</h2>
        <p className="whitespace-pre-wrap break-words text-[14px] leading-6 text-[#333]">{data.caption || "(본문 없음)"}</p>
      </section>

      {!data.published && status === "pending" ? (
        mode === "changes" ? (
          <div className="flex flex-col gap-2">
            <textarea
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              placeholder="어떤 부분을 바꾸면 좋을지 적어주세요. (예: 첫 장면을 다른 메뉴로, 가격 문구 빼주세요)"
              maxLength={1000}
              className="min-h-[120px] w-full resize-none rounded-[14px] border border-[#ededed] p-3 text-[15px] outline-none focus:border-[#ffcfb0]"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode("view")}
                className="h-12 rounded-full border border-[#ededed] text-[15px]"
              >
                돌아가기
              </button>
              <button
                type="button"
                disabled={sending || !comment.trim()}
                onClick={() => decide("changes")}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#111] text-[15px] text-white disabled:opacity-40"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : null} 수정 요청 보내기
              </button>
            </div>
          </div>
        ) : (
          <div className="sticky bottom-4 grid grid-cols-[1fr_1.4fr] gap-2">
            <button
              type="button"
              onClick={() => setMode("changes")}
              className="inline-flex h-12 items-center justify-center gap-1.5 rounded-full border border-[#ededed] bg-white text-[15px]"
            >
              <MessageSquare className="h-4 w-4" /> 수정 요청
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => {
                if (window.confirm("이 영상과 본문으로 인스타에 올려도 될까요?")) void decide("approve");
              }}
              className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#ff7a2f] text-[15px] font-medium text-white shadow-[0_10px_24px_rgba(255,122,47,0.3)] disabled:opacity-50"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} 좋아요, 올려주세요
            </button>
          </div>
        )
      ) : null}

      {error ? <p className="text-center text-[13px] text-red-500">{error}</p> : null}
    </main>
  );
}
