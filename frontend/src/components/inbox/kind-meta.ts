import { AtSign, Award, Bell, CalendarClock, CheckCircle2, ClipboardList, Flame, Info, RefreshCw, Sparkles, type LucideIcon } from "lucide-react"
import type { NotificationKind } from "@/types/inbox"

export const KIND_META: Record<NotificationKind, { icon: LucideIcon; label: string }> = {
  ai_completed: { icon: CheckCircle2, label: "承認準備" },
  ai_suggestion: { icon: Sparkles, label: "提案" },
  revision_done: { icon: RefreshCw, label: "再生成" },
  streak_updated: { icon: Flame, label: "ストリーク" },
  achievement: { icon: Award, label: "実績" },
  mention: { icon: AtSign, label: "メンション" },
  journal_reminder: { icon: Bell, label: "リマインド" },
  event_reminder: { icon: CalendarClock, label: "予定リマインド" },
  task_reminder: { icon: ClipboardList, label: "タスクリマインド" },
  system: { icon: Info, label: "システム" },
}
