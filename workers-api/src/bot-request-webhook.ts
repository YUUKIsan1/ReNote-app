import type { Env } from "./types.ts";

/** Fixed wake notice. No request text, title, source id, or token. */
export const BOT_REQUEST_WAKE_BODY = JSON.stringify({ event: "bot_request.saved" });
export type WakeCode = "unconfigured" | "accepted" | "rejected" | "unknown" | "reserved" | "skipped" | "stopped";
export type WebhookLookup = (hostname: string) => Promise<string[]>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function validPilotId(value: string): boolean {
  return uuid.test(value.toLowerCase());
}

function ipv4Number(host: string): number | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split(".").map(part => Number(part));
  if (parts.some(part => part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function publicIpv4(value: number): boolean {
  const a = value >>> 24;
  const b = (value >>> 16) & 255;
  const c = (value >>> 8) & 255;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 113) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}

function ipv6Groups(input: string): number[] | null {
  let text = input.toLowerCase().split("%")[0].replace(/^\[|\]$/g, "");
  const dotted = text.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) {
    const value = ipv4Number(dotted[2]);
    if (value === null) return null;
    text = `${dotted[1]}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (side: string) => side === "" ? [] : side.split(":").map(part => (/^[0-9a-f]{1,4}$/.test(part) ? Number.parseInt(part, 16) : Number.NaN));
  const left = groupsOf(halves[0]);
  const right = halves.length === 2 ? groupsOf(halves[1]) : [];
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  if (left.length + right.length > 7) return null;
  return [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}

/** A resolved address we can send to. Mapped IPv6 is never public. */
export function publicWebhookAddress(raw: string): boolean {
  const text = raw.trim().toLowerCase().replace(/\.+$/, "");
  const v4 = ipv4Number(text);
  if (v4 !== null) return publicIpv4(v4);
  const groups = ipv6Groups(text);
  if (!groups) return false;
  const mapped = groups.slice(0, 5).every(part => part === 0) && groups[5] === 0xffff;
  if (mapped || groups.slice(0, 6).every(part => part === 0)) return false;
  const [a, b] = groups;
  if (a === 0x2002) return publicIpv4(((b << 16) | groups[2]) >>> 0);
  if (a === 0x2001 && b === 0) return false;
  if (a === 0x64 && b === 0xff9b && groups[2] === 1) return false;
  if ((a & 0xffc0) === 0xfe80) return false;
  if ((a & 0xfe00) === 0xfc00) return false;
  if ((a & 0xff00) === 0xff00) return false;
  if (a === 0x2001 && b === 0x0db8) return false;
  if (a === 0x64 && b === 0xff9b && groups.slice(2, 6).every(part => part === 0)) return false;
  return true;
}

function ipLiteral(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!name || name.includes(":")) return true;
  if (/^\d+$/.test(name) || /^0x[0-9a-f]+$/i.test(name)) return true;
  return /^(\d{1,3}|0x[0-9a-f]+)(\.(\d{1,3}|0x[0-9a-f]+))+$/i.test(name);
}

function blockedName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.+$/, "");
  if (!name || name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) return true;
  if (name === "metadata.google.internal" || !name.includes(".")) return true;
  return false;
}

/** HTTPS URL shape only. Every IP literal is rejected, including IPv4-mapped IPv6. */
export function webhookTarget(raw: string | undefined): URL | null {
  if (!raw || raw.length > 2048 || /[\s]/.test(raw)) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search || (url.port !== "" && url.port !== "443")) return null;
  if (ipLiteral(url.hostname) || blockedName(url.hostname)) return null;
  return url;
}

function webhookAllow(env: Pick<Env, "BOT_REQUESTS_WEBHOOK_ORIGIN" | "BOT_REQUESTS_WEBHOOK_PATH">): { origin: string; pathname: string } | null {
  const originRaw = env.BOT_REQUESTS_WEBHOOK_ORIGIN;
  const pathRaw = env.BOT_REQUESTS_WEBHOOK_PATH;
  if (!originRaw || !pathRaw || !pathRaw.startsWith("/") || pathRaw.includes("//") || pathRaw.includes("\\") || pathRaw.includes("?") || pathRaw.includes("#")) return null;
  let originUrl: URL;
  try { originUrl = new URL(originRaw); } catch { return null; }
  if (originRaw !== originUrl.origin || originUrl.protocol !== "https:" || originUrl.username || originUrl.password || originUrl.search || originUrl.hash || originUrl.pathname !== "/") return null;
  if (ipLiteral(originUrl.hostname) || blockedName(originUrl.hostname)) return null;
  let joined: URL;
  try { joined = new URL(pathRaw, originUrl.origin); } catch { return null; }
  if (joined.origin !== originUrl.origin || pathRaw !== joined.pathname) return null;
  return { origin: originUrl.origin, pathname: joined.pathname };
}

/** Destination secret must match the separate official origin and path exactly. */
export function allowedWebhookTarget(env: Pick<Env, "BOT_REQUESTS_WEBHOOK_URL" | "BOT_REQUESTS_WEBHOOK_ORIGIN" | "BOT_REQUESTS_WEBHOOK_PATH">): URL | null {
  const target = webhookTarget(env.BOT_REQUESTS_WEBHOOK_URL);
  const allow = webhookAllow(env);
  if (!target || !allow) return null;
  if (target.origin !== allow.origin || target.pathname !== allow.pathname) return null;
  return target;
}

export function botRequestsUiEnabled(env: Pick<Env, "BOT_REQUESTS_UI_ENABLED">): boolean {
  return env.BOT_REQUESTS_UI_ENABLED === "true";
}

export function pilotWake(env: Env, subject: string, connectionId: string): boolean {
  if (env.BOT_REQUESTS_WEBHOOK_ENABLED !== "true" || !allowedWebhookTarget(env) || !env.BOT_REQUESTS_WEBHOOK_KEY) return false;
  const owner = env.BOT_REQUESTS_PILOT_SUBJECT?.toLowerCase();
  const connection = env.BOT_REQUESTS_PILOT_CONNECTION_ID?.toLowerCase();
  return Boolean(owner && connection && validPilotId(owner) && validPilotId(connection) && owner === subject.toLowerCase() && connection === connectionId.toLowerCase());
}

async function discard(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return;
  let seen = 0;
  try {
    while (seen < 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += value?.byteLength ?? 0;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Resolve before sending. Any failed or non-public answer refuses the call. Fetch resolves again; STG/production fetch also refuses private connects. */
export async function lookupWebhookAddresses(hostname: string): Promise<string[]> {
  const found: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    if (response.status !== 200) throw new Error("lookup failed");
    const text = await response.text();
    if (text.length > 65536) throw new Error("lookup failed");
    const body = JSON.parse(text) as { Status?: number; Answer?: { type?: number; data?: string }[] };
    if (body.Status !== 0 && body.Status !== 3) throw new Error("lookup failed");
    const want = type === "A" ? 1 : 28;
    for (const answer of body.Answer ?? []) {
      if (answer.type === want && answer.data) found.push(answer.data);
    }
  }
  return found;
}

/** 200 is accepted, not finished. Non-200 is rejected. Timeout and transport failure stay unknown. */
export async function postBotRequestWake(
  env: Env,
  fetchImpl: typeof fetch = fetch,
  lookup: WebhookLookup = lookupWebhookAddresses,
): Promise<Exclude<WakeCode, "unconfigured" | "reserved" | "skipped" | "stopped">> {
  const target = allowedWebhookTarget(env);
  const key = env.BOT_REQUESTS_WEBHOOK_KEY;
  if (!target || !key) return "rejected";
  return postWake(target, key, BOT_REQUEST_WAKE_BODY, fetchImpl, lookup);
}

export function overnightWake(env: Env) {
  const subject = env.BOT_REQUESTS_OVERNIGHT_SUBJECT?.toLowerCase();
  const connectionId = env.BOT_REQUESTS_OVERNIGHT_CONNECTION_ID?.toLowerCase();
  const key = env.BOT_REQUESTS_OVERNIGHT_WEBHOOK_KEY;
  if (!subject || !uuid.test(subject) || !connectionId || !uuid.test(connectionId)) return null;
  if (!key || !/^[A-Za-z0-9._~+/-]+=*$/.test(key)) return null;
  const target = allowedWebhookTarget({
    BOT_REQUESTS_WEBHOOK_URL: env.BOT_REQUESTS_OVERNIGHT_WEBHOOK_URL,
    BOT_REQUESTS_WEBHOOK_ORIGIN: env.BOT_REQUESTS_OVERNIGHT_WEBHOOK_ORIGIN,
    BOT_REQUESTS_WEBHOOK_PATH: env.BOT_REQUESTS_OVERNIGHT_WEBHOOK_PATH,
  });
  if (!target) return null;
  return {
    subject, connectionId,
    async notify(count: number) {
      const body = JSON.stringify({ event: "bot_request.overnight_ready", count });
      return postWake(target, key, body, fetch, lookupWebhookAddresses);
    },
  };
}

async function postWake(target: URL, key: string, body: string, fetchImpl: typeof fetch,
  lookup: WebhookLookup): Promise<"accepted" | "rejected" | "unknown"> {
  let addresses: string[] = [];
  try {
    addresses = await lookup(target.hostname);
  } catch {
    return "rejected";
  }
  if (addresses.length === 0 || addresses.some(address => !publicWebhookAddress(address))) return "rejected";
  try {
    const response = await fetchImpl(target.toString(), {
      method: "POST",
      redirect: "manual",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
      body,
      signal: AbortSignal.timeout(5000),
    });
    await discard(response);
    if (response.status >= 300 && response.status < 400) return "rejected";
    if (response.status !== 200) {
      console.error("[bot-request-wake] delivery rejected", { status: response.status });
      return "rejected";
    }
    return "accepted";
  } catch {
    console.error("[bot-request-wake] delivery failed");
    return "unknown";
  }
}
