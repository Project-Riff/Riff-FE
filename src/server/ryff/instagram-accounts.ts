import fs from "fs";
import path from "path";
import { randomBytes } from "crypto";

/**
 * 인스타 계정 저장소 (storage/instagram/accounts.json).
 *
 * 매장마다 다른 계정에 올릴 수 있게 계정을 여러 개 저장한다. 토큰을 자동 갱신하면
 * 새 토큰을 여기에 다시 써야 하므로 .env가 아니라 파일에 둔다.
 * .env.local의 INSTAGRAM_ACCESS_TOKEN / INSTAGRAM_USER_ID가 있으면 처음 한 번
 * "기본 계정"으로 옮겨 담는다.
 */

export type InstagramHost = "graph.facebook.com" | "graph.instagram.com";

export interface InstagramAccount {
  id: string;
  name: string;
  igUserId: string;
  accessToken: string;
  host: InstagramHost;
  /** 토큰 만료 시각(ms). 모르면 비움. */
  tokenExpiresAt?: number;
  tokenRefreshedAt?: number;
  tokenError?: string;
  username?: string;
  createdAt: number;
}

interface AccountsFile {
  defaultAccountId?: string;
  accounts: InstagramAccount[];
  /** env 계정을 한 번 옮겨 담았는지 */
  seededFromEnv?: boolean;
}

const STORE_DIR = path.join(process.cwd(), "storage", "instagram");
const STORE_PATH = path.join(STORE_DIR, "accounts.json");

function readStore(): AccountsFile {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, "utf-8")) as AccountsFile;
      return { ...parsed, accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [] };
    }
  } catch (error) {
    console.error("[instagram-accounts] 저장소 읽기 실패:", error);
  }
  return { accounts: [] };
}

function writeStore(store: AccountsFile) {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  const temp = `${STORE_PATH}.tmp`;
  // 토큰이 들어있으므로 본인만 읽을 수 있게 저장한다.
  fs.writeFileSync(temp, JSON.stringify(store, null, 2), { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(temp, STORE_PATH);
}

function envHost(): InstagramHost {
  return process.env.INSTAGRAM_GRAPH_HOST?.trim() === "graph.instagram.com"
    ? "graph.instagram.com"
    : "graph.facebook.com";
}

function loadStore(): AccountsFile {
  const store = readStore();
  const token = process.env.INSTAGRAM_ACCESS_TOKEN?.trim();
  const igUserId = process.env.INSTAGRAM_USER_ID?.trim();

  if (!store.seededFromEnv && token && igUserId) {
    if (!store.accounts.some((account) => account.igUserId === igUserId)) {
      const account: InstagramAccount = {
        id: "default",
        name: "기본 계정",
        igUserId,
        accessToken: token,
        host: envHost(),
        createdAt: Date.now(),
      };
      store.accounts.unshift(account);
      store.defaultAccountId ??= account.id;
    }
    store.seededFromEnv = true;
    writeStore(store);
  }

  return store;
}

export function listAccounts() {
  const store = loadStore();
  return { defaultAccountId: store.defaultAccountId ?? store.accounts[0]?.id, accounts: store.accounts };
}

/** 토큰을 가린 계정 정보 (브라우저로 내려줄 때 사용) */
export function toPublicAccount(account: InstagramAccount) {
  const { accessToken, ...rest } = account;
  return { ...rest, tokenPreview: `${accessToken.slice(0, 6)}…${accessToken.slice(-4)}` };
}

export function getAccount(id?: string): InstagramAccount | undefined {
  const { defaultAccountId, accounts } = listAccounts();
  const targetId = id || defaultAccountId;
  return accounts.find((account) => account.id === targetId) ?? (id ? undefined : accounts[0]);
}

export function hasAnyAccount() {
  return listAccounts().accounts.length > 0;
}

export function addAccount(input: {
  name: string;
  igUserId: string;
  accessToken: string;
  host?: InstagramHost;
  tokenExpiresAt?: number;
}) {
  const store = loadStore();
  const account: InstagramAccount = {
    id: randomBytes(4).toString("hex"),
    name: input.name.trim() || "인스타 계정",
    igUserId: input.igUserId.trim(),
    accessToken: input.accessToken.trim(),
    host: input.host ?? "graph.facebook.com",
    tokenExpiresAt: input.tokenExpiresAt,
    createdAt: Date.now(),
  };
  store.accounts.push(account);
  store.defaultAccountId ??= account.id;
  writeStore(store);
  return account;
}

export function updateAccount(id: string, patch: Partial<Omit<InstagramAccount, "id" | "createdAt">>) {
  const store = loadStore();
  const index = store.accounts.findIndex((account) => account.id === id);
  if (index < 0) return undefined;
  store.accounts[index] = { ...store.accounts[index], ...patch };
  writeStore(store);
  return store.accounts[index];
}

export function removeAccount(id: string) {
  const store = loadStore();
  store.accounts = store.accounts.filter((account) => account.id !== id);
  if (store.defaultAccountId === id) store.defaultAccountId = store.accounts[0]?.id;
  writeStore(store);
}

export function setDefaultAccount(id: string) {
  const store = loadStore();
  if (!store.accounts.some((account) => account.id === id)) return false;
  store.defaultAccountId = id;
  writeStore(store);
  return true;
}
