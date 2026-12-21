"use client"

/* The profile image host is configured by Supabase Storage at runtime. */
/* eslint-disable @next/next/no-img-element */

import { UserRound } from "lucide-react"
import { useEffect, useState } from "react"
import { fetchHeaderProfile } from "@/lib/api/me"
import { PROFILE_UPDATED_EVENT } from "@/lib/profile/events"

type HeaderProfile = { avatarUrl: string; initials: string }

export function useHeaderProfile(enabled = true) {
  const [profile, setProfile] = useState<HeaderProfile | null>(null)

  useEffect(() => {
    if (!enabled) return
    let active = true
    function loadProfile(refresh = false) {
      fetchHeaderProfile({ refresh })
        .then((user) => {
          if (active) setProfile({ avatarUrl: user.avatar_url, initials: user.initials })
        })
        .catch(() => {
          if (active) setProfile(null)
        })
    }

    loadProfile()
    function onProfileUpdated() {
      loadProfile(true)
    }
    window.addEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated)

    return () => {
      active = false
      window.removeEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated)
    }
  }, [enabled])

  return profile
}

export function HeaderProfileAvatar({ className, profile: shared }: { className?: string; profile?: HeaderProfile | null }) {
  const own = useHeaderProfile(shared === undefined)
  const profile = shared === undefined ? own : shared
  if (profile?.avatarUrl) {
    return <img alt="" className={className} src={profile.avatarUrl} />
  }

  return profile?.initials ? (
    <span className={`grid place-items-center bg-secondary ${className ?? ""}`}>{profile.initials}</span>
  ) : (
    <UserRound aria-hidden className="h-5 w-5" />
  )
}
