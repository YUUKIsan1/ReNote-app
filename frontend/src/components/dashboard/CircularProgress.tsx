interface Props {
  value: number
  size?: number
  stroke?: number
  label?: string
}

export function CircularProgress({
  value,
  size = 120,
  stroke = 8,
  label,
}: Props) {
  const clamped = Math.max(0, Math.min(100, value))
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--color-border-default)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--color-brand)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-all duration-500 ease-out"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-light tabular-nums text-text-primary leading-none">
          {Math.round(clamped)}
          <span className="ml-0.5 text-base text-text-secondary">%</span>
        </span>
        {label && (
          <span className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-text-muted">
            {label}
          </span>
        )}
      </div>
    </div>
  )
}
