import { FileText, ListChecks, Sparkles } from "lucide-react"
import { MarkdownRenderer } from "@/components/markdown/MarkdownRenderer"
import type { PublicTemplate } from "@/lib/api/project-templates"

const heading = "mb-3 flex items-center gap-2 text-base font-semibold"
const panel = "divide-y divide-border-default rounded-xl border border-border-default bg-card"

export function TemplateContent({ template }: { template: Omit<PublicTemplate, "author"> & { author?: PublicTemplate["author"] } }) {
  const { title, description, category, tags, snapshot, author, clone_count } = template
  return (
    <article className="min-w-0 space-y-8 text-left [overflow-wrap:anywhere]">
      <header className="space-y-3">
        <p className="text-xs font-semibold tracking-widest text-brand">ReNote / Project テンプレート</p>
        <h1 className="text-2xl font-semibold leading-tight sm:text-3xl">{title}</h1>
        {description && <p className="whitespace-pre-wrap text-sm leading-6 text-text-secondary">{description}</p>}
        {(category || tags.length > 0) && (
          <div className="flex flex-wrap gap-2 text-xs text-brand">
            {category && <span className="rounded-full bg-brand-muted px-3 py-1">{category}</span>}
            {tags.map((tag, i) => <span className="py-1" key={i}>#{tag}</span>)}
          </div>
        )}
        <p className="flex flex-wrap justify-between gap-2 text-sm text-text-secondary">
          {author && <span>{author.display_name} @{author.username}</span>}
          <span>{clone_count} 回複製</span>
        </p>
      </header>
      {snapshot.tasks.length > 0 && <section>
        <h2 className={heading}><ListChecks aria-hidden size={18} />タスクの手順</h2>
        <ol className={panel}>
          {snapshot.tasks.map((task, i) => <li className="flex gap-3 p-4" key={i}>
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-muted text-sm font-semibold text-brand">{i + 1}</span>
            <div className="min-w-0">
              <h3 className="font-medium">{task.title}</h3>
              {task.description && <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-text-secondary">{task.description}</p>}
            </div>
          </li>)}
        </ol>
      </section>}
      {snapshot.documents.length > 0 && <section>
        <h2 className={heading}><FileText aria-hidden size={18} />ドキュメントの雛形</h2>
        <div className={panel}>
          {snapshot.documents.map((doc, i) => <details key={i} className="min-w-0 px-4">
            <summary className="min-h-12 cursor-pointer py-3 font-medium">{doc.title || "無題"}</summary>
            <div className="max-w-full overflow-x-auto pb-4">
              {doc.body ? <MarkdownRenderer markdown={doc.body} /> : <p className="text-sm text-text-muted">本文なし</p>}
            </div>
          </details>)}
        </div>
      </section>}
      {snapshot.ai_prompts.length > 0 && <section>
        <h2 className={heading}><Sparkles aria-hidden size={18} />AI依頼の型</h2>
        <div className={panel}>
          {snapshot.ai_prompts.map((item, i) => <div className="p-4" key={i}>
            <h3 className="font-medium">{item.title}</h3>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-text-secondary">{item.prompt}</p>
          </div>)}
        </div>
      </section>}
    </article>
  )
}
