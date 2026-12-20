export interface SettingsSectionLink {
  id: string
  href: string
  label: string
  description: string
  keywords: string[]
  domainId: SettingsDomainId
}

export type SettingsDomainId =
  | "settings-domain-notion"
  | "settings-domain-notifications"
  | "settings-domain-account"
  | "settings-domain-feedback"

export const SETTINGS_SECTION_CHANGE_EVENT = "renote:settings-section-change"

export const SETTINGS_WORKSPACE_LINKS: SettingsSectionLink[] = [
  {
    id: "settings-notion",
    href: "/settings/notion",
    label: "Notion連携",
    description: "Database同期・接続",
    keywords: ["notion", "integration", "database", "sync", "connector", "knowledge"],
    domainId: "settings-domain-notion",
  },
  {
    id: "settings-notifications",
    href: "/settings/notifications",
    label: "通知",
    description: "リマインド・プッシュ通知",
    keywords: ["通知", "notification", "push", "リマインド", "reminder", "プッシュ"],
    domainId: "settings-domain-notifications",
  },
  {
    id: "settings-quick-memo",
    href: "/settings/account#settings-quick-memo",
    label: "クイックメモ",
    description: "呼び出しショートカット",
    keywords: ["クイックメモ", "memo", "shortcut", "ショートカット", "capture", "メモ"],
    domainId: "settings-domain-account",
  },
  {
    id: "settings-account",
    href: "/settings/account",
    label: "アカウント",
    description: "プロフィール・セッション",
    keywords: ["account", "profile", "session", "me", "ログアウト", "退会", "アカウント削除", "email"],
    domainId: "settings-domain-account",
  },
  {
    id: "settings-password",
    href: "/settings/account#settings-password",
    label: "パスワード",
    description: "パスワードの変更",
    keywords: ["password", "パスワード", "再設定", "ログイン"],
    domainId: "settings-domain-account",
  },
  {
    id: "settings-feedback",
    href: "/settings/feedback",
    label: "問い合わせ",
    description: "機能提案・問題報告",
    keywords: ["feedback", "bug", "report", "問題", "不具合", "改善", "問い合わせ", "機能提案", "要望"],
    domainId: "settings-domain-feedback",
  },
]

export const SETTINGS_SECTION_LINKS = SETTINGS_WORKSPACE_LINKS

export function settingsWorkspaceLinksForDomain(domainId: SettingsDomainId) {
  return SETTINGS_WORKSPACE_LINKS.filter((item) => item.domainId === domainId)
}

export function filterSettingsSectionLinks(query: string) {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return SETTINGS_SECTION_LINKS

  return SETTINGS_SECTION_LINKS.filter((item) => {
    const haystack = [item.label, item.description, ...item.keywords].join(" ").toLowerCase()
    return haystack.includes(normalized)
  })
}

export function isSettingsSectionLinkActive(
  pathname: string,
  hash: string,
  item: SettingsSectionLink,
) {
  const [path, anchor] = item.href.split("#")
  if (pathname !== path) return false
  return anchor ? hash.replace(/^#/, "") === anchor : hash.replace(/^#/, "") === ""
}
