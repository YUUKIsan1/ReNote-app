/** Display only. Authorization and revocation must continue to use the full ID. */
export function botConnectionDisplayCode(id: string, ids: readonly string[]): string {
  const compact = (value: string) => value.replaceAll("-", "").toUpperCase()
  const value = compact(id)
  const others = ids.map(compact).filter(other => other !== value)
  let length = 8
  while (length < value.length && others.some(other => other.startsWith(value.slice(0, length)))) {
    length += 4
  }
  return value.slice(0, length).match(/.{1,4}/g)?.join("-") ?? "不明"
}
