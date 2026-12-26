export const iterations = 600_000
export type Pin = { salt: string; hash: string; digits: number; iterations: number }

export function validPin(value: string) {
  return /^[0-9]{4,6}$/.test(value)
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
}

async function derive(value: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(value), "PBKDF2", false, ["deriveBits"])
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: Uint8Array.from(atob(salt), c => c.charCodeAt(0)), iterations,
  }, key, 256))
}

export async function createPin(value: string): Promise<Pin> {
  if (!validPin(value)) throw new Error("Invalid PIN format")
  const salt = encode(crypto.getRandomValues(new Uint8Array(16)))
  return { salt, hash: encode(await derive(value, salt)), digits: value.length, iterations }
}

export async function matchesPin(value: string, pin: Pin) {
  if (!validPin(value) || pin.iterations !== iterations) return false
  const actual = await derive(value, pin.salt)
  const expected = atob(pin.hash)
  let difference = expected.length ^ actual.length
  for (let i = 0; i < actual.length; i++) difference |= expected.charCodeAt(i) ^ actual[i]
  return difference === 0
}
