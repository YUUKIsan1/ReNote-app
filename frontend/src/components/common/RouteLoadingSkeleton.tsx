/**
 * Soft fallback for page content in AppShell.
 * Prefer a content-shaped skeleton over a full-page progress bar so route
 * transitions don't feel like a blocking wait on top of client data fetches.
 */
export function RouteLoadingSkeleton({ label = "読み込み中" }: { label?: string }) {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="mx-auto w-full max-w-[1120px] px-5 py-6 md:px-8"
      role="status"
    >
      <span className="sr-only">{label}</span>
      <div className="h-8 w-40 max-w-full motion-safe:animate-pulse rounded-md bg-text-muted/20" />
      <div className="mt-3 h-4 w-64 max-w-full motion-safe:animate-pulse rounded-md bg-text-muted/15" />
      <div className="mt-6 space-y-3">
        {[0, 1, 2].map((item) => (
          <div
            className="h-28 motion-safe:animate-pulse rounded-2xl border border-border-default bg-card"
            key={item}
          />
        ))}
      </div>
    </div>
  )
}
