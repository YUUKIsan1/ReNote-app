export interface PasskeyList {
  bootstrapped: boolean
  keys: { id: string; created_at: string }[]
  can_add: boolean
  recovery_available: false
}
type JsonDescriptor = Omit<PublicKeyCredentialDescriptor, "id"> & {
  id: string
}
export type AuthenticationOptionsJSON = Omit<
  PublicKeyCredentialRequestOptions,
  "challenge" | "allowCredentials"
> & {
  challenge: string
  allowCredentials?: JsonDescriptor[]
}
export type CreationOptionsJSON = Omit<
  PublicKeyCredentialCreationOptions,
  "challenge" | "user" | "excludeCredentials"
> & {
  challenge: string
  user: Omit<PublicKeyCredentialUserEntity, "id"> & { id: string }
  excludeCredentials?: JsonDescriptor[]
}
export interface CredentialJSON {
  id: string
  rawId: string
  type: "public-key"
  response: {
    clientDataJSON: string
    attestationObject?: string
    authenticatorData?: string
    signature?: string
    userHandle?: string
    transports?: string[]
  }
  clientExtensionResults: AuthenticationExtensionsClientOutputs
}
export class PasskeyCancelledError extends Error {}
export function passkeysSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof PublicKeyCredential !== "undefined" &&
    typeof navigator.credentials?.get === "function" &&
    typeof navigator.credentials?.create === "function"
  )
}
function decode(value: string): ArrayBuffer {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,16384}$/.test(value))
    throw new Error("Invalid WebAuthn options")
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  ).buffer
}
function encode(value: ArrayBuffer): string {
  return btoa(
    Array.from(new Uint8Array(value), (b) => String.fromCharCode(b)).join(""),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}
export function authenticationOptions(
  options: AuthenticationOptionsJSON,
): PublicKeyCredentialRequestOptions {
  return {
    ...options,
    challenge: decode(options.challenge),
    allowCredentials: options.allowCredentials?.map((c) => ({
      ...c,
      id: decode(c.id),
    })),
    userVerification: "required",
  }
}
export function creationOptions(
  options: CreationOptionsJSON,
): PublicKeyCredentialCreationOptions {
  return {
    ...options,
    challenge: decode(options.challenge),
    user: { ...options.user, id: decode(options.user.id) },
    excludeCredentials: options.excludeCredentials?.map((c) => ({
      ...c,
      id: decode(c.id),
    })),
    authenticatorSelection: {
      ...options.authenticatorSelection,
      userVerification: "required",
    },
  }
}
/** Only serializes browser-provided bytes; all cryptographic checks happen on the server. */
export function encodeCredential(
  credential: PublicKeyCredential,
): CredentialJSON {
  if (
    credential.type !== "public-key" ||
    !(credential.rawId instanceof ArrayBuffer)
  )
    throw new Error("Invalid credential")
  const response = credential.response
  const json: CredentialJSON = {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: "public-key",
    response: { clientDataJSON: encode(response.clientDataJSON) },
    clientExtensionResults: credential.getClientExtensionResults(),
  }
  if ("attestationObject" in response) {
    const attestation = response as AuthenticatorAttestationResponse
    json.response.attestationObject = encode(attestation.attestationObject)
    if (typeof attestation.getTransports === "function")
      json.response.transports = attestation.getTransports()
  } else {
    const assertion = response as AuthenticatorAssertionResponse
    json.response.authenticatorData = encode(assertion.authenticatorData)
    json.response.signature = encode(assertion.signature)
    if (assertion.userHandle)
      json.response.userHandle = encode(assertion.userHandle)
  }
  return json
}
async function nativeCredential(
  operation: () => Promise<Credential | null>,
  signal: AbortSignal,
): Promise<CredentialJSON> {
  signal.throwIfAborted()
  try {
    const credential = await operation()
    signal.throwIfAborted()
    if (!credential) throw new PasskeyCancelledError()
    return encodeCredential(credential as PublicKeyCredential)
  } catch (error) {
    if (
      error instanceof DOMException &&
      ["NotAllowedError", "AbortError"].includes(error.name)
    )
      throw new PasskeyCancelledError()
    throw error
  }
}
export function getPasskey(
  options: AuthenticationOptionsJSON,
  signal: AbortSignal,
) {
  return nativeCredential(
    () =>
      navigator.credentials.get({
        publicKey: authenticationOptions(options),
        signal,
      }),
    signal,
  )
}
export function createPasskey(
  options: CreationOptionsJSON,
  signal: AbortSignal,
) {
  return nativeCredential(
    () =>
      navigator.credentials.create({
        publicKey: creationOptions(options),
        signal,
      }),
    signal,
  )
}
