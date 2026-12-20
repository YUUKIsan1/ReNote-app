import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import pg from "pg";
import { authzDbUrl } from "./helpers/authz-db.mjs";

// check 8 of sql/ci/security-exposure-check.sql must accept the
// Supabase-managed graphql / graphql_public schemas when they are inert
// (empty, or holding only the official disabled placeholder), and reject an
// installed pg_graphql, any relation, and any other routine. Every case runs
// in its own transaction and is rolled back, so the shared authz database is
// left untouched.
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const exposure = read("../sql/ci/security-exposure-check.sql");
const guard = exposure.match(/DO \$graphql_disabled\$[\s\S]*?END \$graphql_disabled\$;/)?.[0];
const stagingGate = read("./fixtures/graphql-disabled-check.sql");
const placeholderBody = read("./fixtures/official-graphql-placeholder-body.txt");
const PLACEHOLDER_SHA256 = "5a5a0d33767d2f238cba56551d9a9cccd8299228e1113cf21a44ab6932e78935";

const enabled = { skip: authzDbUrl() ? false : "AUTHZ_TEST_DATABASE_URL is not set" };
let client;
before(async () => {
  if (!authzDbUrl()) return;
  client = new pg.Client({ connectionString: authzDbUrl() });
  await client.connect();
});
after(async () => { if (client) await client.end(); });

const placeholder = (args = `"operationName" text DEFAULT NULL, query text DEFAULT NULL,
  variables jsonb DEFAULT NULL, extensions jsonb DEFAULT NULL`, body = placeholderBody) =>
  `CREATE OR REPLACE FUNCTION graphql_public.graphql(${args}) RETURNS jsonb LANGUAGE plpgsql AS $body$${body}$body$`;
const managedSchemas = "CREATE SCHEMA graphql_public; CREATE SCHEMA graphql;";

async function inTx(setup, fn) {
  await client.query("BEGIN");
  try {
    if (setup) await client.query(setup);
    await fn();
  } finally {
    await client.query("ROLLBACK");
  }
}
const passes = () => client.query(guard);
const rejects = (pattern) => assert.rejects(client.query(guard), pattern);

test("graphql guard: the block exists and the placeholder hash matches the staging gate", () => {
  assert.ok(guard, "DO $graphql_disabled$ block not found in security-exposure-check.sql");
  assert.doesNotMatch(exposure, /graphql schema exists/);
  const normalized = createHash("sha256").update(placeholderBody.replace(/\s+/g, "")).digest("hex");
  assert.equal(normalized, PLACEHOLDER_SHA256);
  assert.ok(guard.includes(PLACEHOLDER_SHA256));
  assert.ok(stagingGate.includes(PLACEHOLDER_SHA256));
});

test("graphql guard: passes on a database without the managed schemas (CI)", enabled, async () => {
  await inTx("DROP SCHEMA IF EXISTS graphql CASCADE; DROP SCHEMA IF EXISTS graphql_public CASCADE;", passes);
});

test("graphql guard: passes with empty managed schemas", enabled, async () => {
  await inTx(managedSchemas, passes);
});

test("graphql guard: passes with the official disabled placeholder", enabled, async () => {
  await inTx(managedSchemas + placeholder(), passes);
});

test("graphql guard: rejects a placeholder with a different body", enabled, async () => {
  await inTx(managedSchemas + placeholder(undefined,
    " BEGIN RETURN jsonb_build_object('data','unexpected'); END "),
  () => rejects(/unknown or active routine in managed graphql schemas/));
});

test("graphql guard: rejects a different signature, defaults or attributes", enabled, async () => {
  for (const setup of [
    // overload next to the official placeholder
    placeholder() + "; " + placeholder("q text"),
    // only a different signature
    placeholder("q text DEFAULT NULL, v jsonb DEFAULT NULL"),
    // non-trivial default
    placeholder(`"operationName" text DEFAULT CURRENT_USER, query text DEFAULT NULL,
      variables jsonb DEFAULT NULL, extensions jsonb DEFAULT NULL`),
    // SECURITY DEFINER
    placeholder() + "; ALTER FUNCTION graphql_public.graphql(text,text,jsonb,jsonb) SECURITY DEFINER",
    // pinned config
    placeholder() + "; ALTER FUNCTION graphql_public.graphql(text,text,jsonb,jsonb) SET search_path = ''",
    // same name in the other schema
    "CREATE FUNCTION graphql.graphql() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
    // any other routine
    "CREATE FUNCTION graphql_public.active() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
  ]) {
    await inTx(managedSchemas + setup, () => rejects(/unknown or active routine in managed graphql schemas/));
  }
});

test("graphql guard: rejects relations in either managed schema", enabled, async () => {
  for (const setup of [
    "CREATE TABLE graphql_public.sentinel(id integer)",
    "CREATE TABLE graphql.sentinel(id integer)",
    "CREATE VIEW graphql.v AS SELECT 1 AS x",
    "CREATE SEQUENCE graphql_public.s",
  ]) {
    await inTx(managedSchemas + placeholder() + "; " + setup,
      () => rejects(/unexpected relation in managed graphql schemas/));
  }
});

test("graphql guard: rejects an installed pg_graphql extension", enabled, async () => {
  // Vanilla PostgreSQL ships no pg_graphql; rename an existing extension row
  // inside the rolled-back transaction to exercise the pg_extension boundary.
  await inTx("UPDATE pg_catalog.pg_extension SET extname = 'pg_graphql' WHERE extname = 'plpgsql'",
    () => rejects(/pg_graphql extension is installed/));
  assert.equal((await client.query("SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'pg_graphql'")).rows[0].n, 0);
});
