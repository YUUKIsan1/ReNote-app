import { logUnhandledError, logUpstreamError } from "./log.ts";
import type { Env } from "./types.ts";

/**
 * 退会時に、本人の Storage のファイルを消す。
 * - 対象: document-images（Obsidian 取り込みの画像。公開 Post で使っていても消す＝表示は壊れてよい）と
 *   avatars（プロフィール画像）。どちらも `<auth uid>/...` の本人のパスだけ。
 * - Storage のファイルは SQL で storage.objects を消しても実体が残るため、Storage API（service key）で消す。
 * - 冪等・再実行できる: 一覧 → 本人のパスだけ削除 → もう一度一覧、を空になるまで繰り返す（何階層でも）。
 *   途中で失敗したら StorageCleanupError（503）。退会フローでは DB の削除より前に呼ぶので、
 *   失敗してもアカウントは残り、画面からそのまま退会をやり直せる（review）。
 * - 他人のパスは絶対に消さない: subject は UUID のみ受け付け、prefix は `<subject>/` 固定。
 *   一覧の結果も `<subject>/` で始まり `..` などを含まないものだけ削除に回す。
 */
export const WITHDRAWAL_STORAGE_BUCKETS = ["document-images", "avatars"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_LIMIT = 1000;
const DELETE_CHUNK = 100;
const MAX_ROUNDS = 5;
// 1回の一覧でたどるフォルダ数の上限（無限ループよけ）。超えたら成功扱いにせず失敗にする（review）。
const MAX_LIST_CALLS = 2000;

export class StorageCleanupError extends Error {}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

type ListEntry = { name?: unknown; id?: unknown };

/** `<subject>/` の中の安全な相対パスか（他人のパス・親ディレクトリへの移動・空の段を拒否）。 */
export function isOwnStoragePath(subject: string, path: string): boolean {
  if (!UUID.test(subject) || typeof path !== "string") return false;
  const prefix = `${subject.toLowerCase()}/`;
  if (!path.toLowerCase().startsWith(prefix) || path.length <= prefix.length) return false;
  if (path.includes("\\") || path.includes("\u0000")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function storageConfig(env: Env) {
  const key = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const base = env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  if (!key || !base) {
    console.error("SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) or SUPABASE_URL is not configured");
    throw new StorageCleanupError("Storage service is unavailable");
  }
  return { key, base };
}

async function call(fetchImpl: FetchLike, label: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    logUnhandledError(label, error);
    throw new StorageCleanupError("Storage service is unavailable");
  }
}

/** バケットがない環境（ローカルなど）は「消すものなし」。 */
async function isMissingBucket(response: Response) {
  if (response.status === 404) return true;
  if (response.status !== 400) return false;
  const text = await response.clone().text().catch(() => "");
  return /bucket not found/i.test(text);
}

async function listOwnPaths(
  fetchImpl: FetchLike, base: string, headers: Record<string, string>, bucket: string, subject: string,
): Promise<string[] | null> {
  const found: string[] = [];
  // 深さで打ち切らない（本人配下は何階層でもたどる）。未探索のフォルダを残したまま「空」と判断しない。
  const pending: string[] = [`${subject}/`];
  const visited = new Set<string>();
  let listCalls = 0;
  while (pending.length > 0) {
    const prefix = pending.shift()!;
    if (visited.has(prefix)) continue;
    visited.add(prefix);
    for (let offset = 0; ; offset += LIST_LIMIT) {
      listCalls += 1;
      if (listCalls > MAX_LIST_CALLS) throw new StorageCleanupError(`Storage listing did not finish for ${bucket}`);
      const response = await call(fetchImpl, "storage list", `${base}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ prefix, limit: LIST_LIMIT, offset, sortBy: { column: "name", order: "asc" } }),
      });
      if (await isMissingBucket(response)) return null;
      if (!response.ok) {
        logUpstreamError("storage list", response.status);
        throw new StorageCleanupError(`Storage list failed with status ${response.status}`);
      }
      const entries = (await response.json().catch(() => null)) as ListEntry[] | null;
      if (!Array.isArray(entries)) throw new StorageCleanupError("Storage list returned an invalid response");
      for (const entry of entries) {
        if (typeof entry?.name !== "string" || !entry.name) continue;
        const path = `${prefix}${entry.name}`;
        if (entry.id === null || entry.id === undefined) {
          // フォルダ（id なし）。本人のパスの中だけたどる。
          if (isOwnStoragePath(subject, `${path}/x`)) pending.push(`${path}/`);
          continue;
        }
        if (isOwnStoragePath(subject, path)) found.push(path);
      }
      if (entries.length < LIST_LIMIT) break;
    }
  }
  return found;
}

async function deletePaths(
  fetchImpl: FetchLike, base: string, headers: Record<string, string>, bucket: string, subject: string, paths: string[],
) {
  for (let i = 0; i < paths.length; i += DELETE_CHUNK) {
    const chunk = paths.slice(i, i + DELETE_CHUNK).filter((path) => isOwnStoragePath(subject, path));
    if (chunk.length === 0) continue;
    const response = await call(fetchImpl, "storage delete", `${base}/storage/v1/object/${encodeURIComponent(bucket)}`, {
      method: "DELETE",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ prefixes: chunk }),
    });
    if (!response.ok && response.status !== 404) {
      logUpstreamError("storage delete", response.status);
      throw new StorageCleanupError(`Storage delete failed with status ${response.status}`);
    }
  }
}

/** 本人の Storage のファイルを消す。消した件数を返す（なければ 0）。 */
export async function deleteUserStorage(env: Env, subject: string, fetchImpl: FetchLike = fetch): Promise<number> {
  if (!UUID.test(subject)) throw new StorageCleanupError("Invalid subject");
  const owner = subject.toLowerCase();
  const { key, base } = storageConfig(env);
  const headers = { apikey: key, authorization: `Bearer ${key}` };
  let deleted = 0;
  for (const bucket of WITHDRAWAL_STORAGE_BUCKETS) {
    for (let round = 0; ; round += 1) {
      const paths = await listOwnPaths(fetchImpl, base, headers, bucket, owner);
      if (paths === null || paths.length === 0) break;
      if (round >= MAX_ROUNDS) throw new StorageCleanupError(`Storage cleanup did not finish for ${bucket}`);
      await deletePaths(fetchImpl, base, headers, bucket, owner, paths);
      deleted += paths.length;
    }
  }
  return deleted;
}
