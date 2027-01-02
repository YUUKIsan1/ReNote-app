import { useRef, useState, type KeyboardEvent } from "react"
import { BookOpen, CalendarDays, ChartNoAxesColumn, FileText, FolderKanban, Hash, House, Inbox, PanelLeft, Search, Timer, LockKeyhole } from "lucide-react"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { localeData, stages, type Locale, type Stage } from "./locale-data"
import { samples, type Sample } from "./preview-data"
import { CalendarPreview, DocumentPreview, FocusPreview, ReviewPreview } from "./PreviewScreens"
import { SearchPreview } from "./PreviewDetails"

const screens = {
  document: { icon: FileText, content: DocumentPreview, nav: 1 },
  calendar: { icon: CalendarDays, content: CalendarPreview, nav: 2 },
  review: { icon: ChartNoAxesColumn, content: ReviewPreview, nav: 3 },
  focus: { icon: Timer, content: FocusPreview, nav: 4 },
  search: { icon: LockKeyhole, content: SearchPreview, nav: -1 },
}

function Sidebar({ s, active }: { s: Sample; active: Stage }) {
  return (
    <div className="hidden border-r border-border-default bg-sidebar-bg p-3 text-[13px] text-text-secondary md:block">
      {s.nav.map((label, i) => {
        const Icon = [House, FolderKanban, CalendarDays, BookOpen, Hash][i]
        return <div key={label} className={`mb-1 flex items-center gap-3 rounded-lg px-3 py-2.5 ${screens[active].nav === i ? "bg-sidebar-active text-brand" : ""}`}><Icon size={16} />{label}</div>
      })}
      <p className="mx-3 mt-6 mb-2 border-t border-border-default pt-6 text-xs">{s.recent}</p>
      {s.files.map(name => <div key={name} className="flex items-center gap-2 px-3 py-2 text-xs"><FileText size={14} />{name}</div>)}
    </div>
  )
}

export function Workspace({ locale }: { locale: Locale }) {
  const t = localeData[locale]
  const s = samples[locale]
  const [active, setActive] = useState<Stage>("document")
  const tabs = useRef<HTMLDivElement>(null)

  function navigate(e: KeyboardEvent, index: number) {
    const last = stages.length - 1
    const next = {
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1,
      Home: 0,
      End: last,
    }[e.key]
    if (next === undefined) return
    e.preventDefault()
    setActive(stages[next])
    tabs.current?.querySelectorAll("button")[next].focus()
  }

  return (
    <section aria-label={t.preview} className="mt-12 sm:mt-16">
      <div ref={tabs} role="tablist" aria-label={t.preview} className="mx-auto mb-4 grid max-w-lg grid-cols-5 gap-1 sm:mb-5 lg:flex lg:max-w-none lg:justify-center lg:gap-2">
        {stages.map((key, index) => {
          const Icon = screens[key].icon
          return <button key={key} role="tab" id={`tab-${key}`} aria-controls={`panel-${key}`} aria-label={t.tabs[key]}
            aria-selected={active === key} tabIndex={active === key ? 0 : -1}
            onClick={() => setActive(key)} onKeyDown={e => navigate(e, index)}
            className="flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg border border-transparent py-2 text-xs text-text-secondary transition-colors hover:bg-hover aria-selected:border-brand/25 aria-selected:bg-brand-muted aria-selected:text-brand lg:flex-row lg:gap-2 lg:px-4 lg:text-sm">
            <Icon size={17} aria-hidden /><span className="lg:hidden">{t.short[key]}</span><span className="hidden lg:inline">{t.tabs[key]}</span>
          </button>
        })}
      </div>
      <div className="lp-frame rounded-2xl border border-border-default bg-card p-1 sm:p-2">
        <div className="rounded-xl border border-border-default bg-secondary text-sm">
          <div className="flex items-center justify-between gap-3 rounded-t-xl border-b border-border-default bg-card px-3 py-3 sm:px-5">
            <div className="flex items-center gap-2 text-base font-semibold">
              <ReNoteMark variant="pages" className="size-6 text-brand" /><span className="hidden sm:inline">ReNote</span>
              <PanelLeft size={16} className="ml-12 hidden text-text-secondary md:block" />
            </div>
            <div className="flex min-w-0 grow items-center gap-2 rounded-lg border border-border-default bg-secondary px-3 py-1.5 text-xs text-text-secondary sm:max-w-sm">
              <Search size={15} />{s.search}<kbd className="ml-auto font-mono">⌘K</kbd>
            </div>
            <div className="flex items-center gap-5 text-text-secondary">
              <Inbox size={17} className="hidden sm:block" /><CalendarDays size={17} className="hidden sm:block" />
              <span className="grid size-7 place-items-center rounded-full bg-sidebar-active font-mono text-xs text-brand">MK</span>
            </div>
          </div>
          <div className="grid rounded-b-xl md:grid-cols-[12rem_minmax(0,1fr)]">
            <Sidebar s={s} active={active} />
            {stages.map(key => {
              const Screen = screens[key].content
              return <div key={key} role="tabpanel" hidden={key !== active} aria-labelledby={`tab-${key}`} id={`panel-${key}`} tabIndex={0}
                className="min-w-0 rounded-b-xl focus-visible:outline-offset-[-3px]">
                {key === active && <div className={`lp-panel ${key === "document" ? "" : "grid min-h-[28rem] content-center p-3 sm:p-8"}`}><Screen s={s} /></div>}
              </div>
            })}
          </div>
        </div>
      </div>
    </section>
  )
}
