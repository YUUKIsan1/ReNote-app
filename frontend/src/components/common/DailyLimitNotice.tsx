"use client"

import { useEffect, useState } from "react"
import { usageNotice } from "../../../../shared/ai-usage.ts"
import { tokyoDay } from "../../../../shared/task-line.ts"

// Only the notice expires. A suspended tab can miss the midnight timer.
export function useCurrentUsageDay(day?: string) {
  const [expired, setExpired] = useState<string>()
  const visible = !!day && expired !== day && day === tokyoDay()
  useEffect(() => {
    if (!visible) return
    const expire = () => { if (day !== tokyoDay()) setExpired(day) }
    const timer = setTimeout(expire, Math.max(0, Date.parse(day + "T15:00:00Z") - Date.now()))
    window.addEventListener("pageshow", expire)
    window.addEventListener("focus", expire)
    document.addEventListener("visibilitychange", expire)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("pageshow", expire)
      window.removeEventListener("focus", expire)
      document.removeEventListener("visibilitychange", expire)
    }
  }, [day, visible])
  return visible
}

export function DailyLimitNotice({ day, className = "text-sm leading-6 text-text-secondary" }: {
  day?: string
  className?: string
}) {
  return useCurrentUsageDay(day) ? <p role="status" className={className}>{usageNotice}</p> : null
}
