export function PageLoading({ label = "読み込み中…" }: { label?: string }) {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="flex min-h-[40vh] w-full items-center justify-center px-6 py-16"
      role="status"
    >
      <div className="w-full max-w-64">
        <div
          aria-label={label}
          aria-valuemax={100}
          aria-valuemin={0}
          className="h-2 overflow-hidden rounded-full bg-border-default"
          role="progressbar"
        >
          <span aria-hidden className="app-loading-progress block h-full w-2/5 rounded-full bg-brand" />
        </div>
        <p className="mt-4 text-center text-sm font-semibold text-text-secondary">{label}</p>
      </div>
    </div>
  )
}
