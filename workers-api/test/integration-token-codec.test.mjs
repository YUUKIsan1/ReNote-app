import assert from "node:assert/strict";
import test from "node:test";
import { decryptIntegrationToken, encryptIntegrationToken } from "../src/integration-token-codec.ts";

const SECRET = "test-secret-key-base-for-workers-codec";
// PBKDF2-HMAC-SHA256 / AES-256-GCM / JSON string, matching Rails 8.1 load_defaults TokenEncryptor.
const RAILS_FIXTURE = "JVg0MQiJFEsTl0ofPHE+YVSmmt1d--AAECAwQFBgcICQoL--LWNAnmzN8DX7QVpNPdD40w==";

test("decrypts a Rails 8.1 TokenEncryptor fixture", async () => {
  assert.equal(await decryptIntegrationToken(RAILS_FIXTURE, SECRET), "google-access-token");
});

test("creates the exact Rails 8.1 token framing with a fixed IV", async () => {
  const iv = Uint8Array.from({ length: 12 }, (_, index) => index);
  assert.equal(await encryptIntegrationToken("google-access-token", SECRET, iv), RAILS_FIXTURE);
});

test("round-trips long UTF-8 tokens and rejects tampering or a wrong key", async () => {
  const plaintext = `長い-token-${"x".repeat(300)}`;
  const ciphertext = await encryptIntegrationToken(plaintext, SECRET);
  assert.equal(await decryptIntegrationToken(ciphertext, SECRET), plaintext);
  await assert.rejects(decryptIntegrationToken(`${ciphertext.slice(0, -1)}A`, SECRET), /Invalid integration token/);
  await assert.rejects(decryptIntegrationToken(ciphertext, "wrong-secret"), /Invalid integration token/);
});
