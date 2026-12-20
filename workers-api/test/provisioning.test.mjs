import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AccountWithdrawnError, ensureUserProvisioned, RejoinRequiredError, UserNotProvisionedError,
} from "../src/projects.ts";
import { StorageCleanupError } from "../src/account-storage.ts";
import {
  AuthUserDeletionError, deleteAccountWithWriter, deleteAuthUser, rejoinAccount, WithdrawalInProgressError,
} from "../src/account-writes.ts";
import { runWithdrawalStorageCleanup } from "../src/withdrawal-storage-cleanup.ts";

const SUBJECT = "2f1cc6e1-8f0b-4db9-929f-511e157fe821";

function session(claims = { email: "ren@example.com", name: "Ren" }) {
  return { subject: SUBJECT, role: "authenticated", claims };
}

function clientFor({ withdrawnRows = [], rejoinRows = [], userRows = [{ id: "42" }], insertRows = [{ id: "42" }], failOn = [] } = {}) {
  const calls = [];
  let failures = [...failOn];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      const failing = failures[0];
      if (failing && text.includes(failing.match)) {
        failures = failures.slice(1);
        throw failing.error;
      }
      if (text.includes("INSERT INTO withdrawal_storage_cleanups")) return { rows: [{ attempt_id: values[1] }] };
      if (text.includes("FROM withdrawal_storage_cleanups") && text.includes("FOR UPDATE")) return { rows: [{ "?column?": 1 }] };
      if (text.includes("FROM withdrawn_users") && text.includes("supabase_id")) return { rows: withdrawnRows };
      if (text.includes("FROM withdrawn_users")) return { rows: rejoinRows };
      if (text.startsWith("INSERT INTO users")) return { rows: insertRows };
      if (text.includes("FROM users")) return { rows: userRows };
      return { rows: [] };
    },
  };
}

test("provisioning inserts a users row inside a locked transaction and returns its id", async () => {
  const client = clientFor();
  const id = await ensureUserProvisioned(client, session());
  assert.equal(id, "42");

  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts[0], "BEGIN");
  assert.match(texts[1], /pg_advisory_xact_lock/);
  assert.deepEqual(client.calls[1].values, ["account:2f1cc6e1-8f0b-4db9-929f-511e157fe821"]);
  // Tombstone check happens while the lock is held, before the insert.
  assert.match(texts[2], /withdrawn_users/);
  const insert = client.calls.find(({ text }) => text.startsWith("INSERT INTO users"));
  assert.equal(insert.values[0], SUBJECT);
  assert.equal(insert.values[1], "ren@example.com");
  assert.equal(insert.values[2], "Ren");
  assert.match(insert.values[3], /^[a-z0-9_]{3,32}$/);
  assert.match(insert.values[4], /^rn_[a-z0-9]{10}$/);
  assert.equal(texts.at(-1), "COMMIT");
});

test("provisioning falls back to email local part and re-selects on insert conflict", async () => {
  const client = clientFor({ insertRows: [] });
  const id = await ensureUserProvisioned(client, session({ email: "solo@example.com" }));
  assert.equal(id, "42");
  const insert = client.calls.find(({ text }) => text.startsWith("INSERT INTO users"));
  assert.equal(insert.values[2], "solo");
  assert.equal(insert.values[3], "solo");
});

test("provisioning refuses a tombstoned subject and never inserts", async () => {
  const client = clientFor({ withdrawnRows: [{ "?column?": 1 }] });
  await assert.rejects(ensureUserProvisioned(client, session()), AccountWithdrawnError);
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts.some((text) => text.startsWith("INSERT INTO users")), false);
  assert.equal(texts.at(-1), "ROLLBACK");
});

test("provisioning requires an explicit rejoin when the email is tombstoned", async () => {
  const client = clientFor({ rejoinRows: [{ "?column?": 1 }] });
  await assert.rejects(ensureUserProvisioned(client, session()), RejoinRequiredError);
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts.some((text) => text.startsWith("INSERT INTO users")), false);
  assert.equal(texts.at(-1), "ROLLBACK");
});

test("rejoin provisions and releases the email tombstone in one transaction", async () => {
  const client = clientFor({ userRows: [] });
  await rejoinAccount(client, session());
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts[0], "BEGIN");
  assert.match(texts[1], /pg_advisory_xact_lock/);
  assert.equal(texts.filter((text) => text === "BEGIN").length, 1);
  const insertIndex = texts.findIndex((text) => text.startsWith("INSERT INTO users"));
  const releaseIndex = texts.findIndex((text) => text.includes("release_withdrawn_email"));
  assert.ok(insertIndex > -1 && releaseIndex > insertIndex,
    "the release must run inside the same transaction after the provision insert");
  assert.deepEqual(client.calls[releaseIndex].values, ["ren@example.com"]);
  assert.equal(texts.at(-1), "COMMIT");
  const insert = client.calls[insertIndex];
  assert.equal(insert.values[0], SUBJECT);
  assert.equal(insert.values[1], "ren@example.com");
});

test("rejoin rejects a leftover withdrawn token without releasing the email marker", async () => {
  const client = clientFor({ userRows: [], withdrawnRows: [{ "?column?": 1 }] });
  await assert.rejects(rejoinAccount(client, session()), AccountWithdrawnError);
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts.some((text) => text.includes("release_withdrawn_email")), false);
  assert.equal(texts.some((text) => text.startsWith("INSERT INTO users")), false);
  assert.equal(texts.at(-1), "ROLLBACK");
});

test("rejoin keeps the email marker when the provision insert fails", async () => {
  const client = clientFor({ userRows: [], failOn: [{ match: "INSERT INTO users", error: new Error("db gone") }] });
  await assert.rejects(rejoinAccount(client, session()), /db gone/);
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts.some((text) => text.includes("release_withdrawn_email")), false);
  assert.equal(texts.at(-1), "ROLLBACK");
});

test("rejoin rolls back the provision when the email release fails", async () => {
  const client = clientFor({ userRows: [], failOn: [{ match: "release_withdrawn_email", error: new Error("fn missing") }] });
  await assert.rejects(rejoinAccount(client, session()), /fn missing/);
  const texts = client.calls.map(({ text }) => text);
  assert.equal(texts.some((text) => text === "COMMIT"), false);
  assert.equal(texts.at(-1), "ROLLBACK");
});

test("rejoin is a no-op when the users row already exists", async () => {
  const client = clientFor();
  await rejoinAccount(client, session());
  assert.equal(client.calls.some(({ text }) => text.includes("release_withdrawn_email")), false);
  assert.equal(client.calls.some(({ text }) => text.startsWith("INSERT INTO users")), false);
});

test("provisioning retries with a suffixed username after a unique violation", async () => {
  const uniqueError = Object.assign(new Error("duplicate"), { code: "23505" });
  const client = clientFor({ failOn: [{ match: "INSERT INTO users", error: uniqueError }] });
  const id = await ensureUserProvisioned(client, session());
  assert.equal(id, "42");
  const inserts = client.calls.filter(({ text }) => text.startsWith("INSERT INTO users"));
  assert.equal(inserts.length, 2);
  assert.equal(inserts[1].values[3], "ren_1");
});

test("the insert covers every NOT NULL users column the schema has no default for", async () => {
  const schema = readFileSync(new URL("../sql/schema/baseline.sql", import.meta.url), "utf8");
  const usersBlock = schema.match(/CREATE TABLE public\.users \(([\s\S]*?)\n\);/)[1];
  const required = usersBlock.split("\n").filter(line => /NOT NULL/.test(line) && !/DEFAULT/.test(line))
    .map(line => line.trim().split(/\s+/)[0]).filter(name => name !== "id");
  assert.ok(required.includes("created_at") && required.includes("updated_at"),
    `baseline.sql should expose required timestamps (got: ${required})`);

  const client = clientFor();
  await ensureUserProvisioned(client, session());
  const insert = client.calls.find(({ text }) => text.startsWith("INSERT INTO users"));
  const columns = insert.text.match(/INSERT INTO users \(([^)]+)\)/)[1].split(",").map((c) => c.trim());
  for (const column of required) {
    assert.ok(columns.includes(column), `required column ${column} is missing from the provision insert`);
  }
  assert.match(insert.text, /CURRENT_TIMESTAMP/);
});

test("a name with no ASCII characters falls back to the email local part", async () => {
  const client = clientFor();
  await ensureUserProvisioned(client, session({ email: "taro@example.com", name: "山田太郎" }));
  const insert = client.calls.find(({ text }) => text.startsWith("INSERT INTO users"));
  assert.equal(insert.values[2], "山田太郎");
  assert.equal(insert.values[3], "taro");
});

test("username retries disperse past the sequential space instead of repeating it", async () => {
  const uniqueError = () => Object.assign(new Error("duplicate"), { code: "23505" });
  const client = clientFor({
    failOn: Array.from({ length: 12 }, () => ({ match: "INSERT INTO users", error: uniqueError() })),
  });
  const id = await ensureUserProvisioned(client, session());
  assert.equal(id, "42");
  const usernames = client.calls
    .filter(({ text }) => text.startsWith("INSERT INTO users"))
    .map(({ values }) => values[3]);
  assert.equal(usernames.length, 13);
  assert.deepEqual(usernames.slice(0, 10), ["ren", ...Array.from({ length: 9 }, (_, i) => `ren_${i + 1}`)]);
  for (const candidate of usernames.slice(10)) assert.match(candidate, /^ren_[a-z0-9]{6}$/);
  assert.equal(new Set(usernames).size, usernames.length);
});

test("provisioning refuses subjects whose JWT carries no email claim", async () => {
  const client = clientFor();
  await assert.rejects(ensureUserProvisioned(client, session({})), UserNotProvisionedError);
  assert.equal(client.calls.length, 0);
});

const ENV = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test",
};

function stubFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("admin delete hits the GoTrue endpoint with the secret key and accepts 404", async () => {
  const { calls, restore } = stubFetch(() => new Response(null, { status: 404 }));
  try {
    await deleteAuthUser(ENV, SUBJECT);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `https://example.supabase.co/auth/v1/admin/users/${SUBJECT}`);
    assert.equal(calls[0].init.method, "DELETE");
    assert.equal(calls[0].init.headers.apikey, "sb_secret_test");
    assert.equal(calls[0].init.headers.authorization, "Bearer sb_secret_test");
  } finally {
    restore();
  }
});

test("admin delete rejects non-ok statuses so the caller can retry", async () => {
  const { restore } = stubFetch(() => new Response("boom", { status: 500 }));
  try {
    await assert.rejects(deleteAuthUser(ENV, SUBJECT), AuthUserDeletionError);
  } finally {
    restore();
  }
});

test("missing service key fails loudly instead of skipping the auth delete", async () => {
  await assert.rejects(
    deleteAuthUser({ SUPABASE_URL: ENV.SUPABASE_URL }, SUBJECT),
    AuthUserDeletionError,
  );
});

for (const [label, env, expectedKey] of [
  ["new key only", { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SECRET_KEY: "sb_secret_new" }, "sb_secret_new"],
  ["legacy key only", ENV, "sb_secret_test"],
  ["both keys prefers new", { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SECRET_KEY: "sb_secret_new", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test" }, "sb_secret_new"],
  ["empty new key falls back to legacy", { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SECRET_KEY: "", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test" }, "sb_secret_test"],
  ["whitespace new key falls back to legacy", { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SECRET_KEY: "   ", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test" }, "sb_secret_test"],
]) {
  test(`admin delete key selection: ${label}`, async () => {
    const { calls, restore } = stubFetch(() => new Response(null, { status: 404 }));
    try {
      await deleteAuthUser(env, SUBJECT);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].init.headers.apikey, expectedKey);
    } finally {
      restore();
    }
  });
}

function tracked(client, events) {
  const query = client.query.bind(client);
  client.query = async (text, values) => {
    const result = await query(text, values);
    if (/INSERT INTO withdrawal_storage_cleanups/.test(text)) events.push("mark");
    else if (/DELETE FROM withdrawal_storage_cleanups/.test(text)) events.push("finish");
    else if (text === "COMMIT" && !events.includes("db-commit") && events.includes("storage-list")) events.push("db-commit");
    return result;
  };
  return client;
}

test("withdrawal is one flow: mark (blocks uploads) → Storage → DB → auth → finish", async () => {
  const events = [];
  const client = tracked(clientFor(), events);
  const { restore } = stubFetch((url) => {
    if (String(url).includes("/storage/v1/object/list/")) { events.push("storage-list"); return Response.json([]); }
    events.push("admin-delete");
    return new Response(null, { status: 204 });
  });
  try {
    await deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", client);
    assert.deepEqual(events, ["mark", "storage-list", "storage-list", "db-commit", "admin-delete", "finish"]);
  } finally {
    restore();
  }
});

test("a Storage failure lifts the block (mark removed): no DB delete, no auth delete, the screen can retry", async () => {
  const events = [];
  const client = tracked(clientFor(), events);
  const urls = [];
  const { restore } = stubFetch((url) => { urls.push(String(url)); return new Response("down", { status: 503 }); });
  try {
    await assert.rejects(deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", client), StorageCleanupError);
    assert.deepEqual(events, ["mark", "finish"]);
    assert.equal(client.calls.some(({ text }) => /INSERT INTO withdrawn_users|DELETE FROM users/.test(text)), false);
    assert.equal(urls.some((u) => u.includes("/auth/v1/admin/users/")), false);
  } finally {
    restore();
  }
});

test("a retry after a Storage failure runs the same flow to the end", async () => {
  const events = [];
  const client = tracked(clientFor(), events);
  let down = true;
  const { restore } = stubFetch((url) => {
    if (String(url).includes("/storage/v1/")) return down ? new Response("down", { status: 503 }) : Response.json([]);
    return new Response(null, { status: 204 });
  });
  try {
    await assert.rejects(deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", client), StorageCleanupError);
    down = false;
    await deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", client);
    assert.equal(events.at(-1), "finish");
  } finally {
    restore();
  }
});

test("a failed auth delete keeps the mark so the scheduled retry can finish it", async () => {
  const events = [];
  const client = tracked(clientFor(), events);
  const { restore } = stubFetch((url) => String(url).includes("/storage/v1/")
    ? Response.json([])
    : new Response("down", { status: 503 }));
  try {
    await assert.rejects(deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", client), AuthUserDeletionError);
    assert.ok(client.calls.some(({ text }) => text.startsWith("DELETE FROM users")));
    assert.equal(events.includes("finish"), false);
  } finally {
    restore();
  }
});

test("a failed block lift is only logged; the original Storage error is returned and the next withdrawal reuses the mark", async () => {
  const client = clientFor();
  const query = client.query.bind(client);
  let liftFails = true;
  client.query = async (text, values) => {
    if (liftFails && /DELETE FROM withdrawal_storage_cleanups/.test(text)) throw new Error("db down");
    return query(text, values);
  };
  let down = true;
  const { restore } = stubFetch((url) => {
    if (String(url).includes("/storage/v1/")) return down ? new Response("down", { status: 503 }) : Response.json([]);
    return new Response(null, { status: 204 });
  });
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args);
  try {
    await assert.rejects(deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", client), StorageCleanupError);
    assert.ok(errors.length > 0, "解除の失敗はログに残る");
    liftFails = false;
    down = false;
    await deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", client);
    const marks = client.calls.filter(({ text }) => /INSERT INTO withdrawal_storage_cleanups[\s\S]*ON CONFLICT/.test(text));
    assert.equal(marks.length, 2, "2回目の退会は同じ記録を上書き（ON CONFLICT）して続ける");
  } finally {
    console.error = original;
    restore();
  }
});

// review: 開始記録・tombstone・トランザクションを持つ小さな DB モデル（リース期限は実時刻で比較）。
function withdrawalDb({ loseCommitResponse = false } = {}) {
  const marks = new Map();
  const withdrawn = new Set();
  let pending = null;
  let usersDeleted = false;
  return {
    marks, withdrawn, get usersDeleted() { return usersDeleted; },
    async query(text, values = []) {
      if (text === "BEGIN") { pending = { tombstone: null, deleteUser: false }; return { rows: [] }; }
      if (text === "ROLLBACK") { pending = null; return { rows: [] }; }
      if (text === "COMMIT") {
        if (pending?.tombstone) withdrawn.add(pending.tombstone);
        if (pending?.deleteUser) usersDeleted = true;
        const hadDelete = pending?.deleteUser;
        pending = null;
        if (loseCommitResponse && hadDelete) throw new Error("connection lost after COMMIT");
        return { rows: [] };
      }
      if (text.includes("INSERT INTO withdrawal_storage_cleanups")) {
        const [subject, attemptId] = values;
        const current = marks.get(subject);
        if (current && current.leaseUntil > Date.now()) return { rows: [] };
        marks.set(subject, { attemptId, leaseUntil: Date.now() + values[2] * 1000 });
        return { rows: [{ attempt_id: attemptId }] };
      }
      if (text.includes("DELETE FROM withdrawal_storage_cleanups c")) {
        const [subject, attemptId] = values;
        if (marks.get(subject)?.attemptId === attemptId && !withdrawn.has(subject)) marks.delete(subject);
        return { rows: [] };
      }
      if (text.startsWith("DELETE FROM withdrawal_storage_cleanups")) { marks.delete(values[0]); return { rows: [] }; }
      if (text.includes("SELECT c.supabase_id::text AS subject")) {
        return { rows: [...marks.keys()].filter((k) => withdrawn.has(k)).map((subject) => ({ subject })) };
      }
      if (text.startsWith("UPDATE withdrawal_storage_cleanups")) return { rows: [] };
      if (text.includes("FROM withdrawal_storage_cleanups WHERE supabase_id = $1::uuid AND attempt_id = $2::uuid FOR UPDATE")) {
        return { rows: marks.get(values[0])?.attemptId === values[1] ? [{ "?column?": 1 }] : [] };
      }
      if (text.includes("INSERT INTO withdrawn_users")) { pending.tombstone = values[0]; return { rows: [] }; }
      if (text.includes("FROM users") && text.includes("FOR UPDATE")) return { rows: usersDeleted ? [] : [{ id: "42" }] };
      if (text.startsWith("DELETE FROM users")) { pending.deleteUser = true; return { rows: [] }; }
      return { rows: [] };
    },
  };
}

test("a concurrent withdrawal for the same subject is refused while another holds the lease, so its failure cannot remove the other's record", async () => {
  const db = withdrawalDb();
  let releaseA;
  const aWaits = new Promise((resolve) => { releaseA = resolve; });
  let storageCalls = 0;
  let authUp = false;
  const { restore } = stubFetch(async (url) => {
    if (String(url).includes("/storage/v1/object/list/")) {
      storageCalls += 1;
      if (storageCalls === 1) await aWaits; // A は Storage の途中で止まる
      return Response.json([]);
    }
    return authUp ? new Response(null, { status: 204 }) : new Response("down", { status: 503 });
  });
  try {
    const a = deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", db);
    await new Promise((r) => setTimeout(r, 0));
    const aAttempt = db.marks.get(SUBJECT).attemptId;
    // B は同じ subject で退会 → A のリース中なので 409。A の記録には触らない。
    await assert.rejects(deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", db), WithdrawalInProgressError);
    assert.equal(db.marks.get(SUBJECT).attemptId, aAttempt);
    releaseA();
    await assert.rejects(a, AuthUserDeletionError);
    assert.ok(db.marks.has(SUBJECT), "auth 失敗後も記録が残り、回収へ渡る");
    authUp = true;
    const result = await runWithdrawalStorageCleanup(db, ENV, new Date());
    assert.deepEqual(result, { finished: 1, failed: 0 });
    assert.equal(db.marks.has(SUBJECT), false);
  } finally {
    restore();
  }
});

test("when the DB COMMIT went through but its response was lost, the record is kept and the cron finishes auth", async () => {
  const db = withdrawalDb({ loseCommitResponse: true });
  const urls = [];
  const { restore } = stubFetch((url) => {
    urls.push(String(url));
    return String(url).includes("/storage/v1/") ? Response.json([]) : new Response(null, { status: 204 });
  });
  try {
    await assert.rejects(deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", db), /connection lost/);
    assert.equal(db.usersDeleted, true);
    assert.ok(db.withdrawn.has(SUBJECT));
    assert.ok(db.marks.has(SUBJECT), "結果不明のときは解除しない");
    assert.equal(urls.some((u) => u.includes("/auth/v1/admin/users/")), false);
    const result = await runWithdrawalStorageCleanup(db, ENV, new Date());
    assert.deepEqual(result, { finished: 1, failed: 0 });
    assert.ok(urls.some((u) => u.includes("/auth/v1/admin/users/")));
    assert.equal(db.marks.has(SUBJECT), false);
  } finally {
    restore();
  }
});

test("an expired lease (e.g. a lift that failed) is taken over by the next withdrawal", async () => {
  const db = withdrawalDb();
  db.marks.set(SUBJECT, { attemptId: "00000000-0000-4000-8000-000000000000", leaseUntil: Date.now() - 1 });
  const { restore } = stubFetch((url) => String(url).includes("/storage/v1/") ? Response.json([]) : new Response(null, { status: 204 }));
  try {
    await deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", db);
    assert.equal(db.marks.has(SUBJECT), false);
  } finally {
    restore();
  }
});

test("an attempt that lost its lease cannot go on to the DB / auth delete", async () => {
  // A が Storage の途中でリース期限を超える → B が引き継いで Storage 503 → B が解除 → A が再開。
  const db = withdrawalDb();
  let releaseA;
  const aWaits = new Promise((resolve) => { releaseA = resolve; });
  let storageCalls = 0;
  let bStorageDown = false;
  const urls = [];
  const { restore } = stubFetch(async (url) => {
    urls.push(String(url));
    if (String(url).includes("/storage/v1/object/list/")) {
      storageCalls += 1;
      if (storageCalls === 1) await aWaits;
      if (bStorageDown) return new Response("down", { status: 503 });
      return Response.json([]);
    }
    return new Response(null, { status: 204 });
  });
  try {
    const a = deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", db);
    await new Promise((r) => setTimeout(r, 0));
    db.marks.get(SUBJECT).leaseUntil = Date.now() - 1; // A のリース切れ
    bStorageDown = true;
    await assert.rejects(deleteAccountWithWriter(ENV, SUBJECT, "ren@example.com", db), StorageCleanupError);
    assert.equal(db.marks.has(SUBJECT), false, "B は自分の記録を解除（アカウントは元に戻る）");
    bStorageDown = false;
    releaseA();
    await assert.rejects(a, WithdrawalInProgressError);
    assert.equal(db.usersDeleted, false, "リースを失った A は DB を消さない");
    assert.equal(db.withdrawn.has(SUBJECT), false);
    assert.equal(urls.some((u) => u.includes("/auth/v1/admin/users/")), false, "auth も消さない");
  } finally {
    restore();
  }
});
