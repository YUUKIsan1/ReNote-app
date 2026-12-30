import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Entry point for the real-Postgres authorization tests. `node --test` forks
// one process per file, so this parent exports a shared per-invocation run id:
// helpers/authz-db.mjs folds it into the fixture fingerprint, which makes the
// first child that takes the advisory lock re-initialize the disposable
// database (wiping seeds left by earlier runs and re-applying the current
// fixture/policy SQL) while the other files in this run skip it. Run individual
// test files directly when debugging; use this runner for the complete suite
// to preserve its ordering and keep shared grants and policies isolated.
process.env.AUTHZ_TEST_RUN_ID ??= randomUUID();

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir)
  .filter((name) => /^(?:authz-.*|bot-oauth-runtime)\.test\.mjs$/.test(name))
  .map((name) => path.join(dir, name));
// The legacy audit migration tests deliberately replace CHECK predicates.
// Finish those before testing the new schema and public OAuth runtime.
for (const group of [
  files.filter(f => !/^(authz-refresh-reuse|bot-oauth-runtime|authz-bot-request-overnight|authz-bot-request-reviews|authz-bot-document-append|authz-bot-style|authz-document-review-shares)\.test\.mjs$/.test(path.basename(f))),
  files.filter(f => path.basename(f) === "authz-refresh-reuse.test.mjs"),
  files.filter(f => path.basename(f) === "bot-oauth-runtime.test.mjs"),
  // applies overnight SQL and legacy scope CHECKs; finish it before append grants exist.
  files.filter(f => path.basename(f) === "authz-bot-request-overnight.test.mjs"),
  // alters transition policies and reapplies legacy scope CHECKs, before append grants exist.
  files.filter(f => path.basename(f) === "authz-bot-request-reviews.test.mjs"),
  // extends the installed audit/receipt CHECKs after refresh reuse; keep it after the legacy CHECK tests.
  files.filter(f => path.basename(f) === "authz-bot-document-append.test.mjs"),
  // depends on both review and append SQL; installs its private read helpers last.
  files.filter(f => path.basename(f) === "authz-bot-style.test.mjs"),
  // Replaces the protection cleanup function after all legacy definitions.
  files.filter(f => path.basename(f) === "authz-document-review-shares.test.mjs"),
]) {
  if (!group.length) continue;
  // A fixture lock covers initialization, not the tests that use its schema.
  // Some files temporarily replace policies or revoke grants on shared tables.
  const result = spawnSync(process.execPath,["--experimental-strip-types","--test","--test-concurrency=1",...group],
    {stdio:"inherit",env:process.env});
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Reuse the owner contracts after installing both context migrations, with the
// semantic flag off. A fresh run ID isolates this schema from legacy fixtures.
const phase2 = spawnSync(process.execPath, [
  "--experimental-strip-types", "--test", "--test-concurrency=1",
  "--test-name-pattern=^(task history and conversations|document history and conversation|latest task draft|the owner's inbox|OK only records|document inbox keeps|.*: inbox lists|phase 2 )",
  path.join(dir,"authz-bot-requests.test.mjs"), path.join(dir,"authz-bot-request-reviews.test.mjs"),
], { stdio:"inherit", env:{ ...process.env, AUTHZ_TEST_RUN_ID:randomUUID(), AUTHZ_CONTEXT_SCHEMA:"phase2", CONTEXT_SEMANTIC_ENABLED:"false" } });
if (phase2.status !== 0) process.exit(phase2.status ?? 1);
