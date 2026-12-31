"use client"

import { usageDeferredNotice, type UsageStatus } from "../../../../shared/ai-usage.ts"
import { tokyoDay } from "../../../../shared/task-line.ts"
import { DailyLimitNotice } from "@/components/common/DailyLimitNotice"
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { SheetOwner } from "@/components/sheets/SheetOwner"
import { apiFetchForOwner, readFreshBrowserSessionUserId } from "@/lib/api/client"
import { assistantCovered, invalidateAssistant, watchAssistant } from "@/lib/api/assistant-events"

export type Preference = { enabled: boolean; available: boolean; version: string | null }
type Request = Record<string, unknown>
export type Session = {
  owner: string
  preference: Preference | null
  online: boolean
  request: <T>(body: Request) => Promise<T>
}
const enabled = process.env.NEXT_PUBLIC_APP_AI_ENABLED === "true"

// A change of owner or a protection/lock signal destroys the entire result,
// including an open editor and pending callbacks. Nothing is persisted.
export function AssistantBoundary({
  children,
  usageOnly = false,
}: {
  usageOnly?: boolean
  children: (session: Session) => ReactNode
}) {
  if (usageOnly ? process.env.NEXT_PUBLIC_AI_USAGE_ENABLED !== "true" : !enabled) return null
  return (
    <SheetOwner>
      {(owner) => (
        <Lifetime key={owner} owner={owner} usageOnly={usageOnly}>
          {children}
        </Lifetime>
      )}
    </SheetOwner>
  )
}

function Lifetime({
  owner,
  children,
  usageOnly,
}: {
  usageOnly: boolean
  owner: string
  children: (session: Session) => ReactNode
}) {
  const [covered, setCovered] = useState(true)
  const [epoch, setEpoch] = useState(0)
  const [connection, setConnection] = useState({ online: true })
  useLayoutEffect(() => {
    function reset() {
      setCovered(assistantCovered())
      setEpoch((n) => n + 1)
    }
    // Only a hard boundary destroys the editor. A new connection aborts the
    // previous requests and invalidates all remote results, not local typing.
    const refresh = () => setConnection({ online: navigator.onLine !== false })
    const disconnect = () => setConnection({ online: false })
    reset()
    const unwatch = watchAssistant(reset, refresh)
    window.addEventListener("offline", disconnect)
    window.addEventListener("online", refresh)
    return () => {
      unwatch()
      window.removeEventListener("offline", disconnect)
      window.removeEventListener("online", refresh)
    }
  }, [])
  return covered ? null : (
    <Current key={epoch} owner={owner} connection={connection} usageOnly={usageOnly}>
      {children}
    </Current>
  )
}

type Connection = { online: boolean }
function Current({
  owner,
  children,
  connection,
  usageOnly,
}: {
  usageOnly: boolean
  owner: string
  children: (session: Session) => ReactNode
  connection: Connection
}) {
  const [session, setSession] = useState<Session & { connection: Connection }>()
  useLayoutEffect(() => {
    const controller = new AbortController()
    const online = connection.online && navigator.onLine !== false
    const request = async <T,>(body: Request) => {
      if (!online || assistantCovered() || controller.signal.aborted) throw Error("unavailable")
      const data = await apiFetchForOwner<T>(
        "/api/v1/app_ai",
        owner,
        {
          method: "POST",
          body: JSON.stringify(body),
          signal: controller.signal,
          cache: "no-store",
        },
        true,
      )
      if ((await readFreshBrowserSessionUserId()) !== owner || assistantCovered() || controller.signal.aborted)
        throw Error("stale")
      return data
    }
    void (usageOnly ? Promise.resolve(null) : request<Preference>({ action: "settings" }))
      .catch(() => null)
      .then((preference) => {
        if (!controller.signal.aborted) setSession({ owner, preference, online, request, connection })
      })
    return () => controller.abort()
  }, [owner, connection, usageOnly])
  if (!session) return null
  return children(session.connection === connection ? session : { ...session, online: false, preference: null })
}

export function AppAISettings() {
  return (
    <AssistantBoundary>
      {(session) => (
        <Settings key={session.preference?.version ?? String(session.preference?.enabled)} session={session} />
      )}
    </AssistantBoundary>
  )
}

function Settings({ session }: { session: Session }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const state = session.preference
  async function change(next: boolean) {
    if (!state || busy) return
    setBusy(true)
    try {
      await session.request({ action: "configure", enabled: next, version: state.version })
      invalidateAssistant()
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }
  return (
    <section
      className="space-y-3 rounded-xl border border-border-default bg-card p-4 text-sm"
      aria-labelledby="assistant-label"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-text-primary" id="assistant-label">
          アプリ内 AI
        </h2>
        {state && <span className="text-text-secondary">{state.enabled ? "オン" : "オフ"}</span>}
      </div>
      <p className="leading-6 text-text-secondary">
        一行入力の補助、資料の要約、次のタスクの提案を使えます。日付や記号の読み取りはオフでも使えます。
      </p>
      {confirming && (
        <p className="rounded-lg bg-secondary p-3 leading-6 text-text-primary">
          ボタンを押したときだけ、入力した一行、選んだ資料の本文や関連資料、タスクの状況や最近の記録を使います。保護した資料やその派生資料は使いません。入力と結果をモデルの学習に使わない基盤で処理します。
        </p>
      )}
      {(!state || !state.available) && (
        <p role="status">{session.online ? "現在は利用できません。" : "オフラインです。"}</p>
      )}
      {failed && (
        <p role="alert">
          変更を確認できません。
          <button className="underline" type="button" onClick={invalidateAssistant}>
            再読み込み
          </button>
        </p>
      )}
      {state && (state.enabled || state.available) && (
        <div className="flex flex-wrap gap-2">
          <button
            className="action-secondary min-h-11"
            type="button"
            disabled={busy}
            onClick={() => (state.enabled || confirming ? void change(!state.enabled) : setConfirming(true))}
          >
            {busy ? "変更中…" : state.enabled ? "オフにする" : confirming ? "同意してオンにする" : "オンにする"}
          </button>
          {confirming && (
            <button
              className="action-secondary min-h-11"
              type="button"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              キャンセル
            </button>
          )}
        </div>
      )}
    </section>
  )
}

type Source = { kind: "document" | "memo" | "task"; id: string; projectId: string | null }
type Suggestion = { id: string; title: string; reason: string }
type Output = UsageStatus & { items: (string | Suggestion)[]; stamp: string }

export function AppSummary({ owner, ...source }: Source & { owner?: string }) {
  return (
    <AssistantBoundary>
      {(session) =>
        session.online &&
        (!owner || owner === session.owner) && (
          <AssistantResult key={JSON.stringify(source)} session={session} target={{ action: "summary", ...source }} />
        )
      }
    </AssistantBoundary>
  )
}

export function AssistantResult({
  session,
  target,
}: {
  session: Session
  target: (Source & { action: "summary" }) | { action: "suggest"; projectId: string | null }
}) {
  const [state, setState] = useState<"idle" | "loading" | "failed" | Output>("idle")
  const current = useRef(0)
  const { preference, request } = session
  const summary = target.action === "summary"
  const payload = { ...target, version: preference?.version }
  async function check(stamp: string) {
    const result = await request<{ valid: boolean }>({ ...payload, check: stamp })
    if (!result.valid) throw Error("stale")
  }
  function close() {
    current.current++
    setState("idle")
  }
  async function show() {
    const n = ++current.current
    setState("loading")
    try {
      const submittedDay = tokyoDay()
      const result = await request<Output>(payload)
      if (n !== current.current) return
      await check(result.stamp)
      if (n === current.current) setState({ ...result, usage_day: result.usage_day ?? submittedDay })
    } catch {
      if (n === current.current) setState("failed")
    }
  }
  const verify = useEffectEvent(check)
  useEffect(() => {
    if (typeof state === "string") return
    const { stamp } = state
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        await verify(stamp)
        if (active) timer = setTimeout(refresh, 12000)
      } catch {
        if (active) setState("failed")
      }
    }
    timer = setTimeout(refresh, 12000)
    const expiry = setTimeout(close, 60000)
    return () => {
      active = false
      clearTimeout(timer)
      clearTimeout(expiry)
    }
  }, [state])
  if (!preference?.enabled || !preference.available || !session.online) return null
  return (
    <div className="my-2 min-w-0 space-y-2 text-sm">
      <button
        type="button"
        className="action-secondary min-h-11"
        aria-expanded={typeof state === "object"}
        onClick={() => (typeof state === "object" ? close() : void show())}
        disabled={state === "loading"}
      >
        {state === "loading"
          ? "確認中…"
          : typeof state === "object"
            ? "閉じる"
            : summary
              ? "要点を確認"
              : "次のタスクを提案"}
      </button>
      {state === "failed" && (
        <p className="text-text-secondary" role="alert">
          現在の内容を確認できません。設定や資料を確認して再度お試しください。
        </p>
      )}
      {typeof state === "object" && (
        <div className="space-y-2 rounded-xl border border-border-default bg-secondary p-3" aria-live="polite">
          <p className="text-xs text-text-secondary">
            {summary ? "保存済みの内容から抜粋" : "候補を選ぶとタスクを開きます。状態は変わりません。"}
          </p>
          {state.usage_limited ? (
            <DailyLimitNotice day={state.usage_day} className="text-sm text-text-primary" />
          ) : state.usage_deferred && (
            <p role="status" className="text-sm text-text-primary">{usageDeferredNotice}</p>
          )}
          {!state.items.length && <p>{summary ? "要約できる内容がありません。" : "対象のタスクがありません。"}</p>}
          {state.items.map((item, i) =>
            typeof item === "string" ? (
              <p key={i} className="break-words leading-6 text-text-primary">
                {item}
              </p>
            ) : (
              <a className="block rounded-lg bg-card p-3 hover:bg-hover" key={item.id} href={`/tasks/${item.id}`}>
                <span className="block break-words font-semibold text-brand">{item.title}</span>
                <span className="mt-1 block text-xs text-text-secondary">{item.reason}</span>
              </a>
            ),
          )}
        </div>
      )}
    </div>
  )
}
