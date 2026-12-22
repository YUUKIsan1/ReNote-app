/** Initial content only. Keep existing rows visible during pagination. */
export function LoadingRows({
  label = "読み込み中…",
  rows = 3,
  className = "",
}: {
  label?: string
  rows?: number
  className?: string
}) {
  return (
    <div role="status" aria-busy="true" className={`w-full min-w-0 space-y-3 ${className}`}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="space-y-2 rounded-lg border border-border-default p-3 motion-safe:animate-pulse">
          <div className="h-3 w-2/3 rounded-full bg-text-muted/20" />
          <div className="h-2 w-2/5 rounded-full bg-text-muted/15" />
        </div>
      ))}
    </div>
  )
}
