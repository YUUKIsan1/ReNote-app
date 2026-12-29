"use client"

import { useEffect, useState } from "react"
import { RetryLabel } from "@/components/common/ActionFeedback"
import { TemplateControls } from "@/components/templates/TemplateControls"
import { readFreshBrowserSessionUserId } from "@/lib/api/client"
import { fetchDetachedTemplates, type TemplateSummary } from "@/lib/api/project-templates"

export function DetachedTemplates({ owner }: { owner: string }) {
  const [templates, setTemplates] = useState<TemplateSummary[] | "error">()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    fetchDetachedTemplates(owner, signal)
      .then(async items => {
        const current = await readFreshBrowserSessionUserId()
        if (!signal.aborted) setTemplates(current === owner ? items : "error")
      })
      .catch(() => { if (!signal.aborted) setTemplates("error") })
    return () => controller.abort()
  }, [owner, attempt])

  if (!templates) return <p role="status" className="text-sm text-text-secondary">テンプレートを確認しています…</p>
  if (templates === "error") return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-default bg-card p-4">
      <p role="alert" className="text-sm text-status-failed">テンプレートを読み込めませんでした。</p>
      <button className="action-secondary" type="button" onClick={() => {
        setTemplates(undefined)
        setAttempt(n => n + 1)
      }}><RetryLabel /></button>
    </div>
  )
  if (!templates.length) return null

  return (
    <section aria-labelledby="detached-templates" className="space-y-4">
      <h2 id="detached-templates" className="text-base font-semibold text-text-primary">削除したプロジェクトのテンプレート</h2>
      {templates.map(item => (
        <div key={item.public_slug} className="space-y-2">
          <h3 className="text-sm font-semibold text-text-primary [overflow-wrap:anywhere]">{item.title}</h3>
          <TemplateControls owner={owner} template={item} onChange={next => {
            setTemplates(rows => Array.isArray(rows) ? rows.flatMap(row => {
              if (row.public_slug !== item.public_slug) return [row]
              return next ? [{ ...row, is_published: next.is_published }] : []
            }) : rows)
          }} />
        </div>
      ))}
    </section>
  )
}
