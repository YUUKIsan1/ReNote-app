import assert from "node:assert/strict";
import test from "node:test";
import {
  makeAuthzDb,
  authzDbUrl,
  authzInitOnce,
  seedUser,
  seedProject,
  seedTask,
  seedMemo,
} from "./helpers/authz-db.mjs";
import {
  queryBotTasks,
  queryBotResumeCards,
  taskReadSchema,
} from "../src/bot-reads.ts";
const READY = Boolean(authzDbUrl());

async function fixture(t) {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  await authzInitOnce(
    client,
    "public._bot_read_roles",
    `DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['renote_workers_writer','renote_prod_workers_writer'] LOOP
   IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r);END IF;
   EXECUTE format('GRANT USAGE ON SCHEMA public TO %I',r);
   EXECUTE format('GRANT SELECT ON public.users,public.projects,public.tasks,public.documents,public.memos TO %I',r);
  END LOOP;END $$;`,
  );
  const owner = await seedUser(client, "bot_read_owner");
  const other = await seedUser(client, "bot_read_other");
  const ownProject = await seedProject(client, owner, "Owned");
  const sharedProject = await seedProject(client, other, "Shared", {
    memberIds: [owner],
  });
  const foreignProject = await seedProject(client, other, "Foreign");
  const own = await seedTask(client, owner, {
    projectId: ownProject,
    title: "owned",
  });
  const otherInOwn = await seedTask(client, other, {
    projectId: ownProject,
    title: "private other task",
  });
  const ownInShared = await seedTask(client, owner, {
    projectId: sharedProject,
    title: "shared context excluded",
  });
  const ownInForeign = await seedTask(client, owner, {
    projectId: foreignProject,
    title: "foreign context excluded",
  });
  const unassigned = await seedTask(client, owner, { title: "own unassigned" });
  await seedTask(client, other, { title: "private unassigned" });
  const session = {
    kind: "bot",
    userId: owner,
    subject: crypto.randomUUID(),
    connectionId: crypto.randomUUID(),
    scopes: ["tasks:read", "resume:read"],
  };
  return {
    client,
    owner,
    other,
    ownProject,
    sharedProject,
    foreignProject,
    own,
    otherInOwn,
    ownInShared,
    ownInForeign,
    unassigned,
    session,
  };
}

test(
  "Bot Task SQL intersects Task owner and Project owner, including unassigned and member cases",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    for (const role of [
      "renote_workers_writer",
      "renote_prod_workers_writer",
    ]) {
      await f.client.query(`SET ROLE ${role}`);
      const page = await queryBotTasks(
        f.client,
        f.session,
        taskReadSchema.parse({}),
      );
      assert.deepEqual(
        new Set(page.items.map((x) => x.id)),
        new Set([f.own, f.unassigned]),
      );
      for (const project_id of [
        f.sharedProject,
        f.foreignProject,
        "9223372036854775807",
      ]) {
        assert.deepEqual(
          (
            await queryBotTasks(
              f.client,
              f.session,
              taskReadSchema.parse({ project_id }),
            )
          ).items,
          [],
        );
      }
      assert.deepEqual(
        (
          await queryBotTasks(
            f.client,
            f.session,
            taskReadSchema.parse({ project_id: f.ownProject }),
          )
        ).items.map((x) => x.id),
        [f.own],
      );
      await f.client.query("RESET ROLE");
    }
  },
);

test(
  "Bot Task SQL uses keyset pages without loss and preserves version microseconds",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    await f.client.query(
      "UPDATE tasks SET updated_at='2026-10-19 12:34:56.123456' WHERE id=$1",
      [f.own],
    );
    const input = taskReadSchema.parse({ limit: 1 });
    const first = await queryBotTasks(f.client, f.session, input);
    assert.equal(first.has_more, true);
    assert.equal(first.items.length, 1);
    const second = await queryBotTasks(
      f.client,
      f.session,
      input,
      first.last_id,
    );
    assert.equal(second.has_more, false);
    assert.deepEqual(
      new Set([...first.items, ...second.items].map((x) => x.id)),
      new Set([f.own, f.unassigned]),
    );
    const version = [...first.items, ...second.items].find(
      (x) => x.id === f.own,
    ).version;
    assert.match(version, /123456/);
    const filter = await queryBotTasks(
      f.client,
      f.session,
      taskReadSchema.parse({ status: "approved" }),
    );
    assert.deepEqual(filter.items, []);
  },
);

test(
  "Bot resume SQL excludes shared projects and all foreign Task or Memo bodies and activity",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    await f.client.query(
      "UPDATE tasks SET status='approved',updated_at='2026-10-01' WHERE id=$1",
      [f.otherInOwn],
    );
    await f.client.query(
      "UPDATE tasks SET status='in_progress',updated_at='2026-10-19' WHERE id=$1",
      [f.own],
    );
    const privateMemo = await seedMemo(f.client, f.other, {
      projectId: f.ownProject,
      text: "PRIVATE_MEMO_MARKER",
    });
    await f.client.query(
      "UPDATE memos SET created_at='2099-01-01',status='suggested' WHERE id=$1",
      [privateMemo],
    );
    for (const role of [
      "renote_workers_writer",
      "renote_prod_workers_writer",
    ]) {
      await f.client.query(`SET ROLE ${role}`);
      const cards = await queryBotResumeCards(f.client, f.session);
      assert.equal(cards.items.length, 1);
      assert.equal(cards.items[0].project_id, f.ownProject);
      assert.equal(cards.items[0].resume.task_id, f.own);
      assert.doesNotMatch(
        JSON.stringify(cards),
        /PRIVATE_MEMO_MARKER|private other task|2099|Shared|Foreign/,
      );
      assert.equal(cards.items[0].source.href, `/tasks/${f.own}`);
      await f.client.query("RESET ROLE");
    }
  },
);

test(
  "Bot resume SQL returns at most three owner cards, with overdue priority and bounded text",
  { skip: !READY },
  async (t) => {
    const f = await fixture(t);
    await f.client.query(
      "UPDATE tasks SET updated_at='2026-09-01' WHERE id=$1",
      [f.own],
    );
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const p = await seedProject(f.client, f.owner, `Owned ${i}`);
      const id = await seedTask(f.client, f.owner, {
        projectId: p,
        title: "x".repeat(10000),
      });
      ids.push(id);
      await f.client.query(
        "UPDATE tasks SET status='pending',scheduled_at='2026-01-01',updated_at='2026-10-19' WHERE id=$1",
        [id],
      );
    }
    const cards = await queryBotResumeCards(f.client, f.session);
    assert.equal(cards.items.length, 3);
    assert.equal(cards.truncated, true);
    for (const item of cards.items) {
      assert.equal(item.resume.kind, "scheduled_task");
      assert.ok(item.resume.title.length <= 200);
    }
    const page = await queryBotTasks(
      f.client,
      f.session,
      taskReadSchema.parse({}),
    );
    assert.equal(page.truncated, true);
    assert.ok(page.items.every((x) => x.title.length <= 200));
  },
);
