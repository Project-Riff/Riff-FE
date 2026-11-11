import type { InstagramAccount } from "./instagram-accounts";

/** Graph API 버전. 버전마다 약 2년 뒤 지원이 끝나므로 env로 바꿀 수 있게 둔다. */
export function graphVersion() {
  return process.env.INSTAGRAM_GRAPH_VERSION?.trim() || "v24.0";
}

type GraphErrorBody = {
  error?: { message?: string; code?: number; error_subcode?: number };
};

export class InstagramApiError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

function explain(code: number | undefined, detail: string) {
  if (code === 190) return `인스타 액세스 토큰이 만료됐거나 잘못됐습니다. (${detail})`;
  if (code === 10 || code === 200)
    return `인스타 게시 권한이 없습니다. instagram_content_publish 권한을 확인해주세요. (${detail})`;
  if (code === 9 || code === 4 || code === 17 || code === 32)
    return `인스타 API 호출 한도를 넘었습니다. 잠시 후 다시 시도해주세요. (${detail})`;
  return `인스타 API 오류: ${detail}`;
}

export async function graphRequest<T>(
  account: Pick<InstagramAccount, "accessToken" | "host">,
  pathname: string,
  init: { method: "GET" | "POST"; params?: Record<string, string>; versioned?: boolean },
): Promise<T> {
  const params = new URLSearchParams({ ...(init.params ?? {}), access_token: account.accessToken });
  const base =
    init.versioned === false
      ? `https://${account.host}`
      : `https://${account.host}/${graphVersion()}`;
  const url = init.method === "GET" ? `${base}/${pathname}?${params}` : `${base}/${pathname}`;

  const res = await fetch(url, {
    method: init.method,
    body: init.method === "POST" ? params : undefined,
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as T & GraphErrorBody;

  if (!res.ok || data.error) {
    const code = data.error?.code;
    throw new InstagramApiError(explain(code, data.error?.message || `HTTP ${res.status}`), code);
  }

  return data;
}
