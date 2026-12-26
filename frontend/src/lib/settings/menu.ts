import { isBotConnectionsEnabled } from "../launch-flags.ts"

export type SettingsMenuRow = {
  href: string
  title: string
  description: string
}

export type SettingsMenuGroup = {
  heading: string
  rows: SettingsMenuRow[]
}

const BASE_SETTINGS_MENU_GROUPS: SettingsMenuGroup[] = [
  {
    heading: "アカウント",
    rows: [
      { href: "/me/edit", title: "プロフィール", description: "表示名・自己紹介・公開範囲" },
      { href: "/settings/account", title: "アカウント", description: "アカウント情報・パスワード・クイックメモ" },
      { href: "/settings/security", title: "セキュリティ", description: "暗号化して保護したドキュメント・メモ" },
      { href: "/settings/account#settings-account-withdrawal", title: "データとプライバシー", description: "書き出し・アカウントの管理" },
    ],
  },
  {
    heading: "連携",
    rows: [
      { href: "/settings/notion", title: "Notion連携", description: "Database同期・接続" },
    ],
  },
  {
    heading: "アプリ",
    rows: [
      { href: "/settings/notifications", title: "通知", description: "リマインド・プッシュ通知" },
      { href: "/inbox", title: "お知らせ", description: "集中・予定・運営からのお知らせ" },
      { href: "/settings/calendar", title: "カレンダー", description: "祝日表示・Google カレンダー連携" },
    ],
  },
  {
    heading: "サポート",
    rows: [
      { href: "/settings/feedback", title: "問い合わせ", description: "機能提案・問題報告" },
    ],
  },
]

export function getSettingsMenuGroups(
  botConnectionsEnabled = isBotConnectionsEnabled(),
): SettingsMenuGroup[] {
  return BASE_SETTINGS_MENU_GROUPS.map((group) => ({
    ...group,
    rows:
      group.heading === "連携" && botConnectionsEnabled
        ? [
            {
              href: "/settings/bots",
              title: "Bot接続",
              description: "許可した権限の確認・接続解除",
            },
            ...group.rows,
          ]
        : group.rows,
  }))
}

export const SETTINGS_MENU_GROUPS = getSettingsMenuGroups()
