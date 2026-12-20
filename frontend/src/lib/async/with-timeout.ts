export class TimeoutError extends Error {
  constructor(message = "操作がタイムアウトしました") {
    super(message)
    this.name = "TimeoutError"
  }
}

/**
 * Rejects with TimeoutError when the promise does not settle within timeoutMs.
 * The wrapped promise keeps running in the background; callers should treat
 * a timed-out promise as abandoned.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message?: string,
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined

  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new TimeoutError(message)), timeoutMs)
  })

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId)
  })
}
