import type { PoolClient } from "pg";
import { requestFingerprint, runIdempotentCreate } from "./idempotency.ts";
import { generateProjectInviteToken } from "./project-invites.ts";
import { insertProjectInTransaction } from "./projects.ts";
import { prepareTaskUsage } from "./tasks.ts";

export type TemplateAction =
  | { kind: "gallery"; query: URLSearchParams }
  | { kind: "public"; slug: string }
  | { kind: "clone"; slug: string; key: string }
  | { kind: "orphans" }
  | { kind: "manage"; projectId: string; method: string; input?: unknown }
  | { kind: "orphan"; slug: string; method: string; input?: unknown };

export class TemplateError extends Error {
  status: number;
  constructor(status = 404, message = "テンプレートが見つかりません") {
    super(message);
    this.status = status;
  }
}

type Snapshot = {
  tasks: { title: string; description: string }[];
  documents: { title: string; body: string; document_type: string }[];
  ai_prompts: { title: string; prompt: string }[];
};
const fields = "public_slug,is_published,is_listed,clone_count,title,description,category,tags,snapshot,updated_at";
function invalid(message: string): never { throw new TemplateError(422, message); }
function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("入力内容を確認してください");
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number, field: string, required = false) {
  if (typeof value !== "string" || value.includes("\0") || [...value].length > max || (required && !value.trim())) {
    invalid(`${field}は${required ? "1〜" : ""}${max}文字以内で入力してください`);
  }
  return value.trim();
}
function list(value: unknown, max: number, field: string): unknown[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) invalid(`${field}は${max}件までです`);
  return value;
}
function validId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}
function ids(value: unknown, max: number, field: string) {
  const selected = list(value, max, field).map(id => {
    const str = typeof id === "number" && Number.isSafeInteger(id) ? String(id) : id;
    if (!validId(str)) invalid(`${field}の指定が不正です`);
    return str;
  });
  if (new Set(selected).size !== selected.length) invalid(`${field}が重複しています`);
  return selected;
}

const reason = `CASE WHEN protection_enabled THEN 'protected'
  WHEN content_format <> 'page' THEN 'sheet'
  WHEN document_kind <> 'knowledge' OR publication_status <> 'draft' THEN 'post' END`;

async function candidates(client: PoolClient, scope: string[]) {
  const tasks = await client.query(`SELECT id::text,title,description FROM tasks
    WHERE user_id=$1 AND project_id=$2 ORDER BY board_position,created_at DESC,tasks.id`, scope);
  const documents = await client.query(`SELECT id::text,title,content_format,protection_enabled,document_kind,
    publication_status,(${reason}) IS NULL AS eligible,${reason} AS ineligible_reason
    FROM documents WHERE user_id=$1 AND project_id=$2 ORDER BY generated_at DESC,documents.id DESC`, scope);
  const current = await client.query(`SELECT ${fields},source_task_ids::text[],source_document_ids::text[]
    FROM project_templates WHERE user_id=$1 AND source_project_id=$2`, scope);
  if (!current.rowCount) return { tasks: tasks.rows, documents: documents.rows, template: null };

  // Only mark current owner candidates. Never expose the stored ID arrays or match by title.
  const { source_task_ids, source_document_ids, ...template } = current.rows[0];
  const selectedTasks = new Set<string>(source_task_ids);
  const docOrder = new Map<string, number>(source_document_ids.map((id: string, i: number) => [id, i]));
  return {
    tasks: tasks.rows.map(task => ({ ...task, selected: selectedTasks.has(task.id) })),
    documents: documents.rows.map(doc => ({
      ...doc, selected_position: doc.eligible ? docOrder.get(doc.id) ?? null : null,
    })),
    template,
  };
}

async function buildPreview(client: PoolClient, scope: string[], input: Record<string, unknown>) {
  const title = text(input.title, 80, "テンプレート名", true);
  const description = text(input.description ?? "", 500, "説明");
  const category = text(input.category ?? "", 40, "カテゴリ") || null;
  const tags = list(input.tags, 5, "タグ").map(tag => text(tag, 24, "タグ", true));
  const ai_prompts = list(input.ai_prompts, 10, "AI依頼の型").map(value => {
    const item = object(value);
    return { title: text(item.title, 60, "AI依頼名", true), prompt: text(item.prompt, 2000, "プロンプト", true) };
  });
  const taskIds = ids(input.task_ids, 50, "タスク");
  const docIds = ids(input.document_ids, 20, "ドキュメント");
  if (!taskIds.length && !docIds.length && !ai_prompts.length) invalid("公開する項目を選んでください");
  const tasks = await client.query(`SELECT id::text,title,description FROM tasks
    WHERE user_id=$1 AND project_id=$2 AND id=ANY($3::bigint[])
    ORDER BY board_position,created_at DESC,tasks.id FOR SHARE`, [...scope, taskIds]);
  const missing = taskIds.find(id => !tasks.rows.some(row => row.id === id));
  if (missing) invalid(`タスク ${missing} はこのProjectの本人のタスクではありません`);
  // Lock the originals before writing the snapshot. A concurrent protection change
  // will either invalidate this selection or remove the copy after commit.
  const docs = await client.query(`SELECT id::text,title,document_type,${reason} AS reason,
    CASE WHEN (${reason}) IS NULL THEN left(excerpt,100001) END AS body
    FROM documents WHERE user_id=$1 AND project_id=$2 AND id=ANY($3::bigint[])
    ORDER BY documents.id FOR SHARE`, [...scope, docIds]);
  const documents = docIds.map(id => {
    const doc = docs.rows.find(row => row.id === id);
    if (!doc) invalid(`ドキュメント ${id} はこのProjectの本人のドキュメントではありません`);
    if (doc.reason) invalid(`ドキュメント ${id} は含められません（${doc.reason}）`);
    if ([...doc.body].length > 100000) invalid(`ドキュメント ${id} は10万文字を超えています`);
    return { title: doc.title, body: doc.body, document_type: doc.document_type };
  });
  const snapshot: Snapshot = {
    tasks: tasks.rows.map(({ title, description }) => ({ title, description })), documents, ai_prompts,
  };
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > 1_000_000) invalid("公開内容は1MBまでです");
  if (input.is_listed !== undefined && typeof input.is_listed !== "boolean") invalid("公開範囲を選択してください");
  const preview = { title, description, category, tags, snapshot, is_listed: input.is_listed === true };
  return { preview, taskIds, docIds, version: requestFingerprint(preview) };
}

async function save(client: PoolClient, scope: string[], action: Extract<TemplateAction, {kind:"manage"}>) {
  const input = object(action.input);
  const { preview, taskIds, docIds, version } = await buildPreview(client, scope, input);
  if (action.method === "POST") {
    const author = await client.query("SELECT display_name,username FROM users WHERE id=$1", [scope[0]]);
    return { ...preview, author: author.rows[0], version };
  }
  if (typeof input.publish !== "boolean") invalid("公開状態を指定してください");
  if (preview.is_listed && !input.publish) invalid("全体公開には公開の確認が必要です");
  if ((preview.is_listed || input.version !== undefined) && input.version !== version) {
    throw new TemplateError(409, "内容が変更されました。もう一度プレビューしてください");
  }
  const { title, description, category, tags, snapshot } = preview;
  const saved = await client.query(`INSERT INTO project_templates
    (user_id,source_project_id,public_slug,title,description,category,tags,snapshot,source_document_ids,source_task_ids,is_published,published_at,is_listed)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $11 THEN now() END,$12)
    ON CONFLICT (source_project_id) DO UPDATE SET
      title=excluded.title,description=excluded.description,category=excluded.category,tags=excluded.tags,
      snapshot=excluded.snapshot,source_document_ids=excluded.source_document_ids,source_task_ids=excluded.source_task_ids,
      is_published=excluded.is_published,is_listed=excluded.is_listed,
      published_at=excluded.published_at,updated_at=clock_timestamp()
    WHERE project_templates.user_id=$1 RETURNING ${fields}`,
    [...scope, generateProjectInviteToken(), title, description, category, tags, snapshot, docIds, taskIds, input.publish, preview.is_listed]);
  if (!saved.rowCount) throw new TemplateError();
  return saved.rows[0];
}

async function manage(client: PoolClient, user: string, action: Exclude<TemplateAction, {kind:"public"|"clone"|"gallery"}>) {
  await client.query("SELECT set_config('renote.template_user',$1,true)", [user]);
  if (action.kind === "orphans") {
    return (await client.query(`SELECT public_slug,title,is_published,is_listed,clone_count FROM project_templates
      WHERE user_id=$1 AND source_project_id IS NULL ORDER BY updated_at DESC`, [user])).rows;
  }
  if (action.kind === "manage") {
    const scope = [user, action.projectId];
    if (!validId(action.projectId) || !(await client.query(
      "SELECT 1 FROM projects WHERE user_id=$1 AND id=$2 FOR SHARE", scope)).rowCount) throw new TemplateError();
    if (action.method === "GET") return candidates(client, scope);
    if (action.method === "PUT" || action.method === "POST") return save(client, scope, action);
  }
  const target = action.kind === "manage" ? "source_project_id=$2" : "source_project_id IS NULL AND public_slug=$2";
  const scope = [user, action.kind === "manage" ? action.projectId : action.slug];
  if (action.method === "DELETE") {
    if (!(await client.query(`DELETE FROM project_templates WHERE user_id=$1 AND ${target}`, scope)).rowCount) throw new TemplateError();
    return { deleted: true };
  }
  const input = object(action.input);
  // PATCH can narrow the audience without replacing the snapshot. Listing
  // always requires a matching, owner-reviewed preview through PUT.
  if (input.is_listed !== undefined) {
    if (input.is_listed !== false || input.is_published !== undefined) invalid("公開範囲を確認してください");
    const removed = await client.query(`UPDATE project_templates SET is_listed=false,updated_at=clock_timestamp()
      WHERE user_id=$1 AND ${target} RETURNING ${fields}`, scope);
    if (!removed.rowCount) throw new TemplateError();
    return removed.rows[0];
  }
  const publish = input.is_published;
  if (typeof publish !== "boolean") invalid("公開状態を指定してください");
  const result = await client.query(`UPDATE project_templates SET is_published=$3,
      published_at=CASE WHEN $3 AND NOT is_published THEN now() ELSE published_at END,updated_at=clock_timestamp()
    WHERE user_id=$1 AND ${target}
      AND (NOT $3 OR snapshot <> '{"tasks":[],"documents":[],"ai_prompts":[]}'::jsonb)
    RETURNING ${fields}`, [...scope, publish]);
  if (!result.rowCount) throw new TemplateError();
  return result.rows[0];
}

async function clone(client: PoolClient, user: string, slug: string, key: string) {
  const path = `/api/v1/public/templates/${slug}/clone`;
  return runIdempotentCreate(client, user, {
    key: key || crypto.randomUUID(), path, method: "POST", fingerprint: requestFingerprint({ slug }),
  }, async () => {
    // Serialize the SHARE -> UPDATE lock upgrade and the quota check for this slug.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,1)),set_config('renote.clone_slug',$1,true)", [slug]);
    const template = (await client.query(`SELECT title,description,snapshot FROM project_templates
      WHERE public_slug=$1 AND is_published FOR SHARE`, [slug])).rows[0];
    if (!template) throw new TemplateError();
    const recent = await client.query(`SELECT count(*)::int AS n FROM idempotency_keys
      WHERE user_id=$1 AND method='POST' AND path=$2 AND status=201 AND created_at>now()-interval '24 hours'`, [user,path]);
    if (recent.rows[0].n >= 20) throw new TemplateError(429, "同じテンプレートの複製は24時間に20回までです");
    const project_id = await insertProjectInTransaction(client, user, { name: template.title, description: template.description });
    const { tasks, documents, ai_prompts } = template.snapshot as Snapshot;
    if (tasks.length) {
      await prepareTaskUsage(client, user);
      // The new Project has exactly one pending option. Preserve board order without
      // issuing a separate read of the full task view for each inserted row.
      const events = await client.query(`WITH created AS (
        INSERT INTO tasks (user_id,project_id,title,description,status,board_position,project_status_option_id,created_at,updated_at)
        SELECT $1,$2,item->>'title',item->>'description','pending',ord-1,s.id,now(),now()
        FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS t(item,ord)
        JOIN project_status_options s ON s.project_id=$2 AND s.key='pending' ORDER BY ord
        RETURNING id
      ) INSERT INTO task_status_events (task_id,event_type,to_status,created_at,updated_at)
        SELECT id,'created','pending',now(),now() FROM created`, [user,project_id,JSON.stringify(tasks)]);
      if (events.rowCount !== tasks.length) throw new Error("Missing default Project status");
      await client.query("UPDATE users SET task_usage_count=task_usage_count+$2,updated_at=now() WHERE id=$1", [user,tasks.length]);
    }
    if (ai_prompts.length) documents.push({
      title: "AI依頼の型", document_type: "draft",
      body: ai_prompts.map(({title,prompt}) => `## ${title}\n\n${prompt}`).join("\n\n"),
    });
    // The Project reader orders documents by generated_at DESC, id DESC.
    await client.query(`INSERT INTO documents
      (user_id,project_id,title,excerpt,document_type,document_kind,publication_status,post_format,generated_at,created_at,updated_at)
      SELECT $1,$2,item->>'title',item->>'body',item->>'document_type','knowledge','draft','article',
        now() - ord * interval '1 microsecond',now(),now()
      FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS d(item,ord) ORDER BY ord`,
      [user,project_id,JSON.stringify(documents)]);
    await client.query("UPDATE project_templates SET clone_count=clone_count+1 WHERE public_slug=$1 AND is_published", [slug]);
    return { status: 201, body: JSON.stringify({ project_id }) };
  });
}

const galleryPageSize = 18;

// Keep the original sort key even if the last card is unlisted or deleted.
// The two sorts have disjoint key formats: a UTC timestamp or a nonnegative int4.
function galleryCursor(raw: string | null, sort: "newest" | "popular") {
  if (raw === null) return null;
  const match = /^([^_]{1,27})_([1-9A-HJ-NP-Za-km-z]{24})$/.exec(raw);
  if (!match) invalid("ページの指定を確認してください");
  const [, value, slug] = match;
  if (sort === "popular") {
    if (!/^(0|[1-9]\d{0,9})$/.test(value) || Number(value) > 2147483647) invalid("ページの指定を確認してください");
  } else {
    const millis = value.slice(0, 23) + "Z";
    if (!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)
      || Number.isNaN(Date.parse(millis)) || new Date(millis).toISOString() !== millis) {
      invalid("ページの指定を確認してください");
    }
  }
  return { value, slug };
}

async function gallery(client: PoolClient, query: URLSearchParams) {
  const sort = query.get("sort") ?? "newest";
  if (sort !== "newest" && sort !== "popular") invalid("並び順を確認してください");
  const search = text(query.get("q") ?? "", 100, "検索語");
  const cursor = galleryCursor(query.get("cursor"), sort);

  // Keep PostgreSQL microseconds for the cursor. The public timestamp remains unchanged.
  const rank = sort === "popular" ? "clone_count" : "published_at";
  const cursorRank = sort === "popular" ? "t.clone_count" :
    `to_char(t.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const after = cursor ? `AND (t.${rank}, t.public_slug) < ($3, $4)` : "";
  const args = [search, galleryPageSize + 1];
  if (cursor) args.push(cursor.value, cursor.slug);
  const { rows } = await client.query(`SELECT t.public_slug,t.title,t.description,t.category,t.tags,t.clone_count,t.published_at,
      ${cursorRank} AS cursor_rank,
      json_build_object('display_name',u.display_name,'username',u.username) AS author
    FROM project_templates t JOIN users u ON u.id=t.user_id
    WHERE t.is_published AND t.is_listed ${after}
      AND ($1::text='' OR strpos(lower(concat_ws(' ',t.title,t.description,t.category,array_to_string(t.tags,' '),
        u.display_name,u.username)),lower($1))>0)
    ORDER BY t.${rank} DESC,t.public_slug DESC LIMIT $2`, args);
  const last = rows[galleryPageSize - 1];
  return {
    templates: rows.slice(0, galleryPageSize).map(({ cursor_rank, ...card }) => card),
    next_cursor: rows.length > galleryPageSize ? `${last.cursor_rank}_${last.public_slug}` : null,
  };
}

export async function projectTemplate(client: PoolClient, user: string, action: TemplateAction) {
  if ("slug" in action && !/^[1-9A-HJ-NP-Za-km-z]{24}$/.test(action.slug)) throw new TemplateError();
  const ready = await client.query(`SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.project_templates')
    AND attname='source_task_ids' AND NOT attisdropped`);
  if (!ready.rowCount) throw new TemplateError();
  if (action.kind === "public") {
    const result = await client.query(`SELECT t.title,t.description,t.category,t.tags,t.snapshot,t.clone_count,t.published_at,t.updated_at,
      json_build_object('display_name',u.display_name,'username',u.username) AS author
      FROM project_templates t JOIN users u ON u.id=t.user_id WHERE t.public_slug=$1 AND t.is_published`, [action.slug]);
    if (!result.rowCount) throw new TemplateError();
    return result.rows[0];
  }
  if (!user) throw new TemplateError();
  if (action.kind === "gallery") return gallery(client, action.query);
  if (action.kind === "clone") return clone(client, user, action.slug, action.key);
  await client.query("BEGIN");
  try {
    const result = await manage(client, user, action);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
