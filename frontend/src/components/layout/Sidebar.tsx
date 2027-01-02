"use client"

import { isPostsEnabled } from "@/lib/launch-flags";
import { LoadingRows } from "@/components/common/LoadingRows"
import { useEffect, useState, type ComponentType } from "react";
import {
  isSettingsSectionLinkActive,
  SETTINGS_SECTION_CHANGE_EVENT,
  settingsWorkspaceLinksForDomain,
} from "@/lib/settings-navigation";
import { SETTINGS_SIDEBAR_COPY } from "@/lib/settings-labels";
import { signOutAndRedirect } from "@/lib/auth/sign-out-client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useNotifications } from "@/hooks/useNotifications";
import { useGuestGate } from "@/lib/auth/guest-gate";
import { guestRegisterReturnPath } from "@/lib/auth/redirects";
import { fetchChannels } from "@/lib/api/channels";
import { fetchProjects } from "@/lib/api/projects";
import { ProjectSwitcherBadges } from "@/components/projects/ProjectSwitcherBadges";
import { projectSwitcherBadgeSummary } from "@/lib/projects/switcher-badges";
import { PROJECTS_CHANGED_EVENT } from "@/lib/projects/events";
import { PeopleSidebarSection } from "@/components/people/PeopleSidebarSection";
import { ReNoteMark } from "@/components/layout/ReNoteMark";
import { HeaderProfileAvatar } from "@/components/layout/HeaderProfileAvatar";
import { GlobalSearch } from "@/components/layout/GlobalSearch";
import type { Channel } from "@/types/channel";
import type { Project } from "@/types/project";
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  FilePenLine,
  FilePlus,
  FolderKanban,
  Hash,
  House,
  Inbox,
  LayoutDashboard,
  LayoutTemplate,
  Link2,
  LogOut,
  Menu,
  MessageSquareWarning,
  NotebookPen,
  NotebookTabs,
  Plus,
  Settings,
  UserRound,
} from "lucide-react";

type RailId = "home" | "posts" | "projects" | "people" | "settings";
type IconComponent = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

const railItems: { id: RailId; label: string; mobileLabel: string; href: string; icon: IconComponent }[] = [
  { id: "home", label: "ホーム", mobileLabel: "ホーム", href: "/dashboard", icon: House },
  { id: "projects", label: "プロジェクト", mobileLabel: "案件", href: "/projects", icon: FolderKanban },
  { id: "posts", label: "投稿", mobileLabel: "投稿", href: "/posts", icon: FilePlus },
  { id: "people", label: "People", mobileLabel: "人", href: "/people", icon: UserRound },
  { id: "settings", label: "設定", mobileLabel: "設定", href: "/settings", icon: Settings },
];

function getRailIdFromPath(pathname: string): RailId {
  if (pathname.startsWith("/tasks")) return "home";
  if (pathname.startsWith("/projects")) return "projects";
  if (pathname.startsWith("/documents") || pathname.startsWith("/memos")) return "projects";
  if (
    pathname === "/posts" ||
    pathname.startsWith("/posts/manage") ||
    pathname.startsWith("/posts/new") ||
    pathname.startsWith("/posts/drafts") ||
    pathname === "/p" ||
    pathname.startsWith("/p/") ||
    pathname === "/u" ||
    pathname.startsWith("/u/")
  ) {
    return "posts";
  }
  if (pathname.startsWith("/people")) return "people";
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname.startsWith("/inbox") || pathname.startsWith("/dashboard")) return "home";
  return "home";
}

function getRailHref(id: RailId) {
  return railItems.find((item) => item.id === id)?.href ?? "/";
}

function SectionLabel({
  action,
  children,
}: {
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-6 items-center justify-between px-1">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-text-muted">
        {children}
      </p>
      {action}
    </div>
  );
}

function SidebarLink({
  active,
  badge,
  description,
  href,
  icon: Icon,
  label,
}: {
  active?: boolean;
  badge?: number;
  description?: string;
  href: string;
  icon: IconComponent;
  label: string;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`group relative flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
        active
          ? "bg-sidebar-active text-text-primary"
          : "text-text-secondary hover:bg-sidebar-hover hover:text-text-primary"
      }`}
    >
      {active && (
        <span aria-hidden="true" className="absolute left-0 h-5 w-0.5 rounded-r bg-brand" />
      )}
      <Icon
        aria-hidden
        className={`h-4 w-4 shrink-0 ${active ? "text-brand" : "text-text-muted"}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold">{label}</span>
        {description && (
          <span className="block truncate text-[11px] leading-4 text-text-muted">
            {description}
          </span>
        )}
      </span>
      {typeof badge === "number" && badge > 0 && (
        <span
          aria-label={`未読 ${badge} 件`}
          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
            active ? "bg-brand-muted text-brand" : "bg-hover text-text-secondary"
          }`}
        >
          {badge}
        </span>
      )}
    </Link>
  );
}

function HomeNavLinks() {
  const pathname = usePathname();
  const isDashboardActive = pathname.startsWith("/dashboard");

  return (
    <section className="space-y-1">
      <SectionLabel>ホーム</SectionLabel>
      <div className="space-y-1">
        <SidebarLink
          active={isDashboardActive}
          href="/dashboard"
          icon={LayoutDashboard}
          label="ダッシュボード"
        />
        <SidebarLink
          active={pathname === "/journal"}
          href="/journal"
          icon={NotebookPen}
          label="ジャーナル"
        />
        <SidebarLink active={pathname === "/templates"} href="/templates" icon={LayoutTemplate} label="テンプレート" />
      </div>
    </section>
  );
}

function SidebarProjectLink({
  active,
  href,
  project,
}: {
  active?: boolean;
  href: string;
  project: Project;
}) {
  const summary = projectSwitcherBadgeSummary(project);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      aria-label={summary ? `${project.name}（${summary}）` : project.name}
      className={`group relative flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
        active
          ? "bg-sidebar-active text-text-primary"
          : "text-text-secondary hover:bg-sidebar-hover hover:text-text-primary"
      }`}
    >
      {active && (
        <span aria-hidden="true" className="absolute left-0 h-5 w-0.5 rounded-r bg-brand" />
      )}
      <FolderKanban
        aria-hidden
        className={`h-4 w-4 shrink-0 ${active ? "text-brand" : "text-text-muted"}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold">{project.name}</span>
        {summary ? (
          <span className="mt-0.5 block">
            <ProjectSwitcherBadges project={project} size="sm" />
          </span>
        ) : null}
      </span>
    </Link>
  );
}

function ProjectsPanel() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isGuest } = useGuestGate();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (isGuest) return

    let active = true;
    let version = 0;

    const loadProjects = () => {
      const request = ++version;
      void fetchProjects()
        .then((data) => {
          if (active && request === version) setProjects(data);
        })
        .catch(() => {
          if (active && request === version) console.warn("[projects] failed to fetch sidebar projects");
        })
        .finally(() => {
          if (active && request === version) setLoading(false);
        });
    }

    loadProjects()
    window.addEventListener(PROJECTS_CHANGED_EVENT, loadProjects)

    return () => {
      active = false;
      window.removeEventListener(PROJECTS_CHANGED_EVENT, loadProjects)
    };
  }, [isGuest]);

  const showLoading = isGuest ? false : loading;

  return (
    <nav className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
        <section className="space-y-1">
          <SectionLabel>プロジェクト</SectionLabel>

          <div className="space-y-1">
            <SidebarLink
              active={pathname === "/projects" && searchParams.get("view") === "list"}
              description="文脈の束"
              href="/projects?view=list"
              icon={FolderKanban}
              label="すべてのプロジェクト"
            />
            <SidebarLink active={pathname === "/templates"} href="/templates" icon={LayoutTemplate} label="テンプレート" />
          </div>
        </section>

        <section className="space-y-1">
          <SectionLabel>最近</SectionLabel>
          <div className="space-y-1">
            {showLoading ? (
              <LoadingRows label="読み込み中..." rows={1} className="px-2.5 py-2" />
            ) : projects.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-text-muted">プロジェクトはありません</p>
            ) : (
              projects.slice(0, 6).map((project) => (
                <SidebarProjectLink
                  active={pathname === `/projects/${project.id}` || pathname.startsWith(`/projects/${project.id}/`)}
                  href={`/projects/${project.id}`}
                  key={project.id}
                  project={project}
                />
              ))
            )}
          </div>
        </section>
    </nav>
  );
}

function PeoplePanel({ panelLeftClassName }: { panelLeftClassName: string }) {
  return (
    <nav className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
        <PeopleSidebarSection panelLeftClassName={panelLeftClassName} />
      </nav>
  );
}

function PostsPanel() {
  const pathname = usePathname();

  return (
    <nav className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
        <section className="space-y-1">
          <SectionLabel>投稿</SectionLabel>
          <div className="space-y-1">
            <SidebarLink
              active={pathname === "/posts"}
              description="新しい順に読む"
              href="/posts"
              icon={FilePlus}
              label="タイムライン"
            />
            <SidebarLink
              active={pathname === "/posts/manage"}
              href="/posts/manage"
              icon={FilePenLine}
              label="下書き管理"
            />
            <SidebarLink
              active={pathname === "/posts/new"}
              description="テキストまたはスライド"
              href="/posts/new"
              icon={FilePlus}
              label="投稿を作成"
            />
          </div>
        </section>
      </nav>
  );
}

function useLocationHash() {
  const [hash, setHash] = useState("settings-notion");

  useEffect(() => {
    const updateHash = () => setHash(window.location.hash.replace(/^#/, ""));
    const updateSettingsSection = (event: Event) => {
      const sectionId = (event as CustomEvent<string>).detail;
      if (sectionId) setHash(sectionId);
    };

    updateHash();
    window.addEventListener("hashchange", updateHash);
    window.addEventListener(SETTINGS_SECTION_CHANGE_EVENT, updateSettingsSection);
    return () => {
      window.removeEventListener("hashchange", updateHash);
      window.removeEventListener(SETTINGS_SECTION_CHANGE_EVENT, updateSettingsSection);
    };
  }, []);

  return hash;
}

function SettingsWorkspacePanel() {
  const pathname = usePathname();
  const hash = useLocationHash();

  return (
      <nav aria-label="設定セクション" className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
        <section className="space-y-1">
          <SectionLabel>連携</SectionLabel>
          <div className="space-y-1">
            {settingsWorkspaceLinksForDomain("settings-domain-notion").map((item) => (
              <SettingsSectionLink
                active={isSettingsSectionLinkActive(pathname, hash, item)}
                description={item.description}
                href={item.href}
                icon={Link2}
                key={item.id}
                label={item.label}
              />
            ))}
          </div>
        </section>

        <section className="space-y-1">
          <SectionLabel>{SETTINGS_SIDEBAR_COPY.account}</SectionLabel>
          <div className="space-y-1">
            {settingsWorkspaceLinksForDomain("settings-domain-account").map((item) => (
              <SettingsSectionLink
                active={isSettingsSectionLinkActive(pathname, hash, item)}
                description={item.description}
                href={item.href}
                icon={item.id === "settings-quick-memo" ? NotebookTabs : UserRound}
                key={item.id}
                label={item.label}
              />
            ))}
          </div>
        </section>

        <section className="space-y-1">
          <SectionLabel>サポート</SectionLabel>
          <div className="space-y-1">
            {settingsWorkspaceLinksForDomain("settings-domain-feedback").map((item) => (
              <SettingsSectionLink
                active={isSettingsSectionLinkActive(pathname, hash, item)}
                description={item.description}
                href={item.href}
                icon={MessageSquareWarning}
                key={item.id}
                label={item.label}
              />
            ))}
          </div>
        </section>

        <section className="rounded-md border border-border-default bg-primary p-3">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-text-muted">
            Provider
          </p>
          <p className="mt-2 text-xs leading-5 text-text-secondary">
            API keyはサーバー環境変数で管理し、画面には状態だけを表示します。
          </p>
        </section>
      </nav>
  );
}

function SettingsPanel() {
  return <SettingsWorkspacePanel />;
}

function PinnedChannels() {
  const pathname = usePathname();
  const { isGuest } = useGuestGate();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (isGuest) return

    let active = true;

    fetchChannels({ pinned: true })
      .then((data) => {
        if (active) setChannels(data);
      })
      .catch((error: unknown) => {
        console.warn("[channels] failed to fetch pinned channels", error);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isGuest]);

  if (isGuest ? false : loading) {
    return (
      <div className="space-y-1">
        {[0, 1].map((item) => (
          <div className="h-9 rounded-md bg-sidebar-hover/50" key={item} />
        ))}
      </div>
    );
  }

  if (channels.length === 0) {
    return (
      <div className="rounded-md border border-border-default/70 bg-primary px-3 py-3 text-[11px] leading-5 text-text-muted">
        ピン留めしたチャンネルはありません
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {channels.map((channel) => {
        const active = pathname === `/channels/${channel.slug}`;

        return (
          <Link
            aria-current={active ? "page" : undefined}
            className={`group relative flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
              active
                ? "bg-sidebar-active text-text-primary"
                : "text-text-secondary hover:bg-sidebar-hover hover:text-text-primary"
            }`}
            href={`/channels/${channel.slug}`}
            key={channel.id}
          >
            {active && (
              <span aria-hidden className="absolute left-0 h-5 w-0.5 rounded-r bg-brand" />
            )}
            <Hash
              aria-hidden
              className={`h-4 w-4 shrink-0 ${active ? "text-brand" : "text-text-muted"}`}
            />
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
              {channel.name}
            </span>
            {channel.memo_count > 0 && (
              <span className="rounded-full bg-hover px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
                {channel.memo_count}
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}

function SettingsSectionLink({
  active,
  description,
  href,
  icon: Icon,
  label,
}: {
  active?: boolean;
  description: string;
  href: string;
  icon: IconComponent;
  label: string;
}) {
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={`group relative flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
        active
          ? "bg-brand text-brand-foreground"
          : "text-text-secondary hover:bg-sidebar-hover hover:text-text-primary"
      }`}
      href={href}
    >
      <Icon
        aria-hidden
        className={`h-4 w-4 shrink-0 ${active ? "text-brand-foreground" : "text-text-muted"}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold">{label}</span>
        <span
          className={`block truncate text-[11px] leading-4 ${
            active ? "text-brand-foreground/80" : "text-text-muted"
          }`}
        >
          {description}
        </span>
      </span>
    </Link>
  );
}

function HomePanel({
  channelsOpen,
  panelLeftClassName,
  onToggleChannels,
}: {
  channelsOpen: boolean;
  panelLeftClassName: string;
  onToggleChannels: () => void;
}) {
  return (
    <nav className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
        <HomeNavLinks />

        <section className="space-y-1">
          <SectionLabel
            action={
              <Link
                aria-label="チャンネルを追加"
                className="grid h-6 w-6 place-items-center rounded-md text-text-muted transition-colors duration-200 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                href="/channels/new"
              >
                <Plus aria-hidden className="h-3.5 w-3.5" />
              </Link>
            }
          >
            チャンネル
          </SectionLabel>
          <button
            aria-expanded={channelsOpen}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs font-semibold text-text-muted transition-colors duration-200 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={onToggleChannels}
            type="button"
          >
            <ChevronDown
              aria-hidden
              className={`h-3.5 w-3.5 transition-transform duration-200 ${
                channelsOpen ? "rotate-0" : "-rotate-90"
              }`}
            />
            ピン留め
          </button>
          <div
            className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
              channelsOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
            }`}
          >
            <div className="min-h-0 overflow-hidden">
              <PinnedChannels />
              <Link
                href="/channels"
                className="mt-2 flex h-8 items-center justify-between rounded-md px-2.5 text-xs font-semibold text-text-muted transition-colors hover:bg-sidebar-hover hover:text-text-primary"
              >
                すべて管理
                <Hash aria-hidden className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </section>

        <PeopleSidebarSection panelLeftClassName={panelLeftClassName} />
      </nav>
  );
}

function AuthMenu() {
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOutAndRedirect();
    } catch {
      setSignOutError("ログアウトできませんでした。通信状態を確認して、もう一度お試しください。");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="relative flex items-center gap-1.5">
      <Link
        aria-label="マイページ"
        className="ml-1 grid h-8 w-8 place-items-center rounded-full bg-secondary text-xs font-semibold text-text-primary ring-1 ring-sidebar-border transition-colors duration-200 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href="/me"
        title="マイページ"
      >
        <HeaderProfileAvatar className="h-8 w-8 rounded-full object-cover" />
      </Link>
      <button
        aria-label={signingOut ? "ログアウト処理中" : "ログアウト"}
        className="grid h-8 w-8 place-items-center rounded-md transition-colors duration-200 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={signingOut}
        onClick={() => void handleSignOut()}
        title={signingOut ? "ログアウト処理中" : "ログアウト"}
        type="button"
      >
        <LogOut aria-hidden className="h-4 w-4" />
      </button>
      {signOutError && (
        <p
          aria-live="polite"
          className="absolute bottom-10 right-0 z-50 w-64 rounded-md border border-status-failed/40 bg-card px-3 py-2 text-xs leading-5 text-status-failed shadow-xl"
        >
          {signOutError}
        </p>
      )}
    </div>
  );
}

function QuickMemoFooter() {
  return (
    <div className="mt-4 shrink-0 border-t border-sidebar-border pt-3">
      <Link
        className="group flex min-h-12 items-center gap-3 rounded-md border border-sidebar-border bg-sidebar-panel px-3 py-2 text-left transition-colors duration-200 hover:bg-sidebar-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        href="/memos"
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-sidebar-active text-text-secondary transition-colors group-hover:text-text-primary">
          <Plus aria-hidden className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold text-text-primary">メモを書く</span>
          <span className="block truncate text-[11px] leading-4 text-text-muted">あとで成果に変える下書き</span>
        </span>
      </Link>
    </div>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const { isGuest } = useGuestGate();
  const [userExpanded, setUserExpanded] = useState(true);
  const isExpanded = isGuest ? false : userExpanded;
  const [channelsOpen, setChannelsOpen] = useState(true);
  const postsEnabled = isPostsEnabled();
  const railId = getRailIdFromPath(pathname);
  const activeRailItem = !postsEnabled && railId === "posts" ? "home" : railId;
  const activeRail = railItems.find((item) => item.id === activeRailItem) ?? railItems[0];
  const ActiveRailIcon = activeRail.icon;
  const activeRailLabel = activeRail.label;
  const panelLeftClassName = isExpanded ? "left-[268px]" : "left-[52px]";

  return (
    <aside className="hidden h-full min-h-0 shrink-0 overflow-hidden border-r border-sidebar-border bg-sidebar-bg md:flex">
      <div className="flex w-11 flex-col items-center border-r border-sidebar-border py-4">
        <div className="flex flex-1 flex-col items-center gap-2">
          <button
            aria-expanded={isExpanded}
            aria-label={isExpanded ? "サイドバーを閉じる" : "サイドバーを開く"}
            className="group relative grid h-9 w-9 place-items-center rounded-md text-text-secondary transition-colors duration-200 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
            onClick={() => setUserExpanded((value) => !value)}
            title={isExpanded ? "サイドバーを閉じる" : "サイドバーを開く"}
            type="button"
          >
            <Menu
              aria-hidden
              className="h-5 w-5 transition-transform duration-200 group-hover:scale-105"
            />
          </button>
          <div className="mt-2 flex flex-col items-center gap-1">
            {railItems.filter((item) => postsEnabled || item.id !== "posts").map((item) => {
              const Icon = item.icon;
              const isActive = activeRailItem === item.id;
              const className = `group relative grid h-9 w-9 place-items-center rounded-md transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
                isActive
                  ? "bg-sidebar-active text-brand"
                  : "text-text-secondary hover:bg-sidebar-hover hover:text-text-primary"
              }`;
              const content = (
                <>
                  {isActive && (
                    <span aria-hidden className="absolute left-0 h-5 w-0.5 rounded-r bg-brand" />
                  )}
                  <Icon
                    aria-hidden
                    className="h-5 w-5 transition-transform duration-200 group-hover:scale-105"
                  />
                </>
              );

              return (
                <Link
                  aria-current={isActive ? "page" : undefined}
                  aria-label={item.label}
                  className={className}
                  href={getRailHref(item.id)}
                  key={item.id}
                  onClick={() => {
                    setUserExpanded(true);
                  }}
                  title={item.label}
                >
                  {content}
                </Link>
              );
            })}
          </div>
        </div>
      </div>

      <div
        aria-hidden={!isExpanded}
        className={`flex h-full min-h-0 overflow-hidden bg-sidebar-bg transition-[width,opacity,transform] duration-200 ease-out ${
          isExpanded ? "w-[208px] translate-x-0 opacity-100" : "w-0 -translate-x-2 opacity-0"
        }`}
      >
        <div
          className={`flex h-full min-h-0 w-[208px] shrink-0 flex-col bg-sidebar-bg transition-opacity duration-200 ${
            isExpanded ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          <div className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-4">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold text-text-primary">
                  <ActiveRailIcon aria-hidden className="h-4 w-4 shrink-0 text-text-muted" />
                  <span className="truncate">{activeRailLabel}</span>
                </h2>
              </div>
              <button
                aria-label="サイドバーを折りたたむ"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-text-muted transition-colors duration-200 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                onClick={() => setUserExpanded(false)}
                type="button"
              >
                <ChevronLeft aria-hidden className="h-4 w-4" />
              </button>
            </div>

            {activeRailItem === "home" ? (
              <HomePanel
                channelsOpen={channelsOpen}
                panelLeftClassName={panelLeftClassName}
                onToggleChannels={() => setChannelsOpen((value) => !value)}
              />
            ) : activeRailItem === "projects" ? (
              <ProjectsPanel />
            ) : activeRailItem === "people" ? (
              <PeoplePanel panelLeftClassName={panelLeftClassName} />
            ) : activeRailItem === "posts" ? (
              <PostsPanel />
            ) : activeRailItem === "settings" ? (
              <SettingsPanel />
            ) : (
              null
            )}

            <QuickMemoFooter />
          </div>
        </div>
      </div>
    </aside>
  );
}

export function TopBar() {
  const pathname = usePathname();
  const { unreadCount } = useNotifications();
  const { isGuest, openRegisterGate } = useGuestGate();
  const homeHref = isGuest ? "/" : "/dashboard";

  // Guest public reading: Zenn-like top chrome only (no app sidebar width).
  if (isGuest) {
    return (
      <header className="z-50 hidden h-12 w-screen max-w-screen shrink-0 items-center justify-between border-b border-sidebar-border bg-card px-6 md:flex">
        <Link
          href={homeHref}
          className="flex min-w-0 items-center gap-2 rounded-md text-text-primary transition-colors duration-200 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          <ReNoteMark />
          <span className="truncate text-[15px] font-semibold tracking-[-0.035em]">ReNote</span>
        </Link>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-3 pl-6">
          <button
            className="action-primary shrink-0 action-compact"
            onClick={() => openRegisterGate(guestRegisterReturnPath(pathname))}
            type="button"
          >
            無料登録
          </button>
        </div>
      </header>
    );
  }

  return (
    <header className="z-50 hidden h-12 w-screen max-w-screen shrink-0 items-stretch overflow-hidden border-b border-sidebar-border bg-card md:flex">
      <div className="flex w-auto shrink-0 items-center border-r border-sidebar-border px-3 md:w-[252px]">
        <Link
          href={homeHref}
          className="flex min-w-0 items-center gap-2 rounded-md text-text-primary transition-colors duration-200 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          <ReNoteMark />
          <span className="hidden truncate text-[15px] font-semibold tracking-[-0.035em] sm:block">ReNote</span>
        </Link>
      </div>

      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-3 md:px-6">
        <div className="hidden min-w-0 flex-1 sm:block">
          <GlobalSearch />
        </div>
        <div aria-hidden />
        <div className="relative flex items-center justify-self-end gap-1.5 text-text-secondary sm:gap-2">
          <Link
            aria-label={unreadCount > 0 ? `通知、未読 ${unreadCount} 件` : "通知"}
            className="mobile-icon-button relative grid h-11 w-11 place-items-center rounded-xl transition-[background-color,color,transform] duration-150 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 sm:h-8 sm:w-8 sm:rounded-md"
            href="/inbox"
            title="通知"
          >
            <Inbox aria-hidden className="h-4 w-4" />
            {unreadCount > 0 && (
              <span
                aria-hidden
                className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-brand"
              />
            )}
          </Link>
          <Link
            aria-label="カレンダー"
            className="mobile-icon-button hidden h-11 w-11 place-items-center rounded-xl transition-[background-color,color,transform] duration-150 hover:bg-sidebar-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 sm:grid sm:h-8 sm:w-8 sm:rounded-md"
            href="/calendar"
            title="カレンダー"
          >
            <CalendarDays aria-hidden className="h-4 w-4" />
          </Link>
          <AuthMenu />
        </div>
      </div>
    </header>
  );
}
