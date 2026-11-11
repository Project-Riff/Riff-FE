/**
 * 관리자 알림 (텔레그램).
 *
 * 예약 게시 실패, 토큰 문제처럼 사람이 화면을 안 보고 있을 때 생기는 문제를 알린다.
 * 받는 곳: TELEGRAM_ADMIN_CHAT_IDS (없으면 TELEGRAM_ALLOWED_CHAT_IDS 전체)
 * 같은 key의 알림은 dedupeMs 동안 한 번만 보낸다. (1분마다 도는 작업이 같은 알림을 쏟아내지 않게)
 */

const g = globalThis as typeof globalThis & { __ryffNotifySent?: Map<string, number> };
const sent = (g.__ryffNotifySent ??= new Map<string, number>());

export function adminChatIds() {
  const raw = process.env.TELEGRAM_ADMIN_CHAT_IDS?.trim() || process.env.TELEGRAM_ALLOWED_CHAT_IDS || "";
  return raw
    .split(",")
    .map((id) => Number(id.trim()))
    .filter((id) => Number.isFinite(id) && id !== 0);
}

export async function notifyAdmin(
  text: string,
  options: { key?: string; dedupeMs?: number; exceptChatId?: number } = {},
) {
  console.log(`[admin-notify] ${text.split("\n")[0]}`);

  if (options.key) {
    const last = sent.get(options.key) ?? 0;
    if (Date.now() - last < (options.dedupeMs ?? 6 * 60 * 60 * 1000)) return;
    sent.set(options.key, Date.now());
  }

  if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) return;
  const chats = adminChatIds().filter((id) => id !== options.exceptChatId);
  if (chats.length === 0) return;

  const { sendText } = await import("./telegram-bot");
  for (const chatId of chats) {
    try {
      await sendText(chatId, `🔔 ${text}`);
    } catch (error) {
      console.error(`[admin-notify] chat=${chatId} 전송 실패:`, error);
    }
  }
}

/** 공개 주소 (터널 도메인). 고객 확인 링크처럼 밖에서 열 링크를 만들 때 쓴다. */
export function publicBaseUrl() {
  return process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "") || "";
}
