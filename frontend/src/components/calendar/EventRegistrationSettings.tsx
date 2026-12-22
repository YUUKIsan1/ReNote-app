"use client"

import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useEffect, useState } from "react"
import Link from "next/link"
import { Copy, Globe2, RefreshCw } from "lucide-react"
import { publicEventPath } from "@/lib/api/api-routing"
import { fetchRegistrationSettings, saveRegistrationSettings, type RegistrationSettings } from "@/lib/api/event-registration"
import { ApiException } from "@/lib/api/client"

const field = "h-11 w-full min-w-0 rounded-md border border-border-default bg-primary px-3 text-base text-text-primary focus:border-brand"
const stamp = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" })

export function EventRegistrationSettings({ id }: { id: string }) {
  const [saved, setSaved] = useState<RegistrationSettings | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [capacity, setCapacity] = useState("")
  const [location, setLocation] = useState("")
  const [onlineUrl, setOnlineUrl] = useState("")
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [pendingAction, setPendingAction] = useState<"save" | "refresh" | null>(null)
  const busy = pendingAction !== null
  const [revision, setRevision] = useState(0)

  function populate(data: RegistrationSettings) {
    setSaved(data)
    setEnabled(data.registration_enabled)
    setCapacity(data.capacity?.toString() ?? "")
    setLocation(data.location)
    setOnlineUrl(data.online_url)
  }

  useEffect(() => {
    let active = true
    fetchRegistrationSettings(id).then(data => {
      if (active) populate(data)
    }).catch(() => {
      if (active) setError("公開設定を取得できませんでした")
    })
    return () => { active = false }
  }, [id, revision])

  async function save() {
    setMessage("")
    setError("")
    if (capacity && !/^[1-9]\d*$/.test(capacity)) {
      setError("定員は1以上の整数で入力してください")
      return
    }
    setPendingAction("save")
    try {
      populate(await saveRegistrationSettings(id, {
        registration_enabled: enabled, capacity: capacity ? Number(capacity) : null,
        location, online_url: onlineUrl,
      }))
      setMessage(enabled ? "公開設定を保存しました" : "公開と申し込みを停止しました")
    } catch (reason) {
      setError(reason instanceof ApiException && reason.status === 422 ? reason.message : "公開設定を保存できませんでした")
    } finally { setPendingAction(null) }
  }

  const published = saved?.registration_enabled && saved.public_slug
  const path = published ? publicEventPath(published) : ""
  async function copy() {
    setError("")
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href)
      setMessage("公開URLをコピーしました")
    } catch {
      setMessage("")
      setError("コピーできませんでした。公開ページを開いてURLをコピーしてください")
    }
  }

  return (
    <section aria-label="公開イベント" className="mt-5 grid min-w-0 gap-3 border-t border-border-default pt-4 text-sm">
      {saved && <>
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" className="size-5 shrink-0 accent-brand" checked={enabled} disabled={busy}
            onChange={e => { setEnabled(e.target.checked); setMessage(""); setError("") }} />
          公開イベントとして申し込みを受け付ける
        </label>
        {enabled && <>
          <p className="text-xs leading-5 text-text-secondary">保存済みのタイトル・説明・日時、場所と主催者プロフィールがリンクを知る人に公開されます。予定の変更は先に保存してください。</p>
          <label className="grid min-w-0 gap-1">定員（空欄で制限なし）
            <input className={field} inputMode="numeric" value={capacity} maxLength={10} disabled={busy} onChange={e => setCapacity(e.target.value)} />
          </label>
          <label className="grid min-w-0 gap-1">場所
            <input className={field} placeholder="会場名、オンライン開催など" maxLength={300} value={location} disabled={busy} onChange={e => setLocation(e.target.value)} />
          </label>
          <label className="grid min-w-0 gap-1">オンライン参加用URL（申込者と主催者のみ）
            <input className={field} type="url" placeholder="https://" autoComplete="off" maxLength={2048} value={onlineUrl} disabled={busy} onChange={e => setOnlineUrl(e.target.value)} />
          </label>
        </>}
        {!enabled && published && <p>公開を停止しても、これまでの申し込みは残ります。</p>}
        {(enabled || published) && <button aria-busy={pendingAction === "save"} type="button" className={enabled ? "action-primary" : "action-danger"} disabled={busy} onClick={save}>
          <ActionLabel busy={pendingAction === "save"} pendingText="保存中…">{!enabled ? "公開を停止する" : published ? "公開設定を保存" : "保存して公開する"}</ActionLabel>
        </button>}
        {published && <div className="flex flex-wrap gap-2">
          <button type="button" className="action-secondary" onClick={copy}><Copy size={16} />公開URLをコピー</button>
          <a href={path} target="_blank" rel="noreferrer" className="action-secondary"><Globe2 size={16} />公開ページ</a>
        </div>}
        {saved.public_slug && <>
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">参加者 {saved.attendees.length}{saved.capacity ? `/${saved.capacity}` : ""}人</h3>
            <button aria-busy={pendingAction === "refresh"} type="button" disabled={busy} className="action-secondary" onClick={async () => {
              setPendingAction("refresh")
              try {
                const { attendees } = await fetchRegistrationSettings(id)
                setSaved({ ...saved, attendees })
                setError("")
              } catch { setError("参加者を取得できませんでした") }
              finally { setPendingAction(null) }
            }}><ActionLabel busy={pendingAction === "refresh"} pendingText="更新中…" icon={<RefreshCw size={14} />}>更新</ActionLabel></button>
          </div>
          <ul className="max-h-52 divide-y divide-border-default overflow-y-auto">
            {saved.attendees.map(person => <li key={person.username} className="grid gap-1 py-2">
              <Link className="break-all font-medium text-brand" href={`/u/${encodeURIComponent(person.username)}`}>
                {person.display_name} @{person.username}
              </Link>
              <time className="text-xs text-text-secondary" dateTime={person.registered_at}>{stamp.format(new Date(person.registered_at))}（日本時間）</time>
            </li>)}
          </ul>
        </>}
      </>}
      {message && <p role="status" className="text-brand">{message}</p>}
      {error && <p role="alert" className="text-status-failed">{error}</p>}
      {!saved && error && <button type="button" className="action-secondary" onClick={() => { setError(""); setRevision(v => v + 1) }}><RetryLabel /></button>}
    </section>
  )
}
