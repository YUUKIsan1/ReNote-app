/**
 * Soft fallback for page content in AppShell.
 * Prefer a content-shaped skeleton over a full-page progress bar so route
 * transitions don't feel like a blocking wait on top of client data fetches.
 */
export function RouteLoadingSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="mx-auto w-full max-w-[1120px] px-5 py-6 md:px-8"
      role="status"
    >
      <span className="sr-only">読み込み中</span>
      <div className="h-8 w-40 max-w-full animate-pulse rounded-md bg-card" />
      <div className="mt-3 h-4 w-64 max-w-full animate-pulse rounded-md bg-card/80" />
      <div className="mt-6 space-y-3">
        {[0, 1, 2].map((item) => (
          <div
            className="h-28 animate-pulse rounded-2xl border border-border-default bg-card"
            key={item}
          />
        ))}
      </div>
    </div>
  )
}
