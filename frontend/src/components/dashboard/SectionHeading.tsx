import type { ReactNode } from "react"

interface Props {
  eyebrow: string
  title?: string
  action?: ReactNode
}

export function SectionHeading({ eyebrow, title, action }: Props) {
  return (
    <div className="flex items-end justify-between gap-4">
      <div>
        <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-brand/80">
          {eyebrow}
        </p>
        {title && (
          <h2 className="mt-1.5 text-lg font-medium tracking-[-0.025em] text-text-primary">
            {title}
          </h2>
        )}
      </div>
      {action}
    </div>
  )
}
