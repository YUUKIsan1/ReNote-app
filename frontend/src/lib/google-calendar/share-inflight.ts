export type InflightBox<T> = { current: Promise<T> | null }

export function shareInflight<T>(box: InflightBox<T>, start: () => Promise<T>): Promise<T> {
  if (!box.current) {
    box.current = start().finally(() => {
      box.current = null
    })
  }
  return box.current
}
