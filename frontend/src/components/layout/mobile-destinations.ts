import { CalendarDays, FilePlus, FolderKanban, Hash, House, NotebookPen } from "lucide-react"
import type { ComponentType } from "react"

type MobileDestination = {
  href: string
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  isActive: (pathname: string) => boolean
  label: string
}

// 4番目のタブを投稿に戻すには "posts" に変更する。
const MOBILE_FOURTH_TAB = "journal"

export function mobileDestinations(fourthTab: "journal" | "posts" = MOBILE_FOURTH_TAB): MobileDestination[] {
  return [
    {
      href: "/dashboard",
      icon: House,
      isActive: (pathname) => pathname === "/dashboard",
      label: "ホーム",
    },
    {
      href: "/projects",
      icon: FolderKanban,
      isActive: (pathname) =>
        pathname.startsWith("/projects") ||
        pathname.startsWith("/documents") ||
        pathname.startsWith("/tasks"),
      label: "プロジェクト",
    },
    {
      href: "/calendar",
      icon: CalendarDays,
      isActive: (pathname) => pathname.startsWith("/calendar") || (fourthTab === "posts" && pathname.startsWith("/journal")),
      label: "カレンダー",
    },
    fourthTab === "journal" ? {
      href: "/journal",
      icon: NotebookPen,
      isActive: (pathname) => pathname.startsWith("/journal"),
      label: "ジャーナル",
    } : {
      href: "/posts",
      icon: FilePlus,
      isActive: (pathname) =>
        pathname === "/posts" ||
        pathname.startsWith("/posts/") ||
        pathname.startsWith("/p/") ||
        pathname.startsWith("/u/"),
      label: "投稿",
    },
    {
      href: "/channels",
      icon: Hash,
      isActive: (pathname) => pathname.startsWith("/channels"),
      label: "チャンネル",
    },
  ]
}
