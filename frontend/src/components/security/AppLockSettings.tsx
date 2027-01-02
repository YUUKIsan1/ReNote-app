import { useEffect, useRef, useState, type FormEvent } from "react"
import { Fingerprint, LockKeyhole } from "lucide-react"
import { canUseBiometrics, registerDevice } from "@/lib/auth/app-lock/biometric"
import { createPin, validPin } from "@/lib/auth/app-lock/pin"
import { minutes, type Delay } from "@/lib/auth/app-lock/policy"
import { pinConfigured } from "@/lib/auth/app-lock/session"
import { checkPin, currentLock, disableLock, enableLock, readLock, updateLock, watchLock, type LockSettings } from "@/lib/auth/app-lock/store"
import { useDeviceAuth, useWait } from "./lock-hooks"

type Action = "enable" | "change" | "disable" | "device"
const titles = { enable: "アプリロックをオン", change: "PIN を変更", disable: "アプリロックをオフ", device: "生体認証でも解除" }
const field = "mt-1 min-h-12 w-full rounded-lg border border-border-default bg-secondary px-3 text-base text-text-primary focus-visible:outline-2 focus-visible:outline-brand"

export function AppLockSettings({ owner }: { owner: string }) {
  const [lock, setLock] = useState<LockSettings | null>()
  const [error, setError] = useState(false)
  const [action, setAction] = useState<Action>()
  const available = useDeviceAuth()
  useEffect(() => {
    function refresh() {
      try { setLock(readLock(owner)) } catch { setError(true) }
    }
    refresh()
    return watchLock(owner, refresh)
  }, [owner])

  function changeDelay(delay: Delay) {
    if (!lock) return
    try { updateLock(owner, lock.salt, { delay }) } catch { setError(true) }
  }

  return <section className="mt-6 space-y-4 rounded-2xl border border-border-default bg-card p-4 sm:p-6" aria-labelledby="app-lock-title">
    <div className="flex items-center gap-2">
      <LockKeyhole size={18} className="text-brand" />
      <h2 id="app-lock-title" className="font-semibold">アプリロック</h2>
      {lock !== undefined && <span className={`ml-auto text-sm ${lock ? "text-brand" : "text-text-secondary"}`}>{lock ? "オン" : "オフ"}</span>}
    </div>
    <div className="space-y-2 text-sm leading-6 text-text-secondary">
      <p>この端末で、アプリを開いたときに PIN の入力を求めます。設定はこの端末にだけ保存されます。</p>
      <p>画面を隠す機能です。データは暗号化されず、端末の保存領域や開発者ツールからの閲覧は防げません。本文の暗号化保護は別に設定してください。</p>
    </div>
    {error ? <p role="alert" className="text-sm text-status-failed">この端末で設定を読み書きできません。</p>
      : lock === undefined ? null
      : action && (!!lock === (action !== "enable")) ?
        <PinForm key={action} action={action} lock={lock} owner={owner} close={() => setAction(undefined)} />
      : !lock ? <button type="button" className="action-primary w-full sm:w-auto" onClick={() => setAction("enable")}>{titles.enable}</button>
      : <>
        <label className="block text-sm">自動ロックまでの時間
          <select className={field} value={lock.delay} onChange={e => changeDelay(Number(e.target.value) as Delay)}>
            {minutes.map(n => <option key={n} value={n}>{n ? n + "分" : "すぐ"}</option>)}
          </select>
        </label>
        {available && <button className="action-secondary w-full" type="button" onClick={() => setAction("device")}>
          <Fingerprint size={18} />{lock.credential ? "生体認証をオフ" : titles.device}
        </button>}
        <div className="grid gap-3 sm:grid-cols-2">
          <button type="button" className="action-secondary" onClick={() => setAction("change")}>{titles.change}</button>
          <button type="button" className="action-secondary text-danger" onClick={() => setAction("disable")}>{titles.disable}</button>
        </div>
      </>}
  </section>
}

function PinForm({ action, lock, owner, close }: {
  action: Action; lock: LockSettings | null; owner: string; close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const request = useRef<AbortController | null>(null)
  const wait = useWait(lock?.until ?? 0)
  const newPin = action === "change" || action === "enable"
  const title = action === "device" && lock?.credential ? "生体認証をオフ" : titles[action]
  useEffect(() => () => request.current?.abort(), [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || wait) return
    const data = new FormData(event.currentTarget)
    const current = String(data.get("current") ?? "")
    const next = String(data.get("next") ?? "")
    if ((lock && !validPin(current)) || (newPin && !validPin(next))) return setError("PIN は4〜6桁の半角数字で入力してください。")
    if (newPin && next !== data.get("confirm")) return setError("確認用の PIN が一致しません。")
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError("")
    try {
      if (lock) {
        if (!await checkPin(owner, lock.salt, current)) return setError("現在の PIN が違います。")
        if (controller.signal.aborted) return
        currentLock(owner, lock.salt)
        if (action === "disable") disableLock(owner, lock.salt)
        if (action === "device") {
          if (!await canUseBiometrics()) return setError("この端末では生体認証を利用できません。")
          const credential = lock.credential ? undefined : await registerDevice(controller.signal)
          if (!controller.signal.aborted) updateLock(owner, lock.salt, { credential })
        }
        if (action === "change") {
          const pin = await createPin(next)
          if (controller.signal.aborted) return
          updateLock(owner, lock.salt, pin)
          pinConfigured(owner)
        }
      } else {
        await enableLock(owner, next, controller.signal)
        pinConfigured(owner)
      }
      close()
    } catch {
      setError(action === "device" ? "生体認証を設定できませんでした。PIN で解除できます。" : "設定を保存できませんでした。")
    } finally { setBusy(false) }
  }

  return <form className="grid gap-3 border-t border-border-default pt-4 text-sm" autoComplete="off" onSubmit={submit} noValidate>
    <h3 className="font-semibold">{title}</h3>
    {newPin && <p className="text-text-secondary">4〜6桁の半角数字を入力してください。6桁をおすすめします。</p>}
    {action === "device" && <p className="text-text-secondary">端末の認証を使って画面を開きます。アカウントの本人確認には使えません。</p>}
    {lock && <label>現在の PIN<input className={field} name="current" type="password" inputMode="numeric" autoComplete="off" /></label>}
    {newPin && <>
      <label>新しい PIN<input className={field} name="next" type="password" inputMode="numeric" autoComplete="off" /></label>
      <label>確認用の PIN<input className={field} name="confirm" type="password" inputMode="numeric" autoComplete="off" /></label>
    </>}
    {wait ? <p role="status">あと {wait} 秒で入力できます</p> : error && <p role="alert" className="text-status-failed">{error}</p>}
    <div className="grid gap-2 sm:grid-cols-2">
      <button type="submit" className={action === "disable" ? "action-danger" : "action-primary"} disabled={busy || !!wait}>{busy ? "確認中…" : title}</button>
      <button type="button" className="action-secondary" disabled={busy} onClick={close}>キャンセル</button>
    </div>
  </form>
}
