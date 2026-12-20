import { ConsentError, type ConsentStorage } from "./bot-consent.ts";
export interface Revocation {
  subject: string;
  id: string;
  grantId?: string;
  until: number;
  expectedGrantId?: string;
  providerCleaned?: boolean;
  auditCompleted?: boolean;
}
interface Storage extends ConsentStorage {
  setAlarm(time: number): Promise<void>;
}
interface Dependencies {
  revokeSql(
    subject: string,
    id: string,
    expectedGrantId?: string,
  ): Promise<{ providerGrantId: string } | null>;
  revokeProvider(id: string, grantId: string): Promise<void>;
  recordAudit?(id: string): Promise<void>;
}
/** Durable intent, then SQL revocation, then independently retryable cleanup and audit. */
export async function finishBotRevocation(
  storage: Storage,
  deps: Dependencies,
  input?: { subject: string; id: string; expectedGrantId?: string },
): Promise<boolean> {
  let saved = await storage.get<Revocation>("revocation");
  if (input) {
    if (saved && (saved.id !== input.id || saved.subject !== input.subject || saved.expectedGrantId !== input.expectedGrantId))
      throw new ConsentError();
    if (!saved) {
      saved = { ...input, until: Date.now() + 91 * 86400000 };
      await storage.put("revocation", saved);
    }
    await storage.setAlarm(Date.now() + 60000);
  }
  if (!saved) return false;
  if (saved.until <= Date.now() && !saved.expectedGrantId) {
    await storage.delete("revocation");
    return false;
  }
  if (!saved.grantId) {
    const grant = await deps.revokeSql(saved.subject, saved.id, saved.expectedGrantId);
    if (!grant && !saved.expectedGrantId) {
      await storage.delete("revocation");
      return false;
    }
    if (grant && saved.expectedGrantId && grant.providerGrantId !== saved.expectedGrantId)
      throw new ConsentError();
    // A withdrawal can delete the row after the SQL commit but before this
    // progress write. The verified binding still permits cleanup of that old
    // provider grant and delivery of an already queued (now NULL-actor) audit.
    saved.grantId = grant?.providerGrantId ?? saved.expectedGrantId!;
    await storage.put("revocation", saved);
  }
  let pending = false;
  if (!saved.providerCleaned) {
    try {
      await deps.revokeProvider(saved.id, saved.grantId);
      saved.providerCleaned = true;
      await storage.put("revocation", saved);
    } catch { pending = true; }
  }
  if (saved.expectedGrantId && !saved.auditCompleted) {
    try {
      if (!deps.recordAudit) throw new Error("Audit unavailable");
      await deps.recordAudit(saved.id);
      saved.auditCompleted = true;
      await storage.put("revocation", saved);
    } catch { pending = true; }
  }
  if (!pending) await storage.delete("revocation");
  return pending; // SQL was committed; never restore access, even if audit/cleanup is pending.
}
