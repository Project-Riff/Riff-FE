import fs from "fs";
import path from "path";
import { put } from "@vercel/blob";
import { getJob, listJobsFromDisk, patchJob, pushJobLog } from "./job-store";
import { generateInstagramCaption } from "./instagram-caption";
import { ensureJobDirs } from "./local-paths";
import { getContentAddress } from "@/lib/shortform-options";
import { getAccount, hasAnyAccount, type InstagramAccount } from "./instagram-accounts";
import { graphRequest } from "./instagram-graph";
import type { InstagramInsights, InstagramPublishInfo, Job, PublishMode } from "./types";
import { checkReels } from "./reels-check";
import { getLearnedSlots, type Slot } from "./best-time";
import { notifyAdmin } from "./admin-notify";
import { createReview, isBlockedByReview, reviewUrl } from "./review";

/**
 * 완성된 final.mp4를 인스타그램 릴스로 게시·예약한다.
 *
 * 게시 흐름: Vercel Blob에 영상·썸네일 업로드(인스타가 내려받을 공개 URL)
 *   → 릴스 컨테이너 생성 → 인스타 서버 처리 완료까지 대기 → 게시 → permalink 조회
 *
 * 환경변수
 * - INSTAGRAM_AUTO_PUBLISH: off(기본) | now | slot — 업로드 때 따로 고르지 않은 작업의 기본 처리
 * - INSTAGRAM_PUBLISH_SLOTS: 예약 게시 시간대, 기본 "12:00,18:30" (서버 시간 기준)
 * - BLOB_READ_WRITE_TOKEN: 영상 공개 URL용
 * 계정·토큰은 instagram-accounts 저장소에 있다.
 */

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 5 * 60 * 1000;

export function isInstagramConfigured() {
  return hasAnyAccount() && Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function defaultPublishMode(): PublishMode {
  const raw = process.env.INSTAGRAM_AUTO_PUBLISH?.trim().toLowerCase();
  if (raw === "true" || raw === "now") return "now";
  if (raw === "slot" || raw === "schedule") return "slot";
  if (raw === "review") return "review";
  return "manual";
}

function defaultSlots(): Slot[] {
  const raw = process.env.INSTAGRAM_PUBLISH_SLOTS?.trim() || "12:00,18:30";
  return raw
    .split(",")
    .map((slot) => slot.trim().match(/^(\d{1,2}):(\d{2})$/))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map((match) => ({ hour: Number(match[1]), minute: Number(match[2]) }))
    .sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
}

/**
 * 지금부터 최소 10분 뒤의 가장 가까운 게시 시간대.
 * 계정에 성과가 충분히 쌓였으면 그 계정에서 반응이 좋았던 시간대를 쓴다.
 */
export function nextPublishSlot(from = Date.now(), accountId?: string, slotsOverride?: Slot[]) {
  const earliest = from + 10 * 60 * 1000;
  const resolvedAccountId = accountId ?? (slotsOverride ? undefined : getAccount()?.id);
  const slots =
    slotsOverride ?? getLearnedSlots(resolvedAccountId)?.slots ?? defaultSlots();
  if (slots.length === 0) return earliest;

  for (let dayOffset = 0; dayOffset < 3; dayOffset += 1) {
    for (const slot of slots) {
      const candidate = new Date(from);
      candidate.setDate(candidate.getDate() + dayOffset);
      candidate.setHours(slot.hour, slot.minute, 0, 0);
      if (candidate.getTime() >= earliest) return candidate.getTime();
    }
  }
  return earliest;
}

/**
 * 본문의 자리표시자를 채운다. 주소 자리는 입력한 주소로, 영업시간 자리는 입력한 영업시간으로.
 * 채울 값이 없으면 그 줄을 지운다. (자리표시자가 그대로 게시되는 것을 막는다)
 */
export function finalizeCaption(caption: string, job: Job) {
  const address = getContentAddress(job.storeInfo);
  const hours = job.storeInfo?.businessHours?.trim() || "";
  const fills: Array<[string, string]> = [
    ["(상세 장소 입력)", address],
    ["(상세 주소 입력)", address],
    ["(영업 시간 및 휴무일)", hours],
  ];

  const lines = caption.split("\n").flatMap((line) => {
    let next = line;
    for (const [placeholder, value] of fills) {
      if (!next.includes(placeholder)) continue;
      if (!value) return [];
      next = next.split(placeholder).join(value);
    }
    return [next];
  });
  const result = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return result.length > 2200 ? result.slice(0, 2200) : result;
}

function resolveAccount(job: Job, accountId?: string): InstagramAccount {
  const account = getAccount(accountId || job.storeInfo?.instagramAccountId);
  if (!account) {
    throw new Error(
      "게시할 인스타 계정이 없습니다. 관리자 > 인스타 관리에서 계정을 추가하거나 .env.local에 INSTAGRAM_ACCESS_TOKEN·INSTAGRAM_USER_ID를 넣어주세요.",
    );
  }
  return account;
}

async function uploadPublicFile(localPath: string, blobPath: string, contentType: string) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    throw new Error("BLOB_READ_WRITE_TOKEN이 없어 영상 공개 URL을 만들 수 없습니다.");
  }
  const body = fs.readFileSync(localPath);
  const blob = await put(blobPath, body, {
    access: "public",
    contentType,
    addRandomSuffix: true,
    multipart: body.byteLength > 20 * 1024 * 1024,
  });
  return blob.url;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function savePublishInfo(jobId: string, info: InstagramPublishInfo, replace = false) {
  const job = await getJob(jobId);
  await patchJob(jobId, {
    artifacts: {
      instagramPublish: replace ? info : { ...(job?.artifacts?.instagramPublish ?? {}), ...info },
    },
  });
}

/** 진행 중인 게시를 같은 프로세스 안에서 두 번 돌리지 않게 막는다. */
const g = globalThis as typeof globalThis & { __ryffPublishing?: Set<string> };
const publishing = (g.__ryffPublishing ??= new Set<string>());

export async function publishJobToInstagram(
  jobId: string,
  options: { force?: boolean; accountId?: string } = {},
): Promise<InstagramPublishInfo> {
  const job = await getJob(jobId);
  if (!job) throw new Error("작업을 찾을 수 없습니다.");

  const existing = job.artifacts?.instagramPublish;
  if (existing?.status === "published" && !options.force) {
    throw new Error(`이미 인스타에 올라간 영상입니다. ${existing.permalink ?? ""}`.trim());
  }
  if (publishing.has(jobId)) {
    throw new Error("이미 인스타 업로드가 진행 중입니다.");
  }

  // 자동 자막 경로는 done 직전까지 finalPath를 저장하지 않으므로 기본 경로로 대체한다.
  const finalPath = job.artifacts?.finalPath || ensureJobDirs(jobId).finalPath;
  if (!fs.existsSync(finalPath)) {
    throw new Error("완성된 영상(final.mp4)이 없습니다. 영상 생성이 끝난 뒤에 올려주세요.");
  }

  publishing.add(jobId);
  const logStage = job.stage;
  const logProgress = job.progress;

  try {
    const account = resolveAccount(job, options.accountId ?? existing?.accountId);

    const check = await checkReels(finalPath);
    await patchJob(jobId, { artifacts: { reelsCheck: check } });
    if (!check.ok) {
      throw new Error(`인스타 릴스 규격에 맞지 않아 게시하지 않았어요: ${check.errors.join(", ")}`);
    }

    let caption = job.artifacts?.instagramCaption;
    if (!caption) {
      caption = await generateInstagramCaption(jobId).catch(() => "");
      // 캡션 생성이 stage를 rendering으로 바꿔두므로 원래 상태로 되돌린다.
      await patchJob(jobId, { stage: logStage, progress: logProgress });
    }
    caption = finalizeCaption(caption ?? "", (await getJob(jobId)) ?? job);

    await savePublishInfo(jobId, {
      status: "uploading",
      accountId: account.id,
      error: undefined,
      updatedAt: Date.now(),
    });
    await pushJobLog(jobId, logStage, logProgress, `인스타그램(${account.name}): 영상 업로드 중`);

    const videoUrl = await uploadPublicFile(finalPath, `ryff-reels/${jobId}/final.mp4`, "video/mp4");

    let coverUrl: string | undefined;
    const thumbnailPath = job.artifacts?.thumbnailPath;
    if (thumbnailPath && fs.existsSync(thumbnailPath)) {
      coverUrl = await uploadPublicFile(
        thumbnailPath,
        `ryff-reels/${jobId}/${path.basename(thumbnailPath)}`,
        "image/jpeg",
      ).catch((error) => {
        console.error("[InstagramPublish] cover upload failed:", error);
        return undefined;
      });
    }

    const container = await graphRequest<{ id: string }>(account, `${account.igUserId}/media`, {
      method: "POST",
      params: {
        media_type: "REELS",
        video_url: videoUrl,
        caption,
        share_to_feed: "true",
        ...(coverUrl ? { cover_url: coverUrl } : {}),
      },
    });

    await savePublishInfo(jobId, {
      status: "processing",
      containerId: container.id,
      videoUrl,
      coverUrl,
      updatedAt: Date.now(),
    });
    await pushJobLog(jobId, logStage, logProgress, "인스타그램: 릴스 처리 대기 중");

    const startedAt = Date.now();
    for (;;) {
      const status = await graphRequest<{ status_code?: string; status?: string }>(
        account,
        container.id,
        { method: "GET", params: { fields: "status_code,status" } },
      );

      if (status.status_code === "FINISHED") break;
      if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
        throw new Error(`인스타가 영상을 처리하지 못했습니다. (${status.status || status.status_code})`);
      }
      if (Date.now() - startedAt > POLL_TIMEOUT_MS) {
        throw new Error("인스타 영상 처리가 5분 넘게 끝나지 않았습니다.");
      }
      await sleep(POLL_INTERVAL_MS);
    }

    const published = await graphRequest<{ id: string }>(account, `${account.igUserId}/media_publish`, {
      method: "POST",
      params: { creation_id: container.id },
    });

    const media = await graphRequest<{ permalink?: string }>(account, published.id, {
      method: "GET",
      params: { fields: "permalink" },
    }).catch(() => ({ permalink: undefined }));

    await savePublishInfo(jobId, {
      status: "published",
      accountId: account.id,
      mediaId: published.id,
      permalink: media.permalink,
      caption,
      publishedAt: Date.now(),
      updatedAt: Date.now(),
      scheduledAt: undefined,
      error: undefined,
    });
    await pushJobLog(
      jobId,
      logStage,
      logProgress,
      `인스타그램 게시 완료${media.permalink ? `: ${media.permalink}` : ""}`,
    );

    return (await getJob(jobId))?.artifacts?.instagramPublish ?? { status: "published" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await savePublishInfo(jobId, { status: "error", error: message, updatedAt: Date.now() });
    await pushJobLog(jobId, logStage, logProgress, `인스타그램 게시 실패: ${message}`);
    throw error;
  } finally {
    publishing.delete(jobId);
  }
}

export async function scheduleJobPublish(jobId: string, scheduledAt: number, accountId?: string) {
  const job = await getJob(jobId);
  if (!job) throw new Error("작업을 찾을 수 없습니다.");
  if (job.artifacts?.instagramPublish?.status === "published") {
    throw new Error("이미 인스타에 올라간 영상입니다.");
  }
  if (!Number.isFinite(scheduledAt) || scheduledAt < Date.now() - 60_000) {
    throw new Error("예약 시간이 지났습니다. 미래 시간을 골라주세요.");
  }
  const account = resolveAccount(job, accountId);

  await savePublishInfo(jobId, {
    status: "scheduled",
    accountId: account.id,
    scheduledAt,
    error: undefined,
    updatedAt: Date.now(),
  });
  await pushJobLog(
    jobId,
    job.stage,
    job.progress,
    `인스타그램 예약: ${new Date(scheduledAt).toLocaleString("ko-KR")} (${account.name})`,
  );
  return (await getJob(jobId))?.artifacts?.instagramPublish;
}

export async function cancelScheduledPublish(jobId: string) {
  const job = await getJob(jobId);
  if (job?.artifacts?.instagramPublish?.status !== "scheduled") return;
  await savePublishInfo(jobId, { updatedAt: Date.now() }, true);
  await pushJobLog(jobId, job.stage, job.progress, "인스타그램 예약 취소");
}

/** 영상 완성 직후 파이프라인이 호출한다. 업로드 때 고른 처리 방식(없으면 env 기본값)을 따른다. */
export async function handleAutoPublish(jobId: string) {
  const job = await getJob(jobId);
  if (!job) return;
  const requested = job.storeInfo?.publishMode;
  const mode: PublishMode =
    requested === "manual" || requested === "now" || requested === "slot" || requested === "review"
      ? requested
      : defaultPublishMode();

  // 수동 게시여도 규격 검사 결과는 화면에 보여주기 위해 미리 검사한다.
  const finalPath = job.artifacts?.finalPath || ensureJobDirs(jobId).finalPath;
  const check = fs.existsSync(finalPath) ? await checkReels(finalPath) : undefined;
  if (check) await patchJob(jobId, { artifacts: { reelsCheck: check } });

  if (mode === "manual") return;

  const title = job.analysis?.title || job.sourceName || job.id;

  if (!isInstagramConfigured()) {
    await pushJobLog(jobId, job.stage, job.progress, "인스타 계정 설정이 없어 자동 게시를 건너뜁니다.");
    await notifyAdmin(`자동 게시 건너뜀 (인스타 계정/Blob 설정 없음): ${title}`, { key: "no-config", dedupeMs: 60 * 60 * 1000 });
    return;
  }

  if (check && !check.ok) {
    await pushJobLog(jobId, job.stage, job.progress, `릴스 규격 불일치로 자동 게시 중단: ${check.errors.join(", ")}`);
    await notifyAdmin(`자동 게시 중단 — 릴스 규격 불일치: ${title}\n${check.errors.join("\n")}`);
    return;
  }

  try {
    if (mode === "now") {
      await patchJob(jobId, { stage: "rendering", progress: 99, message: "인스타그램 릴스 게시 중" });
      await publishJobToInstagram(jobId);
    } else if (mode === "slot") {
      await scheduleJobPublish(jobId, nextPublishSlot(Date.now(), job.storeInfo?.instagramAccountId));
    } else if (mode === "review") {
      const review = await createReview(jobId);
      const url = reviewUrl(review.token);
      await notifyAdmin(
        `고객 확인 링크가 만들어졌어요: ${title}\n${url.startsWith("http") ? url : `${url} (PUBLIC_BASE_URL을 설정하면 전체 주소로 나와요)`}\n고객이 승인하면 다음 게시 시간대에 올라가요.`,
      );
    }
  } catch (error) {
    console.error("[InstagramPublish] auto publish failed:", error);
    await notifyAdmin(`자동 게시 실패: ${title}\n${error instanceof Error ? error.message : error}`);
  }
}

/** 예약 시간이 된 게시물을 올린다. 스케줄러가 1분마다 호출한다. */
export async function publishDueScheduled() {
  const due = listJobsFromDisk().filter((job) => {
    const info = job.artifacts?.instagramPublish;
    return job.stage === "done" && info?.status === "scheduled" && (info.scheduledAt ?? 0) <= Date.now();
  });

  let published = 0;
  for (const job of due) {
    const title = job.analysis?.title || job.sourceName || job.id;

    if (isBlockedByReview(job)) {
      // 고객 승인 전이면 보류. 알림은 작업당 하루 한 번.
      await notifyAdmin(
        `예약 시간이 됐지만 고객 ${job.artifacts?.review?.status === "changes_requested" ? "수정 요청" : "승인 대기"} 중이라 게시를 보류했어요: ${title}`,
        { key: `review-hold:${job.id}`, dedupeMs: 24 * 60 * 60 * 1000 },
      );
      continue;
    }

    try {
      await publishJobToInstagram(job.id);
      published += 1;
    } catch (error) {
      console.error(`[InstagramPublish] scheduled publish failed job=${job.id}:`, error);
      await notifyAdmin(`예약 게시 실패: ${title}\n${error instanceof Error ? error.message : error}`);
    }
  }
  return published;
}

// ---------------------------------------------------------------------------
// 성과(인사이트) 수집

const METRIC_SETS = [
  ["views", "reach", "likes", "comments", "saved", "shares", "total_interactions"],
  ["reach", "likes", "comments", "saved", "shares"],
];

export async function fetchInsights(job: Job): Promise<InstagramInsights | undefined> {
  const info = job.artifacts?.instagramPublish;
  if (info?.status !== "published" || !info.mediaId) return undefined;
  const account = getAccount(info.accountId);
  if (!account) return undefined;

  let lastError: unknown;
  for (const metrics of METRIC_SETS) {
    try {
      const res = await graphRequest<{
        data?: Array<{ name: string; values?: Array<{ value?: number }>; total_value?: { value?: number } }>;
      }>(account, `${info.mediaId}/insights`, { method: "GET", params: { metric: metrics.join(",") } });

      const value = (name: string) => {
        const item = res.data?.find((entry) => entry.name === name);
        return item?.values?.[0]?.value ?? item?.total_value?.value;
      };

      const insights: InstagramInsights = {
        views: value("views"),
        reach: value("reach"),
        likes: value("likes"),
        comments: value("comments"),
        saved: value("saved"),
        shares: value("shares"),
        totalInteractions: value("total_interactions"),
        fetchedAt: Date.now(),
      };
      await savePublishInfo(job.id, { insights });
      return insights;
    } catch (error) {
      lastError = error;
    }
  }
  console.error(`[InstagramInsights] job=${job.id} 실패:`, lastError);
  return undefined;
}

/** 최근 60일 안에 게시된 릴스의 성과를 갱신한다. */
export async function refreshAllInsights() {
  const since = Date.now() - 60 * 24 * 60 * 60 * 1000;
  const targets = listJobsFromDisk().filter((job) => {
    const info = job.artifacts?.instagramPublish;
    return info?.status === "published" && (info.publishedAt ?? 0) >= since;
  });
  for (const job of targets) {
    await fetchInsights(job);
  }
  return targets.length;
}
