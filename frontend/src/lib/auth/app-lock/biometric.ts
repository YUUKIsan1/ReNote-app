export async function canUseBiometrics() {
  try {
    return window.isSecureContext && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch { return false }
}

const random = () => crypto.getRandomValues(new Uint8Array(32))
const idOf = (id: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(id)))

// A local screen gate only. No account identifier, server ceremony or shared passkey.
export async function registerDevice(signal: AbortSignal) {
  const key = await navigator.credentials.create({ signal, publicKey: {
    challenge: random(),
    rp: { name: "ReNote" },
    user: { id: random(), name: "ReNote App Lock", displayName: "ReNote アプリロック" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
  } }) as PublicKeyCredential | null
  if (!key?.rawId.byteLength || signal.aborted) throw new Error("Registration canceled")
  return idOf(key.rawId)
}

export function verifiedDevice(id: string, rawId: ArrayBuffer, data: ArrayBuffer) {
  const bytes = new Uint8Array(data)
  return idOf(rawId) === id && bytes.length >= 37 && (bytes[32] & 0x04) !== 0
}

export async function verifyDevice(id: string, signal: AbortSignal) {
  const assertion = await navigator.credentials.get({ signal, publicKey: {
    challenge: random(), userVerification: "required",
    allowCredentials: [{ type: "public-key", id: Uint8Array.from(atob(id), c => c.charCodeAt(0)), transports: ["internal"] }],
  } }) as PublicKeyCredential | null
  return !!assertion && !signal.aborted && verifiedDevice(id, assertion.rawId,
    (assertion.response as AuthenticatorAssertionResponse).authenticatorData)
}
