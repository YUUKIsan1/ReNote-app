import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { load, JSON_SCHEMA } from "js-yaml";
import { nodeRuntimeError } from "../check-node-runtime.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
// The spawned CLIs are not Node test workers and must not inherit its IPC mode.
const cliEnv = { ...process.env };
delete cliEnv.NODE_TEST_CONTEXT;

test("Node policy accepts patched stable Node 22 and rejects its vulnerable boundary", () => {
  for (const node of ["22.23.5", "22.23.6", "22.24.0"]) {
    assert.equal(nodeRuntimeError({ node }), null);
  }
  for (const node of ["22.23.4", "22.23.3", "22.22.99", "20.20.0", "24.22.3", "26.13.1", "22.23.5-rc.1", "invalid"]) {
    assert.match(nodeRuntimeError({ node }), /22\.23\.5/);
  }
});

test("all first-party version selectors and engines use the tested security floor", () => {
  const pin = "22.23.5";
  for (const name of [".nvmrc", ".node-version"]) {
    assert.equal(readFileSync(join(root, name), "utf8").trim(), pin, name);
  }
  for (const directory of [".", "frontend", "workers-api", "melta-ui"]) {
    const manifest = JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"));
    assert.equal(manifest.engines.node, `>=${pin} <23`, directory);
  }
  for (const name of ["harness-check", "authz-db", "schema-fingerprint-pg17", "melta-design"]) {
    const workflow = load(readFileSync(join(root, ".github/workflows", `${name}.yml`), "utf8"), { schema: JSON_SCHEMA });
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps ?? [])
      .filter(step => step.uses?.startsWith("actions/setup-node@"));
    assert.ok(steps.length > 0, name);
    for (const step of steps) assert.equal(step.with["node-version"], pin, name);
  }
});

test("a Bun node-compatibility version cannot pass the Node policy", () => {
  assert.match(nodeRuntimeError({ node: "22.23.5", bun: "1.4.3" }), /Bun/);
});

test("frontend lint checks the actual Node policy before running ESLint, including npm", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "frontend-lint-runtime-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const frontend = join(directory, "frontend");
  const scripts = join(directory, "scripts");
  const binaries = join(frontend, "node_modules", ".bin");
  mkdirSync(binaries, { recursive: true });
  mkdirSync(scripts);
  const manifest = JSON.parse(readFileSync(join(root, "frontend/package.json"), "utf8"));
  writeFileSync(join(frontend, "package.json"), JSON.stringify({ private: true, scripts: { lint: manifest.scripts.lint } }));
  writeFileSync(join(scripts, "check-node-runtime.mjs"), readFileSync(join(root, "scripts/check-node-runtime.mjs")));
  writeFileSync(join(binaries, "eslint"), "#!/bin/sh\nprintf '%s\\n' 'eslint-fixture-started'\n", { mode: 0o700 });
  const versionFixture = join(directory, "version-fixture.mjs");
  for (const [version, accepted] of [["22.23.4", false], ["22.23.5", true], ["24.22.3", false]]) {
    // The binary stays patched; only the version observed by the guard is varied.
    writeFileSync(versionFixture, `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(version)} });`);
    const result = spawnSync("npm", ["--prefix", frontend, "run", "--silent", "lint"], {
      cwd: root, encoding: "utf8", timeout: 10_000,
      env: { ...cliEnv, NODE_OPTIONS: `${cliEnv.NODE_OPTIONS ?? ""} --import=${versionFixture}`.trim() },
    });
    assert.equal(result.status, accepted ? 0 : 1, result.stderr);
    assert.equal(result.stdout.includes("eslint-fixture-started"), accepted);
    if (!accepted) assert.match(result.stderr, /22\.23\.5/);
  }
});

test("the runtime check keeps stdout empty for MCP stdio", () => {
  const result = spawnSync(process.execPath, ["scripts/check-node-runtime.mjs"], { cwd: root, env: cliEnv, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

for (const directory of ["workers-api"]) {
  test(`${directory} dev stops before starting the unpatched native runtime`, () => {
    const result = spawnSync("npm", ["--prefix", directory, "run", "--silent", "dev"], {
      cwd: root, env: cliEnv, encoding: "utf8", timeout: 10_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /CVE-2026-111497/);
    assert.equal(result.stdout, "");
  });
}
