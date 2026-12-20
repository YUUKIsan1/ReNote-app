import { readFileSync } from "node:fs";
import { insertPasskey } from "../../src/bot-passkey-db.ts";

export const botPasskeysFixtureSql = readFileSync(
  new URL("../../sql/create-bot-passkeys.sql", import.meta.url), "utf8",
);

// SQL contract fixture only: represents a proof already verified by the consent DO.
// Production has no proof-free path. Crypto/ceremony verification has separate tests.
export async function seedBotPasskeyProof(client, session) {
  const rpID = "sql-fixture.example";
  const key = {
    id: crypto.randomUUID(),
    credentialId: Buffer.from(crypto.randomUUID()).toString("base64url"),
    publicKey: new Uint8Array([1, 2, 3]),
    counter: 0,
  };
  await insertPasskey(client, session.subject, rpID, key, null);
  // Synced authenticators may legitimately keep a zero counter. The DO owns one-use challenges.
  return { ...key, rpID, previousCounter: 0, newCounter: 0 };
}
