"use client"

import { DailyLimitNotice } from "@/components/common/DailyLimitNotice"

import { useId, useState } from "react"
import { ChevronDown } from "lucide-react"
import { checkEntries, type DraftCheck } from "../../../../shared/draft-quality.ts"

export function DraftCheckBadge({ check }: { check?: DraftCheck }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  if (!check) return null
  const entries = checkEntries(check)
  const empty = check.state === "pending" ? "点検中" : check.state === "failed" ? "点検できませんでした" : "点検項目なし"
  const notice = check.usage_limited && <DailyLimitNotice day={check.usage_day} className="text-xs leading-5 text-text-secondary" />
  if (!entries.length) return <><p role="status" className="mt-2 text-xs leading-5 text-text-secondary">{empty}</p>{notice}</>
  const alerts = entries.some(item => item.verdict === "attention")
  const partial = entries.some(item => item.verdict === "unchecked")
  const label = alerts ? "注意あり" : partial ? entries.every(item => item.verdict === "unchecked") ? "未点検" : "一部未点検" : "OK"
  const tone = alerts ? "bg-status-pending/10 text-status-pending" : partial ? "bg-hover text-text-secondary" : "bg-status-success/10 text-status-success"
  return <div className="min-w-0">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
      className="inline-flex min-h-11 items-center rounded-md focus-visible:outline-2 focus-visible:outline-brand">
      <span className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${tone}`}>
        点検 {label}<ChevronDown aria-hidden className={`size-4 ${open ? "rotate-180" : ""}`} />
      </span>
    </button>
    {notice}
    <div id={id} hidden={!open} className="mb-2 rounded-lg border border-border-default bg-card p-3">
      <ul className="space-y-2 text-sm leading-5">
        {entries.map(({ label, verdict, reason }) => <li key={label}>
          <p className="flex flex-wrap justify-between gap-1 font-medium text-text-primary">
            {label}<span className={verdict === "attention" ? "text-status-pending" : "text-text-secondary"}>
              {verdict === "ok" ? "OK" : verdict === "attention" ? "注意" : "未点検"}
            </span>
          </p>
          {verdict !== "unchecked" && <p className="mt-0.5 text-text-secondary">{reason}</p>}
        </li>)}
      </ul>
      <p className="mt-3 text-xs leading-5 text-text-secondary">表示した項目のみの点検です。受け取る前に本文をご確認ください。</p>
    </div>
  </div>
}
