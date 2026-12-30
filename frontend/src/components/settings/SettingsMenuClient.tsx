"use client"

import { UsageSettings } from "@/components/assistant/UsageSettings"
import { AppAISettings } from "@/components/assistant/AppAI"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect } from "react"
import { ChevronRight } from "lucide-react"
import { ChannelScreenHeader } from "@/components/channels/ChannelScreenHeader"
import { InstallAppRow } from "@/components/pwa/InstallAppRow"
import { SETTINGS_MENU_GROUPS } from "@/lib/settings/menu"

const LEGACY_SECTION_HREFS: Record<string, string> = {
  "settings-notion": "/settings/notion",
  "settings-notifications": "/settings/notifications",
  "settings-calendar": "/settings/calendar",
  "settings-quick-memo": "/settings/account#settings-quick-memo",
  "settings-account": "/settings/account",
  "settings-password": "/settings/account#settings-password",
  "settings-account-withdrawal": "/settings/account#settings-account-withdrawal",
  "settings-feedback": "/settings/feedback",
}

export function SettingsMenuClient() {
  const router = useRouter()

  useEffect(() => {
    const target = LEGACY_SECTION_HREFS[window.location.hash.replace(/^#/, "")]
    if (target) router.replace(target)
  }, [router])

  return (
    <main className="mx-auto w-full max-w-xl px-5 py-6 sm:py-8">
      <ChannelScreenHeader backHref="/dashboard" backLabel="ホーム" title="設定" />

      <div className="mt-8 grid gap-8">
        <AppAISettings />
        <UsageSettings />
        {SETTINGS_MENU_GROUPS.map((group) => (
          <section key={group.heading}>
            <h2 className="text-[13px] font-bold text-text-primary">{group.heading}</h2>
            <div className="mt-3 grid gap-2">
              {group.rows.map((row) => (
                <Link
                  className="flex items-center gap-3 rounded-xl border border-border-default bg-card px-4 py-4 transition-colors hover:bg-hover"
                  href={row.href}
                  key={row.href + row.title}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-text-primary">{row.title}</span>
                    <span className="mt-1 block text-xs text-text-muted">{row.description}</span>
                  </span>
                  <ChevronRight aria-hidden className="h-4 w-4 text-text-muted" />
                </Link>
              ))}
              {group.heading === "アプリ" && <InstallAppRow />}
            </div>
          </section>
        ))}
      </div>
    </main>
  )
}
