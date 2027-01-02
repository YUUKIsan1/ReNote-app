import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { JSON_SCHEMA, load } from "js-yaml";
import { checkHealth, preflight } from "../staging-deploy.mjs";

const workflow = load(readFileSync(".github/workflows/deploy-workers-staging.yml", "utf8"), { schema: JSON_SCHEMA });
const { deploy } = workflow.jobs;
const origin = "https://" + "renote-api-staging.fixture.workers.dev";
const creds = { accountId: "a".repeat(32), token: "fixture" };
function candidate(endpoint = origin) {
  return {
    name: "renote-api-staging", main: "src/entrypoint.ts", keep_vars: false,
    vars: { MCP_PUBLIC_ORIGIN: endpoint, BOT_OAUTH_ISSUER: endpoint, MCP_ENABLED: "false",
      MCP_WRITE_ENABLED: "false", BOT_REQUESTS_UI_ENABLED: "false", SUPABASE_URL: "https://db.example.invalid" },
    kv_namespaces: [{ binding: "OAUTH_KV", id: "fixture-kv" }],
    hyperdrive: [{ binding: "HYPERDRIVE", id: "reader" }, { binding: "HYPERDRIVE_WRITER", id: "writer" }],
  };
}

function metadata(extra = [], vars = candidate().vars) {
  return async (url, options) => {
    assert.equal(new URL(url).hostname, "api.cloudflare.com");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, "Bearer fixture");
    const result = url.endsWith("/workers/subdomain") ? { subdomain: "fixture" } : {
      bindings: [
        ...Object.entries(vars).map(([name, text]) => ({ type: "plain_text", name, text })),
        { type: "kv_namespace", name: "OAUTH_KV", namespace_id: "fixture-kv" },
        { type: "hyperdrive", name: "HYPERDRIVE", id: "reader" },
        { type: "hyperdrive", name: "HYPERDRIVE_WRITER", id: "writer" },
        ...extra,
      ],
    };
    return Response.json({ success: true, result });
  };
}

test("only integration deploys to staging, after both checks and preflight, followed by a health summary", () => {
  assert.deepEqual(workflow.on.push.branches, ["integration/prod-phase2"]);
  assert.ok(workflow.on.push.paths.includes("scripts/staging-deploy.mjs"));
  assert.equal(deploy.if, "github.ref == 'refs/heads/integration/prod-phase2'");
  assert.equal(deploy.environment, "staging");
  const prepare = deploy.steps.findIndex(step => step.env?.STAGING_WRANGLER_CONFIG);
  const publish = deploy.steps.findIndex(step => step.run?.includes("wrangler deploy"));
  const verify = deploy.steps.findIndex(step => step.run?.includes("staging-deploy.mjs health"));
  assert.ok(prepare >= 0 && prepare < publish && publish < verify);
  assert.match(deploy.steps[prepare].run, /staging-deploy.mjs preflight --preserve-live-flags$/);
  assert.match(deploy.steps[verify].run, /GITHUB_STEP_SUMMARY/);
  assert.match(deploy.steps[verify].run, /GITHUB_SHA/);
  assert.ok(!deploy.steps[verify].env?.CLOUDFLARE_API_TOKEN);
  for (const command of ["bin/check", "bin/check-workers"]) {
    const index = deploy.steps.findIndex(step => step.run === command);
    assert.ok(index >= 0 && index < prepare, command);
    assert.ok(!deploy.steps[index].if);
  }
  assert.ok(deploy.steps.every(step => !step["continue-on-error"]));
});

test("preflight resolves the entry point and preserves keep_vars", async () => {
  const entry = resolve("workers-api/src/entrypoint.ts");
  for (const [main, options] of [["src/entrypoint.ts", { keep_vars: false }], [entry, { keep_vars: true }], ["./src/entrypoint.ts", {}]]) {
    const cfg = candidate();
    delete cfg.keep_vars;
    Object.assign(cfg, { main }, options);
    assert.deepEqual(await preflight(JSON.stringify(cfg), creds, metadata()), { ...cfg, main: entry });
  }
});

test("custom staging origins use live bindings and check /up without a workers.dev subdomain", async () => {
  for (const [endpoint, enabled] of [["https://api-stg.example.invalid", false], ["https://api.staging.example.invalid", true]]) {
    const cfg = { ...candidate(endpoint), workers_dev: enabled };
    const live = metadata([], cfg.vars);
    const verified = await preflight(JSON.stringify(cfg), creds, (url, options) => {
      assert.ok(url.endsWith("/workers/scripts/renote-api-staging/settings"));
      return live(url, options);
    });
    assert.equal(verified.workers_dev, enabled);
    await checkHealth(verified.vars.MCP_PUBLIC_ORIGIN, async (url, options) => {
      assert.equal(url, endpoint + "/up");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers, undefined);
      return Response.json({ status: "ok" });
    }, async () => {});
  }
});

test("custom staging origins must match the issuer and both live values exactly", async () => {
  const cfg = candidate("https://api-stg.example.invalid");
  const other = "https://api-staging.example.invalid";
  for (const key of ["MCP_PUBLIC_ORIGIN", "BOT_OAUTH_ISSUER"]) {
    const live = { ...cfg.vars, [key]: other };
    await assert.rejects(preflight(JSON.stringify(cfg), creds, metadata([], live)), /endpoints differ/);
    const matching = { name: key, type: "plain_text", text: cfg.vars[key] };
    await assert.rejects(preflight(JSON.stringify(cfg), creds, metadata([matching], live)), /endpoints differ/);
    delete live[key];
    const wrongType = { ...matching, type: "json" };
    await assert.rejects(preflight(JSON.stringify(cfg), creds, metadata([wrongType], live)), /endpoints differ/);
    await assert.rejects(preflight(JSON.stringify(cfg), creds, metadata([], live)), /endpoints differ/);
  }
  cfg.vars.BOT_OAUTH_ISSUER = other;
  await assert.rejects(preflight(JSON.stringify(cfg), creds, metadata([], cfg.vars)), /issuer mismatch/);
});

test("local staging names and IP literals fail before metadata or health requests", async () => {
  for (const host of [
    "localhost", "stg.localhost", "api.staging.localhost", "api-stg.local", "stg.internal",
    "api.stg.lan", "staging.home.arpa", "127.0.0.1", "192.0.2.1", "[::1]", "[2001:db8::1]",
  ]) {
    const value = "https://" + host;
    const cfg = candidate(value);
    let requests = 0;
    const request = (...args) => {
      requests++;
      return metadata([], cfg.vars)(...args);
    };
    await assert.rejects(preflight(JSON.stringify(cfg), creds, request), /Invalid staging origin/, host);
    await assert.rejects(checkHealth(value, request, async () => {}), /Invalid staging origin/, host);
    assert.equal(requests, 0, host);
  }
});

test("production, lookalike and non-origin inputs are rejected even if present in live settings", async () => {
  for (const value of [
    "https://api.example.invalid", "https://prod-stg.example.invalid", "https://notstaging.example.invalid",
    "https://staging." + "fixture.workers.dev", origin + ".example.invalid",
    "http://stg.example.invalid", "https://user@stg.example.invalid", "https://stg.example.invalid:8443",
    "https://stg.example.invalid/path", "https://stg.example.invalid?query", "https://stg.example.invalid#hash",
  ]) {
    const cfg = candidate(value);
    await assert.rejects(preflight(JSON.stringify(cfg), creds, metadata([], cfg.vars)), /Invalid staging origin/);
    await assert.rejects(checkHealth(value, () => assert.fail("unexpected health request"), async () => {}), /Invalid staging origin/);
  }
});

test("workers.dev origins still require the staging account and an enabled workers.dev endpoint", async () => {
  const other = candidate(origin.replace("fixture", "other"));
  await assert.rejects(preflight(JSON.stringify(other), creds, metadata([], other.vars)), /account/);
  await assert.rejects(preflight(JSON.stringify({ ...candidate(), workers_dev: false }), creds, metadata()));
});

test("preflight refuses changes to staging resources, origins and paused features", async () => {
  for (const change of [
    c => c.name = "other", c => c.account_id = "b".repeat(32), c => c.main = "../other.ts", c => c.routes = ["other"],
    c => c.vars.MCP_PUBLIC_ORIGIN += "/other", c => c.vars.BOT_OAUTH_ISSUER = "https://other.example.invalid",
    c => c.vars.SUPABASE_URL += "/other", c => c.hyperdrive[1].id = "other",
    c => c.kv_namespaces[0].id = "other", c => c.vars.MCP_ENABLED = "true",
    c => c.vars.BOT_REQUESTS_UI_ENABLED = "true", c => c.vars.BOT_REQUEST_MUSE_ENABLED = "true",
  ]) {
    const config = candidate();
    change(config);
    await assert.rejects(preflight(JSON.stringify(config), creds, metadata()));
  }
  const conflict = metadata([{ name: "TEST_VAR", type: "secret_text" }]);
  const plain = candidate();
  plain.vars.TEST_VAR = "test";
  await assert.rejects(preflight(JSON.stringify(plain), creds, conflict), /plain variable/);
  const active = metadata([{ name: "MCP_READ_ENABLED", type: "plain_text", text: "true" }]);
  await assert.rejects(preflight(JSON.stringify(candidate()), creds, active));
  for (const raw of ["invalid-config-fixture", JSON.stringify(candidate())]) {
    await assert.rejects(preflight(raw, creds, () => { throw Error("fixture"); }), error => !error.message.includes("fixture"));
  }
});

test("health checks retry briefly without credentials, redirects or response details", async () => {
  let calls = 0;
  await checkHealth(origin, async (url, options) => {
    assert.equal(url, origin + "/up");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    if (++calls === 1) return new Response(null, { status: 503 });
    return Response.json({ status: "ok" });
  }, async () => {});
  assert.equal(calls, 2);
  await assert.rejects(checkHealth(origin, async () => Response.json({ status: "invalid-fixture" }), async () => {}), /health check failed$/);
  await assert.rejects(checkHealth("https://other.example.invalid", () => assert.fail("unexpected request")), /origin/);
});

test("maintenance and unexpected refs stop before accessing staging metadata", () => {
  const prepare = deploy.steps.find(step => step.env?.STAGING_WRANGLER_CONFIG);
  assert.equal(prepare.env.STAGING_DEPLOY_PAUSED, "${{ vars.STAGING_DEPLOY_PAUSED }}");
  for (const [ref, paused] of [["integration/prod-phase2", "true"], ["main", ""]]) {
    const result = spawnSync("bash", ["-e", "-c", prepare.run], {
      encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_REF: "refs/heads/" + ref, STAGING_DEPLOY_PAUSED: paused },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /paused or the branch is not allowed/);
  }
});

test("the workflow records the deployed SHA even if health fails and propagates failure", t => {
  const dir = mkdtempSync(resolve(tmpdir(), "staging-summary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sha = "b".repeat(40);
  const verify = deploy.steps.find(step => step.run?.includes("staging-deploy.mjs health"));
  for (const code of [0, 1]) {
    const summary = resolve(dir, "result-" + code);
    const result = spawnSync("bash", ["-e", "-c", `node() { return ${code}; }\n${verify.run}`], {
      encoding: "utf8", env: { GITHUB_STEP_SUMMARY: summary, GITHUB_SHA: sha },
    });
    assert.equal(result.status, code);
    const text = readFileSync(summary, "utf8");
    assert.ok(text.includes(sha));
    assert.ok(text.includes(code ? "Health failed" : "Health OK"));
  }
});

const release = (config, request, contextResource) => preflight(JSON.stringify(config), creds, request, { preserveLiveFlags: true, contextResource });

test("a release preserves paused switches and does not enable template-only features", async () => {
  const cfg = candidate();
  cfg.vars.MCP_ENABLED = "true";
  cfg.vars.MCP_WRITE_ENABLED = "true";
  cfg.vars.BOT_REQUESTS_UI_ENABLED = "true";
  cfg.vars.MCP_AUDIT_POLICY_APPROVED = "true";
  cfg.vars.BOT_INBOX_ENABLED = "true";
  const result = await release(cfg, metadata([
    { name: "MCP_DIAGNOSTICS_ENABLED", type: "plain_text", text: "true" },
    { name: "UNRELATED", type: "plain_text", text: "fixture-private" },
    { name: "SENSITIVE", type: "secret_text" },
  ]));
  assert.deepEqual(result.vars, { ...candidate().vars, MCP_DIAGNOSTICS_ENABLED: "true" });
  assert.equal(result.keep_vars, false);
  assert.doesNotMatch(JSON.stringify(result), /fixture-private|SENSITIVE/);
});

test("a release keeps live opt-ins even when the template disables or omits them", async () => {
  const cfg = candidate();
  cfg.vars.BOT_REQUEST_CONVERSATIONS_ENABLED = "false";
  cfg.vars.DOCUMENT_SHEETS_ENABLED = "false";
  const live = [
    { name: "BOT_REQUEST_CONVERSATIONS_ENABLED", type: "plain_text", text: "true" },
    { name: "MCP_AUDIT_POLICY_APPROVED", type: "plain_text", text: "true" },
    { name: "BOT_INBOX_ENABLED", type: "plain_text", text: "false" },
    { name: "BOT_REQUEST_OVERNIGHT_ENABLED", type: "plain_text", text: "true" },
  ];
  const result = await release(cfg, metadata(live));
  assert.deepEqual(result.vars, { ...cfg.vars, ...Object.fromEntries(live.map(b => [b.name, b.text])) });
  assert.deepEqual(result.hyperdrive, cfg.hyperdrive);
  assert.deepEqual(result.kv_namespaces, cfg.kv_namespaces);
});

test("preservation rejects ambiguous, malformed, secret and unreviewed live switches without printing values", async () => {
  for (const binding of [
    { name: "MCP_ENABLED", type: "plain_text", text: "false" },
    { name: "BOT_INBOX_ENABLED", type: "plain_text", text: "fixture-private" },
    { name: "MCP_READ_ENABLED", type: "json", json: true },
    { name: "MCP_READ_ENABLED", type: "secret_text" },
    { name: "MCP_UNKNOWN_ENABLED", type: "plain_text", text: "true" },
  ]) {
    await assert.rejects(release(candidate(), metadata([binding])), error =>
      /feature flag/.test(error.message) && !/fixture-private|MCP_|BOT_/.test(error.message));
  }
  const cfg = candidate();
  cfg.vars.BOT_UNKNOWN_ENABLED = "true";
  await assert.rejects(release(cfg, metadata()), /feature flags differ/);
});

test("preserving flags cannot bypass staging endpoint, resource, or secret checks", async () => {
  for (const change of [
    cfg => cfg.vars.SUPABASE_URL += "/other",
    cfg => cfg.vars.MCP_PUBLIC_ORIGIN += "/other",
    cfg => cfg.vars.BOT_OAUTH_ISSUER += "/other",
    cfg => cfg.kv_namespaces[0].id = "other",
    cfg => cfg.hyperdrive[0].id = "other",
    cfg => cfg.vars.SENSITIVE = "plain",
  ]) {
    const cfg = candidate();
    cfg.vars.MCP_ENABLED = "true";
    change(cfg);
    await assert.rejects(release(cfg, metadata([{ name: "SENSITIVE", type: "secret_text" }])));
  }
});

test("the staging workflow writes the reconciled file privately and fails closed without live flags", async t => {
  const dir = mkdtempSync(resolve(tmpdir(), "staging-preflight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prepare = deploy.steps.find(step => step.env?.STAGING_WRANGLER_CONFIG);
  const settings = await (await metadata([{ name: "MCP_READ_ENABLED", type: "plain_text", text: "true" }])(
    "https://api.cloudflare.com/settings", { redirect: "error", headers: { authorization: "Bearer fixture" } },
  )).json();
  const mock = resolve(dir, "metadata.mjs");
  writeFileSync(mock, `
    globalThis.fetch = async url => Response.json(url.endsWith("/subdomain")
      ? { success: true, result: { subdomain: "fixture" } }
      : JSON.parse(process.env.TEST_SETTINGS));
  `);
  const cfg = candidate();
  cfg.vars.MCP_WRITE_ENABLED = "true";
  for (const missing of [false, true]) {
    const path = resolve(dir, missing ? "missing.json" : "release.json");
    if (missing) settings.result.bindings = settings.result.bindings.filter(b => !b.name.endsWith("_ENABLED"));
    const result = spawnSync("bash", ["-e", "-c", prepare.run], {
      encoding: "utf8", env: {
        PATH: process.env.PATH, GITHUB_REF: "refs/heads/integration/prod-phase2",
        NODE_OPTIONS: `--import="${mock}"`, TEST_SETTINGS: JSON.stringify(settings),
        STAGING_WRANGLER_CONFIG: JSON.stringify(cfg), STAGING_CONFIG_PATH: path,
        CLOUDFLARE_ACCOUNT_ID: creds.accountId, CLOUDFLARE_API_TOKEN: creds.token,
      },
    });
    assert.doesNotMatch(result.stdout + result.stderr, /fixture|MCP_WRITE_ENABLED|MCP_READ_ENABLED/);
    if (missing) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Missing staging feature flags/);
      assert.throws(() => statSync(path), { code: "ENOENT" });
    } else {
      assert.equal(result.status, 0);
      assert.equal(statSync(path).mode & 0o777, 0o600);
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).vars, { ...candidate().vars, MCP_READ_ENABLED: "true" });
    }
  }
});

const wakeSettings = [
  { name: "BOT_REQUESTS_WEBHOOK_ENABLED", type: "plain_text", text: "true" },
  { name: "BOT_REQUESTS_WEBHOOK_URL", type: "secret_text" },
  { name: "BOT_REQUESTS_WEBHOOK_KEY", type: "secret_text" },
  { name: "BOT_REQUESTS_WEBHOOK_ORIGIN", type: "plain_text", text: "https://routine.example" },
  { name: "BOT_REQUESTS_WEBHOOK_PATH", type: "plain_text", text: "/staging" },
  { name: "BOT_REQUESTS_PILOT_SUBJECT", type: "secret_text" },
  { name: "BOT_REQUESTS_PILOT_CONNECTION_ID", type: "plain_text", text: "22222222-2222-4222-8222-222222222222" },
];

test("release keeps current context settings and the explicitly rebound staging connection", async () => {
  const cfg = candidate();
  cfg.vars.BOT_REQUESTS_PILOT_CONNECTION_ID = "obsolete";
  cfg.vars.CONTEXT_SEMANTIC_ENABLED = "true";
  const live = [...wakeSettings,
    { name: "MCP_CONTEXT_PACK_ENABLED", type: "plain_text", text: "true" },
    { name: "CONTEXT_SEMANTIC_ENABLED", type: "plain_text", text: "false" },
  ];
  const { vars } = await release(cfg, metadata(live));
  for (const { name, text } of live) assert.equal(vars[name], text, name);
  const fresh = await release(cfg, metadata());
  assert.equal(fresh.vars.BOT_REQUESTS_PILOT_CONNECTION_ID, undefined);
  assert.equal(fresh.vars.CONTEXT_SEMANTIC_ENABLED, undefined);
});

test("enabled wake requires all bindings and secret destination and key, without revealing values", async () => {
  for (const item of wakeSettings.slice(1)) {
    const rest = wakeSettings.filter(b => b !== item);
    for (const bindings of [rest, [...wakeSettings, item], [...rest, { ...item, type: "json" }]]) {
      await assert.rejects(release(candidate(), metadata(bindings)), /staging notification/);
    }
  }
  for (const key of ["BOT_REQUESTS_WEBHOOK_URL", "BOT_REQUESTS_WEBHOOK_KEY"]) {
    const live = wakeSettings.map(b => b.name === key ? { ...b, type: "plain_text", text: "fixture-private" } : b);
    await assert.rejects(release(candidate(), metadata(live)), e => !e.message.includes("fixture-private"));
  }
  const secrets = wakeSettings.map(b => b.name.endsWith("_ENABLED") ? b : { name: b.name, type: "secret_text" });
  const { vars } = await release(candidate(), metadata(secrets));
  assert.deepEqual(vars, { ...candidate().vars, BOT_REQUESTS_WEBHOOK_ENABLED: "true" });
});

const resourceName = "fixture-private-context";
const semanticBindings = [
  { name: "AI", type: "ai" },
  { name: "VECTORIZE", type: "vectorize", index_name: resourceName },
  { name: "CONTEXT_QUEUE", type: "queue", queue_name: resourceName },
];
function semanticCandidate() {
  const cfg = candidate();
  cfg.vars.CONTEXT_SEMANTIC_ENABLED = "false";
  cfg.triggers = { crons: ["*/5 * * * *"] };
  cfg.ai = { binding: "AI" };
  cfg.vectorize = [{ binding: "VECTORIZE", index_name: resourceName }];
  cfg.queues = { producers: [{ binding: "CONTEXT_QUEUE", queue: resourceName }] };
  return cfg;
}

test("only enable live semantic search with the same AI, index and queue producer", async () => {
  const settings = (items = semanticBindings) => metadata([
    { name: "CONTEXT_SEMANTIC_ENABLED", type: "plain_text", text: "true" }, ...items,
  ]);
  const ok = await release(semanticCandidate(), settings(), resourceName);
  assert.equal(ok.vars.CONTEXT_SEMANTIC_ENABLED, "true");
  assert.deepEqual(ok.queues.producers, semanticCandidate().queues.producers);
  assert.equal(ok.queues.consumers[0].queue,resourceName);
  const reject = (cfg, live) => assert.rejects(release(cfg, settings(live), resourceName), {
    message: "Staging semantic search bindings differ",
  });
  for (const item of semanticBindings) {
    const rest = semanticBindings.filter(b => b !== item);
    await reject(semanticCandidate(), rest);
    await reject(semanticCandidate(), [...rest, { ...item, type: "plain_text" }]);
    await reject(semanticCandidate(), [...semanticBindings, item]);
  }
  // Missing entries can only be restored from a verified pin.
  for (const key of ["ai","vectorize","queues"]) {
    const cfg=semanticCandidate();
    delete cfg[key];
    await assert.rejects(release(cfg,settings()),/bindings differ/);
    assert.deepEqual((await release(cfg,settings(),resourceName))[key],ok[key]);
  }
  for (const change of [
    cfg => cfg.ai.binding = "OTHER",
    cfg => cfg.vectorize[0].index_name = "obsolete-index",
    cfg => cfg.vectorize.push({ ...cfg.vectorize[0] }),
    cfg => cfg.queues.producers[0].queue = "obsolete-queue",
    cfg => cfg.queues.producers.push({ ...cfg.queues.producers[0] }),
    cfg => cfg.vars.VECTORIZE = "fixture-private",
  ]) {
    const cfg = semanticCandidate();
    change(cfg);
    await reject(cfg);
  }
  for (const [i, key] of [[1, "index_name"], [2, "queue_name"]]) {
    const live = structuredClone(semanticBindings);
    const cfg = semanticCandidate();
    delete live[i][key];
    if (i === 1) delete cfg.vectorize[0].index_name;
    else delete cfg.queues.producers[0].queue;
    await reject(cfg, live);
  }
});

test("validate each visible notification field even when its counterpart is secret", async () => {
  for (const [name, good, bad] of [
    ["BOT_REQUESTS_PILOT_SUBJECT", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", ["fixture-private", "00000000-0000-0000-0000-000000000000"]],
    ["BOT_REQUESTS_PILOT_CONNECTION_ID", "22222222-2222-4222-8222-222222222222", ["obsolete-id", "22222222-2222-4222-1222-222222222222"]],
    ["BOT_REQUESTS_WEBHOOK_ORIGIN", "https://routine.example", ["http://fixture-private.example", "https://routine.example/extra", "https://127.0.0.1", "https://routine.example:8443"]],
    ["BOT_REQUESTS_WEBHOOK_PATH", "/automations/webhook/fixture", ["fixture-private", "//other.example", "/a/../b", "/a?token=fixture-private", "/a#other", "/a\\b"]],
  ]) {
    const withOneVisible = text => metadata(wakeSettings.map(b => b.name.endsWith("_ENABLED") ? b :
      b.name === name ? { name, type: "plain_text", text } : { name: b.name, type: "secret_text" }));
    assert.equal((await release(candidate(), withOneVisible(good))).vars[name], good);
    for (const value of bad) {
      await assert.rejects(release(candidate(), withOneVisible(value)), { message: "Invalid staging notification setting" });
    }
  }
});

test("a single semantic owner survives releases without widening access or skipping binding checks", async () => {
  const settings = (text, items = semanticBindings) => metadata([
    { name: "CONTEXT_SEMANTIC_ENABLED", type: "plain_text", text }, ...items,
  ]);
  const cfg = semanticCandidate();
  cfg.vars.CONTEXT_SEMANTIC_ENABLED = "true";
  const value = "owner:9223372036854775807";
  assert.equal((await release(cfg, settings(value),resourceName)).vars.CONTEXT_SEMANTIC_ENABLED, value);
  await assert.rejects(release(cfg, settings(value, []),resourceName), {message:"Staging semantic search bindings differ"});
  for (const invalid of ["owner:0","owner:01","owner:9223372036854775808","owner:8,9","owner:8 "]) {
    await assert.rejects(release(cfg, settings(invalid)), /Invalid or duplicate staging feature flag/);
  }
});

test("manual preflight rejects semantic scope changes even with matching resources", async () => {
  const flag = text => ({name:"CONTEXT_SEMANTIC_ENABLED", type:"plain_text", text});
  const check = (mode, live) => {
    const cfg = semanticCandidate();
    if (mode === undefined) delete cfg.vars.CONTEXT_SEMANTIC_ENABLED;
    else cfg.vars.CONTEXT_SEMANTIC_ENABLED = mode;
    return preflight(JSON.stringify(cfg), creds, metadata([...live, ...semanticBindings]),{contextResource:resourceName});
  };
  const pilot = flag("owner:8");
  await check(pilot.text, [pilot]);
  await check("true", [flag("true")]);
  for (const mode of ["true", "owner:9", "false", undefined, "owner:08"]) {
    await assert.rejects(check(mode,[pilot]), /Staging feature flags differ/);
  }
  for (const live of [[], [flag("true")], [flag("false")], [pilot,pilot], [{...pilot,type:"secret_text"}]]) {
    await assert.rejects(check(pilot.text,live), /Staging feature flags differ/);
  }
  await assert.rejects(check("owner:08",[flag("owner:08")]), /Staging feature flags differ/);
});

test("staging pins the context resources independently of the old template", async () => {
  const resource = "fixture-context";
  const settings = [
    {name:"CONTEXT_SEMANTIC_ENABLED",type:"plain_text",text:"owner:42"},
    {name:"AI",type:"ai"}, {name:"VECTORIZE",type:"vectorize",index_name:resource},
    {name:"CONTEXT_QUEUE",type:"queue",queue_name:resource},
  ];
  const apply = (cfg,live=settings,name=resource) => preflight(JSON.stringify(cfg),creds,metadata(live),
    {preserveLiveFlags:true,contextResource:name});
  const cfg = candidate();
  cfg.triggers = {crons:["*/5 * * * *","5 18 * * *"]};
  const result = await apply(cfg);
  assert.equal(result.vars.CONTEXT_SEMANTIC_ENABLED,"owner:42");
  assert.deepEqual(result.ai,{binding:"AI"});
  assert.deepEqual(result.vectorize,[{binding:"VECTORIZE",index_name:resource}]);
  assert.deepEqual(result.queues.producers,[{binding:"CONTEXT_QUEUE",queue:resource}]);
  assert.deepEqual(result.queues.consumers,[{queue:resource,max_batch_size:1,max_batch_timeout:5,max_retries:3,retry_delay:0}]);
  assert.deepEqual(result.triggers.crons,[...cfg.triggers.crons,"*/2 * * * *"]);
  assert.deepEqual(await apply(result),result);
  for (const change of [
    x=>x.queues.producers[0].queue="other",
    x=>x.queues.consumers[0].queue="other",
    x=>x.queues.consumers[0].max_batch_size=5,
    x=>x.queues.consumers[0].dead_letter_queue="other",
    x=>x.vectorize[0].index_name="other",
    x=>x.ai.binding="other",
    x=>x.vars.CONTEXT_QUEUE="other",
  ]) {
    const conflict=structuredClone(result);
    change(conflict);
    await assert.rejects(apply(conflict),/Staging semantic search bindings differ/);
  }
  await assert.rejects(apply(cfg,settings.slice(0,-1)),/bindings differ/);
  await assert.rejects(apply(cfg,settings,"another"),/bindings differ/);
  await assert.rejects(apply(cfg,settings,"bad/name"),/bindings differ/);
  await assert.rejects(apply(cfg,settings.slice(1)),/bindings differ/);
  const paused=await apply(cfg,[{...settings[0],text:"false"},...settings.slice(1)]);
  assert.equal(paused.vars.CONTEXT_SEMANTIC_ENABLED,"false");
  await assert.rejects(apply(cfg,[{...settings[0],text:"false"},...settings.slice(1,-1)]),/bindings differ/);
  assert.equal(deploy.steps.find(step=>step.env?.STAGING_WRANGLER_CONFIG).env.STAGING_CONTEXT_RESOURCE,
    "${{ secrets.STAGING_CONTEXT_RESOURCE }}");
});

test("cleanup remains pinned with search off, including a producer-only staging template", async () => {
  const name="fixture-context";
  const live=[
    {name:"AI",type:"ai"}, {name:"VECTORIZE",type:"vectorize",index_name:name},
    {name:"CONTEXT_QUEUE",type:"queue",queue_name:name},
  ];
  const flag=text=>({name:"CONTEXT_SEMANTIC_ENABLED",type:"plain_text",text});
  const cfg=candidate();
  cfg.triggers={crons:["*/5 * * * *"]};
  const check=(bindings, contextResource, template=cfg)=>preflight(JSON.stringify(template),creds,
    metadata(bindings),{preserveLiveFlags:true,contextResource});
  for (const flags of [[],[flag("false")],[flag("owner:42")],[flag("true")]]) {
    for (const resource of ["",undefined]) {
      await assert.rejects(check([...flags,...live],resource),/bindings differ/);
    }
  }
  for (const binding of live) await assert.rejects(check([flag("false"),binding],""),/bindings differ/);
  const paused=[flag("false"),...live];
  const producer={binding:"CONTEXT_QUEUE",queue:name};
  const partial={...cfg,queues:{producers:[producer]}};
  const ready=await check(paused,name,partial);
  assert.deepEqual(ready.queues.producers,[producer]);
  assert.deepEqual(ready.queues.consumers,[{queue:name,max_batch_size:1,max_batch_timeout:5,max_retries:3,retry_delay:0}]);
  assert.deepEqual(ready.triggers.crons,["*/5 * * * *","*/2 * * * *"]);
  await assert.rejects(check(paused,"",ready),/bindings differ/);
  for (const consumers of [[],null,[{queue:"other"}]]) {
    await assert.rejects(check(paused,name,{...partial,queues:{...partial.queues,consumers}}),/bindings differ/);
  }
  await assert.rejects(check(paused,name,{...partial,triggers:{}}),/bindings differ/);
  await check([flag("false")],"");
});

for (const mode of ["false", undefined]) {
  test(`staging rejects template-only context bindings when search is ${mode ?? "unset"}`, async () => {
    const cfg = candidate();
    if (mode !== undefined) cfg.vars.CONTEXT_SEMANTIC_ENABLED = mode;
    const { ai, vectorize, queues } = semanticCandidate();
    const consumer = { consumers: [{ queue: resourceName }] };
    for (const preserveLiveFlags of [true, false]) {
      const check = patch => preflight(JSON.stringify({ ...cfg, ...patch }), creds, metadata([], cfg.vars),
        { preserveLiveFlags, contextResource: "" });
      const empty = await check({});
      assert.equal(empty.vars.CONTEXT_SEMANTIC_ENABLED, mode);
      for (const patch of [
        { ai }, { vectorize }, { queues }, { queues: consumer },
        { ai, vectorize, queues: { ...queues, ...consumer }, triggers: { crons: ["*/2 * * * *"] } },
      ]) {
        await assert.rejects(check(patch), { message: "Staging semantic search bindings differ" });
      }
    }
  });
}
