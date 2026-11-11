import fs from "fs";
import path from "path";
import { CONTENT_TYPES } from "@/lib/shortform-options";
import { getJob, patchJob } from "./job-store";
import { enqueueJob, getQueueSnapshot, onJobFinished } from "./job-queue";
import { createJobFromLocalFiles } from "./job-factory";
import { listAccounts } from "./instagram-accounts";
import type { Job, PublishMode, StoreInfo } from "./types";

/**
 * 텔레그램 봇: 폰에서 영상을 보내면 숏폼을 만들고, 결과를 돌려보내 게시까지 처리한다.
 *
 * - long polling(getUpdates)이라 외부에서 이 맥으로 들어오는 주소가 없어도 된다.
 * - TELEGRAM_ALLOWED_CHAT_IDS에 등록된 채팅만 쓸 수 있다. (봇 주소만 알면 누구나
 *   말을 걸 수 있으므로 반드시 필요)
 *
 * 환경변수: TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_CHAT_IDS("123,456"),
 *          TELEGRAM_API_BASE(선택, 로컬 Bot API 서버를 쓸 때 — 20MB 제한이 2GB로 늘어남)
 */

const CLOUD_API = "https://api.telegram.org";
const CLOUD_DOWNLOAD_LIMIT = 20 * 1024 * 1024;
const CLOUD_UPLOAD_LIMIT = 50 * 1024 * 1024;
const GROUP_DEBOUNCE_MS = 2500;
const STATE_DIR = path.join(process.cwd(), "storage", "telegram");
const STATE_PATH = path.join(STATE_DIR, "state.json");
const INBOX_DIR = path.join(STATE_DIR, "inbox");

type TgUser = { id: number };
type TgChat = { id: number };
type TgFileRef = { file_id: string; file_size?: number; file_name?: string; mime_type?: string };
type TgMessage = {
  message_id: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  caption?: string;
  media_group_id?: string;
  video?: TgFileRef;
  document?: TgFileRef;
};
type TgCallback = { id: string; from: TgUser; message?: TgMessage; data?: string };
type TgUpdate = { update_id: number; message?: TgMessage; callback_query?: TgCallback };

type PendingGroup = {
  chatId: number;
  files: TgFileRef[];
  caption?: string;
  timer?: ReturnType<typeof setTimeout>;
};

type BotState = {
  started?: boolean;
  groups: Map<string, PendingGroup>;
  /** 본문 수정 대기: chatId → jobId */
  awaitingCaption: Map<number, string>;
};

const g = globalThis as typeof globalThis & { __ryffTelegram?: BotState };
const bot: BotState = (g.__ryffTelegram ??= { groups: new Map(), awaitingCaption: new Map() });

function token() {
  return process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
}
function apiBase() {
  return process.env.TELEGRAM_API_BASE?.trim().replace(/\/$/, "") || CLOUD_API;
}
function usingCloudApi() {
  return apiBase() === CLOUD_API;
}
function allowedChats() {
  return new Set(
    (process.env.TELEGRAM_ALLOWED_CHAT_IDS || "")
      .split(",")
      .map((id) => Number(id.trim()))
      .filter((id) => Number.isFinite(id) && id !== 0),
  );
}

async function call<T = unknown>(method: string, body?: Record<string, unknown> | FormData): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`${apiBase()}/bot${token()}/${method}`, {
    method: "POST",
    headers: isForm ? undefined : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body ?? {}),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!data.ok) throw new Error(`telegram ${method}: ${data.description || res.status}`);
  return data.result as T;
}

type Button = { text: string; callback_data?: string; url?: string };

export async function sendText(chatId: number, text: string, buttons?: Button[][]) {
  return call("sendMessage", {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });
}

// ---------------------------------------------------------------------------
// 상태 저장 (getUpdates offset)

function readOffset() {
  try {
    return (JSON.parse(fs.readFileSync(STATE_PATH, "utf-8")) as { offset?: number }).offset ?? 0;
  } catch {
    return 0;
  }
}
function writeOffset(offset: number) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify({ offset }), "utf-8");
}

// ---------------------------------------------------------------------------
// 영상 메시지 → 작업

const HELP = `영상을 보내면 릴스로 만들어 드려요.

• 영상 여러 개를 한 번에(앨범으로) 보내면 하나로 합쳐요.
• 영상 설명(캡션)에 아래처럼 적으면 반영돼요. 전부 선택이에요.

종류: 음식점 / 매장 / 행사 / 제품 / 일상 / 기타
주소: 서울 마포구 ...
영업시간: 매일 11:00-21:00, 월 휴무
부제: 한 줄 컨셉
특징: 강조할 점
계정: 인스타 계정 이름
게시: 확인 / 바로 / 예약 / 고객

"게시"를 안 적으면 완성본을 먼저 보여드리고, 버튼으로 게시할지 고르실 수 있어요.
"게시: 고객"이면 사장님께 보낼 확인 링크를 만들어 드려요. 승인되면 다음 시간대에 올라가요.
명령어: /status 대기열, /accounts 인스타 계정 목록, /id 채팅 ID`;

const CONTENT_ALIASES: Record<string, string> = {
  음식점: "restaurant", 맛집: "restaurant", 카페: "restaurant", 식당: "restaurant",
  매장: "store", 서비스: "store",
  행사: "event", 스포츠: "event", 공연: "event",
  제품: "product", 상품: "product",
  일상: "vlog", 여행: "vlog", 브이로그: "vlog",
  기타: "general",
};

const PUBLISH_ALIASES: Record<string, PublishMode> = {
  확인: "manual", 수동: "manual", 나중: "manual",
  바로: "now", 즉시: "now", 지금: "now",
  예약: "slot", 시간대: "slot",
  고객: "review", 승인: "review", 사장님: "review",
};

export function parseCaption(caption = ""): StoreInfo {
  const info: StoreInfo = {};
  const leftovers: string[] = [];
  const { accounts } = listAccounts();

  for (const rawLine of caption.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([^:：]{1,8})\s*[:：]\s*(.+)$/);
    if (!match) {
      leftovers.push(line);
      continue;
    }
    const key = match[1].replace(/\s/g, "");
    const value = match[2].trim();

    if (["종류", "타입", "유형", "카테고리"].includes(key)) {
      const byAlias = Object.entries(CONTENT_ALIASES).find(([alias]) => value.includes(alias))?.[1];
      const byLabel = CONTENT_TYPES.find((type) => type.label.includes(value) || type.id === value)?.id;
      info.contentType = byAlias || byLabel || info.contentType;
    } else if (["주소", "위치", "장소"].includes(key)) {
      info.address = value;
    } else if (["영업시간", "시간", "휴무"].includes(key)) {
      info.businessHours = value;
    } else if (["부제", "컨셉", "콘셉트"].includes(key)) {
      info.subtitle = value;
    } else if (["특징", "강점", "강조", "메모"].includes(key)) {
      info.strengths = value;
    } else if (["제목", "썸네일"].includes(key)) {
      info.thumbnailTitle = value;
    } else if (key === "계정") {
      const account = accounts.find(
        (item) => item.id === value || item.name === value || item.username === value.replace(/^@/, ""),
      );
      if (account) info.instagramAccountId = account.id;
    } else if (key === "게시") {
      info.publishMode = Object.entries(PUBLISH_ALIASES).find(([alias]) => value.includes(alias))?.[1];
    } else {
      leftovers.push(line);
    }
  }

  if (leftovers.length) {
    info.strengths = [info.strengths, ...leftovers].filter(Boolean).join(" / ");
  }
  return info;
}

async function downloadFile(file: TgFileRef, index: number) {
  if (usingCloudApi() && (file.file_size ?? 0) > CLOUD_DOWNLOAD_LIMIT) {
    throw new Error(
      `영상이 ${((file.file_size ?? 0) / 1024 / 1024).toFixed(0)}MB라 텔레그램 봇으로 받을 수 없어요 (최대 20MB). ` +
        "'파일'이 아닌 일반 영상으로 보내 압축되게 하거나, 모바일 업로드 화면(/admin/m)을 써주세요.",
    );
  }

  const info = await call<{ file_path?: string }>("getFile", { file_id: file.file_id });
  if (!info.file_path) throw new Error("텔레그램에서 파일 경로를 받지 못했어요.");

  fs.mkdirSync(INBOX_DIR, { recursive: true });
  const ext = path.extname(file.file_name || info.file_path) || ".mp4";
  const target = path.join(INBOX_DIR, `${Date.now()}_${index}${ext}`);

  // 로컬 Bot API 서버(--local)는 파일을 디스크 절대경로로 돌려준다.
  if (path.isAbsolute(info.file_path) && fs.existsSync(info.file_path)) {
    fs.copyFileSync(info.file_path, target);
  } else {
    const res = await fetch(`${apiBase()}/file/bot${token()}/${info.file_path}`);
    if (!res.ok) throw new Error(`영상 내려받기 실패 (${res.status})`);
    fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
  }

  return { path: target, name: file.file_name || `telegram_${index + 1}${ext}` };
}

async function processGroup(key: string) {
  const group = bot.groups.get(key);
  bot.groups.delete(key);
  if (!group) return;

  try {
    await sendText(group.chatId, `영상 ${group.files.length}개 받는 중…`);
    const files = [];
    for (const [index, file] of group.files.entries()) {
      files.push(await downloadFile(file, index));
    }

    const storeInfo = parseCaption(group.caption);
    const job = await createJobFromLocalFiles(files, storeInfo, {
      origin: "telegram",
      telegramChatId: group.chatId,
    });
    await enqueueJob(job.id);

    const queue = getQueueSnapshot();
    const ahead = Math.max(0, queue.pending.indexOf(job.id));
    const typeLabel = CONTENT_TYPES.find((type) => type.id === job.storeInfo?.contentType)?.label;
    const mode = storeInfo.publishMode;
    await sendText(
      group.chatId,
      [
        `접수했어요 (작업 ${job.id.slice(0, 6)})`,
        `종류: ${typeLabel ?? "-"}${storeInfo.address ? `\n주소: ${storeInfo.address}` : ""}`,
        ahead > 0 ? `앞에 ${ahead}개가 있어서 순서대로 만들어요.` : "바로 만들기 시작해요.",
        mode === "now"
          ? "완성되면 바로 인스타에 올릴게요."
          : mode === "slot"
            ? "완성되면 다음 게시 시간대에 예약할게요."
            : mode === "review"
              ? "완성되면 고객 확인 링크를 만들어 드릴게요."
            : "완성되면 미리보기를 보내드릴게요.",
      ].join("\n"),
    );
  } catch (error) {
    await sendText(group.chatId, `처리하지 못했어요: ${error instanceof Error ? error.message : error}`);
  }
}

function queueVideo(message: TgMessage, file: TgFileRef) {
  const key = message.media_group_id ? `g:${message.media_group_id}` : `m:${message.message_id}`;
  const group = bot.groups.get(key) ?? { chatId: message.chat.id, files: [] };
  group.files.push(file);
  if (message.caption) group.caption = message.caption;
  if (group.timer) clearTimeout(group.timer);
  group.timer = setTimeout(() => void processGroup(key), GROUP_DEBOUNCE_MS);
  bot.groups.set(key, group);
}

// ---------------------------------------------------------------------------
// 결과 알림 + 버튼

function fmtTime(ms?: number) {
  return ms ? new Date(ms).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "-";
}

function publishButtons(job: Job): Button[][] {
  const info = job.artifacts?.instagramPublish;
  if (info?.status === "published") {
    return info.permalink ? [[{ text: "인스타에서 보기", url: info.permalink }]] : [];
  }
  if (info?.status === "uploading" || info?.status === "processing") return [];
  if (info?.status === "scheduled") {
    return [[
      { text: "지금 바로 게시", callback_data: `pub:${job.id}` },
      { text: "예약 취소", callback_data: `unsched:${job.id}` },
    ]];
  }
  return [
    [
      { text: "바로 게시", callback_data: `pub:${job.id}` },
      { text: "다음 시간대 예약", callback_data: `slot:${job.id}` },
    ],
    [
      { text: "본문 수정", callback_data: `edit:${job.id}` },
      { text: "고객 확인 링크", callback_data: `review:${job.id}` },
    ],
    [{ text: "컷편집본 받기 (자막·음성 없음)", callback_data: `clean:${job.id}` }],
  ];
}

function statusLine(job: Job) {
  const info = job.artifacts?.instagramPublish;
  switch (info?.status) {
    case "published":
      return `✅ 인스타에 게시됐어요${info.permalink ? `\n${info.permalink}` : ""}`;
    case "scheduled":
      return `🕒 ${fmtTime(info.scheduledAt)}에 게시 예약됐어요.`;
    case "uploading":
    case "processing":
      return "⏳ 인스타에 올리는 중이에요.";
    case "error":
      return `⚠️ 게시 실패: ${info.error}`;
    default:
      if (job.artifacts?.reelsCheck && !job.artifacts.reelsCheck.ok) {
        return `⚠️ 릴스 규격에 맞지 않아 게시할 수 없어요: ${job.artifacts.reelsCheck.errors.join(", ")}`;
      }
      if (job.artifacts?.review) {
        return `고객 확인 ${job.artifacts.review.status === "pending" ? "대기 중" : job.artifacts.review.status === "approved" ? "승인됨" : "수정 요청"}이에요.`;
      }
      return "아래 본문을 확인하고 게시 방법을 골라주세요.";
  }
}

async function sendResult(job: Job) {
  const chatId = job.telegramChatId!;
  const finalPath = job.artifacts?.finalPath;
  const thumbPath = job.artifacts?.thumbnailPath;

  try {
    if (finalPath && fs.existsSync(finalPath)) {
      const size = fs.statSync(finalPath).size;
      if (!usingCloudApi() || size <= CLOUD_UPLOAD_LIMIT) {
        const form = new FormData();
        form.set("chat_id", String(chatId));
        form.set("caption", `완성됐어요 (${job.message ?? ""})`);
        form.set("supports_streaming", "true");
        form.set("video", new Blob([fs.readFileSync(finalPath)], { type: "video/mp4" }), "final.mp4");
        await call("sendVideo", form);
      } else if (thumbPath && fs.existsSync(thumbPath)) {
        const form = new FormData();
        form.set("chat_id", String(chatId));
        form.set("caption", "완성됐어요. 영상이 50MB를 넘어 썸네일만 보내드려요.");
        form.set("photo", new Blob([fs.readFileSync(thumbPath)], { type: "image/jpeg" }), "thumbnail.jpg");
        await call("sendPhoto", form);
      }
    }
  } catch (error) {
    console.error("[telegram] 결과 영상 전송 실패:", error);
  }

  const { finalizeCaption } = await import("./instagram-publish");
  const caption = job.artifacts?.instagramCaption
    ? finalizeCaption(job.artifacts.instagramCaption, job)
    : "(본문 없음 — 게시할 때 자동으로 만들어요)";

  await sendText(chatId, `${statusLine(job)}\n\n${caption}`.slice(0, 4000), publishButtons(job));
}

async function notifyFinished(jobId: string, ok: boolean) {
  const job = await getJob(jobId);
  if (!job?.telegramChatId || !token()) return;

  if (!ok) {
    await sendText(job.telegramChatId, `영상 만들기 실패 😢\n${job.error || job.message || "알 수 없는 오류"}`);
    return;
  }
  await sendResult(job);
}

async function handleCallback(query: TgCallback) {
  const chatId = query.message?.chat.id;
  const [action, jobId] = (query.data || "").split(":");
  const answer = (text: string) => call("answerCallbackQuery", { callback_query_id: query.id, text }).catch(() => {});

  if (!chatId || !allowedChats().has(chatId)) return answer("권한이 없어요.");
  const job = jobId ? await getJob(jobId) : undefined;
  if (!job || job.telegramChatId !== chatId) return answer("작업을 찾을 수 없어요.");

  const publish = await import("./instagram-publish");

  try {
    if (action === "pub") {
      await answer("인스타에 올리는 중… 1~3분 걸려요");
      await sendText(chatId, "⏳ 인스타에 올리는 중이에요.");
      await publish.publishJobToInstagram(job.id);
      const updated = await getJob(job.id);
      if (updated) await sendText(chatId, statusLine(updated), publishButtons(updated));
    } else if (action === "slot") {
      const info = await publish.scheduleJobPublish(
        job.id,
        publish.nextPublishSlot(Date.now(), job.artifacts?.instagramPublish?.accountId || job.storeInfo?.instagramAccountId),
      );
      await answer("예약했어요");
      await sendText(chatId, `🕒 ${fmtTime(info?.scheduledAt)}에 게시 예약됐어요.`, publishButtons((await getJob(job.id))!));
    } else if (action === "unsched") {
      await publish.cancelScheduledPublish(job.id);
      await answer("예약을 취소했어요");
      await sendText(chatId, "예약을 취소했어요.", publishButtons((await getJob(job.id))!));
    } else if (action === "review") {
      const { createReview, reviewUrl } = await import("./review");
      const review = await createReview(job.id);
      const url = reviewUrl(review.token);
      await answer("링크를 만들었어요");
      await sendText(
        chatId,
        `사장님께 이 링크를 보내주세요. 승인하면 다음 시간대에 올라가요.\n${url}${url.startsWith("http") ? "" : "\n(.env.local에 PUBLIC_BASE_URL을 넣으면 전체 주소로 나와요)"}`,
      );
    } else if (action === "clean") {
      await answer("보내는 중…");
      const { ensureJobDirs } = await import("./local-paths");
      const cleanPath = ensureJobDirs(job.id).overlaySourcePath;
      if (!fs.existsSync(cleanPath)) {
        await sendText(chatId, "컷편집본이 없어요. (보관 기간이 지나 삭제됐거나 자동 자막 모드 작업이에요)");
      } else if (usingCloudApi() && fs.statSync(cleanPath).size > CLOUD_UPLOAD_LIMIT) {
        await sendText(chatId, "컷편집본이 50MB를 넘어 텔레그램으로 보낼 수 없어요. 관리자 화면에서 받아주세요.");
      } else {
        const form = new FormData();
        form.set("chat_id", String(chatId));
        form.set("caption", "컷편집본 (자막·나레이션·워터마크 없음)");
        form.set("document", new Blob([fs.readFileSync(cleanPath)], { type: "video/mp4" }), `${job.id}_컷편집본.mp4`);
        await call("sendDocument", form);
      }
    } else if (action === "edit") {
      bot.awaitingCaption.set(chatId, job.id);
      await answer("새 본문을 보내주세요");
      await sendText(chatId, "새 본문 전체를 메시지로 보내주세요. (취소하려면 /cancel)");
    } else {
      await answer("알 수 없는 버튼이에요.");
    }
  } catch (error) {
    await sendText(chatId, `⚠️ ${error instanceof Error ? error.message : error}`);
  }
}

async function handleMessage(message: TgMessage) {
  const chatId = message.chat.id;
  const text = message.text?.trim() ?? "";

  if (text === "/id" || text.startsWith("/start")) {
    const allowed = allowedChats().has(chatId);
    await sendText(
      chatId,
      allowed
        ? HELP
        : `이 채팅 ID는 ${chatId} 이에요.\n관리자가 .env.local의 TELEGRAM_ALLOWED_CHAT_IDS에 이 ID를 넣어야 쓸 수 있어요.`,
    );
    return;
  }

  if (!allowedChats().has(chatId)) {
    await sendText(chatId, `등록되지 않은 채팅이에요. (채팅 ID: ${chatId})`);
    return;
  }

  const file =
    message.video ??
    (message.document?.mime_type?.startsWith("video/") ? message.document : undefined);
  if (file) {
    bot.awaitingCaption.delete(chatId);
    queueVideo(message, file);
    return;
  }

  if (text === "/help") return void (await sendText(chatId, HELP));
  if (text === "/cancel") {
    bot.awaitingCaption.delete(chatId);
    return void (await sendText(chatId, "취소했어요."));
  }
  if (text === "/status") {
    const queue = getQueueSnapshot();
    return void (await sendText(
      chatId,
      queue.runningAll.length
        ? `만드는 중: ${queue.runningAll.map((id) => id.slice(0, 6)).join(", ")}\n대기: ${queue.pending.length}개`
        : "지금 만드는 영상이 없어요.",
    ));
  }
  if (text === "/accounts") {
    const { accounts, defaultAccountId } = listAccounts();
    return void (await sendText(
      chatId,
      accounts.length
        ? accounts
            .map((account) => `• ${account.name}${account.username ? ` (@${account.username})` : ""}${account.id === defaultAccountId ? " — 기본" : ""}`)
            .join("\n")
        : "등록된 인스타 계정이 없어요.",
    ));
  }

  const editingJobId = bot.awaitingCaption.get(chatId);
  if (editingJobId && text && !text.startsWith("/")) {
    bot.awaitingCaption.delete(chatId);
    await patchJob(editingJobId, { artifacts: { instagramCaption: text } });
    const job = await getJob(editingJobId);
    if (job) await sendText(chatId, "본문을 바꿨어요.", publishButtons(job));
    return;
  }

  if (message.document) {
    await sendText(chatId, "영상 파일만 받을 수 있어요.");
    return;
  }
  await sendText(chatId, "영상을 보내주세요. 사용법은 /help");
}

// ---------------------------------------------------------------------------
// 폴링 루프

async function pollLoop() {
  let offset = readOffset();
  let backoff = 1000;

  for (;;) {
    try {
      const updates = await call<TgUpdate[]>("getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message", "callback_query"],
      });
      backoff = 1000;

      for (const update of updates) {
        offset = update.update_id + 1;
        writeOffset(offset);
        try {
          if (update.message) await handleMessage(update.message);
          if (update.callback_query) void handleCallback(update.callback_query);
        } catch (error) {
          console.error("[telegram] update 처리 실패:", error);
        }
      }
    } catch (error) {
      // 409: 같은 토큰으로 다른 서버(예: dev와 start 동시 실행)가 이미 폴링 중
      console.error("[telegram] getUpdates 실패:", error instanceof Error ? error.message : error);
      await new Promise((resolve) => setTimeout(resolve, backoff));
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
}

export function startTelegramBot() {
  if (bot.started || !token()) return false;
  bot.started = true;

  onJobFinished(notifyFinished);
  void pollLoop();

  if (allowedChats().size === 0) {
    console.warn("[telegram] TELEGRAM_ALLOWED_CHAT_IDS가 비어 있어 아무도 봇을 쓸 수 없습니다. 봇에 /id를 보내 ID를 확인하세요.");
  }
  console.log("[telegram] 봇 폴링 시작");
  return true;
}
