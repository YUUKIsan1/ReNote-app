import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";

const require = createRequire(import.meta.url);
const wranglerPackage = require.resolve("wrangler/package.json");
// Exercise the runtime shipped with the pinned Wrangler, without adding dependencies.
const { Miniflare, convertV4MiniflareOptions } = createRequire(wranglerPackage)("miniflare");
const runFile = promisify(execFile);
const workerRoot = fileURLToPath(new URL("..", import.meta.url));

test("the production bundle starts in workerd with and without monitoring KV", { timeout: 60_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "renote-worker-startup-"));
  const bundleDir = join(scratch, "bundle");
  const configDir = join(scratch, "config");
  try {
    await mkdir(configDir);
    await runFile(process.execPath, [
      join(dirname(wranglerPackage), "bin/wrangler.js"), "deploy",
      "--config", "wrangler.test.jsonc", "--env", "production", "--dry-run", "--outdir", bundleDir,
    ], {
      cwd: workerRoot,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: configDir,
        WRANGLER_LOG_PATH: join(scratch, "wrangler.log"),
        WRANGLER_SEND_METRICS: "false",
      },
      timeout: 45_000,
      maxBuffer: 1024 * 1024,
    });
    const parsed = ts.parseConfigFileTextToJson("wrangler.test.jsonc", await readFile(join(workerRoot, "wrangler.test.jsonc"), "utf8"));
    assert.equal(parsed.error, undefined);
    const config = parsed.config;
    const production = config.env.production;
    // Wrangler names the bundle after the configured entry (src/entrypoint.ts -> entrypoint.js).
    const bundleMain = basename(production.main ?? config.main).replace(/\.ts$/, ".js");

    for (const withKv of [false, true]) {
      await t.test(withKv ? "KV enables a shared monitor inside requests" : "no KV preserves health and authentication", async () => {
        const options = convertV4MiniflareOptions({
          modules: true,
          scriptPath: join(bundleDir, bundleMain),
          modulesRoot: bundleDir,
          compatibilityDate: production.compatibility_date ?? config.compatibility_date,
          compatibilityFlags: production.compatibility_flags ?? config.compatibility_flags,
          cf: false,
          bindings: {
            FRONTEND_URLS: "https://frontend.example.invalid",
            SUPABASE_URL: "https://auth.example.invalid",
            SECURITY_ALERT_AUTH_FAILURES_PER_5M: "2",
          },
          ...(withKv ? { kvNamespaces: ["SECURITY_MONITOR_KV"] } : {}),
          outboundService: () => { throw new Error("External network access is disabled in runtime tests"); },
        });
        const mf = new Miniflare({ ...options, telemetry: { enabled: false } });
        try {
          await mf.ready;
          for (const path of ["/up", "/api/v1/health"]) {
            const response = await mf.dispatchFetch(`https://worker.example.invalid${path}`);
            assert.equal(response.status, 200, path);
            assert.equal((await response.json()).status, "ok");
          }
          // Bot profile while paused: OAuth metadata is a fixed 503 and anonymous MCP stays 401.
          for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]) {
            const response = await mf.dispatchFetch(`https://worker.example.invalid${path}`);
            assert.equal(response.status, 503, path);
            assert.deepEqual(await response.json(), { error: "bot_disabled" });
          }
          {
            const response = await mf.dispatchFetch("https://worker.example.invalid/mcp");
            assert.equal(response.status, 401);
            await response.arrayBuffer();
          }
          for (let i = 0; i < 2; i += 1) {
            const response = await mf.dispatchFetch("https://worker.example.invalid/api/v1/me");
            assert.equal(response.status, 401);
            await response.arrayBuffer();
          }
          if (withKv) {
            const kv = await mf.getKVNamespace("SECURITY_MONITOR_KV");
            let total = 0;
            let actors = new Set();
            // API responses may finish before ctx.waitUntil saves the observation.
            for (let attempt = 0; attempt < 100; attempt += 1) {
              const result = await kv.list({ prefix: "sec:" });
              const countKeys = result.keys.filter(({ name }) => name.split(":")[2] === "auth_failures");
              const counts = await Promise.all(countKeys.map(({ name }) => kv.get(name)));
              total = counts.reduce((sum, value) => sum + Number(value), 0);
              actors = new Set(countKeys.map(({ name }) => name.split(":")[3]));
              if (total === 2) break;
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            assert.equal(total, 2, "both requests must persist their observations");
            assert.equal(actors.size, 1, "the isolate must reuse its monitor across requests");
          }
        } finally {
          await mf.dispose();
        }
      });
    }
    // entrypoint.ts は index.ts を包む。scheduled（本番 cron）を引き継ぎ、DO class を export していることを固定する。
    await t.test("the production entry keeps the scheduled handler and exports the Bot DO class", async () => {
      const probe = join(bundleDir, "export-probe.mjs");
      await writeFile(probe, `import entry, * as mod from "./${bundleMain}";\nexport default { fetch() { return Response.json({ scheduled: typeof entry.scheduled, fetch: typeof entry.fetch, botOAuthState: typeof mod.BotOAuthState }); } };\n`);
      const bundled = (await readdir(bundleDir)).filter(name => /\.m?js$/.test(name) && name !== "export-probe.mjs");
      const options = convertV4MiniflareOptions({
        modules: [probe, ...bundled.map(name => join(bundleDir, name))].map(path => ({ type: "ESModule", path })),
        modulesRoot: bundleDir,
        compatibilityDate: production.compatibility_date ?? config.compatibility_date,
        compatibilityFlags: production.compatibility_flags ?? config.compatibility_flags,
        cf: false,
        outboundService: () => { throw new Error("External network access is disabled in runtime tests"); },
      });
      const mf = new Miniflare({ ...options, telemetry: { enabled: false } });
      try {
        const response = await mf.dispatchFetch("https://worker.example.invalid/");
        assert.deepEqual(await response.json(), { scheduled: "function", fetch: "function", botOAuthState: "function" });
      } finally {
        await mf.dispose();
      }
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
