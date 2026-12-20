import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  makeAuthzDb,
  authzDbUrl,
  authzInitOnce,
  seedUser,
} from "./helpers/authz-db.mjs";
import {
  passkeySnapshot,
  insertPasskey,
  revokePasskey,
  consumePasskeyProof,
} from "../src/bot-passkey-db.ts";
const sql = readFileSync(
  new URL("../sql/create-bot-passkeys.sql", import.meta.url),
  "utf8",
);
const denied = [
  "anon",
  "authenticated",
  "service_role",
  "workers_reader",
  "renote_prod_workers_reader",
];
const writers = ["renote_workers_writer", "renote_prod_workers_writer"];
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${[...writers, ...denied].map((r) => `'${r}'`).join(",")}] LOOP IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$; GRANT USAGE ON SCHEMA public TO ${[...writers, ...denied].join(",")}; GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups TO ${writers.join(",")};`;
const rpID = "passkey.example";
async function context(t) {
  const { pool, client } = await makeAuthzDb();
  await authzInitOnce(
    client,
    "public._bot_passkeys_fixture",
    setup +
      "\n" +
      readFileSync(
        new URL(
          "../sql/create-bot-connections-production.sql",
          import.meta.url,
        ),
        "utf8",
      ) +
      "\n" +
      sql,
  );
  const id = await seedUser(client, "passkey_owner");
  const subject = (
    await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [id])
  ).rows[0].supabase_id;
  await client.query("SET ROLE renote_workers_writer");
  t.after(async () => {
    await client.query("RESET ROLE");
    client.release();
  });
  return { pool, client, id, subject };
}
const key = () => ({
  id: crypto.randomUUID(),
  credentialId: Buffer.from(crypto.randomUUID()).toString("base64url"),
  publicKey: new Uint8Array([1, 2, 3]),
  counter: 0,
});
test(
  "Bot passkeys SQL: private role grants, subject isolation, irreversible bootstrap and revocation",
  { skip: !authzDbUrl() },
  async (t) => {
    const { client, subject } = await context(t),
      first = key();
    assert.equal(
      (await passkeySnapshot(client, subject, rpID)).bootstrapped,
      false,
    );
    await insertPasskey(client, subject, rpID, first, null);
    let snapshot = await passkeySnapshot(client, subject, rpID);
    assert.equal(snapshot.bootstrapped, true);
    assert.equal(snapshot.keys.length, 1);
    assert.equal(
      (await passkeySnapshot(client, subject, "other.example")).keys.length,
      0,
    );
    await assert.rejects(insertPasskey(client, subject, rpID, key(), null));
    const proof = { ...first, rpID, previousCounter: 0, newCounter: 0 };
    await insertPasskey(client, subject, rpID, key(), proof);
    await revokePasskey(client, subject, rpID, first.id, proof);
    await assert.rejects(insertPasskey(client, subject, rpID, key(), proof));
    await client.query("BEGIN");
    await client.query("SELECT set_config('renote.bot_subject',$1,true)", [
      subject,
    ]);
    assert.equal(
      (
        await client.query(
          "UPDATE bot_passkey_credentials SET revoked_at=NULL WHERE id=$1",
          [first.id],
        )
      ).rowCount,
      0,
    );
    await client.query("COMMIT");
    for (const q of [
      "DELETE FROM bot_passkey_accounts",
      "UPDATE bot_passkey_accounts SET rp_id='evil'",
      "UPDATE bot_passkey_credentials SET public_key='x'",
    ])
      await assert.rejects(client.query(q), (e) => e.code === "42501");
    assert.equal(
      (await client.query("SELECT * FROM bot_passkey_credentials")).rowCount,
      0,
    );
    for (const role of denied) {
      await client.query("RESET ROLE");
      await client.query(`SET ROLE ${role}`);
      await assert.rejects(
        client.query("SELECT * FROM bot_passkey_credentials"),
        (e) => e.code === "42501",
      );
    }
  },
);
test(
  "Bot passkeys SQL: deleted account cascades keys/latch and counter races fail closed",
  { skip: !authzDbUrl() },
  async (t) => {
    const { client, subject, id } = await context(t),
      first = key();
    await insertPasskey(client, subject, rpID, first, null);
    const proof = { ...first, rpID, previousCounter: 0, newCounter: 1 };
    await client.query("BEGIN");
    await client.query("SELECT set_config('renote.bot_subject',$1,true)", [
      subject,
    ]);
    await consumePasskeyProof(client, subject, id, proof);
    await client.query("COMMIT");
    await client.query("BEGIN");
    await client.query("SELECT set_config('renote.bot_subject',$1,true)", [
      subject,
    ]);
    await assert.rejects(consumePasskeyProof(client, subject, id, proof));
    await client.query("ROLLBACK");
    await client.query("RESET ROLE");
    await client.query("DELETE FROM users WHERE id=$1", [id]);
    assert.equal(
      (
        await client.query(
          "SELECT * FROM bot_passkey_accounts WHERE user_id=$1",
          [id],
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await client.query(
          "SELECT * FROM bot_passkey_credentials WHERE user_id=$1",
          [id],
        )
      ).rowCount,
      0,
    );
    await client.query("SET ROLE renote_workers_writer");
    await assert.rejects(passkeySnapshot(client, subject, rpID));
  },
);

test(
  "Bot passkeys SQL: bootstrap reapply strips broad/table/column grants and preserves subject isolation",
  { skip: !authzDbUrl() },
  async (t) => {
    const { client, subject } = await context(t),
      first = key();
    await insertPasskey(client, subject, rpID, first, null);
    await client.query("RESET ROLE");
    await client.query(
      "GRANT ALL ON bot_passkey_accounts,bot_passkey_credentials TO renote_workers_writer; GRANT SELECT(public_key) ON bot_passkey_credentials TO authenticated; GRANT SELECT ON bot_passkey_credentials TO workers_reader; DROP POLICY IF EXISTS test_broad_passkeys ON bot_passkey_credentials; CREATE POLICY test_broad_passkeys ON bot_passkey_credentials FOR ALL TO PUBLIC USING(true) WITH CHECK(true)",
    );
    await client.query(sql);
    const otherId = await seedUser(client, "passkey_outsider");
    const otherSubject = (
      await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [
        otherId,
      ])
    ).rows[0].supabase_id;
    for (const role of writers) {
      await client.query(`SET ROLE ${role}`);
      const foreign = await passkeySnapshot(client, otherSubject, rpID);
      assert.equal(foreign.keys.length, 0);
      await client.query("RESET ROLE");
    }
    await client.query("SET ROLE renote_workers_writer");
    for (const q of [
      "DELETE FROM bot_passkey_accounts",
      "UPDATE bot_passkey_credentials SET credential_id='evil'",
    ])
      await assert.rejects(client.query(q), (e) => e.code === "42501");
    await client.query("RESET ROLE");
    for (const role of ["authenticated", "workers_reader"]) {
      await client.query(`SET ROLE ${role}`);
      await assert.rejects(
        client.query("SELECT public_key FROM bot_passkey_credentials"),
        (e) => e.code === "42501",
      );
      await client.query("RESET ROLE");
    }
  },
);

test("Bot passkeys: bootstrap/migration SQL stays identical", () => {
  assert.equal(
    sql,
    readFileSync(
      new URL("../sql/functions/bot_passkeys.sql", import.meta.url),
      "utf8",
    ),
  );
});

test(
  "Bot passkeys SQL: concurrent initial enrollments commit once and revoked proof cannot commit a Bot grant",
  { skip: !authzDbUrl() },
  async (t) => {
    const { client, pool, subject } = await context(t);
    const second = await pool.connect();
    try {
      await second.query("SET ROLE renote_workers_writer");
      const results = await Promise.allSettled([
        insertPasskey(client, subject, rpID, key(), null),
        insertPasskey(second, subject, rpID, key(), null),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      const current = await passkeySnapshot(client, subject, rpID);
      assert.equal(current.keys.length, 1);
      const first = current.keys[0],
        proof = { ...first, rpID, previousCounter: 0, newCounter: 0 };
      await revokePasskey(second, subject, rpID, first.id, proof);
      const { createBotConnection } = await import("../src/bot-connections.ts");
      const id = crypto.randomUUID();
      await assert.rejects(
        createBotConnection(
          client,
          { kind: "browser", subject, role: "authenticated", claims: {} },
          {
            id,
            clientId: "test-client",
            providerGrantId: crypto.randomUUID(),
            scopes: ["tasks:read"],
            expiresAt: new Date(Date.now() + 60000),
            passkeyProof: proof,
          },
        ),
      );
      await client.query("RESET ROLE");
      assert.equal(
        (await client.query("SELECT id FROM bot_connections WHERE id=$1", [id]))
          .rowCount,
        0,
      );
    } finally {
      await second.query("ROLLBACK");
      await second.query("RESET ROLE");
      second.release();
    }
  },
);
