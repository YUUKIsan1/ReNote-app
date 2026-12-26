import { CalendarPlus, Check, Clock3, FileText, History, LockKeyhole, MapPin, Search, UsersRound } from "lucide-react"
import type { Sample } from "./preview-data"

export function Diff({ s }: { s: Sample }) {
  return <div className="grid gap-1 text-[13px]">
    {[[s.before, "−", "bg-status-failed/10 text-status-failed"], [s.after, "+", "bg-brand-muted text-brand-light"]].map(([line, sign, color]) =>
      <div key={sign} className={`flex gap-2 rounded px-2.5 py-2 ${color}`}><span className="font-mono">{sign}</span>{line}</div>)}
  </div>
}

export function Revision({ s }: { s: Sample }) {
  return <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
    <History size={15} /><span className="font-mono">06/10 · 10:24</span>
    <span className="rounded bg-hover px-2 py-1">{s.manual}</span>
  </div>
}

export function EventCard({ s, compact = false }: { s: Sample; compact?: boolean }) {
  return <div className="lp-inset">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex items-center gap-1 text-xs text-text-secondary"><UsersRound size={14} />{s.capacity}</span>
      <span className="rounded-full bg-brand-muted px-2.5 py-1 text-xs text-brand">{s.seats}</span>
    </div>
    <p className="mt-4 text-lg font-semibold">{s.event}</p>
    <p className="mt-2 flex items-center gap-2 text-text-secondary"><Clock3 size={15} />{s.date}</p>
    {!compact && <>
      <p className="mt-2 flex items-center gap-2 text-text-secondary"><MapPin size={15} />{s.place}</p>
      <span className="lp-mock-action mt-5"><CalendarPlus size={16} />{s.add}</span>
    </>}
  </div>
}

const levels = ["bg-hover", "bg-brand/20", "bg-brand/40", "bg-brand/65", "bg-brand"]

export function Heatmap({ s }: { s: Sample }) {
  return <div className="grid grid-flow-col grid-rows-5 gap-1" role="img" aria-label={s.activity}>
    {Array.from("024103413021032412343023103203103421003221312203441221303114042322143240443214032012241403", (level, i) =>
      <span key={i} className={`h-3 rounded-xs ${levels[Number(level)]}`} />)}
  </div>
}

export function Timer({ s }: { s: Sample }) {
  return <div className="flex flex-wrap items-center justify-center gap-4">
    <div className="relative grid size-32 place-items-center font-mono text-3xl tabular-nums">
      <svg viewBox="0 0 100 100" className="absolute inset-0 size-full -rotate-90 text-brand" fill="none" stroke="currentColor" aria-hidden>
        <circle cx="50" cy="50" r="47" strokeWidth="2" />
        <circle cx="50" cy="50" r="42" strokeWidth="3" strokeDasharray=".65 3.75" opacity=".5" />
        <circle cx="97" cy="50" r="2.6" fill="currentColor" />
      </svg>
      25:00
    </div>
    <span className="rounded-full border border-border-default bg-hover px-3 py-1.5 text-sm">{s.intention}</span>
  </div>
}

export function Query({ s }: { s: Sample }) {
  return <div className="flex items-center gap-3 border-b border-border-default pb-3 text-base">
    <Search className="text-text-secondary" size={17} />{s.query}
    <kbd className="ml-auto rounded border border-border-default px-2 font-mono text-sm text-text-secondary">⌘K</kbd>
  </div>
}

export function SearchPreview({ s }: { s: Sample }) {
  return <div className="lp-inset mx-auto my-auto w-full max-w-xl">
    <Query s={s} />
    <div className="my-4 flex flex-wrap gap-2 text-xs">
      {s.types.map((label, i) => <span className={`rounded-md px-2 py-1 ${i ? "bg-hover text-text-secondary" : "bg-brand-muted text-brand"}`} key={label}>{label}</span>)}
    </div>
    {s.matches.map(([prefix, suffix], i) => <div key={prefix} className="flex items-center gap-2 py-3">
      {i ? <Check size={16} /> : <FileText size={16} />}
      <span>{prefix}<mark className="bg-brand-muted text-brand-light">{s.query}</mark>{suffix}</span>
    </div>)}
    <div className="mt-2 rounded-lg bg-hover p-3">
      <div className="flex flex-wrap items-center gap-2"><LockKeyhole size={16} />{s.locked}<span className="ml-auto text-xs text-status-pending">{s.protected}</span></div>
      <p className="mt-2 text-xs text-text-secondary">{s.unlock}</p>
    </div>
  </div>
}
