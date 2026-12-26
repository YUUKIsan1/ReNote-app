import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSON_SCHEMA, load } from "js-yaml";

const root = fileURLToPath(new URL("../../", import.meta.url));
const workflow = load(readFileSync(join(root, ".github/workflows/deploy-workers-staging.yml"), "utf8"), { schema: JSON_SCHEMA });
const { deploy } = workflow.jobs;
const prepare = deploy.steps.find(step => step.env?.STAGING_WRANGLER_CONFIG);

test("STG checks must pass on the integration branch before reading the deploy config", () => {
  assert.deepEqual(workflow.on.push.branches, ["integration/prod-phase2"]);
  assert.equal(deploy.if, "github.ref == 'refs/heads/integration/prod-phase2'");
  assert.equal(deploy.environment, "staging");
  const prepareIndex = deploy.steps.indexOf(prepare);
  assert.ok(prepareIndex < deploy.steps.findIndex(step => step.uses?.startsWith("cloudflare/wrangler-action@")));
  for (const command of ["bin/check", "bin/check-workers"]) {
    const index = deploy.steps.findIndex(step => step.run === command);
    assert.ok(index >= 0 && index < prepareIndex, command);
    assert.ok(!deploy.steps[index]["continue-on-error"] && !deploy.steps[index].if);
  }
});

test("the temporary Wrangler config resolves main from workers-api and preserves keep_vars", t => {
  const dir = mkdtempSync(join(tmpdir(), "staging-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "wrangler-staging.json");
  const entry = join(root, "workers-api", "src", "entrypoint.ts");
  const run = raw => spawnSync("bash", ["-e", "-c", prepare.run], {
    cwd: root, encoding: "utf8",
    env: { PATH: process.env.PATH, STAGING_WRANGLER_CONFIG: raw, STAGING_CONFIG_PATH: output },
  });
  for (const [main, options] of [["src/entrypoint.ts", { keep_vars: false }], [entry, { keep_vars: true }], ["./src/entrypoint.ts", {}]]) {
    const config = { name: "renote-api-staging", main, ...options };
    const result = run(JSON.stringify(config));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), { ...config, main: entry });
  }
  assert.notEqual(run(JSON.stringify({ name: "other", main: entry })).status, 0);
  const invalid = run("invalid-config-fixture");
  assert.notEqual(invalid.status, 0);
  assert.doesNotMatch(invalid.stderr + invalid.stdout, /invalid-config-fixture/);
});
