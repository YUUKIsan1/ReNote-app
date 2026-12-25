import type { ReactNode } from "react"
import { RotateCw } from "lucide-react"

export function ActionSpinner() {
  return <span aria-hidden="true" className="size-4 shrink-0 rounded-full border-[1.5px] border-current border-r-transparent motion-safe:animate-spin" />
}

export function RetryLabel() {
  return <><RotateCw aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />もう一度試す</>
}

type ActionLabelProps = {
  busy: boolean
  children: string
  pendingText: string
  icon?: ReactNode
}

// Reserve the larger of the two labels in the same grid cell. The inactive
// text is only used for layout, never as part of the button's accessible name.
export function ActionLabel({ busy, children, pendingText, icon }: ActionLabelProps) {
  return (
    <span className="action-label" aria-live="polite" aria-atomic="true">
      <span aria-hidden="true" data-label={busy ? children : pendingText}>
        {(!busy || icon) && <span className="size-4 shrink-0" />}
      </span>
      <span>
        {busy ? <ActionSpinner /> : icon}
        {busy ? pendingText : children}
      </span>
    </span>
  )
}
