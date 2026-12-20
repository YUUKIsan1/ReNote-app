import type { PoolClient } from "pg";
import { accountContext } from "./bot-connections.ts";
import { BotPasskeyError } from "./bot-passkey-auth.ts";
type Client = Pick<PoolClient, "query">;
export interface PasskeyRecord {
  id: string;
  credentialId: string;
  publicKey: Uint8Array;
  counter: number;
  createdAt?: string;
}
export interface PasskeyProof extends PasskeyRecord {
  rpID: string;
  previousCounter: number;
  newCounter: number;
}
export interface PasskeySnapshot {
  bootstrapped: boolean;
  keys: PasskeyRecord[];
  total: number;
}
async function transaction<T>(
  client: Client,
  subject: string,
  callback: (userId: string) => Promise<T>,
): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query(
      "SET LOCAL statement_timeout='2000ms'; SET LOCAL lock_timeout='2000ms'",
    );
    const id = await accountContext(client, subject, false);
    const result = await callback(id);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
async function snapshot(
  client: Client,
  subject: string,
  userId: string,
  rpID: string,
): Promise<PasskeySnapshot> {
  const latch = await client.query(
    "SELECT rp_id FROM bot_passkey_accounts WHERE user_id=$1::bigint AND supabase_subject=$2::uuid",
    [userId, subject],
  );
  const result = await client.query(
    `SELECT id::text,credential_id,public_key,counter,created_at,revoked_at FROM bot_passkey_credentials
    WHERE user_id=$1::bigint AND supabase_subject=$2::uuid AND rp_id=$3 ORDER BY id`,
    [userId, subject, rpID],
  );
  return {
    bootstrapped: Boolean(latch.rows[0]),
    total: result.rows.length,
    keys:
      latch.rows[0]?.rp_id === rpID
        ? result.rows
            .filter((r) => !r.revoked_at)
            .map((r) => ({
              id: r.id,
              credentialId: r.credential_id,
              publicKey: new Uint8Array(r.public_key),
              counter: Number(r.counter),
              createdAt: new Date(r.created_at).toISOString(),
            }))
        : [],
  };
}
export async function passkeySnapshot(
  client: Client,
  subject: string,
  rpID: string,
): Promise<PasskeySnapshot> {
  return transaction(client, subject, (id) =>
    snapshot(client, subject, id, rpID),
  );
}
/** Caller holds accountContext(..., false) and its transaction through the protected mutation. */
export async function consumePasskeyProof(
  client: Client,
  subject: string,
  userId: string,
  proof: PasskeyProof,
): Promise<void> {
  if (
    !proof ||
    !Number.isSafeInteger(proof.newCounter) ||
    proof.newCounter < 0 ||
    proof.newCounter > 0xffffffff ||
    !Number.isSafeInteger(proof.previousCounter) ||
    proof.previousCounter < 0 ||
    ((proof.previousCounter > 0 || proof.newCounter > 0) &&
      proof.newCounter <= proof.previousCounter)
  )
    throw new BotPasskeyError();
  const result = await client.query(
    `UPDATE bot_passkey_credentials SET counter=$1
    WHERE id=$2::uuid AND user_id=$3::bigint AND supabase_subject=$4::uuid AND rp_id=$5
      AND credential_id=$6 AND public_key=$7::bytea AND counter=$8 AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM bot_passkey_accounts a WHERE a.user_id=$3::bigint AND a.supabase_subject=$4::uuid AND a.rp_id=$5)
    RETURNING id`,
    [
      proof.newCounter,
      proof.id,
      userId,
      subject,
      proof.rpID,
      proof.credentialId,
      proof.publicKey,
      proof.previousCounter,
    ],
  );
  if (result.rowCount !== 1) throw new BotPasskeyError();
}
export async function insertPasskey(
  client: Client,
  subject: string,
  rpID: string,
  key: PasskeyRecord,
  proof: PasskeyProof | null,
): Promise<void> {
  await transaction(client, subject, async (userId) => {
    const current = await snapshot(client, subject, userId, rpID);
    if (
      current.keys.length >= 5 ||
      current.total >= 20 ||
      current.bootstrapped !== Boolean(proof)
    )
      throw new BotPasskeyError();
    if (proof) {
      if (proof.rpID !== rpID) throw new BotPasskeyError();
      await consumePasskeyProof(client, subject, userId, proof);
    } else {
      await client.query(
        "INSERT INTO bot_passkey_accounts(user_id,supabase_subject,rp_id) VALUES($1::bigint,$2::uuid,$3)",
        [userId, subject, rpID],
      );
    }
    await client.query(
      `INSERT INTO bot_passkey_credentials(id,user_id,supabase_subject,rp_id,credential_id,public_key,counter)
      VALUES($1::uuid,$2::bigint,$3::uuid,$4,$5,$6::bytea,$7)`,
      [
        key.id,
        userId,
        subject,
        rpID,
        key.credentialId,
        key.publicKey,
        key.counter,
      ],
    );
  });
}
export async function revokePasskey(
  client: Client,
  subject: string,
  rpID: string,
  id: string,
  proof: PasskeyProof,
): Promise<void> {
  await transaction(client, subject, async (userId) => {
    if (proof.rpID !== rpID) throw new BotPasskeyError();
    await consumePasskeyProof(client, subject, userId, proof);
    const result = await client.query(
      `UPDATE bot_passkey_credentials SET revoked_at=clock_timestamp()
      WHERE id=$1::uuid AND user_id=$2::bigint AND supabase_subject=$3::uuid AND rp_id=$4 AND revoked_at IS NULL RETURNING id`,
      [id, userId, subject, rpID],
    );
    if (result.rowCount !== 1) throw new BotPasskeyError();
  });
}
