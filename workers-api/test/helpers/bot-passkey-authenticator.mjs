// Software authenticator: real P-256 signatures, never a physical-device acceptance test.
import {
  generateKeyPairSync,
  createHash,
  randomBytes,
  sign,
} from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
export function authenticator(rpID = "passkey.example") {
  const origin = `https://${rpID}`,
    id = randomBytes(24).toString("base64url");
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = isoCBOR.encode(
    new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(Buffer.from(jwk.x, "base64url"))],
      [-3, new Uint8Array(Buffer.from(jwk.y, "base64url"))],
    ]),
  );
  const record = {
    id: crypto.randomUUID(),
    credentialId: id,
    publicKey: cose,
    counter: 0,
  };
  function data(options, type, changes) {
    return Buffer.from(
      JSON.stringify({
        type,
        challenge: options.challenge,
        origin: changes.origin ?? origin,
        crossOrigin: changes.crossOrigin ?? false,
      }),
    );
  }
  function authData(changes, flags) {
    const a = Buffer.alloc(37);
    createHash("sha256")
      .update(changes.rpID ?? rpID)
      .digest()
      .copy(a);
    a[32] = changes.flags ?? flags;
    a.writeUInt32BE(changes.counter ?? 0, 33);
    return a;
  }
  return {
    record,
    assertion(options, changes = {}) {
      const d = data(options, "webauthn.get", changes),
        a = authData(changes, 5);
      const sig = sign(
        "sha256",
        Buffer.concat([a, createHash("sha256").update(d).digest()]),
        privateKey,
      );
      if (changes.corrupt) sig[sig.length - 1] ^= 1;
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: d.toString("base64url"),
          authenticatorData: a.toString("base64url"),
          signature: sig.toString("base64url"),
        },
        clientExtensionResults: {},
      };
    },
    registration(options, changes = {}) {
      const d = data(options, "webauthn.create", changes),
        a = authData(changes, 0x45);
      const len = Buffer.alloc(2);
      len.writeUInt16BE(Buffer.from(id, "base64url").length);
      const att = isoCBOR.encode(
        new Map([
          ["fmt", "none"],
          ["attStmt", new Map()],
          [
            "authData",
            new Uint8Array(
              Buffer.concat([
                a,
                Buffer.alloc(16),
                len,
                Buffer.from(id, "base64url"),
                cose,
              ]),
            ),
          ],
        ]),
      );
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: d.toString("base64url"),
          attestationObject: Buffer.from(att).toString("base64url"),
          transports: ["internal"],
        },
        clientExtensionResults: {},
      };
    },
  };
}
export function storage() {
  const map = new Map();
  return {
    get: async (k) => structuredClone(map.get(k)),
    put: async (k, v) => map.set(k, structuredClone(v)),
    delete: async (k) => map.delete(k),
    map,
  };
}
