import { FileUser, Inbox, LayoutTemplate, Newspaper, Settings, StickyNote, UserRound, Users, type LucideIcon } from "lucide-react"

type DrawerItem =
  | { action: "search" | "logout" }
  | { href: string; label: string; icon: LucideIcon }

export const mobileDrawerSections: { id: string; items: DrawerItem[] }[] = [
  {
    id: "navigation",
    items: [
      { action: "search" },
      { href: "/inbox", icon: Inbox, label: "通知" },
      { href: "/me", icon: UserRound, label: "マイページ" },
      { href: "/posts", icon: Newspaper, label: "投稿タイムライン" },
      { href: "/me/posts", icon: FileUser, label: "自分の投稿" },
      { href: "/memos", icon: StickyNote, label: "メモ" },
      { href: "/templates", icon: LayoutTemplate, label: "テンプレート" },
      { href: "/people", icon: Users, label: "People" },
    ],
  },
  {
    id: "utilities",
    items: [
      { href: "/settings", icon: Settings, label: "設定" },
      { action: "logout" },
    ],
  },
]
