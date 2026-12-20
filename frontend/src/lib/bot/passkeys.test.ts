import assert from "node:assert/strict"
import test from "node:test"
import {
  authenticationOptions,
  creationOptions,
  encodeCredential,
  getPasskey,
  createPasskey,
} from "./passkeys.ts"
const b64 = (s: string) => Buffer.from(s).toString("base64url")
const input = {
  challenge: b64("challenge"),
  rpId: "app.example",
  allowCredentials: [{ type: "public-key", id: b64("key") }],
}
test("WebAuthn JSON converts challenge/user/credential IDs without changing signed bytes", () => {
  const auth = authenticationOptions(input as never)
  assert.equal(
    Buffer.from(auth.challenge as ArrayBuffer).toString(),
    "challenge",
  )
  assert.equal(
    Buffer.from(auth.allowCredentials![0].id as ArrayBuffer).toString(),
    "key",
  )
  const registration = creationOptions({
    challenge: input.challenge,
    rp: { id: "app.example", name: "ReNote" },
    user: { id: b64("owner"), name: "Bot", displayName: "Bot" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  } as never)
  assert.equal(
    Buffer.from(registration.user.id as ArrayBuffer).toString(),
    "owner",
  )
  const bytes = (s: string) => new Uint8Array(Buffer.from(s)).buffer
  const credential = {
    id: b64("key"),
    rawId: bytes("key"),
    type: "public-key",
    getClientExtensionResults: () => ({}),
    response: {
      clientDataJSON: bytes("client"),
      authenticatorData: bytes("auth"),
      signature: bytes("signature"),
      userHandle: null,
    },
  }
  const encoded = encodeCredential(credential as unknown as PublicKeyCredential)
  assert.equal(encoded.rawId, b64("key"))
  assert.equal(encoded.response.signature, b64("signature"))
  for (const invalid of ["", "*", "a".repeat(50000)])
    assert.throws(() =>
      authenticationOptions({ ...input, challenge: invalid } as never),
    )
})
test("native get/create receive required UV and abort; null/cancelled credentials never become verified booleans", async () => {
  const calls: unknown[] = []
  const original = globalThis.navigator
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      credentials: {
        get: async (options: unknown) => {
          calls.push(options)
          return null
        },
        create: async (options: unknown) => {
          calls.push(options)
          throw new DOMException("cancel", "NotAllowedError")
        },
      },
    },
  })
  try {
    await assert.rejects(
      getPasskey(input as never, new AbortController().signal),
    )
    await assert.rejects(
      createPasskey(
        {
          challenge: input.challenge,
          rp: { name: "ReNote" },
          user: { id: b64("owner"), name: "Bot", displayName: "Bot" },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        } as never,
        new AbortController().signal,
      ),
    )
    assert.equal(
      (calls[0] as CredentialRequestOptions).publicKey?.userVerification,
      "required",
    )
    assert.equal(
      (calls[1] as CredentialCreationOptions).publicKey?.authenticatorSelection
        ?.userVerification,
      "required",
    )
  } finally {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: original,
    })
  }
})
