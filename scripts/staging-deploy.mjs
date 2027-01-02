import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { semanticOwner } from "../workers-api/src/context-embeddings.ts";
import { allowedWebhookTarget, validPilotId } from "../workers-api/src/bot-request-webhook.ts";

class StagingError extends Error {}
const worker = "renote-api-staging";

function checkedOrigin(origin) {
  const url = typeof origin === "string" && URL.parse(origin);
  if (!url || url.protocol !== "https:" || url.origin !== origin || url.port) {
    throw new StagingError("Invalid staging origin");
  }
  const host = url.hostname;
  // URL.hostname keeps the brackets around an IPv6 literal.
  if (isIP(host.replace(/^\[|\]$/g, "")) || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host)) {
    throw new StagingError("Invalid staging origin");
  }
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2 || labels.some(label => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new StagingError("Invalid staging origin");
  }
  // Never interpret a different Workers host as a custom staging domain.
  if (/(^|\.)workers\.dev(\.|$)/.test(host)) {
    if (labels.length !== 4 || labels[0] !== worker || !host.endsWith(".workers.dev")) {
      throw new StagingError("Invalid staging origin");
    }
  } else if (!/(^|[.-])(stg|staging)[.-]/.test(host) || /(^|[.-])(prod|production)([.-]|$)/.test(host)) {
    throw new StagingError("Invalid staging origin");
  }
  return origin;
}

async function readMetadata({ accountId, token }, path, request) {
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !token) throw new StagingError("Missing staging credentials");
  try {
    const response = await request(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/${path}`, {
      headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const data = await response.json();
      if (data.success === true && data.result) return data.result;
    }
  } catch {
    // Provider errors can contain account identifiers and request URLs.
  }
  throw new StagingError("Staging metadata check failed");
}

function validFlag(name, value) {
  return value === "true" || value === "false"
    || (name === "CONTEXT_SEMANTIC_ENABLED" && semanticOwner(value) !== null);
}

// The protected staging environment pins the index and queue independently
// of live metadata. Never learn a new destination from a binding on deploy.
function addContextResources(cfg, resource) {
  const fail = () => { throw new StagingError("Staging semantic search bindings differ"); };
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(resource) || !cfg.vars.CONTEXT_SEMANTIC_ENABLED) fail();
  const expected = {
    ai: { binding: "AI" },
    vectorize: [{ binding: "VECTORIZE", index_name: resource }],
    queues: {
      producers: [{ binding: "CONTEXT_QUEUE", queue: resource }],
      consumers: [{ queue: resource, max_batch_size: 1, max_batch_timeout: 5, max_retries: 3, retry_delay: 0 }],
    },
  };
  // This staging Worker has a single queue. Do not silently drop extra consumers
  // or change the delivery policy of an existing one.
  if (cfg.queues && !Object.hasOwn(cfg.queues, "consumers")
    && isDeepStrictEqual(cfg.queues.producers, expected.queues.producers)) {
    cfg.queues.consumers = expected.queues.consumers;
  }
  for (const [key, value] of Object.entries(expected)) {
    if (Object.hasOwn(cfg, key) && !isDeepStrictEqual(cfg[key], value)) fail();
    cfg[key] = value;
  }
  const crons = cfg.triggers?.crons;
  if (!Array.isArray(crons)) fail();
  if (!crons.includes("*/2 * * * *")) crons.push("*/2 * * * *");
}

function checkSemanticBindings(config, bindings, contextResource) {
  const flag = "CONTEXT_SEMANTIC_ENABLED";
  const flags = bindings.filter(b => b.name === flag);
  const mode = config.vars[flag];
  // Manual preflight must enforce the same scope even when live flags are not copied.
  const unset = !flags.length && mode === undefined;
  if (!unset && (flags.length !== 1 || flags[0].type !== "plain_text"
      || !validFlag(flag, mode) || flags[0].text !== mode)) {
    throw new StagingError("Staging feature flags differ");
  }
  // Opting out stops indexing, but withdrawal and protection still enqueue deletes.
  // An old template must not silently reintroduce a different deletion target.
  const hasLiveResources = bindings.some(b => ["AI", "VECTORIZE", "CONTEXT_QUEUE"].includes(b.name));
  const hasTemplateResources = ["ai", "vectorize", "queues"].some(key => Object.hasOwn(config, key));
  if (!contextResource && !hasLiveResources && !hasTemplateResources && (unset || mode === "false")) return;
  addContextResources(config, contextResource);
  const fail = () => { throw new StagingError("Staging semantic search bindings differ"); };
  for (const [name, type, entries, configKey, liveKey] of [
    ["AI", "ai", [config.ai]],
    ["VECTORIZE", "vectorize", config.vectorize, "index_name", "index_name"],
    ["CONTEXT_QUEUE", "queue", config.queues?.producers, "queue", "queue_name"],
  ]) {
    const live = bindings.filter(b => b.name === name);
    const matches = Array.isArray(entries) ? entries.filter(b => b?.binding === name) : [];
    if (Object.hasOwn(config.vars, name) || matches.length !== 1 || live.length !== 1 || live[0].type !== type) fail();
    if (configKey) {
      const resource = matches[0][configKey];
      if (typeof resource !== "string" || !resource.trim() || resource !== live[0][liveKey]) fail();
    }
  }
}

function checkBindings(config, bindings, contextResource) {
  checkSemanticBindings(config, bindings, contextResource);
  // A duplicate binding must not mask a mismatch when indexed by name.
  for (const key of ["MCP_PUBLIC_ORIGIN", "BOT_OAUTH_ISSUER"]) {
    const matches = bindings.filter(b => b.name === key);
    if (matches.length !== 1 || matches[0].type !== "plain_text" || matches[0].text !== config.vars[key]) {
      throw new StagingError("Staging endpoints differ");
    }
  }
  const live = new Map(bindings.map(b => [b.name, b]));
  for (const key of ["SUPABASE_URL", "FRONTEND_URLS", "BOT_CONSENT_FRONTEND_ORIGIN"]) {
    if (config.vars[key] !== live.get(key)?.text) throw new StagingError("Staging endpoints differ");
  }
  for (const binding of bindings) {
    if (binding.type === "secret_text" && Object.hasOwn(config.vars, binding.name)) {
      throw new StagingError("Staging secret cannot be replaced with a plain variable");
    }
  }
  // A code release must never change the operational mode, including by omission.
  for (const key of new Set([...live.keys(), ...Object.keys(config.vars)])) {
    if (!/^(MCP_|BOT_)/.test(key) || !(key.endsWith("_ENABLED") || key === "MCP_AUDIT_POLICY_APPROVED")) continue;
    const before = live.get(key);
    const after = config.vars[key];
    if ((before && (before.type !== "plain_text" || !["true", "false"].includes(before.text)))
      || (after !== undefined && !["true", "false"].includes(after))
      || (before?.text === "true") !== (after === "true")) throw new StagingError("Staging feature flags differ");
  }
  for (const [items, type, idKey, required] of [
    [config.hyperdrive, "hyperdrive", "id", ["HYPERDRIVE", "HYPERDRIVE_WRITER"]],
    [config.kv_namespaces, "kv_namespace", "namespace_id", ["OAUTH_KV"]],
  ]) {
    if (!Array.isArray(items) || !required.every(name => items.some(item => item.binding === name))
      || items.some(({ binding, id }) => !id || live.get(binding)?.type !== type || live.get(binding)[idKey] !== id)) {
      throw new StagingError("Staging resource bindings differ");
    }
  }
}

// Only these operational switches may come from the running staging Worker.
// New switches stay subject to the strict comparison until reviewed.
const releaseFlags = new Set([
  "MCP_CONTEXT_PACK_ENABLED", "CONTEXT_SEMANTIC_ENABLED",
  "MCP_ENABLED", "MCP_READ_ENABLED", "MCP_WRITE_ENABLED", "MCP_AUDIT_POLICY_APPROVED",
  "MCP_DOCUMENT_READ_ENABLED", "MCP_DOCUMENT_APPEND_ENABLED", "MCP_STYLE_NOTE_ENABLED",
  "MCP_BOT_REQUESTS_ENABLED", "MCP_BOT_REQUEST_CREATE_ENABLED", "MCP_DIAGNOSTICS_ENABLED",
  "BOT_OAUTH_ENABLED", "BOT_REFRESH_REUSE_REVOKE_ENABLED", "BOT_PASSKEY_PASSWORD_REAUTH_ENABLED",
  "BOT_REQUESTS_UI_ENABLED", "BOT_REQUESTS_WEBHOOK_ENABLED", "BOT_REQUEST_CONVERSATIONS_ENABLED",
  "BOT_REQUEST_OVERNIGHT_ENABLED", "BOT_INBOX_ENABLED", "BOT_REQUEST_ASSIGNEES_ENABLED", "BOT_REQUEST_MUSE_ENABLED",
]);

function retainStagingFlags(vars, bindings) {
  const flags = new Map();
  for (const binding of bindings) {
    if (!releaseFlags.has(binding.name)) continue;
    if (flags.has(binding.name) || binding.type !== "plain_text" || !validFlag(binding.name, binding.text)) {
      throw new StagingError("Invalid or duplicate staging feature flag");
    }
    flags.set(binding.name, binding.text);
  }
  if (!flags.size) throw new StagingError("Missing staging feature flags");
  for (const key of releaseFlags) {
    // Preserve absence too: a template-only opt-in must never activate on release.
    if (flags.has(key)) vars[key] = flags.get(key);
    else delete vars[key];
  }
}

// Reconnection grants no implicit access. Keep the operator-approved destination
// and pilot pair in sync with the running Worker, never an older config snapshot.
function retainNotificationSettings(vars, bindings) {
  for (const name of [
    "BOT_REQUESTS_WEBHOOK_URL", "BOT_REQUESTS_WEBHOOK_KEY",
    "BOT_REQUESTS_WEBHOOK_ORIGIN", "BOT_REQUESTS_WEBHOOK_PATH",
    "BOT_REQUESTS_PILOT_SUBJECT", "BOT_REQUESTS_PILOT_CONNECTION_ID",
  ]) {
    const matches = bindings.filter(b => b.name === name);
    const live = matches[0];
    if (Object.hasOwn(vars, name) && live?.type === "secret_text") {
      throw new StagingError("Staging secret cannot be replaced with a plain variable");
    }
    delete vars[name];
    if (!live && vars.BOT_REQUESTS_WEBHOOK_ENABLED !== "true") continue;
    if (matches.length !== 1) throw new StagingError("Incomplete or duplicate staging notification settings");
    if (live.type === "secret_text") continue;
    if (name === "BOT_REQUESTS_WEBHOOK_URL" || name === "BOT_REQUESTS_WEBHOOK_KEY"
        || live.type !== "plain_text" || typeof live.text !== "string" || !live.text.trim()
        || (name.startsWith("BOT_REQUESTS_PILOT_") && !validPilotId(live.text))) {
      throw new StagingError("Invalid staging notification setting");
    }
    vars[name] = live.text;
  }
  // Validate visible components independently. Stand-ins never enter the deployed config.
  if (!vars.BOT_REQUESTS_WEBHOOK_ORIGIN && !vars.BOT_REQUESTS_WEBHOOK_PATH) return;
  const origin = vars.BOT_REQUESTS_WEBHOOK_ORIGIN ?? "https://example.invalid";
  const path = vars.BOT_REQUESTS_WEBHOOK_PATH ?? "/";
  if (!allowedWebhookTarget({
    BOT_REQUESTS_WEBHOOK_URL: origin + path,
    BOT_REQUESTS_WEBHOOK_ORIGIN: origin,
    BOT_REQUESTS_WEBHOOK_PATH: path,
  })) throw new StagingError("Invalid staging notification setting");
}

export async function preflight(raw, credentials, request = fetch, { preserveLiveFlags = false, contextResource = "" } = {}) {
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch {
    throw new StagingError("Invalid staging configuration");
  }
  if (cfg?.name !== worker || (cfg.account_id && cfg.account_id !== credentials.accountId)
    || !cfg.main || typeof cfg.main !== "string" || cfg.env || cfg.route || cfg.routes?.length
    || cfg.build?.command) throw new StagingError("Expected an isolated staging Worker");
  cfg.main = resolve(process.cwd(), "workers-api", cfg.main);
  if (cfg.main !== resolve("workers-api/src/entrypoint.ts")) throw new StagingError("Invalid staging entry point");
  const origin = checkedOrigin(cfg.vars?.MCP_PUBLIC_ORIGIN);
  if (cfg.vars.BOT_OAUTH_ISSUER !== origin) throw new StagingError("Staging issuer mismatch");
  if (origin.endsWith(".workers.dev")) {
    if (cfg.workers_dev === false) throw new StagingError("Staging workers.dev endpoint disabled");
    const { subdomain } = await readMetadata(credentials, "subdomain", request);
    if (origin !== `https://${worker}.${subdomain}.workers.dev`) throw new StagingError("Staging account mismatch");
  }
  const { bindings } = await readMetadata(credentials, `scripts/${worker}/settings`, request);
  if (!Array.isArray(bindings)) throw new StagingError("Missing staging bindings");
  if (preserveLiveFlags) {
    retainStagingFlags(cfg.vars, bindings);
    retainNotificationSettings(cfg.vars, bindings);
  }
  checkBindings(cfg, bindings, contextResource);
  return cfg;
}

export async function checkHealth(value, request = fetch, sleep = wait) {
  const origin = checkedOrigin(value);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(3000);
    try {
      const response = await request(origin + "/up", { redirect: "error", signal: AbortSignal.timeout(5000), cache: "no-store" });
      if (response.status === 200 && (await response.json()).status === "ok") return;
    } catch {
      // Never expose the response body or endpoint.
    }
  }
  throw new StagingError("Staging health check failed");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  try {
    if (process.argv[2] === "preflight") {
      const paused = env.STAGING_DEPLOY_PAUSED && env.STAGING_DEPLOY_PAUSED !== "false";
      if (env.GITHUB_REF !== "refs/heads/integration/prod-phase2" || paused) {
        throw new StagingError("Staging deployment is paused or the branch is not allowed");
      }
      const cfg = await preflight(env.STAGING_WRANGLER_CONFIG, {
        accountId: env.CLOUDFLARE_ACCOUNT_ID, token: env.CLOUDFLARE_API_TOKEN,
      }, fetch, { preserveLiveFlags: process.argv[3] === "--preserve-live-flags", contextResource: env.STAGING_CONTEXT_RESOURCE });
      writeFileSync(env.STAGING_CONFIG_PATH, JSON.stringify(cfg), { mode: 0o600, flag: "wx" });
    } else if (process.argv[2] === "health") {
      await checkHealth(JSON.parse(readFileSync(env.STAGING_CONFIG_PATH, "utf8")).vars.MCP_PUBLIC_ORIGIN);
    } else throw new StagingError("Invalid staging step");
  } catch (error) {
    console.error(error instanceof StagingError ? error.message : "Staging validation failed");
    process.exitCode = 1;
  }
}
