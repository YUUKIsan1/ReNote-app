import { ArrowRight, CheckCheck, ChevronDown, CloudCheck, FileDown, Fingerprint, LockKeyhole, WifiOff } from "lucide-react"
import { localeData, type Copy, type Locale } from "./locale-data"
import { samples, type Sample } from "./preview-data"
import { Diff, EventCard, Heatmap, Query, Revision, Timer } from "./PreviewDetails"

const categories = ["Project × Document", "Calendar × Event", "Journal × Review", "Channel", "AI × MCP", "Offline × Search"]

function Miniature({ index, s }: { index: number; s: Sample }) {
  switch (index) {
    case 0:
      return <div className="lp-inset grid gap-3"><Revision s={s} /><Diff s={s} /></div>
    case 1:
      return <EventCard s={s} compact />
    case 2:
      return <div className="lp-inset">
        <p className="mb-4 flex flex-wrap justify-between gap-2 text-xs text-text-secondary">{s.totals[1]} · {s.time}<span className="text-brand">{s.days}</span></p>
        <Heatmap s={s} />
      </div>
    case 3:
      return <Timer s={s} />
    case 4:
      return <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-4">
        {s.ai.map((step, i) => <div key={step} className="flex items-center gap-1.5 sm:gap-4">
          {i > 0 && <ArrowRight size={14} className="text-text-secondary" />}
          <span className={`rounded-lg border border-border-default px-2 py-3 text-xs sm:px-4 sm:text-sm ${i === 2 ? "bg-brand-muted text-brand" : "bg-secondary"}`}>{step}</span>
        </div>)}
      </div>
    default:
      return <div className="lp-inset">
        <Query s={s} />
        <div className="mt-4 flex flex-wrap justify-between gap-2 text-xs text-text-secondary">
          {s.recentQuery}<span className="flex items-center gap-1 text-brand"><CloudCheck size={15} />{s.synced}</span>
        </div>
      </div>
  }
}

export function Features({ locale }: { locale: Locale }) {
  const t = localeData[locale]
  return (
    <section id="features" className="lp-section">
      <p className="lp-caption">Features</p>
      <h2 className="lp-heading">{t.features}</h2>
      <div className="mt-9 grid gap-4 md:grid-cols-12">
        {t.pillars.map(([title, body], i) => (
          <article key={title} className={`flex min-w-0 flex-col rounded-2xl border border-border-default bg-card p-5 sm:p-8 ${[0, 3, 4].includes(i) ? "md:col-span-7" : "md:col-span-5"}`}>
            <p className="font-mono text-xs text-brand">{categories[i]}</p>
            <h3 className="mt-3 text-xl font-semibold tracking-tight text-balance sm:text-2xl">{title}</h3>
            <p className="mt-3 text-sm leading-7 text-pretty text-text-secondary">{body}</p>
            <div className="mt-auto grid min-h-48 content-center pt-6 text-sm">
              <Miniature index={i} s={samples[locale]} />
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

export function Story({ t }: { t: Copy }) {
  return <>
    <section className="lp-section border-y border-border-default" id="workflow">
      <p className="lp-caption">Workflow</p>
      <h2 className="lp-heading">{t.workflow}</h2>
      <ol className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
        {t.steps.map(([time, title, body], i) => <li key={time}>
          <div className="flex items-center gap-3 text-sm text-brand">
            <span className="font-mono tabular-nums">0{i + 1}</span><span className="h-px grow bg-border-default" />{time}
          </div>
          <h3 className="mt-4 text-lg font-semibold">{title}</h3>
          <p className="mt-2 text-sm leading-7 text-text-secondary">{body}</p>
        </li>)}
      </ol>
    </section>
    <section className="lp-section grid gap-8 border-b border-border-default lg:grid-cols-[2fr_3fr] lg:gap-20" id="trust">
      <div>
        <p className="lp-caption">Trust & privacy</p>
        <h2 className="lp-heading">{t.trust}</h2>
        <p className="mt-6 inline-flex items-center gap-2 font-mono text-sm text-brand"><CheckCheck size={16} />AES-256-GCM · 2FA</p>
      </div>
      <div className="grid gap-8">
        {t.safeguards.map(([title, body], i) => {
          const Icon = [LockKeyhole, Fingerprint, WifiOff, FileDown][i]
          return <div key={title} className="flex gap-4">
            <Icon className="mt-1 shrink-0 text-text-secondary" size={20} />
            <div>
              <h3 className="font-semibold">{title}</h3>
              <p className="mt-2 text-sm leading-7 text-text-secondary">{body}</p>
            </div>
          </div>
        })}
      </div>
    </section>
    <section className="lp-section mx-auto max-w-3xl" id="faq">
      <p className="lp-caption">FAQ</p>
      <h2 className="lp-heading">{t.faq}</h2>
      <div className="mt-8 divide-y divide-border-default border-y border-border-default">
        {t.questions.map(([question, answer]) => <details key={question} className="group">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-4 py-5 font-medium hover:text-brand">
            {question}<ChevronDown size={18} className="shrink-0 text-text-secondary transition-transform group-open:rotate-180" />
          </summary>
          <p className="pb-5 text-sm leading-7 text-text-secondary">{answer}</p>
        </details>)}
      </div>
    </section>
  </>
}
