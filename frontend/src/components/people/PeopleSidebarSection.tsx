"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Users } from "lucide-react"
import { fetchFollowNetwork } from "@/lib/api/follows"
import type { FollowNetwork } from "@/types/follows"

export function PeopleSidebarSection({ panelLeftClassName: _panelLeftClassName }: { panelLeftClassName: string }) {
  void _panelLeftClassName

  const router = useRouter()
  const [data, setData] = useState<FollowNetwork>({ following: [], followers: [] })

  useEffect(() => {
    let active = true

    fetchFollowNetwork()
      .then((nextData) => {
        if (!active) return
        setData(nextData)
      })
      .catch((error: unknown) => {
        console.error("[people] failed to load follow data", error)
        if (!active) return
        setData({ following: [], followers: [] })
      })

    return () => {
      active = false
    }
  }, [])

  function openPeoplePage() {
    router.push("/people")
  }

  return (
    <section className="space-y-1">
      <div className="flex h-6 items-center px-1">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">People</p>
      </div>

      <button
        className="flex w-full items-center gap-2 rounded-md border border-border-default/70 bg-primary px-2.5 py-2 text-left transition-colors hover:bg-sidebar-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        onClick={openPeoplePage}
        type="button"
      >
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-sidebar-active text-text-secondary">
          <Users className="h-3.5 w-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold text-text-primary">
            {data.following.length} following
          </span>
          <span className="block truncate text-[11px] leading-4 text-text-muted">
            {data.followers.length} followers
          </span>
        </span>
      </button>

      <div className="space-y-1">
        {data.following.slice(0, 3).map((person) => (
          <button
            className="group flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-text-secondary transition-colors duration-200 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            key={person.id}
            onClick={openPeoplePage}
            type="button"
          >
            <span className="relative grid h-6 w-6 shrink-0 place-items-center rounded-md bg-secondary text-[10px] font-semibold text-text-primary ring-1 ring-sidebar-border">
              {person.initials}
              <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border border-sidebar-bg bg-status-approved" />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
              @{person.username ?? "user"}
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}
