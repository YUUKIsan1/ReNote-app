import { Inbox } from "lucide-react"

export function InboxEmpty({
  title,
  description = "AI からのお知らせはここに届きます。",
}: {
  title: string
  description?: string
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border-default bg-card/40 px-6 py-16 text-center">
      <Inbox aria-hidden="true" className="h-8 w-8 text-text-muted" />
      <p className="mt-4 text-sm font-semibold text-text-primary">{title}</p>
      <p className="mt-1 text-xs text-text-secondary">{description}</p>
    </div>
  )
}
