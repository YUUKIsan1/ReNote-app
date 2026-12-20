import assert from "node:assert/strict";
import test from "node:test";
import { authzDbUrl, authzInitOnce, makeAuthzDb } from "./helpers/authz-db.mjs";

test("failed transactional authz initialization rolls back and releases its session lock",
  { skip: !authzDbUrl() }, async () => {
  const { pool, client } = await makeAuthzDb();
  try {
    const marker = "public._authz_init_lock_regression";
    await assert.rejects(
      authzInitOnce(client, marker, "BEGIN; SELECT 1 / 0; COMMIT;"),
      { code: "22012" },
    );
    assert.equal((await client.query("SELECT 1 AS value")).rows[0].value, 1);
    const waiter = await pool.connect();
    try {
      // Without a timeout a leaked lock hangs this test just like the CI job.
      await waiter.query("SET statement_timeout = '2s'");
      assert.equal(await authzInitOnce(waiter, marker, "SELECT 1"), true);
      assert.equal(await authzInitOnce(waiter, marker, "SELECT 1"), false);
    } finally {
      waiter.release(true);
    }
  } finally {
    client.release(true);
  }
});
