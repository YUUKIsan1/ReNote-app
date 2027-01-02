import { useEffect, useState } from "react"
import { canUseBiometrics } from "@/lib/auth/app-lock/biometric"

export function useDeviceAuth() {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let active = true
    void canUseBiometrics().then(ok => { if (active) setAvailable(ok) })
    return () => { active = false }
  }, [])
  return available
}

export function useWait(until: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!until) return
    const tick = () => {
      const current = Date.now()
      setNow(current)
      if (current >= until) clearInterval(timer)
    }
    const timer = window.setInterval(tick, 500)
    tick()
    return () => clearInterval(timer)
  }, [until])
  return Math.max(0, Math.ceil((until - now) / 1000))
}
