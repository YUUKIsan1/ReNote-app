"use client"

import { LoadingRows } from "@/components/common/LoadingRows"
import { ActionLabel, RetryLabel } from "@/components/common/ActionFeedback"
import { useEffect, useState } from "react"
import { Copy } from "lucide-react"
import { useConfirmDialog } from "@/components/common/ConfirmDialogProvider"
import { getCalendarInvite, createCalendarInvite, revokeCalendarInvite, calendarMembers, removeCalendarMember, type CalendarMember } from "@/lib/api/calendar"
import type { CalendarList } from "@/types/calendar"

export function CalendarSharing({ list, onLeft, onChange }: {
  list: CalendarList
  onLeft: (replacement: CalendarList) => void
  onChange: (updated: CalendarList) => void
}) {
  const confirm = useConfirmDialog()
  const owner = list.role === "owner"
  const [members, setMembers] = useState<CalendarMember[] | null>(null)
  const [hasLink, setHasLink] = useState(false)
  const [pendingAction, setPendingAction] = useState<"copy" | "revoke" | "remove" | null>(null)
  const busy = pendingAction !== null
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)
  const member = members?.find(person => person.role === "member")
  const partner = owner ? member : members?.find(person => person.role === "owner")

  useEffect(() => {
    let active = true
    Promise.all([calendarMembers(list.id), owner ? getCalendarInvite(list.id) : null])
      .then(([data, link]) => {
        if (!active) return
        setMembers(data.members)
        setHasLink(Boolean(link?.invite))
      })
      .catch(() => {
        if (active) setError("共有状況を確認できませんでした。")
      })
    return () => { active = false }
  }, [list.id, owner, revision])

  async function run(kind: NonNullable<typeof pendingAction>, action: () => Promise<void>) {
    if (busy) return
    setPendingAction(kind)
    setNotice("")
    setError("")
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "操作できませんでした。")
    } finally {
      setPendingAction(null)
    }
  }

  async function copyLink() {
    const url = createCalendarInvite(list.id).then(({ invite }) => {
      if (!invite) throw new Error("リンクを作成できませんでした。")
      setHasLink(true)
      return `${window.location.origin}/calendar-list-invites/${invite.token}`
    })
    // Safari requires clipboard.write during the tap, before the request completes.
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": url.then(value => new Blob([value], { type: "text/plain" })),
        })])
      } else {
        await navigator.clipboard.writeText(await url)
      }
    } catch {
      await url
      throw new Error("コピーできませんでした。ブラウザのクリップボード設定を確認してください。")
    }
    setNotice("招待リンクをコピーしました")
  }

  async function revoke() {
    if (!await confirm({
      title: "招待リンクを無効にしますか？",
      description: "今のリンクからは参加できなくなります。参加済みの相手との共有は続きます。",
      confirmLabel: "無効にする",
    })) return
    await revokeCalendarInvite(list.id)
    setHasLink(false)
    setNotice("招待リンクを無効にしました")
  }

  async function remove() {
    if (!member || !await confirm({
      title: owner ? "メンバーを外しますか？" : "この予定ラベルから退出しますか？",
      description: "共有を終了し、招待リンクを無効にします。メンバーが作成した予定は本人のラベルに移ります。",
      confirmLabel: owner ? "メンバーを外す" : "退出する",
    })) return
    const result = await removeCalendarMember(list.id, member.id)
    if (result.replacement_list) {
      onLeft({ ...result.replacement_list, role: "owner", shared: false })
    } else {
      setHasLink(false)
      setMembers(current => current?.filter(person => person.role === "owner") ?? null)
      onChange({ ...list, shared: false })
      setNotice("共有を終了しました")
    }
  }

  return (
    <section className="grid gap-3 bg-primary px-4 py-4 text-sm text-text-secondary" aria-label="共有設定">
      {members ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-all font-semibold text-text-primary">
              {partner ? `@${partner.username}${owner ? "" : "（オーナー）"}` : "自分のみ"}
            </span>
            <span className="shrink-0 tabular-nums">{members.length}/2人</span>
          </div>
          <p className="leading-6">
            {member ? "共有中です。無料で共有できるのは2人までです。" :
              "リンクから1人が参加できます。このラベルの過去と今後の予定は、非公開でもタイトルと説明が相手に見えます。"}
          </p>
          {owner && !member && (
            <button aria-busy={pendingAction === "copy"} className="action-secondary"
              disabled={busy} onClick={() => run("copy", copyLink)} type="button">
              <ActionLabel busy={pendingAction === "copy"} pendingText="コピー中…" icon={<Copy aria-hidden className="h-4 w-4" />}>招待リンクをコピー</ActionLabel>
            </button>
          )}
          {owner && hasLink && (
            <button aria-busy={pendingAction === "revoke"} className="action-danger" disabled={busy} onClick={() => run("revoke", revoke)} type="button">
              <ActionLabel busy={pendingAction === "revoke"} pendingText="解除中…">招待リンクを無効にする</ActionLabel>
            </button>
          )}
          {member && (
            <button aria-busy={pendingAction === "remove"} className="action-danger" disabled={busy} onClick={() => run("remove", remove)} type="button">
              <ActionLabel busy={pendingAction === "remove"} pendingText="処理中…">{owner ? "メンバーを外す" : "退出"}</ActionLabel>
            </button>
          )}
        </>
      ) : !error && <LoadingRows label="共有状況を確認しています…" rows={1} />}
      {error && <div role="alert">
        <p className="text-status-failed">{error}</p>
        <button className="action-secondary" onClick={() => { setError(""); setRevision(n => n + 1) }} type="button"><RetryLabel /></button>
      </div>}
      <p role="status" className="text-brand empty:hidden">{notice}</p>
    </section>
  )
}
