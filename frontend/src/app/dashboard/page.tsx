"use client"

import { useEffect, useState } from "react"
import { BotInboxSection } from "@/components/dashboard/BotInboxSection"
import { HomeNotices } from "@/components/dashboard/HomeNotices"
import { ResumeCards } from "@/components/dashboard/ResumeCards"
import { fetchDashboardData, getEmptyDashboard, type DashboardData } from "@/lib/api/dashboard"
import { isBotInboxEnabled } from "@/lib/launch-flags"

// Home は「続きから」と「お知らせ」の2つだけ（）。モバイル縦画面で、開いてすぐ
// 中断した作業に戻れることを優先する。今日の予定・Task・Document、メモ入力、今日の記録、
// カスタマイズボードは Home から外し、それぞれの画面（Calendar / Task / Document / Memo /
// Journal）で使う。Home を開いたときの API は home/resume と
// dashboard?announcements_only=1 の2本だけ。lite=1 は古い Home の記録状況用に残す。
// NEXT_PUBLIC_BOT_INBOX_ENABLED === "true" のときだけ「朝の受け取り」が bot/inbox を1本足す。
export default function Home() {
  const [dashboard, setDashboard] = useState<DashboardData>(() => getEmptyDashboard())
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true

    fetchDashboardData({ announcementsOnly: true })
      .then((data) => {
        if (!active) return
        setDashboard(data)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (!active) return
        console.error("[dashboard] failed to load", error)
        setDashboard(getEmptyDashboard())
        setLoadError(error instanceof Error ? error.message : "読み込みに失敗しました")
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  return (
    <div className="relative mx-auto flex w-full max-w-[720px] flex-col px-4 pb-40 pt-5 sm:px-6 sm:pt-7 md:pb-16 lg:px-10 lg:pt-9">
      {loadError && (
        <div className="mb-4 rounded-md border border-status-failed/30 bg-status-failed/10 p-3 text-sm text-status-failed">
          {loadError}
        </div>
      )}
      {loading && (
        <p className="sr-only" aria-live="polite">
          読み込み中…
        </p>
      )}

      <h1 className="sr-only">ホーム</h1>

      {isBotInboxEnabled() && <BotInboxSection />}

      <ResumeCards />

      <HomeNotices announcements={dashboard.operator_announcements} loading={loading} />
    </div>
  )
}
