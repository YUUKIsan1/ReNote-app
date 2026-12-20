import type { MeTab } from "@/types/me"

const TABS: { value: MeTab; label: string; caption: string }[] = [
  { value: "overview", label: "Overview", caption: "要約" },
  { value: "activity", label: "Flight Log", caption: "時系列" },
  { value: "channels", label: "Channels", caption: "領域別" },
]

export function MeTabs({ value, onChange }: { value: MeTab; onChange: (value: MeTab) => void }) {
  return (
    <div className="flex flex-wrap gap-1 rounded-lg border border-border-default bg-card p-1">
      {TABS.map((tab) => (
        <button
          aria-pressed={value === tab.value}
          className={`grid min-h-10 min-w-[104px] place-items-center rounded-md px-4 py-1.5 text-center transition-colors ${
            value === tab.value
              ? "bg-sidebar-active text-text-primary"
              : "text-text-secondary hover:bg-hover hover:text-text-primary"
          }`}
          key={tab.value}
          onClick={() => onChange(tab.value)}
          type="button"
        >
          <span className="text-sm font-semibold leading-none">{tab.label}</span>
          <span className="mt-1 text-[10px] font-medium leading-none text-text-muted">{tab.caption}</span>
        </button>
      ))}
    </div>
  )
}
