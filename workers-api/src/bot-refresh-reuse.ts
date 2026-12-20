import type { ConsentStorage } from "./bot-consent.ts";
import { logBotOAuthEvent } from "./bot-oauth-observation.ts";

export interface RefreshBinding {
  subject: string;
  id: string;
  expectedGrantId: string;
}
interface Storage extends ConsentStorage {
  setAlarm(time: number): Promise<void>;
}
const rejected = () => Response.json({ error: "invalid_grant" }, {
  status: 400, headers: { "cache-control": "no-store" },
});

/** Called only inside the token DO's concurrency gate. Never decode an unverified credential. */
export async function exchangeBotCredential(
  storage: Storage,
  request: Request,
  exchange: (validated: (binding: RefreshBinding) => void) => Promise<Response>,
  revoke: (binding: RefreshBinding) => Promise<boolean>,
  revokeEnabled?: string,
): Promise<Response> {
  const refresh = new URLSearchParams(await request.clone().text()).get("grant_type") === "refresh_token";
  if (await storage.get("spent")) {
    const binding = await storage.get<RefreshBinding>("refreshBinding");
    if (revokeEnabled === "true" && refresh && binding && !(await storage.get("reuseComplete"))) {
      if (!(await revoke(binding))) await storage.put("reuseComplete", true);
    }
    return rejected();
  }
  await storage.put("spent", true);
  const until = Date.now() + 91 * 86400000;
  await storage.put("spentUntil", until);
  await storage.setAlarm(until);
  let binding: RefreshBinding | undefined;
  const result = await exchange(value => { binding = value; });
  if (refresh && result.status === 200) {
    if (binding) {
      try { await storage.put("refreshBinding", binding); }
      catch { logBotOAuthEvent("refresh_binding_missing", 503); }
    } else logBotOAuthEvent("refresh_binding_missing", 503);
  }
  return result;
}
