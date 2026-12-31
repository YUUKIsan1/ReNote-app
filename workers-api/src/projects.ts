import { scheduleSavedContext, type ContextExecution, type ContextSave } from "./context-index.ts";
import { documentReviewShare, publicReviewShare, postReviewComment, ReviewShareError, type ReviewShareAction } from "./document-review-shares.ts";
import { projectTemplate, TemplateError, type TemplateAction } from "./project-templates.ts";
import { readDocumentRevisions, restoreDocumentRevision } from "./document-revisions.ts";
import { changeProtection, listProtected, ProtectionError, type ProtectionAccess } from "./content-protection.ts";
import { ContentKeyError, type ContentKind } from "./content-protection-codec.ts";
import { eventRegistration, RegistrationError, type RegistrationAction } from "./calendar-registrations.ts";
import { calendarMemos, CalendarMemoError, type CalendarMemoTarget } from "./calendar-memos.ts";
import { CalendarSharingError, shareCalendar, type CalendarShareRequest } from "./calendar-sharing.ts";
import { createDocumentSheet, updateDocumentSheet, readDocumentSheet, documentSheetStorageReady, SheetUnavailableError, SheetConflictError } from "./document-sheets.ts";
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { DatabaseUnavailableError, WORKER_PG_POOL_OPTIONS } from "./db.ts";
import { logUnhandledError } from "./log.ts";
import { emitProductEvent } from "./events.ts";
import { encodeCursor, type Cursor } from "./cursor.ts";
import { importDocuments, queryImportQuota } from "./document-import.ts";
import { DOCUMENT_TASK_JOIN, createDocument, deleteDocument, publishDocument, updateDocument, OwnedProjectNotFoundError, queryDocuments, queryDocumentMarkdown, queryDocumentLinkIndex, queryDocumentShow, queryMeLite, sanitizeSqlLike, DocumentNotFoundError, DocumentConflictError, DocumentValidationError, type DocumentCreateInput, type DocumentListParams, type DocumentUpdateInput } from "./documents.ts";
import { MeValidationError, queryMeFull, queryMeProfile, updateMeProfile } from "./me.ts";
import { queryDashboard } from "./dashboard.ts";
import { queryHomeResume, type InvalidVisitedEntry, type VisitedRef } from "./home-resume.ts";
import { createMemo, createMemoInTransaction, delegateMemo, deleteMemo, memoReadableSql, MemoNotFoundError, MemoValidationError, queryMemos, type MemoListOptions, queryMemoShow, updateMemo } from "./memos.ts";
import { IDEMPOTENCY_REPLAYED_HEADER, runIdempotentCreate, type IdempotentRequest } from "./idempotency.ts";
import { deleteMemoShare, MemoShareCreateDisabledError, MemoShareNotFoundError, queryMemoShares, rejectMemoShareCreation } from "./memo-shares.ts";
import { addMemoChannels, createMemoComment, deleteMemoChannel, listMemoComments, MemoCollaborationNotFoundError, MemoCommentValidationError } from "./memo-collaboration.ts";
import { calendarRange, createCalendarList, deleteCalendarList, queryCalendar, respondToCalendarEvent, updateCalendarList, CalendarListNotFoundError, CalendarListValidationError, CalendarParticipantNotFoundError, CalendarResponseRequestError } from "./calendar.ts";
import { chooseCalendarEventSlot, createCalendarEvent, updateCalendarEvent, CalendarEventNotFoundError, CalendarEventValidationError } from "./calendar-event-writes.ts";
import {
  deleteNotification, markAllNotificationsRead, NotificationNotFoundError,
  queryNotifications, updateNotificationReadState,
} from "./notifications.ts";
import {
  approveTask, createTask, createTaskDocument, createTaskInTransaction, deleteTask, linkTaskDocument, partialApproveTask, queryTaskShow, queryTasks, reviseTask, transitionTask, unlinkTaskDocument, updateTask, AccessibleProjectNotFoundError, TaskNotFoundError,
  TaskDocumentLinkError, TaskNotWaitingApprovalError, TaskRequestError, TaskRevisionNoteRequiredError, TaskSectionRevisionRequiredError, TaskStatusInvalidError, TaskStatusOptionInvalidError, TaskValidationError, type TaskCreateInput, type TaskDocumentInput, type TaskListParams, type TaskTransitionParams, type TaskUpdateInput,
} from "./tasks.ts";
import type { AuthenticatedSession, Env } from "./types.ts";
import {
  createProjectStatusOption, deleteProjectStatusOption, listProjectStatusOptions, ProjectStatusOptionNotFoundError, ProjectStatusOptionOrderError, ProjectStatusOptionValidationError,
  reorderProjectStatusOptions, updateProjectStatusOption, type StatusOptionInput,
} from "./project-status-options.ts";
import {
  createProjectInvite, deleteProjectInvite, getProjectInvite, getProjectInvitePreview, joinProjectInvite,
  ProjectInviteForbiddenError, ProjectInviteNotFoundError,
} from "./project-invites.ts";
import { ChannelForbiddenError, ChannelMemberNotFoundError, ChannelNotFoundError, ChannelOrderError, ChannelOwnerRequiredError, ChannelValidationError, addChannelMember, createChannel, deleteChannel, joinOpenChannel, leaveChannel, pinChannel, queryChannel, queryChannelFocusLogs, hideChannelFocusLog, queryChannelMemos, queryChannelMembers, queryChannels, queryOpenChannels, removeChannelMember, reorderChannels, updateChannel } from "./channels.ts";
import { ChannelInviteForbiddenError, ChannelInviteNotFoundError, createChannelInvite, deleteChannelInvite, getChannelInvite, getChannelInvitePreview, joinChannelInvite } from "./channel-invites.ts";
import { JournalReminderPreferenceRequestError, queryJournalReminderPreference, updateJournalReminderPreference } from "./journal-reminder-preferences.ts";
import { querySearch, type SearchParams } from "./search.ts";
import { queryJournalReview, type ReviewRange } from "./journal-review.ts";
import { createJournalEntry, deleteJournalEntry, JournalEntryFilterError, JournalEntryNotFoundError, JournalEntryValidationError, queryJournalEntries, queryJournalEntry, updateJournalEntry } from "./journal-entries.ts";
import { deletePushSubscription, PushSubscriptionNotFoundError, PushSubscriptionValidationError, queryPushSubscriptions, sendTestPushDeliveries, upsertPushSubscription } from "./push-subscriptions.ts";
import { createFocusSession, FocusSessionActiveConflictError, FocusSessionInvalidTransitionError, FocusSessionNotFoundError, FocusSessionValidationError, queryFocusSessions, transitionFocusSession } from "./focus-sessions.ts";
import { PublicPostNotFoundError, queryPublicPost, queryPublicPosts } from "./public-posts.ts";
import { PublicProfileNotFoundError, queryPublicProfile } from "./public-profiles.ts";
import { PeopleInviteNotFoundError, queryPeopleInvite } from "./people-invites.ts";
import { queryPeopleSearch } from "./people-search.ts";
import { createFollow, deleteFollow, FollowNotFoundError, FollowPeerNotFoundError, queryFollowNetwork, queryFollowRecommendations, queryFollowRelation, queryFollowSearch, SelfFollowError } from "./follows.ts";
import { OnboardingValidationError, queryOnboarding, updateOnboarding } from "./onboarding.ts";
import { disconnectNotionConnection, queryNotionConnection } from "./notion-connection.ts";
import { connectNotion, NotionConnectionExternalError, NotionConnectionValidationError, updateNotionConnection } from "./notion-connection-writes.ts";
import { syncNotion } from "./notion-sync.ts";
import { pushNotionDocument, NotionPushConflictError } from "./notion-document-push.ts";
import { disconnectGoogleCalendarConnection, queryGoogleCalendarConnection } from "./google-calendar-connection.ts";
import { completeGoogleCalendarOAuth, GoogleCalendarExternalError, GoogleCalendarIntegrationError } from "./google-calendar-oauth.ts";
import { completeNotionOAuth, NotionExternalError, NotionIntegrationError } from "./notion-oauth.ts";
import { GoogleCalendarEventsExternalError, GoogleCalendarEventsIntegrationError, listGoogleCalendarEvents } from "./google-calendar-events.ts";

export { TaskDocumentLinkError } from "./tasks.ts";

export class ProjectNotFoundError extends Error {}
export class ProjectForbiddenError extends Error {
  constructor(message = "プロジェクト設定を変更できるのはオーナーだけです") {
    super(message);
    this.name = "ProjectForbiddenError";
  }
}
export class ProjectBoardOrderError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ProjectBoardOrderError";
    this.code = code;
  }
}
export class ProjectValidationError extends Error {
  details: Record<string, string[]>;

  constructor(message: string, details: Record<string, string[]>) {
    super(message);
    this.name = "ProjectValidationError";
    this.details = details;
  }
}
export class UserNotProvisionedError extends Error {}
export class AccountWithdrawnError extends Error {}
export class RejoinRequiredError extends Error {}
export { DatabaseUnavailableError, WORKER_PG_QUERY_TIMEOUT_MS, WORKER_PG_POOL_OPTIONS } from "./db.ts";
export {
  OwnedProjectNotFoundError, DocumentNotFoundError, DocumentConflictError, DocumentValidationError, AccessibleProjectNotFoundError, TaskNotFoundError,
  TaskNotWaitingApprovalError, TaskRequestError, TaskRevisionNoteRequiredError, TaskSectionRevisionRequiredError, TaskStatusInvalidError, TaskStatusOptionInvalidError, TaskValidationError, encodeCursor, type Cursor, type DocumentListParams,
  type DocumentCreateInput, type DocumentUpdateInput, type TaskCreateInput, type TaskListParams, type TaskTransitionParams, type TaskUpdateInput,
  ProjectStatusOptionNotFoundError, ProjectStatusOptionOrderError, ProjectStatusOptionValidationError,
  ProjectInviteForbiddenError, ProjectInviteNotFoundError,
  NotificationNotFoundError,
  MemoNotFoundError,
  MemoValidationError,
  MemoShareCreateDisabledError,
  MemoShareNotFoundError,
  MemoCollaborationNotFoundError,
  MemoCommentValidationError,
  CalendarListNotFoundError,
  CalendarListValidationError,
  CalendarParticipantNotFoundError,
  CalendarResponseRequestError,
  CalendarEventNotFoundError,
  CalendarEventValidationError,
  ChannelNotFoundError,
  ChannelForbiddenError,
  ChannelOrderError,
  ChannelValidationError,
  ChannelMemberNotFoundError,
  ChannelOwnerRequiredError,
  ChannelInviteForbiddenError,
  ChannelInviteNotFoundError,
  JournalReminderPreferenceRequestError,
  JournalEntryFilterError,
  JournalEntryNotFoundError,
  JournalEntryValidationError,
  FocusSessionActiveConflictError,
  FocusSessionInvalidTransitionError,
  FocusSessionNotFoundError,
  FocusSessionValidationError,
  PublicPostNotFoundError,
  PublicProfileNotFoundError,
  PeopleInviteNotFoundError,
  FollowPeerNotFoundError,
  FollowNotFoundError,
  SelfFollowError,
  OnboardingValidationError,
  MeValidationError,
  NotionPushConflictError,
};

export interface ProjectReader {
  reviewShare(action: ReviewShareAction): Promise<unknown>;
  publicReviewShare(slug: string): Promise<unknown>;
  postReviewComment(slug: string, input: unknown, subject: string | null): Promise<unknown>;
  protectedContent(): Promise<unknown>;
  protect(kind: ContentKind, id: string, input: object): Promise<unknown>;
  calendar(params: { startAt?: string; endAt?: string; projectId?: string }): Promise<unknown>;
  createCalendarList(input: Record<string, unknown>): Promise<unknown>;
  updateCalendarList(id: string, input: Record<string, unknown>): Promise<unknown>;
  projectTemplate(action: TemplateAction): Promise<unknown>;
  eventRegistration(action: RegistrationAction): Promise<unknown>;
  calendarMemos(target: CalendarMemoTarget, input?: unknown): Promise<unknown>;
  shareCalendar(request: CalendarShareRequest): Promise<unknown>;
  deleteCalendarList(id: string): Promise<unknown>;
  respondToCalendarEvent(id: string, status: unknown): Promise<unknown>;
  createCalendarEvent(input: Record<string, unknown>, env?: Env): Promise<unknown>;
  updateCalendarEvent(id: string, input: Record<string, unknown>, env?: Env): Promise<unknown>;
  chooseCalendarEventSlot(id: string, startAt: unknown, env?: Env): Promise<unknown>;
  dashboard(options: { lite?: boolean; announcementsOnly?: boolean }): Promise<unknown>;
  homeResume(options: { visited?: VisitedRef[]; invalidVisited?: InvalidVisitedEntry[]; now?: Date }): Promise<unknown>;
  notifications(): Promise<unknown>;
  updateNotificationReadState(id: string, isRead: boolean): Promise<unknown>;
  markAllNotificationsRead(): Promise<void>;
  deleteNotification(id: string): Promise<void>;
  listMemos(options: MemoListOptions): Promise<unknown>;
  getMemo(id: string): Promise<unknown>;
  listChannels(pinned: boolean): Promise<unknown>;
  listOpenChannels(options: { page: number; perPage: number }): Promise<unknown>;
  joinOpenChannel(slug: string): Promise<unknown>;
  leaveChannel(slug: string): Promise<void>;
  getChannel(slug: string): Promise<unknown>;
  listChannelFocusLogs(slug: string): Promise<unknown>;
  hideChannelFocusLog(slug: string, id: string): Promise<void>;
  listChannelMemos(slug: string, options: { page: number; perPage: number }): Promise<unknown>;
  createChannel(input: Record<string, unknown>): Promise<unknown>;
  updateChannel(slug: string, input: Record<string, unknown>): Promise<unknown>;
  deleteChannel(slug: string): Promise<void>;
  pinChannel(slug: string, pinned: boolean): Promise<unknown>;
  reorderChannels(slugs: unknown): Promise<unknown>;
  listChannelMembers(slug: string): Promise<unknown>;
  addChannelMember(slug: string, input: { publicId?: string; username?: string }): Promise<unknown>;
  removeChannelMember(slug: string, userId: string): Promise<void>;
  getChannelInvite(slug: string): Promise<unknown>;
  createChannelInvite(slug: string): Promise<unknown>;
  deleteChannelInvite(slug: string): Promise<void>;
  getChannelInvitePreview(token: string): Promise<unknown>;
  joinChannelInvite(token: string): Promise<unknown>;
  getJournalReminderPreference(): Promise<unknown>;
  updateJournalReminderPreference(input: { enabled?: unknown; time?: unknown }): Promise<unknown>;
  listPushSubscriptions(): Promise<unknown>;
  upsertPushSubscription(input: unknown): Promise<unknown>;
  deletePushSubscription(id: string): Promise<void>;
  sendTestPushNotifications(env: Env): Promise<unknown>;
  search(params: SearchParams): Promise<unknown>;
  journalReview(range: ReviewRange): Promise<unknown>;
  listJournalEntries(input: { date?: string; from?: string; to?: string; mode?: string; summary?: string }): Promise<unknown>;
  getJournalEntry(id: string): Promise<unknown>;
  createJournalEntryIdempotent(key: string, request: IdempotentRequest, input: Record<string, unknown>): Promise<Response>;
  createJournalEntry(input: Record<string, unknown>): Promise<unknown>;
  updateJournalEntry(id: string, input: Record<string, unknown>): Promise<unknown>;
  deleteJournalEntry(id: string): Promise<void>;
  focusSessions(options: { channelSlug?: string; includeSummary: boolean }): Promise<unknown>;
  createFocusSession(input: Record<string, unknown>): Promise<unknown>;
  transitionFocusSession(id: string, action: "pause" | "resume" | "complete", completionNote?: unknown): Promise<unknown>;
  getPublicPost(slug: string): Promise<unknown>;
  listPublicPosts(options: { page: number; perPage: number; postFormat?: string; q?: string; followingSubject?: string }): Promise<unknown>;
  getPublicProfile(username: string): Promise<unknown>;
  getPeopleInvite(publicId: string): Promise<unknown>;
  searchPeople(query?: string): Promise<unknown>;
  followNetwork(kind: "following" | "followers"): Promise<unknown>;
  followRecommendations(): Promise<unknown>;
  searchFollowCandidates(query?: string): Promise<unknown>;
  followRelation(username?: string): Promise<unknown>;
  onboarding(): Promise<unknown>;
  notionConnection(): Promise<unknown>;
  connectNotion(input: Record<string, unknown>, env: Env): Promise<unknown>;
  updateNotionConnection(input: Record<string, unknown>, env: Env): Promise<unknown>;
  syncNotion(env: Env): Promise<unknown>;
  pushNotionDocument(documentId: string, env: Env): Promise<unknown>;
  googleCalendarConnection(): Promise<unknown>;
  disconnectGoogleCalendarConnection(): Promise<unknown>;
  completeGoogleCalendarOAuth(subject: string, input: { code?: unknown; state?: unknown }, env: Env): Promise<unknown>;
  listGoogleCalendarEvents(range: { startAt?: string; endAt?: string }, env: Env): Promise<unknown>;
  disconnectNotionConnection(): Promise<unknown>;
  completeNotionOAuth(subject: string, input: { code?: unknown; state?: unknown }, env: Env): Promise<unknown>;
  updateOnboarding(input: Record<string, unknown>): Promise<unknown>;
  createFollow(input: Record<string, unknown>): Promise<unknown>;
  deleteFollow(followeeId: string): Promise<void>;
  createMemo(input: object): Promise<unknown>;
  updateMemo(id: string, input: object): Promise<unknown>;
  deleteMemo(id: string): Promise<void>;
  createMemoIdempotent(key: string, request: IdempotentRequest, input: object): Promise<Response>;
  createTaskIdempotent(key: string, request: IdempotentRequest, input: TaskCreateInput): Promise<Response>;
  delegateMemo(id: string): Promise<unknown>;
  listMemoShares(id: string): Promise<unknown>;
  rejectMemoShareCreation(id: string): Promise<never>;
  deleteMemoShare(memoId: string, shareId: string): Promise<void>;
  addMemoChannels(memoId: string, channelIds: string[]): Promise<unknown>;
  deleteMemoChannel(memoId: string, channelId: string): Promise<void>;
  listMemoComments(memoId: string): Promise<unknown>;
  createMemoComment(memoId: string, body: unknown): Promise<unknown>;
  list(params: { q?: string; limit?: number }): Promise<unknown>;
  timeline(): Promise<unknown>;
  show(id: string): Promise<unknown>;
  createProject(input: ProjectCreateInput): Promise<unknown>;
  updateProject(id: string, input: ProjectUpdateInput): Promise<unknown>;
  deleteProject(id: string): Promise<void>;
  updateProjectBoardOrder(id: string, input: ProjectBoardOrderInput): Promise<unknown>;
  createProjectStatusOption(id: string, input: StatusOptionInput): Promise<unknown>;
  listProjectStatusOptions(id: string): Promise<unknown>;
  updateProjectStatusOption(id: string, optionId: string, input: StatusOptionInput): Promise<unknown>;
  reorderProjectStatusOptions(id: string, optionIds: unknown): Promise<unknown>;
  deleteProjectStatusOption(id: string, optionId: string): Promise<void>;
  getProjectInvite(id: string): Promise<unknown>;
  createProjectInvite(id: string): Promise<unknown>;
  deleteProjectInvite(id: string): Promise<void>;
  getProjectInvitePreview(token: string): Promise<unknown>;
  joinProjectInvite(token: string): Promise<unknown>;
  tasks(id: string, params: TaskParams): Promise<unknown>;
  inbox(id: string): Promise<unknown>;
  globalInbox(): Promise<unknown>;
  listDocuments(params: DocumentListParams): Promise<unknown>;
  getDocumentRevisions(id: string, revisionId?: string): Promise<unknown>;
  restoreDocumentRevision(id: string, revisionId: string, expected: unknown): Promise<unknown>;
  getDocument(id: string): Promise<unknown>;
  getDocumentSheetCapabilities(): Promise<unknown>;
  getDocumentSheet(id: string): Promise<unknown>;
  createDocumentSheet(input: unknown, key: string): Promise<Response>;
  updateDocumentSheet(id: string, input: unknown): Promise<unknown>;
  getDocumentMarkdown(id: string, now?: Date): Promise<unknown>;
  getDocumentLinkIndex(): Promise<unknown>;
  createDocument(input: DocumentCreateInput): Promise<unknown>;
  importDocuments(input: unknown): Promise<unknown>;
  getImportQuota(): Promise<unknown>;
  updateDocument(id: string, input: DocumentUpdateInput): Promise<unknown>;
  deleteDocument(id: string): Promise<void>;
  publishDocument(id: string): Promise<unknown>;
  listTasks(params: TaskListParams): Promise<unknown>;
  createTask(input: TaskCreateInput): Promise<unknown>;
  updateTask(id: string, input: TaskUpdateInput): Promise<unknown>;
  deleteTask(id: string): Promise<void>;
  getTask(id: string): Promise<unknown>;
  transitionTask(id: string, params: TaskTransitionParams): Promise<unknown>;
  approveTask(id: string): Promise<unknown>;
  partialApproveTask(id: string, sections: unknown): Promise<unknown>;
  reviseTask(id: string, revisionNote: unknown): Promise<unknown>;
  createTaskDocument(id: string, input: TaskDocumentInput): Promise<unknown>;
  linkTaskDocument(id: string, documentId: string): Promise<unknown>;
  unlinkTaskDocument(id: string, documentId: string): Promise<unknown>;
  getMeLite(): Promise<unknown>;
  getMeProfile(): Promise<unknown>;
  updateMe(input: Record<string, unknown>): Promise<unknown>;
  getMeFull(range?: string | null, now?: Date): Promise<unknown>;
}

export interface ProjectCreateInput {
  name?: unknown;
  description?: unknown;
  outcome?: unknown;
}

export interface ProjectUpdateInput {
  completed?: unknown;
  name?: unknown;
  description?: unknown;
  outcome?: unknown;
  board_settings?: unknown;
}

export interface ProjectBoardOrderInput {
  moved_task_id?: unknown;
  target_section_key?: unknown;
  task_ids?: unknown;
}

export interface TaskParams {
  scope?: "next" | "active" | "references";
  status?: string;
  statusOptionId?: string;
  delegationType?: string;
  limit: number;
  cursor?: Cursor;
  story: boolean;
}

const STATUSES = ["pending", "in_progress", "waiting_approval", "approved", "revising", "failed"];
const LANE_KEYS = new Set(["needs_judgment", "in_motion", "archived"]);
const DEFAULT_LANE_LABELS: Record<string, string> = {
  needs_judgment: "要判断", in_motion: "進行中", archived: "保管済み",
};
const INBOX_SECTIONS = [
  { key: "needs_judgment", statuses: ["waiting_approval", "revising"] },
  { key: "in_motion", statuses: ["pending", "in_progress", "failed"] },
  { key: "archived", statuses: ["approved"] },
] as const;
const PRODUCTION_KEYS = ["drafts", "review_waiting", "ready_to_publish", "published"] as const;
const DEFAULT_STATUS_OPTIONS = [
  { key: "pending", name: "Ready", category: "todo", color: "blue", canonical: "pending" },
  { key: "in_progress", name: "進行中", category: "in_progress", color: "blue", canonical: "in_progress" },
  { key: "failed", name: "Blocked", category: "in_progress", color: "red", canonical: "failed" },
  { key: "waiting_approval", name: "Close待ち", category: "in_progress", color: "yellow", canonical: "waiting_approval" },
  { key: "revising", name: "手直し中", category: "in_progress", color: "purple", canonical: "revising" },
  { key: "approved", name: "完了", category: "complete", color: "green", canonical: "approved" },
] as const;

function iso(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function boardSettings(value: unknown) {
  const source = value && typeof value === "object" ? (value as { lane_labels?: unknown }).lane_labels : undefined;
  const labels: Record<string, string> = {};
  if (source && typeof source === "object") {
    for (const [key, raw] of Object.entries(source)) {
      const label = String(raw).trim();
      if (LANE_KEYS.has(key) && label) labels[key] = [...label].slice(0, 24).join("");
    }
  }
  return { lane_labels: labels };
}

function statusOption(row: QueryResultRow, prefix = "option_") {
  if (row[`${prefix}id`] == null) return null;
  return {
    id: String(row[`${prefix}id`]), key: row[`${prefix}key`], name: row[`${prefix}name`],
    category: row[`${prefix}category`], color: row[`${prefix}color`], position: row[`${prefix}position`],
    canonical_status: row[`${prefix}canonical_status`],
  };
}

function projectPayload(row: QueryResultRow) {
  return {
    id: String(row.id), name: row.name, description: row.description, outcome: row.outcome,
    board_settings: boardSettings(row.board_settings), active_task_count: Number(row.active_task_count),
    awaiting_approval_count: Number(row.awaiting_approval_count), ready_task_count: Number(row.ready_task_count),
    blocked_task_count: Number(row.blocked_task_count), ready_to_publish_count: Number(row.ready_to_publish_count),
    last_activity_at: iso(row.last_activity_at),
    created_at: iso(row.created_at),
    ...(Object.hasOwn(row, "completed_at") ? { completed_at: iso(row.completed_at) } : {}),
    role: row.role, can_manage_invite: row.role === "owner",
  };
}

function taskPayload(row: QueryResultRow) {
  const sourceMemo = row.source_memo_id != null || String(row.source_memo_text ?? "").length > 0
    ? { id: row.source_memo_id == null ? null : String(row.source_memo_id), memo_text: row.memo_text ?? row.source_memo_text }
    : null;
  return {
    id: String(row.id), title: row.title, status: row.status, status_option: statusOption(row),
    delegation_type: row.delegation_type, revision_count: row.revision_count, board_position: row.board_position,
    time_budget_minutes: row.time_budget_minutes, created_at: iso(row.created_at), scheduled_at: iso(row.scheduled_at),
    approved_at: iso(row.approved_at), project_id: row.project_id == null ? null : String(row.project_id),
    project_name: row.project_name, labels: row.labels, external_url: row.external_url,
    source_memo: sourceMemo,
  };
}

const projectSql = (detail = false) => `
  SELECT p.*, CASE WHEN p.user_id = $1 THEN 'owner' ELSE 'editor' END AS role,
    count(t.id) FILTER (WHERE t.status IN ('pending','in_progress','waiting_approval','revising')) AS active_task_count,
    count(t.id) FILTER (WHERE t.status = 'waiting_approval') AS awaiting_approval_count,
    count(t.id) FILTER (WHERE t.status = 'pending') AS ready_task_count,
    count(t.id) FILTER (WHERE t.status = 'failed') AS blocked_task_count,
    count(t.id) AS total_task_count,
    count(t.id) FILTER (WHERE t.status = 'approved') AS completed_task_count,
    min(t.scheduled_at) FILTER (WHERE t.status <> 'approved') AS nearest_scheduled_at,
    ${detail ? `(SELECT count(*) FROM documents d WHERE d.project_id = p.id AND d.user_id = $1
      AND d.document_kind = 'knowledge' AND d.closed_at IS NULL) AS document_count,` : ""}
    (SELECT count(*) FROM documents d WHERE d.project_id = p.id AND d.user_id = $1
      AND d.document_kind = 'post' AND d.publication_status <> 'published') AS ready_to_publish_count, CURRENT_TIMESTAMP AS _read_at
  FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
  WHERE (p.user_id = $1 OR EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1))`;

export class PostgresProjectReader implements ProjectReader {
  async reviewShare(action: ReviewShareAction) { return documentReviewShare(this.client, this.userId, action); }
  async publicReviewShare(slug: string) { return publicReviewShare(this.client, slug); }
  async postReviewComment(slug: string, input: unknown, subject: string | null) { return postReviewComment(this.client, slug, input, subject); }
  async calendar(params: { startAt?: string; endAt?: string; projectId?: string }) {
    return queryCalendar(this.client, this.userId, calendarRange(params.startAt, params.endAt), { projectId: params.projectId });
  }
  async createCalendarList(input: Record<string, unknown>) { return createCalendarList(this.client, this.userId, input); }
  async updateCalendarList(id: string, input: Record<string, unknown>) { return updateCalendarList(this.client, this.userId, id, input); }
  async projectTemplate(action: TemplateAction) { return projectTemplate(this.client, this.userId, action); }
  async eventRegistration(action: RegistrationAction) { return eventRegistration(this.client, this.userId, action); }
  async calendarMemos(target: CalendarMemoTarget, input?: unknown) { return calendarMemos(this.client, this.userId, target, input); }
  async shareCalendar(request: CalendarShareRequest) { return shareCalendar(this.client, this.userId, request); }
  async deleteCalendarList(id: string) { return deleteCalendarList(this.client, this.userId, id); }
  async respondToCalendarEvent(id: string, status: unknown) { return respondToCalendarEvent(this.client, this.userId, id, status); }
  async createCalendarEvent(input: Record<string, unknown>, env?: Env) { return createCalendarEvent(this.client, this.userId, input, env); }
  async updateCalendarEvent(id: string, input: Record<string, unknown>, env?: Env) { return updateCalendarEvent(this.client, this.userId, id, input, env); }
  async chooseCalendarEventSlot(id: string, startAt: unknown, env?: Env) { return chooseCalendarEventSlot(this.client, this.userId, id, startAt, env); }
  private client: PoolClient;
  private userId: string;

  private frontendOrigins: readonly string[];

  private readonly protection?: ProtectionAccess;

  private readonly onSaved?: ContextSave;

  protectedContent() { return listProtected(this.client, this.userId); }
  async protect(kind: ContentKind, id: string, input: object) {
    const result = await changeProtection(this.client, this.userId, kind, id, input, this.protection);
    this.onSaved?.(kind,[id]);
    return result;
  }

  constructor(client: PoolClient, userId: string, frontendOrigins: readonly string[] = [], protection?: ProtectionAccess, onSaved?: ContextSave) {
    this.onSaved = onSaved;
    this.protection = protection;
    this.frontendOrigins = frontendOrigins;
    this.client = client;
    this.userId = userId;
  }

  async dashboard(options: { lite?: boolean; announcementsOnly?: boolean }) {
    return queryDashboard(this.client, this.userId, options);
  }

  async homeResume(options: { visited?: VisitedRef[]; invalidVisited?: InvalidVisitedEntry[]; now?: Date }) {
    return queryHomeResume(this.client, this.userId, options);
  }

  async notifications() {
    return queryNotifications(this.client, this.userId);
  }

  async updateNotificationReadState(id: string, isRead: boolean) {
    return updateNotificationReadState(this.client, this.userId, id, isRead);
  }

  async markAllNotificationsRead() {
    await markAllNotificationsRead(this.client, this.userId);
  }

  async deleteNotification(id: string) {
    await deleteNotification(this.client, this.userId, id);
  }

  async listMemos(options: MemoListOptions) {
    return queryMemos(this.client, this.userId, options);
  }

  async getMemo(id: string) {
    return queryMemoShow(this.client, this.userId, id, this.protection);
  }
  async listChannels(pinned: boolean) { return queryChannels(this.client, this.userId, pinned); }
  async listOpenChannels(options: { page: number; perPage: number }) { return queryOpenChannels(this.client, this.userId, options); }
  async joinOpenChannel(slug: string) { return joinOpenChannel(this.client, this.userId, slug); }
  async leaveChannel(slug: string) { await leaveChannel(this.client, this.userId, slug); }
  async getChannel(slug: string) { return queryChannel(this.client, this.userId, slug); }
  async listChannelFocusLogs(slug: string) {
    return queryChannelFocusLogs(this.client, this.userId, slug);
  }
  async hideChannelFocusLog(slug: string, id: string) {
    return hideChannelFocusLog(this.client, this.userId, slug, id);
  }
  async listChannelMemos(slug: string, options: { page: number; perPage: number }) {
    return queryChannelMemos(this.client, this.userId, slug, options);
  }
  async createChannel(input: Record<string, unknown>) { return createChannel(this.client, this.userId, input); }
  async updateChannel(slug: string, input: Record<string, unknown>) { return updateChannel(this.client, this.userId, slug, input); }
  async deleteChannel(slug: string) { await deleteChannel(this.client, this.userId, slug); }
  async pinChannel(slug: string, pinned: boolean) { return pinChannel(this.client, this.userId, slug, pinned); }
  async reorderChannels(slugs: unknown) { return reorderChannels(this.client, this.userId, slugs); }
  async listChannelMembers(slug: string) { return queryChannelMembers(this.client, this.userId, slug); }
  async addChannelMember(slug: string, input: { publicId?: string; username?: string }) { return addChannelMember(this.client, this.userId, slug, input); }
  async removeChannelMember(slug: string, userId: string) { await removeChannelMember(this.client, this.userId, slug, userId); }
  async getChannelInvite(slug: string) { return getChannelInvite(this.client, this.userId, slug); }
  async createChannelInvite(slug: string) { return createChannelInvite(this.client, this.userId, slug); }
  async deleteChannelInvite(slug: string) { await deleteChannelInvite(this.client, this.userId, slug); }
  async getChannelInvitePreview(token: string) { return getChannelInvitePreview(this.client, token); }
  async joinChannelInvite(token: string) { return joinChannelInvite(this.client, this.userId, token); }
  async getJournalReminderPreference() { return queryJournalReminderPreference(this.client, this.userId); }
  async updateJournalReminderPreference(input: { enabled?: unknown; time?: unknown }) {
    return updateJournalReminderPreference(this.client, this.userId, input);
  }
  async search(params: SearchParams) { return querySearch(this.client, this.userId, params); }
  async journalReview(range: ReviewRange) { return queryJournalReview(this.client, this.userId, range); }
  async listJournalEntries(input: { date?: string; from?: string; to?: string; mode?: string; summary?: string }) {
    return queryJournalEntries(this.client, this.userId, input);
  }
  async getJournalEntry(id: string) { return queryJournalEntry(this.client, this.userId, id); }
  async createJournalEntryIdempotent(key: string, request: IdempotentRequest, input: Record<string, unknown>) {
    return runIdempotentCreate(this.client, this.userId, { key, ...request }, async () => ({
      status: 201, body: JSON.stringify(await this.createJournalEntry(input)),
    }));
  }
  async createJournalEntry(input: Record<string, unknown>) { return createJournalEntry(this.client, this.userId, input); }
  async updateJournalEntry(id: string, input: Record<string, unknown>) { return updateJournalEntry(this.client, this.userId, id, input); }
  async deleteJournalEntry(id: string) { await deleteJournalEntry(this.client, this.userId, id); }
  async listPushSubscriptions() { return queryPushSubscriptions(this.client, this.userId); }
  async upsertPushSubscription(input: unknown) { return upsertPushSubscription(this.client, this.userId, input); }
  async deletePushSubscription(id: string) { await deletePushSubscription(this.client, this.userId, id); }
  async sendTestPushNotifications(env: Env) { return sendTestPushDeliveries(this.client, this.userId, env); }
  async focusSessions(options: { channelSlug?: string; includeSummary: boolean }) {
    return queryFocusSessions(this.client, this.userId, options);
  }
  async createFocusSession(input: Record<string, unknown>) { return createFocusSession(this.client, this.userId, input); }
  async transitionFocusSession(id: string, action: "pause" | "resume" | "complete", completionNote?: unknown) {
    return transitionFocusSession(this.client, this.userId, id, action, completionNote);
  }
  async getPublicPost(slug: string) { return queryPublicPost(this.client, slug); }
  async listPublicPosts(options: { page: number; perPage: number; postFormat?: string; q?: string; followingSubject?: string }) {
    return queryPublicPosts(this.client, options);
  }
  async getPublicProfile(username: string) { return queryPublicProfile(this.client, username); }
  async getPeopleInvite(publicId: string) { return queryPeopleInvite(this.client, publicId); }
  async searchPeople(query?: string) { return queryPeopleSearch(this.client, this.userId, query); }
  async followNetwork(kind: "following" | "followers") { return queryFollowNetwork(this.client, this.userId, kind); }
  async followRecommendations() { return queryFollowRecommendations(this.client, this.userId); }
  async searchFollowCandidates(query?: string) { return queryFollowSearch(this.client, this.userId, query); }
  async followRelation(username?: string) { return queryFollowRelation(this.client, this.userId, username); }
  async onboarding() { return queryOnboarding(this.client, this.userId); }
  async notionConnection() { return queryNotionConnection(this.client, this.userId); }
  async connectNotion(input: Record<string, unknown>, env: Env) { return connectNotion(this.client, this.userId, input, env); }
  async updateNotionConnection(input: Record<string, unknown>, env: Env) { return updateNotionConnection(this.client, this.userId, input, env); }
  async syncNotion(env: Env) {
    const result = await syncNotion(this.client, this.userId, env);
    const state = await queryNotionConnection(this.client, this.userId);
    return { notion_sync: { ...result.notion_sync, notion_connection: state.notion_connection } };
  }
  async pushNotionDocument(documentId: string, env: Env) { return pushNotionDocument(this.client, this.userId, documentId, env); }
  async googleCalendarConnection() { return queryGoogleCalendarConnection(this.client, this.userId); }
  async disconnectGoogleCalendarConnection() { return disconnectGoogleCalendarConnection(this.client, this.userId); }
  async completeGoogleCalendarOAuth(subject: string, input: { code?: unknown; state?: unknown }, env: Env) {
    return completeGoogleCalendarOAuth(this.client, this.userId, subject, input, env);
  }
  async listGoogleCalendarEvents(range: { startAt?: string; endAt?: string }, env: Env) {
    return listGoogleCalendarEvents(this.client, this.userId, range, env);
  }
  async disconnectNotionConnection() { return disconnectNotionConnection(this.client, this.userId); }
  async completeNotionOAuth(subject: string, input: { code?: unknown; state?: unknown }, env: Env) {
    return completeNotionOAuth(this.client, this.userId, subject, input, env);
  }
  async updateOnboarding(input: Record<string, unknown>) { return updateOnboarding(this.client, this.userId, input); }
  async createFollow(input: Record<string, unknown>) { return createFollow(this.client, this.userId, input); }
  async deleteFollow(followeeId: string) { await deleteFollow(this.client, this.userId, followeeId); }
  async createMemo(input: object) {
    const result = await createMemo(this.client, this.userId, input);
    this.onSaved?.("memo", [result.memo.id]);
    return result;
  }
  async createMemoIdempotent(key: string, request: IdempotentRequest, input: { memo_text?: unknown; mode?: unknown; project_id?: unknown; channel_ids?: unknown }) {
    let createdId: string | undefined;
    const response = await runIdempotentCreate(this.client, this.userId, { key, ...request }, async () => {
      const id = await createMemoInTransaction(this.client, this.userId, input);
      const memo = await queryMemoShow(this.client, this.userId, id);
      createdId = id;
      return {
        status: 201,
        body: JSON.stringify(memo),
        events: [{ name: "memo_captured", properties: { memo_id: String(id) } }],
      };
    });
    if (createdId && response.ok && !response.headers.has(IDEMPOTENCY_REPLAYED_HEADER)) this.onSaved?.("memo", [createdId]);
    return response;
  }
  async updateMemo(id: string, input: object) {
    const result = await updateMemo(this.client, this.userId, id, input, this.protection);
    this.onSaved?.("memo", [id]);
    return result;
  }
  async deleteMemo(id: string) { await deleteMemo(this.client, this.userId, id, this.protection); }
  async delegateMemo(id: string) {
    const result = await delegateMemo(this.client, this.userId, id);
    this.onSaved?.("task", [result.task.id]);
    this.onSaved?.("memo", [id]);
    return result;
  }
  async listMemoShares(id: string) { return queryMemoShares(this.client, this.userId, id); }
  async rejectMemoShareCreation(id: string) { return rejectMemoShareCreation(this.client, this.userId, id); }
  async deleteMemoShare(memoId: string, shareId: string) { await deleteMemoShare(this.client, this.userId, memoId, shareId); }
  async addMemoChannels(memoId: string, channelIds: string[]) { return addMemoChannels(this.client, this.userId, memoId, channelIds); }
  async deleteMemoChannel(memoId: string, channelId: string) { await deleteMemoChannel(this.client, this.userId, memoId, channelId); }
  async listMemoComments(memoId: string) { return listMemoComments(this.client, this.userId, memoId); }
  async createMemoComment(memoId: string, body: unknown) { return createMemoComment(this.client, this.userId, memoId, body); }

  async list({ q, limit }: { q?: string; limit?: number }) {
    const query = q?.trim();
    const result = await this.client.query(`${projectSql()}
      AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' OR p.description ILIKE '%' || $2 || '%' OR p.outcome ILIKE '%' || $2 || '%')
      GROUP BY p.id ORDER BY p.last_activity_at DESC LIMIT $3`, [this.userId, query ? sanitizeSqlLike(query) : null, limit ?? 2147483647]);
    return { projects: result.rows.map((row) => ({
      ...projectPayload(row), total_task_count: Number(row.total_task_count),
      completed_task_count: Number(row.completed_task_count), nearest_scheduled_at: iso(row.nearest_scheduled_at),
    })) };
  }

  async timeline() {
    // A missing completion column uses the list's legacy task counts. An explicit NULL means active.
    const projects = await this.client.query(`SELECT p.id, p.name,
      to_jsonb(p) ? 'completed_at' AS has_completed_at,
      (to_jsonb(p)->>'completed_at')::timestamp AT TIME ZONE 'UTC' AS completed_at,
      CASE WHEN p.user_id = $1 THEN 'owner' ELSE 'editor' END AS role,
      count(t.id) AS total_task_count,
      count(t.id) FILTER (WHERE t.status = 'approved') AS completed_task_count,
      CURRENT_TIMESTAMP AS _read_at
      FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
      WHERE p.user_id = $1 OR EXISTS (
        SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1
      ) GROUP BY p.id ORDER BY p.last_activity_at DESC, p.id DESC`, [this.userId]);
    const limit = 2000;
    const tasks = await this.client.query(`SELECT t.id, t.project_id, t.title, t.status,
      t.scheduled_at AT TIME ZONE 'UTC' AS scheduled_at,
      t.approved_at AT TIME ZONE 'UTC' AS approved_at,
      o.id AS option_id, o.key AS option_key, o.name AS option_name, o.category AS option_category,
      o.color AS option_color, o.position AS option_position, o.canonical_status AS option_canonical_status,
      CURRENT_TIMESTAMP AS _read_at
      FROM tasks t JOIN projects p ON p.id = t.project_id
      LEFT JOIN project_status_options o ON o.id = t.project_status_option_id AND o.project_id = p.id
      WHERE p.user_id = $1 OR EXISTS (
        SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1
      ) ORDER BY t.scheduled_at ASC NULLS LAST, t.id ASC LIMIT $2`, [this.userId, limit + 1]);
    return {
      projects: projects.rows.map(row => ({
        id: String(row.id), name: row.name, role: row.role,
        ...(row.has_completed_at ? { completed_at: iso(row.completed_at) } : {}),
        total_task_count: Number(row.total_task_count), completed_task_count: Number(row.completed_task_count),
      })),
      tasks: tasks.rows.slice(0, limit).map(row => ({
        id: String(row.id), project_id: String(row.project_id), title: row.title, status: row.status,
        status_option: statusOption(row),
        scheduled_at: row.scheduled_at == null ? null : new Date(row.scheduled_at).toISOString(),
        approved_at: iso(row.approved_at),
      })),
      truncated: tasks.rows.length > limit,
    };
  }

  async createProject(input: ProjectCreateInput) {
    return createProject(this.client, this.userId, input);
  }

  async updateProject(id: string, input: ProjectUpdateInput) {
    return updateProject(this.client, this.userId, id, input);
  }

  async deleteProject(id: string) {
    return deleteProject(this.client, this.userId, id);
  }

  async updateProjectBoardOrder(id: string, input: ProjectBoardOrderInput) {
    return updateProjectBoardOrder(this.client, this.userId, id, input);
  }

  async createProjectStatusOption(id: string, input: StatusOptionInput) {
    return createProjectStatusOption(this.client, this.userId, id, input);
  }
  async listProjectStatusOptions(id: string) { return listProjectStatusOptions(this.client, this.userId, id); }

  async updateProjectStatusOption(id: string, optionId: string, input: StatusOptionInput) {
    return updateProjectStatusOption(this.client, this.userId, id, optionId, input);
  }

  async reorderProjectStatusOptions(id: string, optionIds: unknown) {
    return reorderProjectStatusOptions(this.client, this.userId, id, optionIds);
  }

  async deleteProjectStatusOption(id: string, optionId: string) {
    return deleteProjectStatusOption(this.client, this.userId, id, optionId);
  }

  async getProjectInvite(id: string) {
    return getProjectInvite(this.client, this.userId, id);
  }

  async createProjectInvite(id: string) {
    return createProjectInvite(this.client, this.userId, id);
  }

  async deleteProjectInvite(id: string) {
    return deleteProjectInvite(this.client, this.userId, id);
  }

  async getProjectInvitePreview(token: string) {
    return getProjectInvitePreview(this.client, token);
  }

  async joinProjectInvite(token: string) {
    return joinProjectInvite(this.client, this.userId, token);
  }

  private async project(id: string, detail = false) {
    const result = await this.client.query(`${projectSql(detail)} AND p.id = $2 GROUP BY p.id`, [this.userId, id]);
    if (!result.rows[0]) throw new ProjectNotFoundError();
    return result.rows[0];
  }

  private async options(id: string) {
    const result = await this.client.query(`SELECT id AS option_id, key AS option_key, name AS option_name,
      category AS option_category, color AS option_color, position AS option_position,
      canonical_status AS option_canonical_status, CURRENT_TIMESTAMP AS _read_at FROM project_status_options
      WHERE project_id = $1 ORDER BY position, id`, [id]);
    return result.rows.map((row) => statusOption(row));
  }

  async show(id: string) {
    const row = await this.project(id, true);
    const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
    const countRows = await this.client.query("SELECT status, count(*) AS count, CURRENT_TIMESTAMP AS _read_at FROM tasks WHERE project_id = $1 GROUP BY status", [id]);
    for (const count of countRows.rows) if (STATUSES.includes(count.status)) counts[count.status] = Number(count.count);
    return { project: {
      ...projectPayload(row), status_options: await this.options(id), task_counts_by_status: counts,
      nearest_scheduled_at: iso(row.nearest_scheduled_at),
      document_count: row.role === "owner" ? Number(row.document_count) : null,
    } };
  }

  async tasks(id: string, params: TaskParams) {
    // Recheck membership on every page without recomputing all Project totals.
    const { rows: [project] } = await this.client.query(`SELECT p.id, p.name, CURRENT_TIMESTAMP AS _read_at
      FROM projects p WHERE p.id = $2 AND (p.user_id = $1 OR EXISTS (
        SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1))`, [this.userId, id]);
    if (!project) throw new ProjectNotFoundError();
    const next = params.scope === "next";
    const values: unknown[] = [id, params.status ?? null, params.statusOptionId ?? null, params.delegationType ?? null,
      params.cursor?.timestamp ?? null, params.cursor?.id ?? null, next ? 1 : params.limit + 1, this.userId];
    // CURRENT_TIMESTAMP is STABLE: Hyperdrive must read the DB rather than an
    // older cached result. Keep it internal to the explicit payload mappings.
    const result = await this.client.query(`SELECT t.*, p.name AS project_name, m.memo_text,
      to_char(t.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS cursor_created_at,
      o.id AS option_id, o.key AS option_key, o.name AS option_name, o.category AS option_category,
      o.color AS option_color, o.position AS option_position, o.canonical_status AS option_canonical_status, CURRENT_TIMESTAMP AS _read_at
      FROM tasks t JOIN projects p ON p.id = t.project_id
      LEFT JOIN memos m ON m.id = t.source_memo_id AND ${memoReadableSql("m", "$8")} LEFT JOIN project_status_options o ON o.id = t.project_status_option_id
      WHERE t.project_id = $1 AND ($2::text IS NULL OR t.status = $2)
        AND ($3::bigint IS NULL OR t.project_status_option_id = $3) AND ($4::text IS NULL OR t.delegation_type = $4)
        AND ($5::timestamp IS NULL OR (t.created_at, t.id) < ($5::timestamp, $6::bigint))
        ${next || params.scope === "active" ? "AND t.status <> 'approved'" : ""}
        ${params.scope === "references" ? "AND t.external_url IS NOT NULL" : ""}
      ORDER BY ${next ? "CASE WHEN t.status IN ('in_progress','revising') THEN 0 ELSE 1 END, t.scheduled_at ASC NULLS LAST," : ""}
        t.created_at DESC, t.id DESC LIMIT $7`, values);
    const hasMore = result.rows.length > params.limit;
    const rows = result.rows.slice(0, params.limit);
    const tasks = rows.map(row => ({ ...taskPayload(row), can_link_from_sheet: String(row.user_id) === this.userId })) as Array<Record<string, unknown>>;
    if (params.story && tasks.length) {
      const events = await this.client.query(`SELECT id, task_id, event_type, from_status, to_status, created_at, CURRENT_TIMESTAMP AS _read_at
        FROM task_status_events WHERE task_id = ANY($1::bigint[]) ORDER BY created_at, id`, [tasks.map((task) => task.id)]);
      const grouped = new Map<string, unknown[]>();
      for (const event of events.rows) {
        const key = String(event.task_id); const list = grouped.get(key) ?? [];
        list.push({ id: String(event.id), event_type: event.event_type, from_status: event.from_status,
          to_status: event.to_status, created_at: iso(event.created_at) }); grouped.set(key, list);
      }
      for (const task of tasks) task.status_events = grouped.get(String(task.id)) ?? [];
    }
    const last = rows.at(-1);
    return {
      project: { id: String(project.id), name: project.name }, status_options: await this.options(id), tasks,
      next_cursor: hasMore && last ? encodeCursor(last.cursor_created_at, String(last.id)) : null,
    };
  }

  async inbox(id: string) {
    const row = await this.project(id);
    const tasks = await this.client.query(`SELECT t.*, p.name AS project_name, m.memo_text,
      o.id AS option_id, o.key AS option_key, o.name AS option_name, o.category AS option_category,
      o.color AS option_color, o.position AS option_position, o.canonical_status AS option_canonical_status, CURRENT_TIMESTAMP AS _read_at
      FROM tasks t JOIN projects p ON p.id = t.project_id
      LEFT JOIN memos m ON m.id = t.source_memo_id AND ${memoReadableSql("m", "$2")} LEFT JOIN project_status_options o ON o.id = t.project_status_option_id
      WHERE t.project_id = $1 ORDER BY t.board_position ASC, t.created_at DESC`, [id, this.userId]);
    const production = await this.client.query(`SELECT CASE
        WHEN d.publication_status = 'published' THEN 'published'
        WHEN d.document_kind = 'post' THEN 'ready_to_publish'
        WHEN t.status IN ('waiting_approval', 'revising') THEN 'review_waiting'
        ELSE 'drafts'
      END AS category, COUNT(*)::int AS count, CURRENT_TIMESTAMP AS _read_at
      FROM documents d ${DOCUMENT_TASK_JOIN}
      WHERE d.user_id = $1 AND d.project_id = $2 GROUP BY 1`, [this.userId, id]);
    const full = projectPayload(row);
    const labels = { ...DEFAULT_LANE_LABELS, ...full.board_settings.lane_labels };
    const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
    for (const task of tasks.rows) if (STATUSES.includes(task.status)) counts[task.status] += 1;
    const productionCounts = Object.fromEntries(PRODUCTION_KEYS.map((key) => [key, 0]));
    for (const item of production.rows) {
      if ((PRODUCTION_KEYS as readonly string[]).includes(item.category)) {
        productionCounts[item.category] = Number(item.count);
      }
    }
    return {
      project: {
        id: full.id, name: full.name, outcome: full.outcome, board_settings: full.board_settings,
        role: full.role, can_manage_invite: full.can_manage_invite, status_options: await this.options(id),
      },
      sections: INBOX_SECTIONS.map((section) => ({
        key: section.key,
        label: labels[section.key],
        tasks: tasks.rows.filter((task) => (section.statuses as readonly string[]).includes(task.status)).map(taskPayload),
      })),
      progress: {
        tasks: {
          remaining: STATUSES.filter((status) => status !== "approved").reduce((sum, status) => sum + counts[status], 0),
          ready: counts.pending,
          in_progress: counts.in_progress + counts.revising,
          blocked: counts.failed,
          close_waiting: counts.waiting_approval,
          completed: counts.approved,
        },
        production: productionCounts,
      },
    };
  }

  async globalInbox() {
    const result = await this.client.query(`SELECT t.*, p.name AS project_name, m.memo_text,
      o.id AS option_id, o.key AS option_key, o.name AS option_name, o.category AS option_category,
      o.color AS option_color, o.position AS option_position, o.canonical_status AS option_canonical_status, CURRENT_TIMESTAMP AS _read_at
      FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
      LEFT JOIN memos m ON m.id = t.source_memo_id AND ${memoReadableSql("m", "$1")} LEFT JOIN project_status_options o ON o.id = t.project_status_option_id
      WHERE t.user_id = $1 AND t.status IN ('waiting_approval', 'revising')
      ORDER BY t.created_at DESC`, [this.userId]);
    return {
      section: { key: "needs_judgment", label: "要判断" },
      tasks: result.rows.map(taskPayload),
    };
  }

  async listDocuments(params: DocumentListParams) {
    return queryDocuments(this.client, this.userId, params);
  }

  async getDocumentSheetCapabilities() { return { sheet_capabilities: { enabled: await documentSheetStorageReady(this.client) } }; }
  async getDocumentSheet(id: string) { return readDocumentSheet(this.client,this.userId,id); }
  async createDocumentSheet(input: unknown,key: string) { return createDocumentSheet(this.client,this.userId,input,key,this.frontendOrigins); }
  async updateDocumentSheet(id: string,input: unknown) { return updateDocumentSheet(this.client,this.userId,id,input,this.frontendOrigins); }

  async getDocumentRevisions(id: string, revisionId?: string) {
    return readDocumentRevisions(this.client, this.userId, id, revisionId);
  }

  async restoreDocumentRevision(id: string, revisionId: string, expected: unknown) {
    const result = await restoreDocumentRevision(this.client, this.userId, id, revisionId, expected);
    this.onSaved?.("document", [id]);
    return result;
  }

  async getDocument(id: string) {
    return queryDocumentShow(this.client, this.userId, id, this.protection);
  }

  async getDocumentMarkdown(id: string, now?: Date) {
    return queryDocumentMarkdown(this.client, this.userId, id, now, this.protection);
  }

  async getDocumentLinkIndex() {
    return queryDocumentLinkIndex(this.client, this.userId);
  }

  async getImportQuota() {
    return queryImportQuota(this.client, this.userId);
  }

  async importDocuments(input: unknown) {
    const result = await importDocuments(this.client, this.userId, input);
    this.onSaved?.("document", result.created.map(item => item.id));
    return result;
  }

  async createDocument(input: DocumentCreateInput) {
    const result = await createDocument(this.client, this.userId, input);
    this.onSaved?.("document", [result.document.id]);
    return result;
  }

  async updateDocument(id: string, input: DocumentUpdateInput) {
    const result = await updateDocument(this.client, this.userId, id, input, this.protection);
    this.onSaved?.("document", [id]);
    return result;
  }

  async deleteDocument(id: string) {
    return deleteDocument(this.client, this.userId, id, this.protection);
  }

  async publishDocument(id: string) {
    return publishDocument(this.client, this.userId, id, () => this.onSaved?.("document", [id]));
  }

  async listTasks(params: TaskListParams) {
    return queryTasks(this.client, this.userId, params);
  }

  async getTask(id: string) {
    return queryTaskShow(this.client, this.userId, id);
  }

  async createTask(input: TaskCreateInput) {
    const result = await createTask(this.client, this.userId, input);
    this.onSaved?.("task", [result.task.id]);
    return result;
  }

  async createTaskIdempotent(key: string, request: IdempotentRequest, input: TaskCreateInput) {
    let createdId: string | undefined;
    const response = await runIdempotentCreate(this.client, this.userId, { key, ...request }, async () => {
      const { events, payload } = await createTaskInTransaction(this.client, this.userId, input);
      createdId = payload.task.id;
      return { status: 201, body: JSON.stringify(payload), events };
    });
    if (createdId && response.ok && !response.headers.has(IDEMPOTENCY_REPLAYED_HEADER)) this.onSaved?.("task", [createdId]);
    return response;
  }

  async updateTask(id: string, input: TaskUpdateInput) {
    const result = await updateTask(this.client, this.userId, id, input);
    this.onSaved?.("task", [id]);
    return result;
  }
  async createTaskDocument(id: string, input: TaskDocumentInput) {
    const result = await createTaskDocument(this.client, this.userId, id, input);
    this.onSaved?.("document", [result.document.id]);
    return result;
  }
  async linkTaskDocument(id: string, documentId: string) {
    const result = await linkTaskDocument(this.client, this.userId, id, documentId);
    this.onSaved?.("document", [documentId]);
    return result;
  }
  async unlinkTaskDocument(id: string, documentId: string) {
    const result = await unlinkTaskDocument(this.client, this.userId, id, documentId);
    this.onSaved?.("document", [documentId]);
    return result;
  }

  async deleteTask(id: string) {
    return deleteTask(this.client, this.userId, id);
  }

  async transitionTask(id: string, params: TaskTransitionParams) {
    return transitionTask(this.client, this.userId, id, params);
  }

  async approveTask(id: string) {
    return approveTask(this.client, this.userId, id);
  }

  async partialApproveTask(id: string, sections: unknown) {
    return partialApproveTask(this.client, this.userId, id, sections);
  }

  async reviseTask(id: string, revisionNote: unknown) {
    return reviseTask(this.client, this.userId, id, revisionNote);
  }

  async getMeLite() {
    const payload = await queryMeLite(this.client, this.userId);
    if (!payload) throw new UserNotProvisionedError();
    return payload;
  }

  async getMeProfile() {
    const payload = await queryMeProfile(this.client, this.userId);
    if (!payload) throw new UserNotProvisionedError();
    return payload;
  }

  async updateMe(input: Record<string, unknown>) { return updateMeProfile(this.client, this.userId, input); }

  async getMeFull(range?: string | null, now?: Date) {
    const payload = await queryMeFull(this.client, this.userId, range, now);
    if (!payload) throw new UserNotProvisionedError();
    return payload;
  }
}

export async function insertProjectInTransaction(client: PoolClient, userId: string, input: ProjectCreateInput) {
  const name = input.name == null ? "" : String(input.name).trim();
  if (!name) throw new ProjectValidationError("Name can't be blank", { name: ["can't be blank"] });
  const inserted = await client.query(
    `INSERT INTO projects (user_id, name, description, outcome, last_activity_at, created_at, updated_at)
     VALUES ($1::bigint, $2, $3, $4, NOW(), NOW(), NOW()) RETURNING id::text`,
    [userId, name, String(input.description ?? ""), String(input.outcome ?? "")],
  );
  const projectId = inserted.rows[0].id as string;
  const values: unknown[] = [];
  const rows = DEFAULT_STATUS_OPTIONS.map((option, position) => {
    const offset = values.length;
    values.push(projectId, option.key, option.name, option.category, option.color, option.canonical, position);
    return `($${offset + 1}::bigint, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, NOW(), NOW())`;
  });
  await client.query(
    `INSERT INTO project_status_options
      (project_id, key, name, category, color, canonical_status, position, created_at, updated_at)
     VALUES ${rows.join(", ")}`,
    values,
  );
  return projectId;
}

export async function createProject(client: PoolClient, userId: string, input: ProjectCreateInput) {
  await client.query("BEGIN");
  try {
    const projectId = await insertProjectInTransaction(client, userId, input);
    const payload = await new PostgresProjectReader(client, userId).show(projectId);
    await client.query("COMMIT");
    await emitProductEvent(client, userId, "project_created", { project_id: String(projectId) });
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function updateProject(client: PoolClient, userId: string, projectId: string, input: ProjectUpdateInput) {
  await client.query("BEGIN");
  try {
    const selected = await client.query(
      `SELECT p.*, p.id::text, p.user_id::text
       FROM projects p
       WHERE p.id = $2::bigint AND (p.user_id = $1::bigint OR EXISTS (
         SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1::bigint
       ))
       LIMIT 1 FOR UPDATE OF p`,
      [userId, projectId],
    );
    const current = selected.rows[0];
    if (!current) throw new ProjectNotFoundError();
    if (String(current.user_id) !== userId) throw new ProjectForbiddenError();

    if (Object.hasOwn(input, "completed") && typeof input.completed !== "boolean") {
      throw new ProjectValidationError("Completed must be a boolean", { completed: ["must be a boolean"] });
    }

    const name = Object.hasOwn(input, "name") ? String(input.name ?? "") : String(current.name);
    if (!name.trim()) throw new ProjectValidationError("Name can't be blank", { name: ["can't be blank"] });
    const description = Object.hasOwn(input, "description") ? String(input.description ?? "") : String(current.description);
    const outcome = Object.hasOwn(input, "outcome") ? String(input.outcome ?? "") : String(current.outcome);
    let settings = current.board_settings ?? {};
    if (Object.hasOwn(input, "board_settings")) {
      const requested = input.board_settings;
      settings = requested && typeof requested === "object" && Object.hasOwn(requested, "lane_labels")
        ? boardSettings(requested) : {};
    }

    const unchangedCompletion = Object.keys(input).length === 1 && Object.hasOwn(input, "completed")
      && Object.hasOwn(current, "completed_at") && (current.completed_at != null) === input.completed;
    if (!unchangedCompletion) {
      await client.query(
        `UPDATE projects SET name = $2, description = $3, outcome = $4, board_settings = $5,
           last_activity_at = NOW(), updated_at = NOW()
           ${Object.hasOwn(input, "completed") ? ", completed_at = CASE WHEN $6::boolean THEN COALESCE(completed_at, NOW()) ELSE NULL END" : ""}
         WHERE id = $1::bigint`,
        Object.hasOwn(input, "completed") ? [projectId, name, description, outcome, settings, input.completed] : [projectId, name, description, outcome, settings],
      );
    }
    const payload = await new PostgresProjectReader(client, userId).show(projectId);
    await client.query("COMMIT");
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function deleteProject(client: PoolClient, userId: string, projectId: string): Promise<void> {
  await client.query("BEGIN");
  try {
    if (!/^\d+$/.test(projectId) || BigInt(projectId) <= 0n) throw new ProjectNotFoundError();
    const owned = await client.query(
      `SELECT id::text FROM projects
       WHERE id = $1::bigint AND user_id = $2::bigint
       LIMIT 1 FOR UPDATE`,
      [projectId, userId],
    );
    if (!owned.rows[0]) throw new ProjectNotFoundError();

    await client.query(
      `UPDATE tasks SET project_status_option_id = NULL
       WHERE project_status_option_id IN (SELECT id FROM project_status_options WHERE project_id = $1::bigint)`,
      [projectId],
    );
    for (const table of ["memos", "tasks", "documents"]) {
      await client.query(`UPDATE ${table} SET project_id = NULL WHERE project_id = $1::bigint`, [projectId]);
    }
    for (const table of ["project_memberships", "project_invites", "project_status_options"]) {
      await client.query(`DELETE FROM ${table} WHERE project_id = $1::bigint`, [projectId]);
    }
    const deleted = await client.query(
      "DELETE FROM projects WHERE id = $1::bigint AND user_id = $2::bigint",
      [projectId, userId],
    );
    if (deleted.rowCount !== 1) throw new ProjectNotFoundError();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

const BOARD_LANES: Record<string, { statuses: string[]; targetStatus: string }> = {
  needs_judgment: { statuses: ["waiting_approval", "revising"], targetStatus: "waiting_approval" },
  in_motion: { statuses: ["pending", "in_progress", "failed"], targetStatus: "in_progress" },
  archived: { statuses: ["approved"], targetStatus: "approved" },
};

export async function updateProjectBoardOrder(
  client: PoolClient, userId: string, projectId: string, input: ProjectBoardOrderInput,
) {
  await client.query("BEGIN");
  try {
    const visible = await client.query(
      `SELECT p.id::text FROM projects p WHERE p.id = $2::bigint AND (
         p.user_id = $1::bigint OR EXISTS (
           SELECT 1 FROM project_memberships pm WHERE pm.project_id = p.id AND pm.user_id = $1::bigint
         )
       ) LIMIT 1 FOR UPDATE OF p`,
      [userId, projectId],
    );
    if (!visible.rows[0]) throw new ProjectNotFoundError();

    const targetKey = String(input.target_section_key ?? "");
    const lane = BOARD_LANES[targetKey];
    if (!lane) throw new ProjectBoardOrderError("project_board_section_invalid", "指定されたレーンには移動できません");
    const movedId = String(input.moved_task_id ?? "");
    const movedResult = await client.query(
      `SELECT id::text, status, approved_at FROM tasks
       WHERE project_id = $1::bigint AND id = $2::bigint FOR UPDATE`,
      [projectId, movedId],
    );
    const moved = movedResult.rows[0];
    if (!moved) throw new TaskNotFoundError(movedId);

    const taskIds = [...new Set(Array.isArray(input.task_ids) ? input.task_ids.map(String) : [])];
    if (!taskIds.includes(String(moved.id))) {
      throw new ProjectBoardOrderError("project_board_order_missing_task", "移動した委託が並び順に含まれていません");
    }
    const candidates = await client.query(
      `SELECT id::text, status FROM tasks
       WHERE project_id = $1::bigint AND id = ANY($2::bigint[]) FOR UPDATE`,
      [projectId, taskIds],
    );
    if (candidates.rows.length !== taskIds.length) {
      throw new ProjectBoardOrderError("project_board_order_invalid", "並び替え対象に存在しない委託が含まれています");
    }
    if (candidates.rows.some((task) => String(task.id) !== String(moved.id) && !lane.statuses.includes(task.status))) {
      throw new ProjectBoardOrderError("project_board_order_lane_mismatch", "指定されたレーンに含められない委託が並び順に含まれています");
    }

    const nextStatus = lane.statuses.includes(moved.status) ? moved.status : lane.targetStatus;
    let completedNow = false;
    if (nextStatus !== moved.status) {
      const previousStatus = moved.status;
      completedNow = nextStatus === "approved";
      const option = await client.query(
        `SELECT id::text FROM project_status_options
         WHERE project_id = $1::bigint AND canonical_status = $2 LIMIT 1`,
        [projectId, nextStatus],
      );
      const approvedAt = nextStatus === "approved" ? (moved.approved_at ?? new Date()) : null;
      await client.query(
        `UPDATE tasks SET status = $2, approved_at = $3, project_status_option_id = $4::bigint,
           updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint`,
        [movedId, nextStatus, approvedAt, option.rows[0]?.id ?? null],
      );
      await client.query(
        `INSERT INTO task_status_events (task_id, event_type, from_status, to_status, created_at, updated_at)
         VALUES ($1::bigint, 'status_changed', $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [movedId, previousStatus, nextStatus],
      );
    }
    for (const [position, taskId] of taskIds.entries()) {
      await client.query(
        "UPDATE tasks SET board_position = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1::bigint",
        [taskId, position],
      );
    }

    const result = await client.query(`SELECT t.*, p.name AS project_name, m.memo_text,
      o.id AS option_id, o.key AS option_key, o.name AS option_name, o.category AS option_category,
      o.color AS option_color, o.position AS option_position, o.canonical_status AS option_canonical_status, CURRENT_TIMESTAMP AS _read_at
      FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
      LEFT JOIN memos m ON m.id = t.source_memo_id AND ${memoReadableSql("m", "$2")} LEFT JOIN project_status_options o ON o.id = t.project_status_option_id
      WHERE t.id = $1::bigint`, [movedId, userId]);
    const payload = { task: taskPayload(result.rows[0]) };
    await client.query("COMMIT");
    if (completedNow) {
      await emitProductEvent(client, userId, "task_completed", {
        project_id: String(projectId),
        task_id: String(movedId),
      });
    }
    return payload;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

const ACCOUNT_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1::text))";

function accountLockKey(subject: string): string {
  return `account:${subject}`;
}

function generatePublicId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let id = "rn_";
  for (const byte of bytes) id += alphabet[byte % 36];
  return id;
}

function normalizeUsername(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
}

export function usernameBaseFor(session: AuthenticatedSession): string {
  const emailLocal = (session.claims.email ?? "").split("@")[0] ?? "";
  for (const source of [session.claims.name?.trim() ?? "", emailLocal]) {
    const base = normalizeUsername(source);
    if (base.length >= 3) return base.slice(0, 24);
  }
  return "user";
}

export function usernameCandidate(base: string, attempt: number): string {
  if (attempt === 0) return base;
  if (attempt < 10) return `${base}_${attempt}`;
  // Past the sequential space (e.g. many users sharing the same base), spread
  // candidates out with a random suffix instead of retrying the same names.
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let suffix = "";
  for (const byte of bytes) suffix += alphabet[byte % 36];
  return `${base.slice(0, 25)}_${suffix}`;
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "23505";
}

export const PROVISION_MAX_ATTEMPTS = 16;

// Serializes provisioning against DELETE /api/v1/account so a provision can
// never resurrect a row after the withdrawal committed. Must run inside a
// transaction; the lock is released by COMMIT/ROLLBACK.
export async function acquireAccountProvisionLock(client: Pick<PoolClient, "query">, subject: string): Promise<void> {
  await client.query(ACCOUNT_LOCK_SQL, [accountLockKey(subject)]);
}

// Inserts the public.users row for a freshly signed-up (or re-provisioned)
// account. Must run inside a transaction while the account lock is held.
export async function insertProvisionedUser(client: Pick<PoolClient, "query">, session: AuthenticatedSession, username: string): Promise<string | undefined> {
  const email = session.claims.email?.trim();
  if (!email) throw new UserNotProvisionedError();
  const displayName = session.claims.name?.trim() || email.split("@")[0] || email;
  const inserted = await client.query(
    `INSERT INTO users (supabase_id, email, display_name, username, public_id, created_at, updated_at)
     VALUES ($1::uuid, $2, $3, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT (supabase_id) DO NOTHING
     RETURNING id::text`,
    [session.subject, email, displayName, username, generatePublicId()]);
  const row = inserted.rows[0]
    ?? (await client.query("SELECT id::text FROM users WHERE supabase_id = $1::uuid LIMIT 1", [session.subject])).rows[0];
  return row?.id as string | undefined;
}

// Creates the public.users row for a freshly signed-up (or re-provisioned)
// account. Serialized against DELETE /api/v1/account via the advisory lock so
// a provision can never resurrect a row after the withdrawal committed.
export async function ensureUserProvisioned(client: Pick<PoolClient, "query">, session: AuthenticatedSession): Promise<string> {
  const email = session.claims.email?.trim();
  if (!email) throw new UserNotProvisionedError();
  const base = usernameBaseFor(session);
  for (let attempt = 0; attempt < PROVISION_MAX_ATTEMPTS; attempt += 1) {
    try {
      await client.query("BEGIN");
      await acquireAccountProvisionLock(client, session.subject);
      const withdrawn = await client.query(
        "SELECT 1 FROM withdrawn_users WHERE supabase_id = $1::uuid LIMIT 1", [session.subject]);
      if (withdrawn.rows[0]) throw new AccountWithdrawnError();
      // A tombstoned email means this subject is a re-login of a withdrawn
      // account (new auth.users id): require the explicit rejoin screen
      // instead of silently provisioning a fresh account.
      const rejoin = await client.query(
        "SELECT 1 FROM withdrawn_users WHERE lower(email) = lower($1::text) LIMIT 1", [email]);
      if (rejoin.rows[0]) throw new RejoinRequiredError();
      const id = await insertProvisionedUser(client, session, usernameCandidate(base, attempt));
      await client.query("COMMIT");
      if (!id) throw new UserNotProvisionedError();
      return id;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* already outside tx */ }
      if (error instanceof ProtectionError || error instanceof ContentKeyError || error instanceof SheetUnavailableError || error instanceof SheetConflictError || error instanceof AccountWithdrawnError || error instanceof RejoinRequiredError || error instanceof UserNotProvisionedError) throw error;
      if (isUniqueViolation(error) && attempt < PROVISION_MAX_ATTEMPTS - 1) continue;
      throw error;
    }
  }
  throw new UserNotProvisionedError();
}

async function provisionUserWithWriter(env: Env, session: AuthenticatedSession): Promise<string> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new UserNotProvisionedError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try { return await ensureUserProvisioned(client, session); }
    finally { client.release(); }
  } finally { await pool.end(); }
}

export { decodeCursor } from "./cursor.ts";

export async function withProjectReader<T>(env: Env, session: AuthenticatedSession, fn: (reader: ProjectReader) => Promise<T>): Promise<T> {
  if (!env.HYPERDRIVE?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try {
      const user = await client.query("SELECT id::text FROM users WHERE supabase_id = $1::uuid LIMIT 1", [session.subject]);
      const userId = user.rows[0]?.id ?? await provisionUserWithWriter(env, session);
      return await fn(new PostgresProjectReader(client, userId, (env.FRONTEND_URLS ?? "http://localhost:3000").split(",").map(value=>value.trim()).filter(Boolean), { session, secret: env.CONTENT_PROTECTION_KEY }));
    } finally { client.release(); }
  } catch (error) {
    if (error instanceof ReviewShareError || error instanceof ProtectionError || error instanceof ContentKeyError || error instanceof SheetUnavailableError || error instanceof SheetConflictError || error instanceof AccountWithdrawnError || error instanceof RejoinRequiredError || error instanceof UserNotProvisionedError || error instanceof ProjectNotFoundError || error instanceof ProjectForbiddenError
      || error instanceof OwnedProjectNotFoundError || error instanceof DocumentNotFoundError || error instanceof DocumentConflictError || error instanceof DocumentValidationError
      || error instanceof AccessibleProjectNotFoundError || error instanceof TaskNotFoundError
      || error instanceof ProjectInviteForbiddenError || error instanceof ProjectInviteNotFoundError
      || error instanceof NotificationNotFoundError || error instanceof MemoNotFoundError
      || error instanceof ChannelNotFoundError || error instanceof ChannelForbiddenError
      || error instanceof ChannelInviteForbiddenError || error instanceof ChannelInviteNotFoundError
      || error instanceof ChannelMemberNotFoundError
      || error instanceof JournalEntryFilterError || error instanceof JournalEntryNotFoundError
      || error instanceof TemplateError
      || error instanceof FocusSessionNotFoundError || error instanceof FollowPeerNotFoundError) throw error;
    logUnhandledError("reader request", error);
    throw new DatabaseUnavailableError();
  } finally { await pool.end(); }
}

export async function withProjectWriter<T>(env: Env, session: AuthenticatedSession, fn: (writer: ProjectReader) => Promise<T>, ctx?: ContextExecution): Promise<T> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try {
      const user = await client.query("SELECT id::text FROM users WHERE supabase_id = $1::uuid LIMIT 1", [session.subject]);
      const userId = user.rows[0]?.id ?? await ensureUserProvisioned(client, session);
      return await fn(new PostgresProjectReader(client, userId, (env.FRONTEND_URLS ?? "http://localhost:3000").split(",").map(value=>value.trim()).filter(Boolean), { session, secret: env.CONTENT_PROTECTION_KEY },
        (kind,ids) => scheduleSavedContext(env,ctx,userId,kind,ids)));
    } finally { client.release(); }
  } catch (error) {
    if (error instanceof ReviewShareError || error instanceof ProtectionError || error instanceof ContentKeyError || error instanceof SheetUnavailableError || error instanceof SheetConflictError || error instanceof AccountWithdrawnError || error instanceof RejoinRequiredError || error instanceof UserNotProvisionedError || error instanceof ProjectNotFoundError || error instanceof ProjectForbiddenError
      || error instanceof TemplateError || error instanceof RegistrationError || error instanceof CalendarMemoError || error instanceof CalendarSharingError || error instanceof CalendarListNotFoundError || error instanceof CalendarListValidationError
      || error instanceof CalendarEventNotFoundError || error instanceof CalendarEventValidationError
      || error instanceof CalendarParticipantNotFoundError || error instanceof CalendarResponseRequestError
      || error instanceof ProjectBoardOrderError
      || error instanceof ProjectStatusOptionNotFoundError || error instanceof ProjectStatusOptionOrderError || error instanceof ProjectStatusOptionValidationError
      || error instanceof ProjectValidationError || error instanceof TaskNotFoundError
      || error instanceof OwnedProjectNotFoundError || error instanceof DocumentNotFoundError || error instanceof DocumentConflictError || error instanceof DocumentValidationError
      || error instanceof AccessibleProjectNotFoundError || error instanceof TaskNotWaitingApprovalError || error instanceof TaskRequestError || error instanceof TaskValidationError
      || error instanceof TaskRevisionNoteRequiredError || error instanceof TaskSectionRevisionRequiredError || error instanceof TaskStatusInvalidError
      || error instanceof TaskStatusOptionInvalidError || error instanceof TaskDocumentLinkError
      || error instanceof ProjectInviteForbiddenError || error instanceof ProjectInviteNotFoundError
      || error instanceof NotificationNotFoundError || error instanceof MemoNotFoundError || error instanceof MemoValidationError
      || error instanceof ChannelNotFoundError || error instanceof ChannelForbiddenError
      || error instanceof ChannelOrderError || error instanceof ChannelValidationError
      || error instanceof ChannelMemberNotFoundError || error instanceof ChannelOwnerRequiredError
      || error instanceof ChannelInviteForbiddenError || error instanceof ChannelInviteNotFoundError
      || error instanceof JournalReminderPreferenceRequestError
      || error instanceof JournalEntryFilterError || error instanceof JournalEntryNotFoundError || error instanceof JournalEntryValidationError
      || error instanceof FocusSessionNotFoundError || error instanceof FocusSessionActiveConflictError
      || error instanceof FocusSessionInvalidTransitionError || error instanceof FocusSessionValidationError
      || error instanceof SelfFollowError || error instanceof FollowNotFoundError
      || error instanceof OnboardingValidationError || error instanceof MeValidationError
      || error instanceof GoogleCalendarIntegrationError || error instanceof GoogleCalendarExternalError
      || error instanceof GoogleCalendarEventsIntegrationError || error instanceof GoogleCalendarEventsExternalError
      || error instanceof NotionIntegrationError || error instanceof NotionExternalError
      || error instanceof NotionConnectionValidationError || error instanceof NotionConnectionExternalError
      || error instanceof NotionPushConflictError
      || error instanceof PushSubscriptionNotFoundError || error instanceof PushSubscriptionValidationError) throw error;
    logUnhandledError("writer request", error);
    throw new DatabaseUnavailableError();
  } finally { await pool.end(); }
}

export async function withAnonymousProjectReader<T>(env: Env, fn: (reader: ProjectReader) => Promise<T>): Promise<T> {
  if (!env.HYPERDRIVE?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try {
      return await fn(new PostgresProjectReader(client, ""));
    } finally { client.release(); }
  } catch (error) {
    if (error instanceof ReviewShareError || error instanceof TemplateError || error instanceof RegistrationError || error instanceof ProjectInviteNotFoundError || error instanceof ChannelInviteNotFoundError
      || error instanceof PublicPostNotFoundError || error instanceof PublicProfileNotFoundError
      || error instanceof PeopleInviteNotFoundError) throw error;
    throw new DatabaseUnavailableError();
  } finally { await pool.end(); }
}

// Anonymous capability writes must not resolve/provision a browser user.
export async function withAnonymousReviewWriter<T>(env: Env, fn: (writer: ProjectReader) => Promise<T>): Promise<T> {
  if (!env.HYPERDRIVE_WRITER?.connectionString) throw new DatabaseUnavailableError();
  const pool = new Pool({ connectionString: env.HYPERDRIVE_WRITER.connectionString, ...WORKER_PG_POOL_OPTIONS });
  try {
    const client = await pool.connect();
    try { return await fn(new PostgresProjectReader(client, "")); }
    finally { client.release(); }
  } catch (error) {
    if (error instanceof ReviewShareError) throw error;
    throw new DatabaseUnavailableError();
  } finally { await pool.end(); }
}
