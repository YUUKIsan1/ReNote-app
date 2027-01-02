import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { matchesGlob } from "node:path";
import { JSON_SCHEMA, load } from "js-yaml";

const config = name => load(readFileSync(new URL(`../../.github/${name}.yml`, import.meta.url), "utf8"), { schema: JSON_SCHEMA });
const workflow = name => config(`workflows/${name}`);
const conditional = ["authz-db", "melta-design", "schema-fingerprint-pg17"];

test("every PR keeps harness and security, including SQL upgrade, RLS, secret and dependency checks", () => {
  const main = workflow("harness-check");
  assert.deepEqual(main.on, { pull_request: null });
  assert.deepEqual(Object.keys(main.jobs).sort(), ["harness", "security"]);
  assert.ok(main.jobs.harness.steps.some(step => step.run === "pnpm -C frontend test:landing"));
  const checks = main.jobs.security.steps.map(s => s.run).join("\n");
  assert.ok(main.jobs.security.steps.some(step => step.run === "bin/check-security-db"));
  for (const command of ["bin/check-security-db-upgrade", "security-db-upgrade.test.mjs",
    "gitleaks git --redact=100", "pnpm audit --prod --audit-level high"]) assert.ok(checks.includes(command), command);
});

test("DB workflows retain the real authorization and PG17 regression suites", () => {
  const authz = workflow("authz-db").jobs["authz-db"];
  const run = authz.steps.find(step => step.run === "node test/run-authz.mjs");
  assert.equal(run["working-directory"], "workers-api");
  assert.ok(run.env.AUTHZ_TEST_DATABASE_URL);
  const pg17 = workflow("schema-fingerprint-pg17").jobs["schema-fingerprint-pg17"];
  assert.equal(pg17.services.postgres.image, "postgres:17");
  assert.ok(pg17.steps.some(step => step.with?.name === "sql-schema-fingerprint-pg17"));
  assert.ok(pg17.steps.some(step => step.run?.includes("security-db-upgrade.test.mjs")
    && step.run.includes("schema-fingerprint.test.mjs")));
});

test("conditional checks start only on relevant PR paths and never cancel each other", () => {
  const groups = new Set();
  const filters = new Map();
  for (const name of ["harness-check", ...conditional]) {
    const w = workflow(name);
    assert.deepEqual(w.permissions, { contents: "read" });
    assert.equal(w.concurrency["cancel-in-progress"], true);
    assert.match(w.concurrency.group, /github\.event\.pull_request\.number/);
    assert.ok(!groups.has(w.concurrency.group));
    groups.add(w.concurrency.group);
    for (const job of Object.values(w.jobs)) {
      assert.equal(job.if, undefined);
      assert.ok(!job["continue-on-error"]);
      for (const step of job.steps) {
        assert.ok(!step["continue-on-error"]);
        if (step.uses) assert.match(step.uses, /@[a-f\d]{40}$/);
      }
      assert.equal(job.steps.find(s => s.uses?.startsWith("pnpm/action-setup@"))?.with.version, "10.28.1");
      assert.ok(job.steps.some(s => s.run?.includes("--frozen-lockfile --ignore-scripts")));
    }
    if (name === "harness-check") continue;
    assert.deepEqual(Object.keys(w.on), ["pull_request"]);
    assert.deepEqual(Object.keys(w.jobs), [name]);
    filters.set(name, w.on.pull_request.paths);
  }
  // All filters are positive globs. PR changes accumulate across pushes.
  function check(files, expected) {
    const actual = conditional.filter(name => filters.get(name).some(glob => files.some(file => matchesGlob(file, glob))));
    assert.deepEqual(actual, expected, files.join(", "));
  }
  for (const name of conditional) check([`.github/workflows/${name}.yml`], [name]);
  check(["docs/example.md", ".steering/plan/design.md", "frontend/src/page.tsx", ".github/workflows/harness-check.yml"], []);
  check(["melta-ui/design/contracts/tokens.json"], ["melta-design"]);
  check(["workers-api/src/index.ts"], ["authz-db"]);
  check(["shared/document-sheet.ts"], ["authz-db"]);
  for (const path of ["workers-api/sql/schema/baseline.sql", "workers-api/scripts/reader-db-audit.mjs",
    "workers-api/test/schema-fingerprint.test.mjs", "workers-api/test/security-db-upgrade.test.mjs",
    "bin/save-schema-fingerprint", "bin/load-sql-schema", "bin/check-security-db-upgrade"]) {
    check([path, "frontend/src/page.tsx"], ["authz-db", "schema-fingerprint-pg17"]);
  }
  for (const path of ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc"]) check([path], conditional);
});

test("Dependabot targets phase2 and groups weekly non-major updates once per pnpm lockfile", () => {
  const { version, updates } = config("dependabot");
  assert.equal(version, 2);
  assert.deepEqual(updates.map(entry => entry.directory).sort(), ["/", "/melta-ui"]);
  for (const entry of updates) {
    assert.equal(entry["package-ecosystem"], "npm");
    assert.equal(entry["target-branch"], "integration/prod-phase2", entry.directory);
    assert.equal(entry.schedule.interval, "weekly");
    assert.ok(Object.values(entry.groups).some(g => g.patterns.includes("*")
      && g["update-types"].slice().sort().join() === "minor,patch"));
  }
});
