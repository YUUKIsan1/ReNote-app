export function RevisionForm({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="mt-4 grid gap-2">
      <span className="text-xs font-semibold text-text-secondary">修正指示</span>
      <textarea
        className="min-h-24 resize-y rounded-md border border-border-default bg-primary px-3 py-2 text-sm leading-6 text-text-primary outline-none transition-colors placeholder:text-text-muted focus:border-brand/60"
        value={value}
        maxLength={600}
        placeholder="このセクションで直してほしい点を書く"
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="text-right text-[11px] text-text-muted tabular-nums">{value.length}/600</span>
    </label>
  )
}
