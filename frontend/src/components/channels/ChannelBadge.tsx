import Link from "next/link"
import { X } from "lucide-react"
import { CHANNEL_COLOR_CLASSES } from "@/lib/channel-colors"
import type { ChannelMini } from "@/types/channel"

export function ChannelBadge({
  channel,
  href,
  onRemove,
  size = "md",
}: {
  channel: ChannelMini
  href?: string
  onRemove?: () => void
  size?: "sm" | "md"
}) {
  const classes = CHANNEL_COLOR_CLASSES[channel.color]
  const sizeClass = size === "sm" ? "h-5 px-1.5 text-[11px]" : "h-6 px-2 text-xs"
  const content = (
    <>
      <span className={`h-1.5 w-1.5 rounded-full ${classes.dot}`} />
      <span className="truncate">#{channel.name}</span>
      {onRemove && (
        <button
          aria-label={`${channel.name} を外す`}
          className="ml-0.5 grid h-4 w-4 place-items-center rounded-full transition-colors hover:bg-white/10"
          onClick={(event) => {
            event.preventDefault()
            onRemove()
          }}
          type="button"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </>
  )

  if (href) {
    return (
      <Link
        href={href}
        className={`inline-flex max-w-full items-center gap-1 rounded-full border font-medium ${sizeClass} ${classes.badge}`}
      >
        {content}
      </Link>
    )
  }

  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-full border font-medium ${sizeClass} ${classes.badge}`}
    >
      {content}
    </span>
  )
}
