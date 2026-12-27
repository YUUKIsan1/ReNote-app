import { useId } from "react"

// A small, self-contained print for the sample photo journal.
export function MountainCover() {
  const id = useId()
  return (
    <svg className="w-full rounded-lg" viewBox="0 0 640 178" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="var(--color-sidebar-active)" />
          <stop offset=".53" stopColor="var(--color-status-approved)" />
          <stop offset="1" stopColor="var(--color-status-pending)" />
        </linearGradient>
        <path id={id + "fir"} d="M0 0 -3 12 -1 11 -6 21 -2 19 -8 31 -3 29 -10 41 10 41 3 29 8 31 2 19 6 21 1 11 3 12Z" />
      </defs>
      <path fill={`url(#${id})`} d="M0 0H640V178H0Z" />
      <circle cx="430" cy="65" r="52" fill="var(--color-status-pending)" opacity=".18" />
      <circle cx="430" cy="65" r="29" fill="var(--color-text-primary)" />
      <g fill="var(--color-text-primary)" opacity=".45">
        <path d="m48 45 123-2 63 3zm300 15 40-2 84 2zm18 13 106-3 118 3zm-108 9 41-3 96 4z" />
      </g>
      <g fill="var(--color-sidebar-active)">
        <path opacity=".34" d="M0 83 70 66 171 101 239 80 251 83 308 58 340 73 360 68 394 86 412 81 458 92 555 56 640 84V178H0Z" />
        <path opacity=".65" d="M0 60 52 71 72 66 109 83 133 77 212 102 232 94 273 86 350 111 389 97 419 103 500 76 511 78 592 42 640 54V178H0Z" />
        <path d="M0 70 41 84 68 82 118 96 175 105 222 123 280 115 311 126 402 123 505 94 569 94 640 61V178H0Z" />
      </g>
      <path d="m262 39 6 3 5-4m8-7 4 2 4-3m-44 14 4 2 4-3" fill="none" stroke="var(--color-secondary)" strokeWidth="1.5" />
      <g fill="var(--color-secondary)">
        <path d="M0 100 Q118 107 267 158 Q395 170 640 93V178H0Z" />
        {Array.from({ length: 86 }, (_, i) => {
          const x = i * 8
          const y = 157 - Math.abs(x - 300) * .17
          const scale = .1 + ((i * 29) % 17) / 17 * (.25 + Math.abs(x - 300) / 260)
          return <use key={i} href={`#${id}fir`} transform={`translate(${x} ${y - 37 * scale}) scale(${scale})`} />
        })}
      </g>
    </svg>
  )
}
