"use client";

import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Star,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { InstagramPublishResponse } from "./useShortformPipeline";

type Account = {
  id: string;
  name: string;
  igUserId: string;
  host: string;
  username?: string;
  tokenExpiresAt?: number;
  tokenRefreshedAt?: number;
  tokenError?: string;
  tokenPreview: string;
  bestTime?: {
    slots: Array<{ hour: number; minute: number }> | null;
    sampleSize: number;
    needed?: number;
  };
};

type ReviewRow = {
  jobId: string;
  title: string;
  thumbnailUrl?: string;
  path: string;
  status: "pending" | "approved" | "changes_requested";
  comment?: string;
  createdAt: number;
  decidedAt?: number;
};

type Cleanup = {
  usage: { storageBytes: number; publicBytes: number };
  preview?: { freedBytes: number; files: number; jobs: number; blobs: number };
  report?: { freedBytes: number; files: number; jobs: number; blobs: number };
};

type Post = {
  jobId: string;
  createdAt: number;
  title: string;
  thumbnailUrl?: string;
  origin?: string;
  publish: InstagramPublishResponse;
};

type Overview = {
  configured: boolean;
  blobConfigured: boolean;
  telegramConfigured: boolean;
  defaultPublishMode: string;
  nextSlot: number;
  defaultAccountId?: string;
  accounts: Account[];
  posts: Post[];
  reviews: ReviewRow[];
  publicBaseUrl: string;
  queue: { runningAll: string[]; pending: string[]; concurrency: number };
};

function mb(bytes?: number) {
  if (!bytes) return "0MB";
  return bytes > 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)}GB` : `${Math.round(bytes / 1024 ** 2)}MB`;
}

const MODE_LABEL: Record<string, string> = {
  manual: "확인 후 직접 게시",
  now: "완성되면 바로 게시",
  slot: "다음 시간대에 예약",
};

function fmt(ms?: number) {
  if (!ms) return "-";
  return new Date(ms).toLocaleString("ko-KR", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function num(value?: number) {
  return value === undefined ? "-" : value.toLocaleString("ko-KR");
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[16px] border border-[#f0f0f0] bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-[var(--font-serif)] text-[18px] tracking-[-0.02em]">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export default function InstagramAdminPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [cleanup, setCleanup] = useState<Cleanup | null>(null);
  const [draft, setDraft] = useState({ name: "", igUserId: "", accessToken: "", host: "graph.facebook.com" });

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/instagram", { cache: "no-store" });
    if (res.ok) setData(await res.json());
  }, []);

  const loadCleanup = useCallback(async () => {
    const res = await fetch("/api/admin/cleanup", { cache: "no-store" });
    if (res.ok) setCleanup(await res.json());
  }, []);

  useEffect(() => {
    void loadCleanup();
  }, [loadCleanup]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (key: string, fn: () => Promise<Response>) => {
    setBusy(key);
    setError("");
    try {
      const res = await fn();
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "실패했어요.");
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "실패했어요.");
      return false;
    } finally {
      setBusy("");
    }
  };

  const patchAccount = (id: string, body: Record<string, unknown>) =>
    run(`${body.action}:${id}`, () =>
      fetch("/api/admin/instagram/accounts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...body }),
      }),
    );

  const scheduled = (data?.posts ?? [])
    .filter((post) => post.publish.status === "scheduled")
    .sort((a, b) => (a.publish.scheduledAt ?? 0) - (b.publish.scheduledAt ?? 0));
  const published = (data?.posts ?? [])
    .filter((post) => post.publish.status === "published")
    .sort((a, b) => (b.publish.publishedAt ?? 0) - (a.publish.publishedAt ?? 0));
  const failed = (data?.posts ?? []).filter((post) => post.publish.status === "error");

  const totals = published.reduce(
    (acc, post) => ({
      views: acc.views + (post.publish.insights?.views ?? 0),
      likes: acc.likes + (post.publish.insights?.likes ?? 0),
      saved: acc.saved + (post.publish.insights?.saved ?? 0),
    }),
    { views: 0, likes: 0, saved: 0 },
  );

  const input = "h-10 w-full rounded-[12px] border border-[#ededed] bg-white px-3 text-[13px] outline-none focus:border-[#ffcfb0]";
  const smallBtn = "inline-flex h-8 items-center gap-1 rounded-full border border-[#ededed] px-2.5 text-[12px] disabled:opacity-40";

  if (!data) {
    return (
      <main className="flex min-h-[40vh] items-center justify-center text-[#999]">
        <Loader2 className="h-5 w-5 animate-spin" />
      </main>
    );
  }

  return (
    <main className="mx-auto grid max-w-[1100px] gap-4 px-5 py-5 text-[#111] md:px-7">
      <div>
        <h1 className="font-[var(--font-serif)] text-[24px] tracking-[-0.02em]">인스타 관리</h1>
        <p className="mt-1 text-[12px] text-[#777]">
          기본 게시 방식: {MODE_LABEL[data.defaultPublishMode] ?? data.defaultPublishMode} · 다음 게시 시간대 {fmt(data.nextSlot)} ·
          대기열{" "}
          {data.queue.runningAll.length
            ? `만드는 중 ${data.queue.runningAll.length} + 대기 ${data.queue.pending.length} (동시 ${data.queue.concurrency}개)`
            : "비어 있음"}
        </p>
      </div>

      {!data.blobConfigured ? (
        <p className="flex items-center gap-2 rounded-[12px] bg-[#fff4f4] px-3 py-2 text-[12px] text-red-600">
          <AlertTriangle className="h-4 w-4" /> BLOB_READ_WRITE_TOKEN이 없어 게시할 수 없어요. (영상 공개 URL용)
        </p>
      ) : null}
      {error ? <p className="rounded-[12px] bg-[#fff4f4] px-3 py-2 text-[12px] text-red-600">{error}</p> : null}

      <Section title="계정">
        <div className="grid gap-2">
          {data.accounts.length === 0 ? (
            <p className="text-[13px] text-[#999]">연결된 계정이 없어요. 아래에서 추가해주세요.</p>
          ) : null}
          {data.accounts.map((account) => {
            const expiresInDays = account.tokenExpiresAt
              ? Math.floor((account.tokenExpiresAt - Date.now()) / 86400000)
              : undefined;
            return (
              <div key={account.id} className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[#f3f3f3] px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">
                    {account.name}
                    {account.username ? <span className="ml-1 text-[#999]">@{account.username}</span> : null}
                    {account.id === data.defaultAccountId ? (
                      <span className="ml-2 rounded-full bg-[#fff0e6] px-2 py-0.5 text-[11px] text-[#ff7a2f]">기본</span>
                    ) : null}
                  </p>
                  <p className="text-[11px] text-[#999]">
                    ID {account.igUserId} · {account.host === "graph.instagram.com" ? "Instagram 로그인" : "Facebook 로그인"} · 토큰 {account.tokenPreview} ·{" "}
                    {expiresInDays === undefined ? "만료일 모름" : expiresInDays < 0 ? "만료됨" : `${expiresInDays}일 남음`}
                    {account.tokenRefreshedAt ? ` · ${fmt(account.tokenRefreshedAt)} 갱신` : ""}
                  </p>
                  {account.tokenError ? <p className="text-[11px] text-red-500">{account.tokenError}</p> : null}
                  {account.bestTime ? (
                    <p className="text-[11px] text-[#a24a12]">
                      {account.bestTime.slots
                        ? `반응 좋은 시간대 ${account.bestTime.slots.map((slot) => `${slot.hour}시`).join(", ")} (게시물 ${account.bestTime.sampleSize}개 기준) — 예약은 이 시간대로 잡혀요`
                        : `추천 시간대 학습 중 (${account.bestTime.sampleSize}/${account.bestTime.needed ?? 8}개) — 그전까지는 기본 시간대로 예약`}
                    </p>
                  ) : null}
                </div>
                {account.id !== data.defaultAccountId ? (
                  <button type="button" className={smallBtn} disabled={!!busy} onClick={() => patchAccount(account.id, { action: "default" })}>
                    <Star className="h-3.5 w-3.5" /> 기본으로
                  </button>
                ) : null}
                <button type="button" className={smallBtn} disabled={!!busy} onClick={() => patchAccount(account.id, { action: "refresh" })}>
                  {busy === `refresh:${account.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  토큰 갱신
                </button>
                <button
                  type="button"
                  className={smallBtn}
                  disabled={!!busy}
                  onClick={() => {
                    const token = window.prompt("새 액세스 토큰을 붙여넣어 주세요.");
                    if (token) void patchAccount(account.id, { action: "token", accessToken: token });
                  }}
                >
                  토큰 교체
                </button>
                <button
                  type="button"
                  className={`${smallBtn} text-red-500`}
                  disabled={!!busy}
                  onClick={() => {
                    if (window.confirm(`${account.name} 계정을 지울까요?`)) {
                      void run(`delete:${account.id}`, () =>
                        fetch(`/api/admin/instagram/accounts?id=${account.id}`, { method: "DELETE" }),
                      );
                    }
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}

          <details className="mt-1 rounded-[12px] border border-dashed border-[#ededed] p-3">
            <summary className="cursor-pointer text-[13px] font-medium">계정 추가</summary>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <input className={input} placeholder="이름 (예: 상계동 OO식당)" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              <input className={input} placeholder="인스타 계정 ID (숫자)" value={draft.igUserId} onChange={(e) => setDraft({ ...draft, igUserId: e.target.value })} />
              <input className={`${input} md:col-span-2`} placeholder="액세스 토큰" value={draft.accessToken} onChange={(e) => setDraft({ ...draft, accessToken: e.target.value })} />
              <select className={input} value={draft.host} onChange={(e) => setDraft({ ...draft, host: e.target.value })}>
                <option value="graph.facebook.com">Facebook 로그인 토큰 (페이지 연결)</option>
                <option value="graph.instagram.com">Instagram 로그인 토큰</option>
              </select>
              <button
                type="button"
                disabled={!!busy || !draft.igUserId || !draft.accessToken}
                onClick={async () => {
                  const ok = await run("add", () =>
                    fetch("/api/admin/instagram/accounts", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(draft),
                    }),
                  );
                  if (ok) setDraft({ name: "", igUserId: "", accessToken: "", host: draft.host });
                }}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-[#111] text-[13px] text-white disabled:opacity-40"
              >
                {busy === "add" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} 확인 후 추가
              </button>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-[#999]">
              추가할 때 토큰으로 계정을 실제로 조회해서 맞는지 확인해요. 토큰은 이 맥의 storage/instagram/accounts.json에만 저장돼요.
            </p>
          </details>
        </div>
      </Section>

      <Section title={`고객 확인 (${data.reviews.filter((review) => review.status !== "approved").length} 대기·수정)`}>
        {data.reviews.length === 0 ? (
          <p className="text-[13px] text-[#999]">고객 확인 링크가 없어요. 결과 화면의 &quot;고객 확인 링크 만들기&quot;로 만들 수 있어요.</p>
        ) : (
          <div className="grid gap-2">
            {data.reviews.map((review) => {
              const link = `${data.publicBaseUrl || window.location.origin}${review.path}`;
              return (
                <div key={review.jobId} className="flex items-center gap-3 rounded-[12px] border border-[#f3f3f3] p-2">
                  {review.thumbnailUrl ? <img src={review.thumbnailUrl} alt="" className="h-14 w-10 rounded-[8px] object-cover" /> : null}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px]">{review.title}</p>
                    <p
                      className={[
                        "text-[12px]",
                        review.status === "approved" ? "text-emerald-600" : review.status === "pending" ? "text-[#a24a12]" : "text-red-500",
                      ].join(" ")}
                    >
                      {review.status === "approved" ? `승인 ${fmt(review.decidedAt)}` : review.status === "pending" ? `승인 대기 (${fmt(review.createdAt)} 보냄)` : `수정 요청: ${review.comment ?? ""}`}
                    </p>
                  </div>
                  <button type="button" className={smallBtn} onClick={() => navigator.clipboard.writeText(link).catch(() => {})}>
                    링크 복사
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section title={`예약 (${scheduled.length})`}>
        {scheduled.length === 0 ? (
          <p className="text-[13px] text-[#999]">예약된 게시물이 없어요.</p>
        ) : (
          <div className="grid gap-2">
            {scheduled.map((post) => (
              <div key={post.jobId} className="flex items-center gap-3 rounded-[12px] border border-[#f3f3f3] p-2">
                {post.thumbnailUrl ? <img src={post.thumbnailUrl} alt="" className="h-14 w-10 rounded-[8px] object-cover" /> : null}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px]">{post.title}</p>
                  <p className="inline-flex items-center gap-1 text-[12px] text-[#a24a12]">
                    <CalendarClock className="h-3.5 w-3.5" /> {fmt(post.publish.scheduledAt)}
                  </p>
                </div>
                <button
                  type="button"
                  className={smallBtn}
                  disabled={!!busy}
                  onClick={() =>
                    run(`cancel:${post.jobId}`, () =>
                      fetch(`/api/jobs/${post.jobId}/instagram`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "cancel" }),
                      }),
                    )
                  }
                >
                  예약 취소
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title={`게시됨 (${published.length})`}
        action={
          <button
            type="button"
            className={smallBtn}
            disabled={!!busy}
            onClick={() => run("insights", () => fetch("/api/admin/instagram/insights", { method: "POST" }))}
          >
            {busy === "insights" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            성과 새로고침
          </button>
        }
      >
        {published.length === 0 ? (
          <p className="text-[13px] text-[#999]">아직 게시한 릴스가 없어요.</p>
        ) : (
          <>
            <div className="mb-3 grid grid-cols-3 gap-2">
              {[
                ["총 조회", totals.views],
                ["총 좋아요", totals.likes],
                ["총 저장", totals.saved],
              ].map(([label, value]) => (
                <div key={label} className="rounded-[12px] bg-[#fafafa] px-3 py-2">
                  <p className="text-[11px] text-[#999]">{label}</p>
                  <p className="text-[18px] font-medium tabular-nums">{num(value as number)}</p>
                </div>
              ))}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-[12px]">
                <thead>
                  <tr className="text-left text-[#999]">
                    <th className="py-1.5 font-normal">릴스</th>
                    <th className="py-1.5 text-right font-normal">조회</th>
                    <th className="py-1.5 text-right font-normal">도달</th>
                    <th className="py-1.5 text-right font-normal">좋아요</th>
                    <th className="py-1.5 text-right font-normal">댓글</th>
                    <th className="py-1.5 text-right font-normal">저장</th>
                    <th className="py-1.5 text-right font-normal">공유</th>
                    <th className="py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {published.map((post) => {
                    const ins = post.publish.insights;
                    const account = data.accounts.find((item) => item.id === post.publish.accountId);
                    return (
                      <tr key={post.jobId} className="border-t border-[#f5f5f5]">
                        <td className="py-2">
                          <div className="flex items-center gap-2">
                            {post.thumbnailUrl ? <img src={post.thumbnailUrl} alt="" className="h-12 w-9 rounded-[6px] object-cover" /> : null}
                            <div className="min-w-0">
                              <p className="max-w-[260px] truncate">{post.title}</p>
                              <p className="text-[11px] text-[#999]">
                                {fmt(post.publish.publishedAt)}
                                {account ? ` · ${account.name}` : ""}
                                {ins?.fetchedAt ? ` · ${fmt(ins.fetchedAt)} 집계` : " · 집계 전"}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="text-right tabular-nums">{num(ins?.views)}</td>
                        <td className="text-right tabular-nums">{num(ins?.reach)}</td>
                        <td className="text-right tabular-nums">{num(ins?.likes)}</td>
                        <td className="text-right tabular-nums">{num(ins?.comments)}</td>
                        <td className="text-right tabular-nums">{num(ins?.saved)}</td>
                        <td className="text-right tabular-nums">{num(ins?.shares)}</td>
                        <td className="text-right">
                          {post.publish.permalink ? (
                            <a href={post.publish.permalink} target="_blank" rel="noreferrer" className="inline-flex p-1 text-[#999] hover:text-[#111]">
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-[#999]">
              성과는 6시간마다 자동으로 모아요. 게시물이 3개 이상 쌓이면 반응이 좋았던 본문을 다음 본문을 쓸 때 참고 예시로 넣어요.
            </p>
          </>
        )}
      </Section>

      {failed.length ? (
        <Section title={`게시 실패 (${failed.length})`}>
          <div className="grid gap-2">
            {failed.map((post) => (
              <div key={post.jobId} className="rounded-[12px] border border-[#fde2e2] px-3 py-2 text-[12px]">
                <p className="font-medium">{post.title}</p>
                <p className="text-red-500">{post.publish.error}</p>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section
        title="저장 공간"
        action={
          <button
            type="button"
            className={smallBtn}
            disabled={!!busy || !cleanup?.preview || (cleanup.preview.files === 0 && cleanup.preview.blobs === 0)}
            onClick={async () => {
              if (!window.confirm("보관 기간이 지난 원본·중간 파일과 게시 끝난 Blob 사본을 지울까요?")) return;
              setBusy("cleanup");
              try {
                const res = await fetch("/api/admin/cleanup", { method: "POST" });
                if (res.ok) {
                  const body = await res.json();
                  setCleanup({ usage: body.usage, preview: { freedBytes: 0, files: 0, jobs: 0, blobs: 0 }, report: body.report });
                }
              } finally {
                setBusy("");
              }
            }}
          >
            {busy === "cleanup" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} 지금 정리
          </button>
        }
      >
        {cleanup ? (
          <div className="grid gap-1 text-[12px] text-[#555]">
            <p>
              작업 파일 {mb(cleanup.usage.storageBytes)} · 결과물 {mb(cleanup.usage.publicBytes)}
            </p>
            {cleanup.report ? (
              <p className="text-emerald-600">
                방금 {mb(cleanup.report.freedBytes)} 비웠어요 (작업 {cleanup.report.jobs}개, Blob {cleanup.report.blobs}개)
              </p>
            ) : cleanup.preview ? (
              <p>
                지금 정리하면 {mb(cleanup.preview.freedBytes)} 비울 수 있어요 (작업 {cleanup.preview.jobs}개, Blob {cleanup.preview.blobs}개)
              </p>
            ) : null}
            <p className="text-[11px] text-[#999]">
              매일 자동 정리: 원본·중간 파일은 7일, 완성본·컷편집본은 게시 후 30일(미게시 90일) 보관. 예약·고객 확인 중인 작업은 건드리지 않아요.
            </p>
          </div>
        ) : (
          <Loader2 className="h-4 w-4 animate-spin text-[#999]" />
        )}
      </Section>

      <p className="flex items-center gap-1.5 text-[11px] text-[#999]">
        <CheckCircle2 className="h-3.5 w-3.5" />
        텔레그램 봇 {data.telegramConfigured ? "켜짐" : "꺼짐 (TELEGRAM_BOT_TOKEN 없음)"} · 폰 업로드 화면: /admin/m
      </p>
    </main>
  );
}
