"use client"

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react"
import { LockKeyhole, ShieldCheck } from "lucide-react"
import { notifyDocumentsChanged } from "@/lib/documents/events"
import { ActionLabel } from "@/components/common/ActionFeedback"
import type { BotTotpSetup } from "@/lib/bot/passkey-totp"
import { normalizeTotpCode, totpQrImageSource } from "@/lib/bot/passkey-totp-code"
import { ApiException, apiFetchForOwner, invalidateBrowserSessionCache, readFreshBrowserSessionUserId } from "@/lib/api/client"

export function useProtectionExpiry(until: number | undefined, refresh: () => void) {
  useEffect(() => {
    if (!until) return
    const check = () => { if (Date.now() >= until) refresh() }
    const timer = window.setTimeout(refresh, Math.max(0, until - Date.now()))
    window.addEventListener("pageshow", check)
    document.addEventListener("visibilitychange", check)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("pageshow", check)
      document.removeEventListener("visibilitychange", check)
    }
  }, [until, refresh])
}

type Props = {
  kind: "document" | "memo"
  id: string
  owner?: string
  menuAction?: Ref<() => void>
  enabled?: boolean
  lockedTitle?: string
  refresh: () => void
}

export function ContentProtection({ kind, id, owner, enabled, lockedTitle, refresh, menuAction }: Props) {
  const locked = lockedTitle !== undefined
  const needsLabel = !enabled && kind === "memo"
  const [label, setLabel] = useState("")
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [setup, setSetup] = useState<{ factor: BotTotpSetup; user: string }>()
  const [error, setError] = useState("")
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const qr = setup?.factor.mode === "enroll" ? totpQrImageSource(setup.factor.qrCode) : null
  const action = locked ? "認証アプリ（2FA）でロック解除" : enabled ? "保護を解除" : "暗号化して保護"

  async function prepare() {
    if (busy) return
    const operation = new AbortController()
    controller.current = operation
    setBusy(true)
    setError("")
    try {
      const { prepareBotTotp } = await import("@/lib/bot/passkey-totp")
      const user = owner ?? await readFreshBrowserSessionUserId()
      if (!user) throw new Error()
      const factor = await prepareBotTotp(user, operation.signal)
      setSetup({ factor, user })
    } catch {
      setError("認証アプリを準備できませんでした。再度お試しください。")
    } finally { setBusy(false) }
  }

  useImperativeHandle(menuAction, () => () => { void prepare() })
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (setup) form.current?.querySelector("input")?.focus()
  }, [setup])

  async function submit() {
    const signal = controller.current?.signal
    if (!setup || !signal || busy) return
    if (needsLabel && (!label.trim() || [...label.trim()].length > 60)) {
      setError("保護用のタイトルを1〜60文字で入力してください。")
      return
    }
    if (!normalizeTotpCode(code)) { setError("6桁のコードを入力してください。"); return }
    setBusy(true)
    setError("")
    let verified = false
    try {
      const { verifyBotTotp } = await import("@/lib/bot/passkey-totp")
      const auth = await verifyBotTotp(setup.user, setup.factor.factorId, code, signal)
      auth.dispose()
      verified = true
      invalidateBrowserSessionCache()
      signal.throwIfAborted()
      if (!locked) {
        const path = kind === "document" ? `/api/v1/documents/${id}/protection` : `/api/v1/memos/${id}/protection`
        await apiFetchForOwner(path, setup.user, {
          method: "POST", signal,
          body: JSON.stringify({ enabled: !enabled, protection_label: needsLabel ? label.trim() : undefined }),
        })
        if (kind === "document") {
          if (!enabled) clearDocumentDraft(id)
          notifyDocumentsChanged()
        }
      }
      refresh()
    } catch (e) {
      if (verified) setSetup(undefined)
      setError(e instanceof ApiException && e.status === 409 ? e.error.message : verified
        ? "保護の設定を変更できませんでした。" : "認証できませんでした。新しいコードをお試しください。")
    } finally { setCode(""); setBusy(false) }
  }

  if (menuAction && !enabled && !setup && !busy && !error) return null
  return <section aria-label="本文の保護" className={locked
    ? "mx-auto my-8 grid w-full max-w-md gap-4 rounded-xl border border-border-default bg-card p-4"
    : "my-3 grid min-w-0 gap-3"}>
    {locked && <h1 className="break-words text-xl font-semibold text-text-primary">{lockedTitle}</h1>}
    {enabled && <p className="flex items-center gap-2 text-sm text-brand">
      <LockKeyhole size={16} aria-hidden />{locked ? "本文は保護されています" : "保護中・一時的にロック解除済み"}
    </p>}
    {!setup ? menuAction ? (busy && <p role="status">準備中…</p>) : <button type="button" className="action-secondary max-w-full justify-self-start whitespace-normal" onClick={prepare} disabled={busy}>
      <ShieldCheck size={16} className="shrink-0" aria-hidden />
      <ActionLabel busy={busy} pendingText="準備中…">{action}</ActionLabel>
    </button> : <form ref={form} className="grid min-w-0 gap-3 rounded-lg border border-border-default bg-card p-3 text-sm"
      onSubmit={event => { event.preventDefault(); void submit() }}>
      <h2 className="font-semibold text-text-primary">{action}</h2>
      <p className="leading-6 text-text-secondary">{locked ? "認証から10分間、保護中の本文を開けます。" : enabled
        ? "解除すると本文が暗号化されずに保存されます。" : "タイトルは暗号化されません。機密情報は本文にのみ記入してください。"}</p>
      {needsLabel && <label>保護用のタイトル
        <input className="mt-1 min-h-11 w-full rounded-md border border-border-default bg-primary px-3 text-base"
          value={label} onChange={event => setLabel(event.target.value)} required />
      </label>}
      {setup.factor.mode === "enroll" && <>
        <p>認証アプリでQRコードを読み取り、2段階認証を登録してください。</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {qr && <img alt="認証アプリ登録用QRコード" src={qr} className="mx-auto w-40 max-w-full" />}
        <details><summary>手動で登録する</summary><code className="break-all">{setup.factor.secret}</code></details>
      </>}
      <label>認証アプリの6桁のコード
        <input className="mt-1 min-h-11 w-full rounded-md border border-border-default bg-primary px-3 text-base tracking-widest"
          inputMode="numeric" autoComplete="one-time-code" value={code} required onChange={event => setCode(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className="action-primary">
          <ActionLabel busy={busy} pendingText="認証中…">{locked ? "ロック解除" : enabled ? "解除する" : "保護する"}</ActionLabel>
        </button>
        <button type="button" className="action-secondary" disabled={busy}
          onClick={() => { setSetup(undefined); setCode(""); setLabel(""); setError("") }}>キャンセル</button>
      </div>
    </form>}
    {error && <p role="alert" className="text-sm text-status-failed">{error}</p>}
  </section>
}

export function clearDocumentDraft(id: string) {
  for (const storage of ["localStorage", "sessionStorage"] as const) {
    try { window[storage].removeItem(`renote:doc-draft:${id}`) } catch { /* Storage may be unavailable. */ }
  }
}
