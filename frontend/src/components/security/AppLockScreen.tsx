import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Delete, Fingerprint, LockKeyhole } from "lucide-react"
import { signOutAndRedirect } from "@/lib/auth/sign-out-client"
import { verifyDevice } from "@/lib/auth/app-lock/biometric"
import type { LockView } from "@/lib/auth/app-lock/session"
import { checkPin, currentLock } from "@/lib/auth/app-lock/store"
import { useDeviceAuth, useWait } from "./lock-hooks"

const keyStyle = "grid h-[clamp(3rem,8dvh,4rem)] min-w-11 place-items-center rounded-2xl text-2xl tabular-nums hover:bg-hover active:bg-brand-muted focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"

export function AppLockScreen({ view }: { view: LockView }) {
  const { owner, lock, unlock } = view
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const [pin, setPin] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)
  const available = useDeviceAuth()
  const wait = useWait(lock?.until ?? 0)
  const disabled = !!wait || busy

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    modal.querySelector("h1")?.focus()
    return () => {
      request.current?.abort()
      modal.close()
    }
  }, [])

  async function verify(input?: string) {
    if (!lock || request.current || disabled) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError("")
    try {
      let valid = false
      if (input) valid = await checkPin(owner, lock.salt, input)
      else if (lock.credential) {
        valid = await verifyDevice(lock.credential, controller.signal)
        const latest = currentLock(owner, lock.salt)
        valid &&= latest.credential === lock.credential && latest.until <= Date.now()
      }
      if (!controller.signal.aborted && valid) unlock()
      else setError(input ? "PIN が違います。" : "PIN で解除してください。")
    } catch {
      setError(input ? "PIN を確認できませんでした。" : "PIN で解除してください。")
    } finally {
      request.current = null
      setBusy(false)
      setPin("")
    }
  }

  function enter(key: string) {
    if (disabled || forgot || !lock) return
    setError("")
    if (key === "Backspace") return setPin(pin.slice(0, -1))
    const next = pin + key
    setPin(next)
    if (next.length === lock.digits) void verify(next)
  }

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k")) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.key === "Escape" && !busy) setForgot(false)
      } else if (/^[0-9]$/.test(event.key) || event.key === "Backspace") {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!event.repeat) enter(event.key)
      }
    }
    window.addEventListener("keydown", keydown, true)
    return () => window.removeEventListener("keydown", keydown, true)
  })

  async function recover() {
    setBusy(true)
    try { await signOutAndRedirect("/", { redirectOnFailure: true }) }
    catch { setError("サインアウトできませんでした。"); setBusy(false) }
  }

  return <dialog ref={dialog} data-lock-screen role="dialog" aria-modal="true" aria-labelledby="lock-heading"
    onCancel={event => event.preventDefault()}
    className="fixed inset-0 z-[400] m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto overscroll-contain bg-primary text-text-primary">
    <div className="mx-auto flex min-h-full w-full max-w-sm flex-col items-center justify-center px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-center">
      <LockKeyhole aria-hidden className="mb-3 size-7 text-brand" />
      <h1 id="lock-heading" tabIndex={-1} className="text-xl font-semibold outline-none">{forgot ? "PIN を忘れた場合" : "アプリロック"}</h1>
      {forgot ? <div className="mt-6 grid gap-3">
        <p className="mb-3 text-left text-sm leading-6 text-text-secondary">サインアウトして再ログインすると、この端末のアプリロックを解除できます。端末に保存した未送信の変更は消えます。</p>
        <button type="button" className="action-danger" disabled={busy} onClick={recover}>サインアウトする</button>
        <button type="button" className="action-secondary" disabled={busy} onClick={() => setForgot(false)}>キャンセル</button>
        {error && <p role="alert">{error}</p>}
      </div> : <>
        {lock ? <>
          <p className="mt-2 text-sm text-text-secondary">PIN を入力してください</p>
          <div role="img" aria-label={lock.digits + "桁中" + pin.length + "桁を入力済み"} className="mt-6 flex gap-4">
            {Array.from({ length: lock.digits }, (_, i) => <span key={i} className={`size-3 rounded-full border ${i < pin.length ? "border-brand bg-brand" : "border-text-muted"}`} />)}
          </div>
          <div className="my-2 min-h-6 text-sm">
            {wait ? <p role="status" className="text-text-secondary">あと {wait} 秒で入力できます</p>
              : error ? <p role="alert" className="text-status-failed">{error}</p>
              : busy && <p role="status">確認中…</p>}
          </div>
          <div className="grid w-full max-w-[17rem] grid-cols-3 gap-2.5">
            {["1","2","3","4","5","6","7","8","9","0"].map(n =>
              <button type="button" key={n} className={keyStyle + " bg-card" + (n === "0" ? " col-start-2" : "")}
                disabled={disabled} onClick={() => enter(n)}>{n}</button>)}
            <button type="button" className={keyStyle} aria-label="1文字消す" disabled={disabled} onClick={() => enter("Backspace")}><Delete /></button>
          </div>
          {available && lock.credential && <button type="button" className="action-secondary mt-4" disabled={disabled} onClick={() => verify()}>
            <Fingerprint size={18} />生体認証で解除
          </button>}
        </> : <p role="alert" className="mt-4 text-sm">ロック設定を読み取れません。</p>}
        <button type="button" className="mt-4 min-h-11 px-4 text-sm text-text-secondary hover:text-text-primary focus-visible:outline-brand" disabled={busy}
          onClick={() => { setForgot(true); setPin(""); setError("") }}>PIN を忘れた場合</button>
      </>}
    </div>
  </dialog>
}
