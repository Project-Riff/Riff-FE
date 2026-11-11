import { NextResponse } from "next/server";
import {
  addAccount,
  getAccount,
  removeAccount,
  setDefaultAccount,
  toPublicAccount,
  updateAccount,
  type InstagramHost,
} from "@/src/server/ryff/instagram-accounts";
import { refreshAccountToken, verifyAccount } from "@/src/server/ryff/instagram-token";

export const dynamic = "force-dynamic";

function errorResponse(error: unknown, status = 400) {
  return NextResponse.json(
    { error: error instanceof Error ? error.message : String(error) },
    { status },
  );
}

/** 계정 추가: 토큰으로 계정을 실제 조회해 맞는지 확인한 뒤 저장한다. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    name?: string;
    igUserId?: string;
    accessToken?: string;
    host?: InstagramHost;
  };

  if (!body.igUserId?.trim() || !body.accessToken?.trim()) {
    return errorResponse("인스타 계정 ID와 액세스 토큰을 넣어주세요.");
  }
  const host: InstagramHost = body.host === "graph.instagram.com" ? "graph.instagram.com" : "graph.facebook.com";
  const draft = { igUserId: body.igUserId.trim(), accessToken: body.accessToken.trim(), host };

  try {
    const username = await verifyAccount(draft);
    const account = addAccount({ ...draft, name: body.name?.trim() || username || "인스타 계정" });
    updateAccount(account.id, { username });
    return NextResponse.json({ ok: true, account: toPublicAccount({ ...account, username }) });
  } catch (error) {
    return errorResponse(error);
  }
}

/** 기본 계정 지정, 이름 변경, 토큰 교체, 토큰 지금 갱신 */
export async function PATCH(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    id?: string;
    action?: "default" | "rename" | "token" | "refresh";
    name?: string;
    accessToken?: string;
  };
  const account = body.id ? getAccount(body.id) : undefined;
  if (!account || account.id !== body.id) return errorResponse("계정을 찾을 수 없습니다.", 404);

  try {
    if (body.action === "default") {
      setDefaultAccount(account.id);
    } else if (body.action === "rename" && body.name?.trim()) {
      updateAccount(account.id, { name: body.name.trim() });
    } else if (body.action === "token" && body.accessToken?.trim()) {
      const accessToken = body.accessToken.trim();
      const username = await verifyAccount({ ...account, accessToken });
      updateAccount(account.id, {
        accessToken,
        username,
        tokenError: undefined,
        tokenRefreshedAt: Date.now(),
        tokenExpiresAt: undefined,
      });
    } else if (body.action === "refresh") {
      await refreshAccountToken(account);
    } else {
      return errorResponse("알 수 없는 요청입니다.");
    }
    const updated = getAccount(account.id)!;
    return NextResponse.json({ ok: true, account: toPublicAccount(updated) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return errorResponse("id가 필요합니다.");
  removeAccount(id);
  return NextResponse.json({ ok: true });
}
