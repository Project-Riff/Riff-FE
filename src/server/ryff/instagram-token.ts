import { listAccounts, updateAccount, type InstagramAccount } from "./instagram-accounts";
import { graphRequest, graphVersion } from "./instagram-graph";

/**
 * 인스타 토큰 자동 갱신.
 *
 * - Instagram 로그인 토큰(graph.instagram.com): 60일짜리. ig_refresh_token으로 다시 60일 연장.
 *   발급 후 24시간이 지나야 갱신된다.
 * - Facebook 로그인 토큰(graph.facebook.com): INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET이 있으면
 *   fb_exchange_token으로 장기 토큰을 새로 받는다. 페이지 토큰처럼 만료가 없는 토큰이면
 *   만료 시각이 비어 있게 된다.
 */

const DAY = 24 * 60 * 60 * 1000;

export async function refreshAccountToken(account: InstagramAccount) {
  try {
    let accessToken: string;
    let expiresIn: number | undefined;

    if (account.host === "graph.instagram.com") {
      const res = await graphRequest<{ access_token: string; expires_in?: number }>(
        account,
        "refresh_access_token",
        { method: "GET", params: { grant_type: "ig_refresh_token" }, versioned: false },
      );
      accessToken = res.access_token;
      expiresIn = res.expires_in;
    } else {
      const appId = process.env.INSTAGRAM_APP_ID?.trim();
      const appSecret = process.env.INSTAGRAM_APP_SECRET?.trim();
      if (!appId || !appSecret) {
        throw new Error(
          "페이스북 로그인 토큰을 갱신하려면 .env.local에 INSTAGRAM_APP_ID와 INSTAGRAM_APP_SECRET이 필요합니다.",
        );
      }
      const params = new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: account.accessToken,
      });
      const res = await fetch(
        `https://graph.facebook.com/${graphVersion()}/oauth/access_token?${params}`,
        { cache: "no-store" },
      );
      const data = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
        error?: { message?: string };
      };
      if (!res.ok || !data.access_token) {
        throw new Error(`토큰 갱신 실패: ${data.error?.message || `HTTP ${res.status}`}`);
      }
      accessToken = data.access_token;
      expiresIn = data.expires_in;
    }

    return updateAccount(account.id, {
      accessToken,
      tokenExpiresAt: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
      tokenRefreshedAt: Date.now(),
      tokenError: undefined,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateAccount(account.id, { tokenError: message });
    throw error;
  }
}

/** 만료가 15일 안으로 남았거나, 7일 넘게 갱신 안 한 토큰을 갱신한다. 하루 한 번 스케줄러가 부른다. */
export async function refreshTokensIfNeeded() {
  let refreshed = 0;

  for (const account of listAccounts().accounts) {
    const expiresSoon = account.tokenExpiresAt !== undefined && account.tokenExpiresAt - Date.now() < 15 * DAY;
    const stale = Date.now() - (account.tokenRefreshedAt ?? account.createdAt) > 7 * DAY;
    if (!expiresSoon && !stale) continue;

    // 페이스북 토큰인데 앱 정보가 없으면 갱신할 방법이 없으니 조용히 건너뛴다.
    if (
      account.host === "graph.facebook.com" &&
      !(process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET)
    ) {
      continue;
    }

    try {
      await refreshAccountToken(account);
      refreshed += 1;
    } catch (error) {
      console.error(`[InstagramToken] ${account.name} 갱신 실패:`, error);
    }
  }

  return refreshed;
}

/** 계정 추가 시 토큰과 ID가 맞는지 확인하고 사용자명을 가져온다. */
export async function verifyAccount(account: Pick<InstagramAccount, "accessToken" | "host" | "igUserId">) {
  const res = await graphRequest<{ id: string; username?: string }>(account, account.igUserId, {
    method: "GET",
    params: { fields: "id,username" },
  });
  return res.username;
}
