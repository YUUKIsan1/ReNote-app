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
  createBotConnection,
  revokeBotConnection,
  useBotConnection,
} from "../src/bot-connections.ts";
import {
  listBotConnections,
  browserBotAccount,
} from "../src/bot-management-db.ts";
import { botPasskeysFixtureSql, seedBotPasskeyProof } from "./helpers/bot-connection-fixture.mjs";
const sql = readFileSync(
  new URL("../sql/create-bot-connections-production.sql", import.meta.url),
  "utf8",
);
const lifecycle = readFileSync(
  new URL("../sql/product-events-lifecycle-production.sql", import.meta.url),
  "utf8",
);
export const setup = `DO $$ BEGIN IF to_regrole('renote_prod_workers_writer') IS NULL THEN CREATE ROLE renote_prod_workers_writer NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$; GRANT USAGE ON SCHEMA public TO renote_prod_workers_writer; GRANT SELECT ON users,withdrawn_users,withdrawal_storage_cleanups TO renote_prod_workers_writer;`;
test(
  "Bot management SQL lists and revokes only the browser owner and rejects account replacement",
  { skip: !authzDbUrl() },
  async (t) => {
    const { client } = await makeAuthzDb();
    t.after(async () => {
      await client.query("RESET ROLE");
      client.release();
    });
    await authzInitOnce(
      client,
      "public._bot_management_fixture",
      setup + "\n" + lifecycle + "\n" + sql + "\n" + botPasskeysFixtureSql,
    );
    const users = [];
    for (const name of ["bm_owner", "bm_other"]) {
      const id = await seedUser(client, name);
      const subject = (
        await client.query("SELECT supabase_id::text FROM users WHERE id=$1", [
          id,
        ])
      ).rows[0].supabase_id;
      users.push({
        id,
        session: {
          kind: "browser",
          subject,
          role: "authenticated",
          claims: {},
        },
      });
    }
    await client.query("SET ROLE renote_prod_workers_writer");
    const input = {
      passkeyProof: await seedBotPasskeyProof(client, users[0].session),
      clientId: "fixture-client",
      clientName: " Mu\u2028se\u2029\n\u202e" + "😀".repeat(70), redirectHost: "client.example",
      providerGrantId: crypto.randomUUID(),
      scopes: ["tasks:read"],
      expiresAt: new Date(Date.now() + 600000),
    };
    const id = await createBotConnection(client, users[0].session, input);
    assert.equal(
      await browserBotAccount(client, users[0].session),
      String(users[0].id),
    );
    assert.equal(
      (await listBotConnections(client, users[0].session)).connections[0].id,
      id,
    );
    assert.equal(
      (await listBotConnections(client, users[1].session)).connections.length,
      0,
    );
    const ownConnection = (await listBotConnections(client, users[0].session)).connections[0];
    assert.equal(ownConnection.client_name, 'Muse' + '😀'.repeat(60));
    assert.equal(ownConnection.redirect_host, 'client.example');
    assert.equal(await revokeBotConnection(client, users[1].session, id), null);
    await assert.rejects(
      createBotConnection(client, users[0].session, {
        ...input,
        expectedUserId: String(users[1].id),
      }),
    );
    const token = {
      connectionId: id,
      subject: users[0].session.subject,
      clientId: input.clientId,
      providerGrantId: input.providerGrantId,
      consentVersion: 1,
      expiresAt: Math.floor(Date.now() / 1000) + 300,
      scopes: ["tasks:read"],
    };
    await useBotConnection(client, token, ["tasks:read"], async () => {});
    assert.equal(
      (await revokeBotConnection(client, users[0].session, id)).providerGrantId,
      input.providerGrantId,
    );
    await assert.rejects(
      useBotConnection(client, token, ["tasks:read"], async () => {}),
    );
    assert.equal(
      (await listBotConnections(client, users[0].session)).connections[0]
        .status,
      "revoked",
    );
  },
);
