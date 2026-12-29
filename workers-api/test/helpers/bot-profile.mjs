// Verify simulated OAuth modes against the local runtime. No deployment access.
export function assertExpectedOrigin(expected) {
  if (typeof expected !== "string" || expected.trim() === "") {
    throw new Error("EXPECTED_WORKER_URL is required");
  }
  let url;
  try {
    url = new URL(expected);
  } catch {
    throw new Error("EXPECTED_WORKER_URL must be an https origin without credentials, path, query, or hash");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/"
    || url.search || url.hash || expected !== url.origin) {
    throw new Error("EXPECTED_WORKER_URL must be an https origin without credentials, path, query, or hash");
  }
  return url.origin;
}

function productionUrl(actual, expected) {
  const expectedOrigin = assertExpectedOrigin(expected);
  let url;
  try {
    url = new URL(actual);
  } catch {
    throw new Error("Deployment does not match the expected production URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/"
    || url.search || url.hash || url.origin !== expectedOrigin) {
    throw new Error("Deployment does not match the expected production URL");
  }
  return url.origin;
}

const BOT_FLAGS = ["BOT_OAUTH_ENABLED", "MCP_ENABLED", "MCP_READ_ENABLED", "MCP_WRITE_ENABLED", "MCP_AUDIT_POLICY_APPROVED"];
const REQUEST_FLAGS = ["MCP_BOT_REQUESTS_ENABLED", "BOT_REQUESTS_UI_ENABLED", "BOT_REQUEST_ASSIGNEES_ENABLED", "MCP_DOCUMENT_READ_ENABLED", "BOT_REQUEST_MUSE_ENABLED", "MCP_BOT_REQUEST_CREATE_ENABLED", "MCP_DOCUMENT_APPEND_ENABLED", "MCP_CONTEXT_PACK_ENABLED"];
const READ_SCOPES = ["resume:read", "tasks:read"];
const WRITE_SCOPES = ["documents:draft:create", ...READ_SCOPES, "tasks:status:update"];
export function productionBotProfile(config) {
  const fail = () => { throw new Error("Production bot profile configuration is invalid"); };
  const production = config?.env?.production;
  if (!production) fail();
  if (production.main !== "src/entrypoint.ts") {
    throw new Error("Production Worker depends on the BotOAuthState Durable Object; redeploy a commit with the paused bot profile instead");
  }
  const vars = production.vars ?? {};
  if (!production.compatibility_flags?.includes("global_fetch_strictly_public")) fail();
  for (const name of BOT_FLAGS) {
    if (vars[name] !== "true" && vars[name] !== "false") fail();
  }
  for (const name of REQUEST_FLAGS) {
    if (name in vars && vars[name] !== "true" && vars[name] !== "false") fail();
  }
  const kv = production.kv_namespaces?.find(item => item.binding === "OAUTH_KV")?.id;
  const stagingKv = config.env?.staging?.kv_namespaces?.find(item => item.binding === "OAUTH_KV")?.id;
  if (!/^[0-9a-f]{32}$/i.test(kv ?? "") || /^0+$/.test(kv) || kv === stagingKv) {
    throw new Error("Production OAUTH_KV id is still a placeholder or reuses staging");
  }
  if (JSON.stringify(production.durable_objects?.bindings) !== JSON.stringify([{ name: "BOT_OAUTH_STATE", class_name: "BotOAuthState" }])
    || !production.migrations?.some(m => m.tag === "bot-oauth-v1" && m.new_sqlite_classes?.includes("BotOAuthState"))) fail();
  const rates = production.ratelimits ?? [];
  const stagingRateIds = new Set((config.env?.staging?.ratelimits ?? []).map(item => item.namespace_id));
  for (const name of ["BOT_OAUTH_RATE", "MCP_RATE_IP", "MCP_RATE_READ"]) {
    const rate = rates.find(item => item.name === name);
    if (rates.filter(item => item.name === name).length !== 1 || !rate || stagingRateIds.has(rate.namespace_id)) fail();
  }
  const writeRates = rates.filter(item => item.name === "MCP_RATE_WRITE");
  if (writeRates.length > 1) fail();
  if (writeRates.length && (typeof writeRates[0].namespace_id !== "string" || !/^[1-9]\d*$/.test(writeRates[0].namespace_id)
    || stagingRateIds.has(writeRates[0].namespace_id)
    || writeRates[0].simple?.limit !== 20 || writeRates[0].simple?.period !== 60)) fail();
  if (new Set(rates.map(item => item.namespace_id)).size !== rates.length) fail();
  const active = vars.MCP_ENABLED === "true" && vars.BOT_OAUTH_ENABLED === "true";
  const write = vars.MCP_WRITE_ENABLED === "true";
  if (write !== (vars.MCP_AUDIT_POLICY_APPROVED === "true")) fail();
  if (write && (!active || writeRates.length !== 1)) fail();
  // 本番はpaused/read/writeだけ。STGの停止試験用modeは引き継がない。
  if (active && vars.MCP_READ_ENABLED !== "true") fail();
  if (!active && vars.MCP_ENABLED === "true") fail();
  const requests = vars.MCP_BOT_REQUESTS_ENABLED === "true";
  const create = write && requests && vars.BOT_REQUEST_ASSIGNEES_ENABLED === "true" && vars.BOT_REQUEST_MUSE_ENABLED === "true" && vars.MCP_BOT_REQUEST_CREATE_ENABLED === "true";
  const scopes = active ? [
    ...(write ? WRITE_SCOPES : READ_SCOPES),
    ...(vars.MCP_DOCUMENT_READ_ENABLED === "true" ? ["documents:read"] : []),
    ...(vars.MCP_DOCUMENT_READ_ENABLED === "true" && vars.MCP_CONTEXT_PACK_ENABLED === "true" ? ["context:read"] : []),
    ...(requests ? ["bot_requests:read"] : []),
    ...(create ? ["bot_requests:create"] : []),
    ...(write && vars.MCP_DOCUMENT_APPEND_ENABLED === "true" ? ["documents:append"] : []),
  ].sort() : [];
  return { mode: active ? write ? "write" : "read" : "paused", scopes };
}
export async function smokeBotProfile(actual, expected, profile, fetchImpl, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const origin = productionUrl(actual, expected);
  if (!profile) return;
  const active = profile.mode === "read" || profile.mode === "write";
  const delays = [2000, 4000, 8000];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    let reason = "metadata_fetch_failed";
    try {
      const read = path => fetchImpl(`${origin}${path}`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(5000) });
      for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]) {
        const metadata = await read(path);
        if (metadata.status !== (active ? 200 : 503)) {
          reason = `metadata_http_${metadata.status}`;
          throw new Error();
        }
        reason = "metadata_json_invalid";
        const body = await metadata.json();
        reason = "metadata_contract_mismatch";
        if (!active) {
          if (body.error !== "bot_disabled") throw new Error();
        } else if (path.endsWith("/mcp")) {
          if (body.resource !== `${origin}/mcp`
            || JSON.stringify(body.authorization_servers) !== JSON.stringify([origin])
            || !Array.isArray(body.scopes_supported)
            || JSON.stringify([...body.scopes_supported].sort()) !== JSON.stringify(profile.scopes)) throw new Error();
        } else if (body.issuer !== origin) throw new Error();
      }
      reason = "anonymous_fetch_failed";
      const anonymous = await read("/mcp");
      if (anonymous.status !== 401) {
        reason = `anonymous_http_${anonymous.status}`;
        throw new Error();
      }
      return;
    } catch {
      if (attempt === delays.length) throw new Error(`production bot smoke failed (${reason}; attempts=${attempt + 1})`);
      await wait(delays[attempt]);
    }
  }
}
