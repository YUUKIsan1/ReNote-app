import { useState } from "react"
import { ArrowUpRight, CheckCheck, ChevronRight, CloudCheck, History, NotebookPen, RotateCcw, UsersRound } from "lucide-react"
import { MountainCover } from "./MountainCover"
import { Diff, EventCard, Heatmap, Revision, Timer } from "./PreviewDetails"
import type { Sample } from "./preview-data"

export function DocumentPreview({ s }: { s: Sample }) {
  const [restored, setRestored] = useState(false)
  return <div className="grid min-w-0 lg:grid-cols-[minmax(0,1fr)_18rem]">
    <div className="min-w-0 p-4 sm:p-7">
      <div className="mb-5 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
        <NotebookPen size={15} />{s.project}<ChevronRight size={13} />{s.title}
        <span className="ml-auto hidden items-center gap-1.5 sm:flex"><CloudCheck size={15} />{s.saved}</span>
      </div>
      <MountainCover />
      <p className="mt-5 text-2xl font-semibold tracking-tight sm:text-3xl">{s.title}</p>
      <p className="mt-4 font-semibold">{s.scene}</p>
      <p className="mt-2 leading-7 text-text-secondary">{s.draft}</p>
      <p className="mt-2 leading-7" aria-live="polite">{restored ? s.before : s.after}<span className="ml-0.5 border-l border-brand" /></p>
    </div>
    <div className="border-t border-border-default bg-card p-4 sm:p-5 lg:border-t-0 lg:border-l">
      <p className="mb-6 flex items-center gap-2 font-semibold"><History className="text-brand" size={17} />{s.history}</p>
      <Revision s={s} />
      <p className="mt-5 mb-2 text-xs text-text-secondary">{restored ? s.revised : s.diff}</p>
      {restored ? <p className="rounded bg-hover p-3">{s.before}</p> : <Diff s={s} />}
      <button className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-brand/30 bg-brand-muted px-2 text-brand hover:bg-hover"
        onClick={() => setRestored(!restored)}>
        <RotateCcw size={15} />{restored ? s.undo : s.restore}
      </button>
      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border-default pt-5 text-xs text-text-secondary">
        <History size={15} /><span className="font-mono">06/09 · 16:45</span>{s.manual}
      </div>
    </div>
  </div>
}

export function CalendarPreview({ s }: { s: Sample }) {
  return <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-center">
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <p className="text-xl font-semibold">{s.week}</p>
        <span className="flex items-center gap-2 text-xs text-brand"><UsersRound size={15} />{s.project} · {s.shared}</span>
      </div>
      <div className="grid grid-cols-7 gap-y-2 rounded-lg border border-border-default bg-card pb-3">
        {s.dates.map((day, i) => <span className="grid justify-items-center gap-1 border-b border-border-default py-3 text-xs text-text-secondary" key={i}>
          {day}<span className={`grid size-6 place-items-center rounded-full font-mono ${i === 2 ? "bg-brand text-brand-foreground" : ""}`}>{8 + i}</span>
        </span>)}
        {s.plans.map((label, i) => <span key={label} className={`rounded border-l-2 px-2 py-3 text-xs ${[
          "col-span-3 col-start-1 border-brand bg-brand-muted text-brand-light",
          "col-span-3 col-start-3 row-start-3 border-status-pending bg-status-pending/10 text-status-pending",
          "col-span-3 col-start-5 row-start-4 border-brand bg-brand-muted text-brand-light",
        ][i]}`}>{label}</span>)}
      </div>
    </div>
    <EventCard s={s} />
  </div>
}

export function ReviewPreview({ s }: { s: Sample }) {
  return <div className="grid gap-5">
    <div className="flex flex-wrap items-center gap-4">
      <span className="font-semibold">{s.week}</span>
      <span className="ml-auto rounded-md bg-brand-muted px-3 py-1.5 text-brand">{s.period[0]}</span>
      <span className="text-text-secondary">{s.period[1]}</span>
    </div>
    <div className="grid grid-cols-3 gap-1.5 sm:gap-4">
      {s.totals.map((label, i) => <div className="rounded-lg border border-border-default bg-card px-1 py-4 text-center sm:p-4" key={label}>
        <p className="text-xs text-text-secondary">{label}</p>
        <p className="mt-2 font-mono text-lg sm:text-2xl">{["12", s.time, s.days][i]}</p>
      </div>)}
    </div>
    <div className="lp-inset"><p className="mb-3 text-text-secondary">{s.activity}</p><Heatmap s={s} /></div>
    <span className="lp-mock-action justify-self-end">{s.convert}<ArrowUpRight size={15} /></span>
  </div>
}

export function FocusPreview({ s }: { s: Sample }) {
  return <div className="grid items-center gap-6 sm:grid-cols-2">
    <div className="mx-auto max-w-60"><Timer s={s} /></div>
    <div className="lp-inset">
      <p className="font-semibold">{s.members}</p>
      {s.people.map(([name, intention], i) => <div className="mt-4 flex items-center gap-3" key={name}>
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-muted text-brand">{name[0]}</span>
        <div className="grow">
          <div className="flex flex-wrap gap-2">{name} <span className="ml-auto font-mono text-text-secondary">{i ? "08:32" : "18:15"}</span></div>
          <p className="mt-1 text-xs text-text-secondary">{intention}</p>
        </div>
      </div>)}
    </div>
    <div className="border-t border-border-default pt-5 sm:col-span-2">
      <p className="mb-3 text-xs text-text-secondary">{s.timeline} · 10:15</p>
      <p className="flex items-center gap-2"><CheckCheck className="text-brand" size={16} />{s.log}</p>
      <p className="mt-1 pl-6 text-text-secondary">{s.note}</p>
    </div>
  </div>
}
