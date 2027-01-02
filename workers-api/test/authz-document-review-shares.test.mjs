import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { SignJWT } from "jose"
import {
  authzDbUrl,
  authzInitOnce,
  makeAuthzDb,
  seedUser,
  seedDocument,
  seedMemo,
} from "./helpers/authz-db.mjs"
import {
  documentReviewShare,
  publicReviewShare,
  postReviewComment,
} from "../src/document-review-shares.ts"
import { changeProtection } from "../src/content-protection.ts"
import { createWorker } from "../src/index.ts"
import { PostgresProjectReader } from "../src/projects.ts"
import { queryDocumentShow } from "../src/documents.ts"
import { readDocumentRevisions } from "../src/document-revisions.ts"
import { deleteAccount } from "../src/account-writes.ts"

const enabled = { skip: !authzDbUrl() }
const file = (name) =>
  readFileSync(new URL(`../sql/${name}`, import.meta.url), "utf8")
const roles = [
  "workers_reader",
  "renote_prod_workers_reader",
  "renote_workers_writer",
  "renote_prod_workers_writer",
  "anon",
  "authenticated",
  "service_role",
]
const setup = `DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY[${roles.map((r) => `'${r}'`).join(",")}] LOOP
  IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r); END IF; END LOOP; END $$;
  GRANT USAGE ON SCHEMA public TO ${roles.join(",")};
  GRANT SELECT ON users,documents TO workers_reader,renote_prod_workers_reader,renote_workers_writer,renote_prod_workers_writer;
  GRANT UPDATE(excerpt,updated_at) ON documents TO renote_workers_writer,renote_prod_workers_writer;`
const chain = [
  "product-events-lifecycle-production.sql",
  "create-bot-connections-production.sql",
  "create-bot-writes-production.sql",
  "audit-lifecycle-production.sql",
  "bot-refresh-reuse-production.sql",
  "create-bot-requests-production.sql",
  "add-bot-assignee-routes-production.sql",
  "add-muse-mcp-production.sql",
  "create-document-sheets-production.sql",
  "add-bot-document-append-production.sql",
  "add-content-protection-production.sql",
  "create-document-revisions-production.sql",
  "create-document-review-shares-production.sql",
]
async function fixture(t) {
  const { pool, client: db } = await makeAuthzDb()
  t.after(async () => {
    await db.query("RESET ROLE")
    db.release()
  })
  await authzInitOnce(
    db,
    "public._document_review_fixture",
    setup + chain.map(file).join("\n"),
  )
  const owner = await seedUser(db, "review_owner"),
    other = await seedUser(db, "review_reader")
  const id = await seedDocument(db, owner, { title: "Production plan" })
  await db.query(
    "UPDATE documents SET excerpt='# Outline\n\nCurrent paragraph.' WHERE id=$1",
    [id],
  )
  const subject = async (user) =>
    (await db.query("SELECT supabase_id::text FROM users WHERE id=$1", [user]))
      .rows[0].supabase_id
  const run = (user, method = "GET", input, commentId) =>
    documentReviewShare(db, user, { id, method, input, commentId })
  let issuedVersion
  const create = async (input) => {
    const { share } = await run(owner, "POST", {
      expires_in: "7d",
      allow_comments: true,
      ...(input?.reissue ? { expected_version: issuedVersion } : {}),
      ...input,
    })
    issuedVersion = share.version
    return share.share_slug
  }
  return { db, pool, id, owner, other, subject, run, create }
}
const status = (code) => (e) => e.status === code
const input = {
  section_key: "doc",
  author_name: "Review reader",
  body: "<script>alert('text only')</script>",
}
async function role(db, name, fn) {
  await db.query(`SET ROLE ${name}`)
  try {
    return await fn()
  } finally {
    await db.query("RESET ROLE")
  }
}

for (const reissue of [false, true]) {
  test(
    reissue
      ? "review reissue keeps previous comments private to the owner"
      : "review revoke then issue does not publish earlier comments or deleted excerpts",
    enabled,
    async (t) => {
      const { db, owner, id, run, create } = await fixture(t)
      const first = await create()
      await postReviewComment(
        db,
        first,
        {
          ...input,
          section_key: "b:0123456789abcdef:0",
          section_excerpt: "Deleted text",
        },
        null,
      )
      if (!reissue)
        await run(owner, "DELETE", {
          expected_version: (await run(owner)).share.version,
        })
      await db.query("UPDATE documents SET excerpt='New text' WHERE id=$1", [
        id,
      ])
      const next = await create({ reissue })
      await assert.rejects(publicReviewShare(db, first), status(404))
      const page = await publicReviewShare(db, next)
      assert.deepEqual(page.comments, [])
      assert.doesNotMatch(
        JSON.stringify(page),
        /Deleted text|Review reader|text only/,
      )
      const fresh = await postReviewComment(
        db,
        next,
        { ...input, body: "Fresh" },
        null,
      )
      const { comments } = await publicReviewShare(db, next)
      // json_agg returns time strings, while pg decodes the INSERT timestamp as a Date.
      assert.deepEqual(
        comments.map((c) => ({ ...c, created_at: new Date(c.created_at) })),
        [fresh],
      )
      const history = await run(owner)
      assert.equal(history.unresolved_count, 2)
      assert.equal(history.comments[0].section_excerpt, "Deleted text")
    },
  )
}

test(
  "review PATCH cannot revive expired links or change their settings",
  enabled,
  async (t) => {
    const { db, owner, run, create } = await fixture(t)
    const slug = await create()
    await db.query(
      "UPDATE document_review_shares SET expires_at=clock_timestamp() WHERE share_slug=$1",
      [slug],
    )
    const expected_version = (await run(owner)).share.version
    for (const patch of [
      { expires_in: "never" },
      { expires_in: "30d" },
      { allow_comments: false },
    ]) {
      await assert.rejects(
        run(owner, "PATCH", { ...patch, expected_version }),
        status(404),
      )
      await assert.rejects(publicReviewShare(db, slug), status(404))
    }
    assert.equal((await run(owner)).share.allow_comments, true)
    assert.equal((await run(owner, "DELETE", { expected_version })).share, null)
  },
)

test(
  "review verified profile names accept 40, 41 and 80 characters while guests remain limited to 40",
  enabled,
  async (t) => {
    const { db, other, subject, create } = await fixture(t)
    const slug = await create()
    const account = await subject(other)
    for (const n of [40, 41, 80]) {
      const name = "名".repeat(n)
      await db.query("UPDATE users SET display_name=$1 WHERE id=$2", [
        name,
        other,
      ])
      const posted = await postReviewComment(db, slug, input, account)
      assert.equal(posted.author_name, name)
    }
    await assert.rejects(
      postReviewComment(
        db,
        slug,
        { ...input, author_name: "名".repeat(41) },
        null,
      ),
      status(422),
    )
    await postReviewComment(
      db,
      slug,
      { ...input, author_name: "名".repeat(40) },
      null,
    )
  },
)

test(
  "review shares enforce owner, expiry, reissue and private public projections",
  enabled,
  async (t) => {
    const f = await fixture(t),
      { db, id, owner, other, run, create } = f
    for (const method of ["GET", "POST", "PATCH", "DELETE"])
      await assert.rejects(
        run(other, method, { expires_in: "7d", allow_comments: true }),
        status(404),
      )
    let slug = await create()
    await assert.rejects(create(), status(409))
    const page = await role(db, "renote_prod_workers_reader", () =>
      publicReviewShare(db, slug),
    )
    assert.deepEqual(Object.keys(page).sort(), [
      "allow_comments",
      "author",
      "body",
      "comments",
      "expires_at",
      "title",
      "updated_at",
    ])
    assert.deepEqual(Object.keys(page.author), ["display_name"])
    assert.equal(page.body, "# Outline\n\nCurrent paragraph.")
    await db.query(
      "UPDATE documents SET excerpt='Edited after sharing' WHERE id=$1",
      [id],
    )
    assert.equal(
      (await publicReviewShare(db, slug)).body,
      "Edited after sharing",
    )
    const expected_version = (await run(owner)).share.version
    const changed = await run(owner, "PATCH", {
      expected_version,
      expires_in: "30d",
      allow_comments: false,
    })
    assert.equal(changed.share.share_slug, slug)
    assert.equal(changed.share.allow_comments, false)
    assert.ok(Date.parse(changed.share.expires_at) > Date.now() + 29 * 86400000)
    const never = await run(owner, "PATCH", {
      expected_version,
      expires_in: "never",
    })
    assert.equal(never.share.expires_at, null)
    await run(owner, "PATCH", { expected_version, expires_in: "7d" })
    const comment = await postReviewComment(db, slug, input, null).catch(
      (e) => {
        assert.equal(e.status, 403)
        return null
      },
    )
    assert.equal(comment, null)
    const old = slug
    slug = await create({ reissue: true })
    await assert.rejects(publicReviewShare(db, old), status(404))
    await db.query(
      "UPDATE document_review_shares SET expires_at=clock_timestamp()-interval '1 second' WHERE share_slug=$1",
      [slug],
    )
    assert.equal((await run(owner)).share.expired, true)
    await assert.rejects(publicReviewShare(db, slug), status(404))
    await assert.rejects(postReviewComment(db, slug, input, null), status(404))
    slug = await create({ reissue: true })
    await run(owner, "DELETE", {
      expected_version: (await run(owner)).share.version,
    })
    for (const value of [slug, "bad", "Z".repeat(24)])
      await assert.rejects(publicReviewShare(db, value), status(404))
  },
)

test(
  "review comments use verified account names and owner-only resolution and deletion",
  enabled,
  async (t) => {
    const { db, owner, other, subject, run, create } = await fixture(t)
    const slug = await create()
    await assert.rejects(
      postReviewComment(db, slug, { section_key: "doc", body: "body" }, null),
      status(422),
    )
    const anonymous = await role(db, "renote_prod_workers_writer", () =>
      postReviewComment(db, slug, input, null),
    )
    assert.equal(anonymous.body, input.body)
    assert.equal(anonymous.is_owner, false)
    const signed = await postReviewComment(
      db,
      slug,
      { ...input, author_name: "Spoofed" },
      await subject(owner),
    )
    const name = (
      await db.query("SELECT display_name FROM users WHERE id=$1", [owner])
    ).rows[0].display_name
    assert.equal(signed.author_name, name)
    assert.equal(signed.is_owner, true)
    assert.deepEqual(Object.keys(signed).sort(), [
      "author_name",
      "body",
      "created_at",
      "id",
      "is_owner",
      "section_excerpt",
      "section_key",
      "status",
    ])
    assert.equal((await run(owner)).unresolved_count, 2)
    for (const method of ["PATCH", "DELETE"])
      await assert.rejects(
        run(other, method, { status: "resolved" }, anonymous.id),
        status(404),
      )
    assert.equal(
      (await run(owner, "PATCH", { status: "resolved" }, anonymous.id))
        .unresolved_count,
      1,
    )
    assert.equal(
      (await run(owner, "PATCH", { status: "open" }, anonymous.id))
        .unresolved_count,
      2,
    )
    await assert.rejects(
      run(owner, "PATCH", { status: "invalid" }, anonymous.id),
      status(422),
    )
    await run(owner, "DELETE", undefined, anonymous.id)
    assert.equal((await run(owner)).comments.length, 1)
    await create({ reissue: true })
    assert.equal((await run(owner)).comments.length, 1)
  },
)

test(
  "review comment cap and lifecycle writes serialize concurrent requests",
  enabled,
  async (t) => {
    const { db, pool, id, owner, create } = await fixture(t)
    const slug = await create()
    const {
      rows: [share],
    } = await db.query(
      "SELECT id FROM document_review_shares WHERE share_slug=$1",
      [slug],
    )
    await db.query(
      `INSERT INTO document_review_comments(share_id,document_id,section_key,author_name,body)
    SELECT $1,$2,'doc','Reader','Feedback' FROM generate_series(1,199)`,
      [share.id, id],
    )
    const concurrent = async (fn) => {
      const c = await pool.connect()
      try {
        return await role(c, "renote_prod_workers_writer", () => fn(c))
      } finally {
        c.release()
      }
    }
    const result = await Promise.allSettled([
      concurrent((c) => postReviewComment(c, slug, input, null)),
      concurrent((c) => postReviewComment(c, slug, input, null)),
    ])
    assert.equal(result.filter((r) => r.status === "fulfilled").length, 1)
    assert.equal(result.find((r) => r.status === "rejected").reason.status, 409)
    const issue = await Promise.allSettled([
      concurrent((c) =>
        documentReviewShare(c, owner, {
          id,
          method: "POST",
          input: {
            expires_in: "7d",
            allow_comments: true,
            reissue: true,
            expected_version: String(share.id),
          },
        }),
      ),
      concurrent((c) => postReviewComment(c, slug, input, null)),
    ])
    assert.equal(issue[0].status, "fulfilled")
    assert.equal(issue[1].status, "rejected")
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM document_review_comments WHERE document_id=$1",
          [id],
        )
      ).rows[0].n,
      200,
    )
  },
)

test(
  "review protection revokes links and clears comments and revisions without revival",
  enabled,
  async (t) => {
    const { db, id, owner, run, create } = await fixture(t)
    const slug = await create()
    await postReviewComment(db, slug, input, null)
    await db.query("SELECT set_config('renote.revision_user_id',$1,false)", [
      owner,
    ])
    await db.query(
      "INSERT INTO document_revisions(document_id,user_id,title,excerpt,source) SELECT id,user_id,title,excerpt,'manual' FROM documents WHERE id=$1",
      [id],
    )
    const access = {
      secret: Buffer.alloc(32, 7).toString("base64"),
      session: {
        kind: "browser",
        subject: "",
        role: "authenticated",
        claims: {},
        authentication: {
          sessionId: crypto.randomUUID(),
          aal: "aal2",
          methods: [
            { method: "totp", timestamp: Math.floor(Date.now() / 1000) },
          ],
        },
      },
    }
    await changeProtection(db, owner, "document", id, { enabled: true }, access)
    await assert.rejects(publicReviewShare(db, slug), status(404))
    await assert.rejects(postReviewComment(db, slug, input, null), status(404))
    for (const method of ["GET", "POST", "PATCH", "DELETE"])
      await assert.rejects(
        run(owner, method, { expires_in: "7d", allow_comments: true }),
        status(409),
      )
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM document_review_comments WHERE document_id=$1",
          [id],
        )
      ).rows[0].n,
      0,
    )
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM document_revisions WHERE document_id=$1",
          [id],
        )
      ).rows[0].n,
      0,
    )
    await assert.rejects(
      db.query(
        "INSERT INTO document_review_shares(document_id,user_id,share_slug) VALUES($1,$2,$3)",
        [id, owner, "A".repeat(24)],
      ),
      (e) => e.code === "23514",
    )
    await changeProtection(
      db,
      owner,
      "document",
      id,
      { enabled: false },
      access,
    )
    await assert.rejects(publicReviewShare(db, slug), status(404))
    assert.equal((await run(owner)).share, null)
    const {
      rows: [sheet],
    } = await db.query(
      "INSERT INTO documents(user_id,title,document_type,content_format,generated_at,created_at,updated_at) VALUES($1,'Sheet','draft','sheet',now(),now(),now()) RETURNING id::text",
      [owner],
    )
    const runSheet = (method) =>
      documentReviewShare(db, owner, {
        id: sheet.id,
        method,
        input: { expires_in: "7d", allow_comments: true },
      })
    for (const method of ["GET", "POST", "PATCH", "DELETE"])
      await assert.rejects(runSheet(method), status(409))
    await assert.rejects(
      db.query(
        "INSERT INTO document_review_shares(document_id,user_id,share_slug) VALUES($1,$2,$3)",
        [sheet.id, owner, "B".repeat(24)],
      ),
      (e) => e.code === "23514",
    )
  },
)

test(
  "review schema reapplication preserves least privileges and denies bot reads",
  enabled,
  async (t) => {
    const { db, create } = await fixture(t)
    const slug = await create()
    await postReviewComment(db, slug, input, null)
    await db.query(file("create-document-review-shares-production.sql"))
    for (const name of ["anon", "authenticated", "service_role"])
      for (const table of [
        "document_review_shares",
        "document_review_comments",
      ])
        await assert.rejects(
          role(db, name, () => db.query(`SELECT * FROM ${table}`)),
          (e) => e.code === "42501",
        )
    for (const name of [
      "workers_reader",
      "renote_prod_workers_reader",
      "renote_workers_writer",
      "renote_prod_workers_writer",
    ]) {
      await role(db, name, async () => {
        await db.query("BEGIN")
        try {
          await db.query(
            "SELECT set_config('renote.bot_request_actor','bot',true)",
          )
          assert.equal(
            (await db.query("SELECT * FROM document_review_shares")).rowCount,
            0,
          )
          assert.equal(
            (await db.query("SELECT * FROM document_review_comments")).rowCount,
            0,
          )
        } finally {
          await db.query("ROLLBACK")
        }
        for (const table of [
          "document_review_shares",
          "document_review_comments",
        ]) {
          assert.equal(
            (
              await db.query(
                "SELECT has_column_privilege(current_user,$1,'id','INSERT') AS can",
                [table],
              )
            ).rows[0].can,
            false,
          )
          assert.equal(
            (
              await db.query(
                "SELECT has_column_privilege(current_user,$1,'document_id','UPDATE') AS can",
                [table],
              )
            ).rows[0].can,
            false,
          )
        }
        if (name.includes("reader"))
          assert.equal(
            (
              await db.query(
                "SELECT has_table_privilege(current_user,'document_review_comments','DELETE') AS can",
              )
            ).rows[0].can,
            false,
          )
      })
    }
  },
)

test(
  "review schema absence leaves existing document revisions and protection APIs usable",
  enabled,
  async (t) => {
    const { db, id, owner, create, run } = await fixture(t)
    const slug = await create()
    // Model the previous deployment: its cleanup function does not reference review tables.
    await db.query(file("create-document-revisions-production.sql"))
    await db.query(
      "ALTER TABLE document_review_comments RENAME TO hidden_review_comments",
    )
    try {
      await assert.rejects(run(owner), status(404))
      await assert.rejects(publicReviewShare(db, slug), status(404))
      await assert.rejects(
        postReviewComment(db, slug, input, null),
        status(404),
      )
      assert.ok(await queryDocumentShow(db, owner, id))
      assert.deepEqual(
        (await readDocumentRevisions(db, owner, id)).revisions,
        [],
      )
      const access = {
        secret: Buffer.alloc(32, 7).toString("base64"),
        session: {
          kind: "browser",
          subject: "",
          role: "authenticated",
          claims: {},
          authentication: {
            sessionId: crypto.randomUUID(),
            aal: "aal2",
            methods: [
              { method: "totp", timestamp: Math.floor(Date.now() / 1000) },
            ],
          },
        },
      }
      await changeProtection(
        db,
        owner,
        "document",
        id,
        { enabled: true },
        access,
      )
      await changeProtection(
        db,
        owner,
        "document",
        id,
        { enabled: false },
        access,
      )
      assert.ok(await queryDocumentShow(db, owner, id))
    } finally {
      await db.query(
        "ALTER TABLE hidden_review_comments RENAME TO document_review_comments",
      )
      await db.query(file("create-document-review-shares-production.sql"))
    }
  },
)

test(
  "review withdrawal cascades owned data and retains other authors anonymous feedback",
  enabled,
  async (t) => {
    const { db, id, owner, other, subject, create, run } = await fixture(t)
    const slug = await create()
    const posted = await postReviewComment(
      db,
      slug,
      input,
      await subject(other),
    )
    const guest = await postReviewComment(
      db,
      slug,
      { ...input, body: "Keep guest" },
      null,
    )
    const withdraw = async (user) => {
      const {
        rows: [u],
      } = await db.query("SELECT supabase_id,email FROM users WHERE id=$1", [
        user,
      ])
      await deleteAccount(db, u.supabase_id, u.email)
    }
    await withdraw(other)
    const {
      rows: [comment],
    } = await db.query(
      "SELECT author_user_id,author_name,body FROM document_review_comments WHERE id=$1",
      [posted.id],
    )
    assert.equal(comment.author_user_id, null)
    assert.equal(comment.author_name, "退会したユーザー")
    assert.equal(comment.body, input.body)
    for (const view of [await publicReviewShare(db, slug), await run(owner)]) {
      const former = view.comments.find((c) => c.id === posted.id)
      assert.equal(former.author_name, "退会したユーザー")
      assert.equal(former.is_owner, false)
      assert.equal(former.body, posted.body)
      assert.equal(
        view.comments.find((c) => c.id === guest.id).author_name,
        input.author_name,
      )
      assert.ok(!JSON.stringify(view.comments).includes(posted.author_name))
    }
    await withdraw(owner)
    assert.equal(
      (
        await db.query(
          "SELECT * FROM document_review_shares WHERE document_id=$1",
          [id],
        )
      ).rowCount,
      0,
    )
    assert.equal(
      (
        await db.query(
          "SELECT * FROM document_review_comments WHERE document_id=$1",
          [id],
        )
      ).rowCount,
      0,
    )
  },
)

function reviewHttp({ db, subject }) {
  const contentKey = crypto.randomUUID()
  const secret = crypto.randomUUID()
  const env = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_JWT_SECRET: secret,
  }
  const token = async (user, claims = {}) =>
    new SignJWT({ role: "authenticated", ...claims })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(await subject(user))
      .setIssuer("https://example.supabase.co/auth/v1")
      .setAudience("authenticated")
      .setExpirationTime("15m")
      .sign(new TextEncoder().encode(secret))
  const worker = createWorker(
    async (_env, session) =>
      new PostgresProjectReader(
        db,
        session.subject
          ? ((
              await db.query(
                "SELECT id::text FROM users WHERE supabase_id=$1",
                [session.subject],
              )
            ).rows[0]?.id ?? "")
          : "",
        [],
        { session, secret: contentKey },
      ),
  )
  const call = (method, path, body, bearer, extra = {}) =>
    worker.fetch(
      new Request(`https://worker.example${path}`, {
        method,
        headers: {
          "cf-connecting-ip": "192.0.2.47",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        ...(body && method !== "GET" ? { body: JSON.stringify(body) } : {}),
      }),
      { ...env, ...extra },
    )
  return { call, token }
}

async function privatePages(t) {
  const f = await fixture(t)
  const { call, token } = reviewHttp(f)
  const issued = Math.floor(Date.now() / 1000)
  const claims = {
    session_id: crypto.randomUUID(), aal: "aal2",
    amr: [{ method: "totp", timestamp: issued }],
  }
  const fresh = await token(f.owner, claims)
  const other = await token(f.other, { ...claims, session_id: crypto.randomUUID() })
  const request = async (path, { bearer = fresh, body, method = body ? "POST" : "GET", status = 200 } = {}) => {
    const response = await call(method, "/api/v1/" + path, body, bearer)
    assert.equal(response.status, status, method + " " + path)
    // Detail and history responses can carry content even when access is denied.
    if (status === 200 || path.includes("/revisions") || (method === "GET" && status === 403)) {
      assert.equal(response.headers.get("cache-control"), "private, no-store", path)
    }
    return response.json()
  }
  return { ...f, issued, fresh, otherToken: other, basic: await token(f.owner), request }
}

test("only the owner with a fresh second factor can read protected pages and memos", enabled, async t => {
  const { db, owner, id, issued, fresh, otherToken, basic, request } = await privatePages(t)
  const memoId = await seedMemo(db, owner, { text: "Private memo body" })
  const targets = [
    [`documents/${id}`, "document", "body", "# Outline\n\nCurrent paragraph."],
    [`memos/${memoId}`, "memo", "memo_text", "Private memo body"],
  ]
  const expires = (issued + 600) * 1000
  let now = issued * 1000
  t.mock.method(Date, "now", () => now)
  for (const [path, kind, field, text] of targets) {
    now = issued * 1000
    await request(path + "/protection", { body: { enabled: true, protection_label: "Label" } })
    const missing = await request(path, { bearer: otherToken, status: 404 })
    assert.equal(missing.error.code, "not_found")
    assert.deepEqual(Object.keys(missing), ["error"])
    assert.doesNotMatch(JSON.stringify(missing), /Current paragraph|Private memo|ciphertext/)
    now = expires - 1
    const open = (await request(path))[kind]
    assert.equal(open[field], text)
    assert.equal(open.unlocked_until, expires)
    assert.equal(open.locked, false)
    now = expires
    for (const bearer of [basic, fresh]) {
      const result = await request(path, { bearer, status: 403 })
      assert.equal(result.error.code, "protection_locked")
      assert.equal(result[kind].locked, true)
      assert.equal(result[kind][field], kind === "document" ? "" : "Label")
      assert.doesNotMatch(JSON.stringify(result), /Current paragraph|Private memo|ciphertext|unlocked_until/)
    }
    const denied = await request(path + "/protection", { body: { enabled: false }, status: 403 })
    assert.deepEqual(Object.keys(denied), ["error"])
    assert.equal(denied.error.code, "protection_locked")
    if (kind === "document") {
      const exportResult = await request(path + "/markdown", { status: 403 })
      assert.equal(exportResult.markdown, "")
      assert.doesNotMatch(JSON.stringify(exportResult), /Current paragraph|ciphertext/)
    }
  }
})

test("search stops matching both bodies on protection, including for the unlocked owner", enabled, async t => {
  const { db, owner, id, request, fresh, otherToken, basic } = await privatePages(t)
  const memoId = await seedMemo(db, owner, { text: "Current paragraph in a memo" })
  const search = async (q, bearer) => {
    const data = await request("search?" + new URLSearchParams({ q }), { bearer })
    assert.deepEqual(data.failed_types, [])
    return data.results
  }
  const ids = [["document", id], ["memo", memoId]]
  assert.deepEqual((await search("Current paragraph")).map(r => [r.type, r.id]), ids)
  await request(`documents/${id}/protection`, { body: { enabled: true } })
  await request(`memos/${memoId}/protection`, { body: { enabled: true, protection_label: "Production label" } })
  const { rows: [stored] } = await db.query(
    "SELECT excerpt_ciphertext, memo_text_ciphertext FROM documents d CROSS JOIN memos m WHERE d.id=$1 AND m.id=$2",
    [id, memoId],
  )
  for (const bearer of [basic, fresh]) {
    assert.deepEqual(await search("Current paragraph", bearer), [])
    const rows = await search("Production", bearer)
    assert.deepEqual(rows.map(r => [r.type, r.id]), ids)
    assert.deepEqual(rows.map(r => r.title), ["Production plan", "Production label"])
    for (const row of rows) {
      assert.equal(row.protected, true)
      assert.equal(row.matched_in, "title")
      assert.equal(row.snippet, "")
    }
    assert.doesNotMatch(JSON.stringify(rows), /Current paragraph|ciphertext/)
    for (const encrypted of Object.values(stored)) {
      assert.ok(encrypted)
      assert.ok(!JSON.stringify(rows).includes(encrypted))
    }
  }
  assert.deepEqual(await search("Production", otherToken), [])
})

test("manual history coalesces edits, rejects stale restores and saves the displaced version", enabled, async t => {
  const { id, request, otherToken } = await privatePages(t)
  const path = `documents/${id}`
  const list = path + "/revisions"
  const edit = excerpt => request(path, { method: "PATCH", body: { document: { excerpt } } })
  await edit("Second")
  const { revisions } = await request(list)
  assert.equal(revisions.length, 1)
  assert.equal(revisions[0].source, "manual")
  const detail = list + "/" + revisions[0].id
  const { revision, current } = await request(detail)
  assert.equal(revision.excerpt, "# Outline\n\nCurrent paragraph.")
  assert.equal(current.excerpt, "Second")
  await request(detail, { bearer: otherToken, status: 404 })
  await edit("Third")
  const restore = detail + "/restore"
  const stale = await request(restore, { body: { expected_updated_at: current.updated_at }, status: 409 })
  assert.equal(stale.error.code, "document_conflict")
  assert.deepEqual((await request(list)).revisions, revisions)
  const latest = (await request(detail)).current
  assert.equal(latest.excerpt, "Third")
  const body = { expected_updated_at: latest.updated_at }
  await request(restore, { body, bearer: otherToken, status: 404 })
  const { document } = await request(restore, { body })
  assert.equal(document.body, revision.excerpt)
  assert.notEqual(document.updated_at, latest.updated_at)
  const after = (await request(list)).revisions
  assert.deepEqual(after.map(r => [r.source, r.excerpt_preview]), [
    ["restore", "Third"], ["manual", revision.excerpt],
  ])
  await request(restore, { body: { expected_updated_at: document.updated_at } })
  assert.deepEqual((await request(list)).revisions, after)
})

test("protection removes old snapshots and blocks history and restore even while unlocked", enabled, async t => {
  const { id, request } = await privatePages(t)
  const path = `documents/${id}`
  const list = path + "/revisions"
  const edit = excerpt => request(path, { method: "PATCH", body: { document: { excerpt } } })
  await edit("Visible before protection")
  const detail = list + "/" + (await request(list)).revisions[0].id
  await request(path + "/protection", { body: { enabled: true } })
  const { document } = await edit("Only while unlocked")
  const body = { expected_updated_at: document.updated_at }
  for (const [endpoint, payload] of [[list], [detail], [detail + "/restore", body]]) {
    const denied = await request(endpoint, { status: 409, body: payload })
    assert.equal(denied.error.code, "protection_conflict")
    assert.doesNotMatch(JSON.stringify(denied), /Outline|Visible before|Only while|ciphertext/)
  }
  await request(path + "/protection", { body: { enabled: false } })
  assert.equal((await request(path)).document.body, "Only while unlocked")
  assert.deepEqual((await request(list)).revisions, [])
  await request(detail, { status: 404 })
})

test(
  "review HTTP routes authenticate owner operations and bound public comments without leaking slugs",
  enabled,
  async (t) => {
    const f = await fixture(t),
      { id, owner, other, create } = f
    const slug = await create()
    const { call, token } = reviewHttp(f)
    const path = `/api/v1/public/shares/${slug}`,
      ownerPath = `/api/v1/documents/${id}/review_share`
    for (const method of ["GET", "POST", "PATCH", "DELETE"])
      assert.equal((await call(method, ownerPath, undefined)).status, 401)
    for (const method of ["GET", "POST", "PATCH", "DELETE"])
      assert.equal(
        (
          await call(
            method,
            ownerPath,
            { expires_in: "7d", allow_comments: true },
            await token(other),
          )
        ).status,
        404,
      )
    const page = await call("GET", path)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get("cache-control"), "private, no-store")
    assert.equal(page.headers.get("x-robots-tag"), "noindex")
    assert.equal(
      (await call("POST", `${path}/comments`, input, "bad-token")).status,
      401,
    )
    const comment = await call(
      "POST",
      `${path}/comments`,
      input,
      await token(owner),
    )
    assert.equal(comment.status, 201)
    const createdComment = await comment.json()
    assert.equal(createdComment.is_owner, true)
    const commentPath = `/api/v1/documents/${id}/review_comments/${createdComment.id}`
    for (const method of ["PATCH", "DELETE"]) {
      assert.equal(
        (await call(method, commentPath, { status: "resolved" })).status,
        401,
      )
      assert.equal(
        (
          await call(
            method,
            commentPath,
            { status: "resolved" },
            await token(other),
          )
        ).status,
        404,
      )
    }
    assert.equal(
      (
        await call(
          "PATCH",
          commentPath,
          { status: "resolved" },
          await token(owner),
        )
      ).status,
      200,
    )
    assert.equal(
      (await call("PATCH", commentPath, { status: "open" }, await token(owner)))
        .status,
      200,
    )
    assert.equal(
      (await call("DELETE", commentPath, undefined, await token(owner))).status,
      200,
    )
    const keys = []
    const limiter = {
      limit: async ({ key }) => {
        keys.push(key)
        return { success: keys.length < 2 }
      },
    }
    const limited = await call("POST", `${path}/comments`, input, undefined, {
      RATE_LIMIT_EVENTS: limiter,
    })
    assert.equal(limited.status, 429)
    assert.deepEqual(keys, [
      `review-comment:${slug}:192.0.2.47`,
      `review-comment:${slug}`,
    ])
    assert.equal(
      (
        await call("POST", `${path}/comments`, input, undefined, {
          RATE_LIMIT_IP: { limit: async () => ({ success: false }) },
        })
      ).status,
      429,
    )
    const bearer = await token(owner)
    const ownerShare = async () =>
      (await (await call("GET", ownerPath, undefined, bearer)).json()).share
    const first = await ownerShare()
    const reissue = {
      reissue: true,
      allow_comments: false,
      expires_in: "7d",
      expected_version: first.version,
    }
    const replacement = await call("POST", ownerPath, reissue, bearer)
    assert.equal(replacement.status, 200)
    const second = (await replacement.json()).share
    assert.notEqual(second.share_slug, first.share_slug)
    for (const [method, body] of [
      ["PATCH", { expires_in: "never", expected_version: first.version }],
      ["PATCH", { allow_comments: true, expected_version: first.version }],
      ["DELETE", { expected_version: first.version }],
      ["POST", reissue],
    ]) {
      const stale = await call(method, ownerPath, body, bearer)
      assert.equal(stale.status, 409)
      const response = await stale.json()
      assert.equal(response.error.code, "review_stale")
      assert.ok(!JSON.stringify(response).includes(second.share_slug))
      assert.deepEqual(await ownerShare(), second)
    }
    assert.match(first.version, /^[1-9][0-9]*$/)
    assert.notEqual(second.version, first.version)
    assert.equal(
      (
        await call(
          "PATCH",
          ownerPath,
          { expected_version: second.version, allow_comments: true },
          bearer,
        )
      ).status,
      200,
    )
    assert.equal(
      (
        await call(
          "DELETE",
          ownerPath,
          { expected_version: second.version },
          bearer,
        )
      ).status,
      200,
    )
    assert.equal(await ownerShare(), null)
    assert.equal(
      (
        await call(
          "POST",
          ownerPath,
          { ...reissue, expected_version: second.version },
          bearer,
        )
      ).status,
      409,
    )
    assert.equal(await ownerShare(), null)
    const unavailable = await call("GET", path)
    const missing = await call("GET", "/api/v1/public/shares/invalid")
    assert.equal(unavailable.status, 404)
    assert.deepEqual(await unavailable.json(), await missing.json())
  },
)

test(
  "review slug collisions retry and failed reissue preserves the previous link",
  enabled,
  async (t) => {
    const { db, owner, create, run } = await fixture(t)
    const slug = await create(),
      alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    let attempts = 0
    const mock = t.mock.method(crypto, "getRandomValues", (bytes) => {
      attempts++
      if (attempts === 1) {
        for (let i = 0; i < bytes.length; i++)
          bytes[i] = alphabet.indexOf(slug[i])
        return bytes
      }
      for (let i = 0; i < bytes.length; i++)
        bytes[i] = (alphabet.indexOf(slug[i]) + 1) % 58
      return bytes
    })
    const fresh = await create({ reissue: true })
    assert.notEqual(fresh, slug)
    assert.equal(attempts, 2)
    mock.mock.restore()
    t.mock.method(crypto, "getRandomValues", (bytes) => {
      for (let i = 0; i < bytes.length; i++)
        bytes[i] = alphabet.indexOf(fresh[i])
      return bytes
    })
    await assert.rejects(create({ reissue: true }), status(409))
    assert.equal((await run(owner)).share.share_slug, fresh)
    assert.ok(await publicReviewShare(db, fresh))
  },
)

test(
  "review stale and missing versions cannot change a replacement under the writer role",
  enabled,
  async (t) => {
    const { db, owner, run, create } = await fixture(t)
    await role(db, "renote_prod_workers_writer", async () => {
      await create()
      const previous = (await run(owner)).share
      await create({ reissue: true, allow_comments: false })
      const current = (await run(owner)).share
      for (const expected_version of [
        previous.version,
        undefined,
        null,
        Number(current.version),
        "",
        ["1"],
      ]) {
        for (const [method, settings] of [
          ["PATCH", { expires_in: "never" }],
          ["PATCH", { allow_comments: true }],
          ["DELETE", {}],
          [
            "POST",
            { reissue: true, expires_in: "never", allow_comments: true },
          ],
        ]) {
          const payload =
            expected_version === undefined
              ? settings
              : { ...settings, expected_version }
          await assert.rejects(
            run(owner, method, payload),
            (e) => e.status === 409 && e.code === "review_stale",
          )
          assert.deepEqual((await run(owner)).share, current)
        }
      }
      assert.equal(
        (await publicReviewShare(db, current.share_slug)).allow_comments,
        false,
      )
    })
  },
)

test(
  "review only one concurrent reissue can replace the displayed version",
  enabled,
  async (t) => {
    const { pool, id, owner, run, create } = await fixture(t)
    await create()
    const expected_version = (await run(owner)).share.version
    async function replace() {
      const client = await pool.connect()
      try {
        return await role(client, "renote_prod_workers_writer", () =>
          documentReviewShare(client, owner, {
            id,
            method: "POST",
            input: {
              expires_in: "7d",
              allow_comments: true,
              reissue: true,
              expected_version,
            },
          }),
        )
      } finally {
        client.release()
      }
    }
    const results = await Promise.allSettled([replace(), replace()])
    assert.equal(
      results.filter((result) => result.status === "fulfilled").length,
      1,
    )
    assert.equal(
      results.find((result) => result.status === "rejected").reason.code,
      "review_stale",
    )
    assert.deepEqual(
      (await run(owner)).share,
      results.find((result) => result.status === "fulfilled").value.share,
    )
  },
)
