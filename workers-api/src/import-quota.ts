/**
 * Obsidian 取り込みの利用者ごとの上限（Supabase の無料枠に収めるため）。
 * 値は暫定。ここ（と workers-api/sql/storage/supabase_document_images.sql の document_images_quota_bytes）だけ変えればよい。
 * - markdownBytes: 取り込んだ Document 本文（UTF-8）の合計
 * - imageBytes: document-images バケットに保存した画像の合計（Storage の RLS で強制。ここは表示用の同じ値）
 */
export const MIB = 1_048_576;

export const IMPORT_QUOTA_FREE = {
  markdownBytes: 5 * MIB,
  imageBytes: 20 * MIB,
} as const;

export type ImportEntitlement = { plan: "free" | "unlimited" };

/**
 * サブスクで上限を外すための入口（stub）。課金はまだ無いので、今は全員 free。
 * 将来ここで購読状態を読み、plan: "unlimited" を返す（Storage 側は document_images_quota_bytes を合わせて変える）。
 */
export async function resolveImportEntitlement(_userId: string): Promise<ImportEntitlement> {
  return { plan: "free" };
}

/** null は上限なし。 */
export function importQuotaFor(entitlement: ImportEntitlement): { markdownBytes: number | null; imageBytes: number | null } {
  if (entitlement.plan === "unlimited") return { markdownBytes: null, imageBytes: null };
  return { ...IMPORT_QUOTA_FREE };
}
