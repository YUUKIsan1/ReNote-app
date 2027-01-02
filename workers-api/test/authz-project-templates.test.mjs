import { deleteAccount } from "../src/account-writes.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SignJWT } from "jose";
import { createWorker } from "../src/index.ts";
import { PostgresProjectReader, deleteProject } from "../src/projects.ts";
import { authzDbUrl, makeAuthzDb, seedDocument, seedProject, seedTask, seedUser } from "./helpers/authz-db.mjs";

test("project templates enforce ownership, anonymous projection and atomic cloning", { skip: !authzDbUrl() }, async t => {
  const { client } = await makeAuthzDb();
  t.after(() => client.release());
  const query = (sql, args) => client.query(sql, args).then(result => result.rows);
  const owner = await seedUser(client, "author");
  const member = await seedUser(client, "editor");
  const other = await seedUser(client, "reader");
  const projectId = await seedProject(client, owner, "private name", { memberIds: [member] });
  const second = await seedProject(client, owner);
  const task = await seedTask(client, owner, { projectId, title: "two" });
  const first = await seedTask(client, owner, { projectId, title: "one" });
  await query("UPDATE tasks SET board_position=2,source_memo_text='secret',description='notes' WHERE id=$1", [task]);
  const doc = await seedDocument(client, owner, { projectId, title: "script" });
  const [{id:sheet}] = await query(`INSERT INTO documents (user_id,project_id,title,document_type,content_format,generated_at,created_at,updated_at)
    VALUES ($1,$2,'sheet','draft','sheet',now(),now(),now()) RETURNING id::text`,[owner,projectId]);
  const post = await seedDocument(client, owner, { projectId });
  const later = await seedDocument(client, owner, { projectId, title: "later" });
  await query("UPDATE documents SET excerpt='script body' WHERE id=$1", [doc]);
  await query("UPDATE documents SET document_kind='post' WHERE id=$1", [post]);

  const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_JWT_SECRET: "a-test-secret-with-enough-entropy" };
  const tokens = new Map();
  const subjects = new Map([["",""]]);
  for (const id of [owner,member,other]) {
    const [{sub}] = await query("SELECT supabase_id::text AS sub FROM users WHERE id=$1", [id]);
    subjects.set(sub,id);
    tokens.set(id,await new SignJWT({ role:"authenticated" }).setProtectedHeader({ alg:"HS256" })
      .setSubject(sub).setIssuer(env.SUPABASE_URL + "/auth/v1").setAudience("authenticated").setIssuedAt()
      .setExpirationTime("5m").sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET)));
  }
  const worker = createWorker(async (_env, session) => new PostgresProjectReader(client, subjects.get(session.subject)));
  // Exercise the normal reader's error mapping as well as the route itself.
  const galleryWorker = createWorker();
  const gallery = "/template-gallery";
  async function call(user, method, path, status, data, key) {
    const headers = { "content-type":"application/json" };
    if (user) headers.authorization = "Bearer " + tokens.get(user);
    if (key) headers["Idempotency-Key"] = key;
    const request = new Request("https://worker.example/api/v1" + path, {
      method, headers, body: JSON.stringify(data),
    });
    const response = path.startsWith(gallery)
      ? await galleryWorker.fetch(request, { ...env, HYPERDRIVE: { connectionString: authzDbUrl() } })
      : await worker.fetch(request, env);
    const body = await response.json();
    assert.equal(response.status,status,`${method} ${path}: ${JSON.stringify(body).slice(0,300)}`);
    if (!user && method === "GET" && status === 200) {
      assert.equal(response.headers.get("cache-control"),"private, no-store");
      assert.equal(response.headers.get("x-robots-tag"),"noindex");
    }
    return body;
  }
  const route = `/projects/${projectId}/template`;
  const migration = readFileSync(new URL("../sql/create-project-templates-production.sql", import.meta.url),"utf8");
  if (!(await query("SELECT to_regclass('public.project_templates') AS name"))[0].name) {
    await call(owner,"GET",route,404);
    await call(null,"GET","/public/templates/"+"a".repeat(24),404);
  }
  await query(migration);
  await query(migration);
  const input = {
    title:"Launch", description:"Steps", tags:["ship"], category:"work", task_ids:[task,first], document_ids:[doc,later],
    ai_prompts:[{title:"Ideas",prompt:"Write an outline",private:"do not publish"}], publish:true,
    snapshot:{documents:[{body:"client forged"}]},
  };
  for (const user of [member,other]) {
    for (const method of ["GET","PUT","PATCH","DELETE"]) {
      await call(user,method,route,404,method==="PUT" ? input : method==="PATCH" ? {is_published:false} : undefined);
    }
    await call(user,"POST",route+"/preview",404,input);
  }
  const initial = await call(owner,"GET",route,200);
  assert.equal(initial.template,null);
  assert.deepEqual(initial.documents.filter(d=>!d.eligible).map(d=>d.ineligible_reason).sort(),["post","sheet"]);
  for (const id of [sheet,post,await seedDocument(client,member,{projectId}),await seedDocument(client,owner,{projectId:second})]) {
    await call(owner,"PUT",route,422,{...input,document_ids:[id]});
  }
  for (const id of [await seedTask(client,member,{projectId}),await seedTask(client,owner,{projectId:second})]) {
    await call(owner,"PUT",route,422,{...input,task_ids:[id]});
  }
  for (const excess of [{title:"a".repeat(81)}, {tags:Array(6).fill("x")}, {task_ids:Array(51).fill(task)},
    {document_ids:Array(21).fill(doc)}, {ai_prompts:[{title:"ok",prompt:"a".repeat(2001)}]}]) {
    await call(owner,"PUT",route,422,{...input,...excess});
  }
  await query("UPDATE documents SET excerpt=repeat('x',100001) WHERE id=$1",[later]);
  await call(owner,"PUT",route,422,input);
  await query("UPDATE documents SET excerpt='' WHERE id=$1",[later]);
  await query("UPDATE tasks SET description=repeat('x',1000000) WHERE id=$1",[first]);
  await call(owner,"PUT",route,422,input);
  await query("UPDATE tasks SET description='' WHERE id=$1",[first]);
  await call(null,"GET",gallery,401);
  await t.test("gallery validation returns 422 through the default reader", async () => {
    const slug = "a".repeat(24);
    for (const query of ["sort=random", "cursor=invalid", "q=" + "x".repeat(101),
      "cursor=2026-02-30T00:00:00.000001Z_" + slug, "sort=popular&cursor=2147483648_" + slug]) {
      const body = await call(other, "GET", gallery + "?" + query, 422);
      assert.equal(body.error.code, "validation_failed");
    }
  });
  const preview = await call(owner,"POST",route+"/preview",200,input);
  const saved = await call(owner,"PUT",route,200,{...input,version:preview.version});
  assert.match(saved.public_slug,/^[1-9A-HJ-NP-Za-km-z]{24}$/);
  assert.ok(!("source_document_ids" in saved));
  assert.ok(!("source_task_ids" in saved));
  const path = "/public/templates/"+saved.public_slug;
  const clone = path+"/clone";
  // A legacy client publishing a link must never opt into discoverability.
  const search = gallery + "?q=" + encodeURIComponent("Launch");
  const visible = async () => (await call(other, "GET", search, 200)).templates.map(t => t.public_slug);
  assert.equal(saved.is_listed, false);
  assert.ok(!(await visible()).includes(saved.public_slug));
  assert.equal((await call(null,"GET",path,200)).title, "Launch");
  await call(owner,"PATCH",route,422,{is_published:true,is_listed:true});
  await call(owner,"PUT",route,422,{...input,is_listed:"yes"});
  await call(owner,"PUT",route,409,{...input,is_listed:true});
  await call(owner,"PUT",route,409,{...input,is_listed:true,version:preview.version});
  const listing = {...input, is_listed:true};
  const approved = await call(owner, "POST", route+"/preview", 200, listing);
  const publishListed = {...listing, version:approved.version};
  await call(member, "PUT", route, 404, publishListed);
  await call(owner, "PUT", route, 200, publishListed);
  const page = await call(other, "GET", search, 200);
  const card = page.templates.find(t => t.public_slug === saved.public_slug);
  assert.deepEqual(Object.keys(card).sort(), ["author","category","clone_count","description","public_slug","published_at","tags","title"]);
  assert.deepEqual(Object.keys(card.author).sort(), ["display_name","username"]);
  assert.doesNotMatch(JSON.stringify(card), /script body|private name|source_document|source_task|email|snapshot/);
  assert.ok((await call(member,"GET",gallery+"?sort=popular&q=Ship",200)).templates.some(t=>t.public_slug===saved.public_slug));
  await call(other,"PATCH",route,404,{is_listed:false});
  await call(owner,"PATCH",route,200,{is_listed:false});
  assert.ok(!(await visible()).includes(saved.public_slug));
  await call(null,"GET",path,200);
  await call(owner,"PUT",route,200,publishListed);
  await call(owner,"PATCH",route,200,{is_published:false});
  assert.ok(!(await visible()).includes(saved.public_slug));
  assert.equal((await call(owner,"PATCH",route,200,{is_published:true})).is_listed,false);
  await call(owner,"PUT",route,200,publishListed);
  await call(owner,"PUT",route,200,{...input,version:preview.version});
  assert.ok(!(await visible()).includes(saved.public_slug));
  await query("UPDATE documents SET excerpt='private edit' WHERE id=$1",[doc]);
  await query("UPDATE tasks SET title='renamed' WHERE id=$1",[task]);
  await seedTask(client, owner, { projectId, title: "one" });
  const duplicate = await seedDocument(client, owner, { projectId, title: "script" });
  const restored = await call(owner,"GET",route,200);
  assert.deepEqual(restored.tasks.filter(row => row.selected).map(row => row.id),[first,task]);
  assert.equal(restored.documents.find(row => row.id===doc).selected_position,0);
  assert.equal(restored.documents.find(row => row.id===later).selected_position,1);
  assert.equal(restored.documents.find(row => row.id===duplicate).selected_position,null);
  assert.doesNotMatch(JSON.stringify(restored), /source_(task|document)_ids/);
  await call(owner,"PUT",route,409,{...input,version:preview.version});
  const published = await call(null,"GET",path,200);
  assert.deepEqual(Object.keys(published).sort(),["author","category","clone_count","description","published_at","snapshot","tags","title","updated_at"]);
  assert.deepEqual(Object.keys(published.author).sort(),["display_name","username"]);
  assert.deepEqual(published.snapshot,{
    tasks:[{title:"one",description:""},{title:"two",description:"notes"}],
    documents:[{title:"script",body:"script body",document_type:"draft"},{title:"later",body:"",document_type:"draft"}],
    ai_prompts:[{title:"Ideas",prompt:"Write an outline"}],
  });
  await call(null,"GET","/public/templates/invalid",404);
  await call(null,"POST",clone,401);
  await call(owner,"PATCH",route,200,{is_published:false});
  await call(null,"GET",path,404);
  await call(other,"POST",clone,404);
  assert.equal((await call(owner,"PATCH",route,200,{is_published:true})).public_slug,saved.public_slug);

  const key = crypto.randomUUID();
  const copy = await call(other,"POST",clone,201,undefined,key);
  assert.deepEqual(await call(other,"POST",clone,201,undefined,key),copy);
  assert.equal((await call(null,"GET",path,200)).clone_count,1);
  const id = copy.project_id;
  assert.equal((await query("SELECT id FROM project_status_options WHERE project_id=$1",[id])).length,6);
  const cloned = await query(`SELECT t.title,t.status,t.board_position,t.scheduled_at,t.source_memo_text,s.key,e.event_type
    FROM tasks t JOIN project_status_options s ON s.id=t.project_status_option_id JOIN task_status_events e ON e.task_id=t.id
    WHERE t.project_id=$1 ORDER BY board_position`,[id]);
  assert.deepEqual(cloned,["one","two"].map((title,board_position)=>({
    title,board_position,status:"pending",scheduled_at:null,source_memo_text:"",key:"pending",event_type:"created",
  })));
  assert.equal((await query("SELECT task_usage_count FROM users WHERE id=$1",[other]))[0].task_usage_count,2);
  const docs = await query(`SELECT title,excerpt FROM documents WHERE project_id=$1 AND publication_status='draft'
    AND document_kind='knowledge' AND content_format='page' AND NOT protection_enabled ORDER BY generated_at DESC,id DESC`,[id]);
  assert.deepEqual(docs.map(d=>d.title),["script","later","AI依頼の型"]);
  assert.equal(docs[2].excerpt,"## Ideas\n\nWrite an outline");

  // A failure after Project/task creation must roll back usage, counter and idempotency record too.
  await query("ALTER TABLE documents ADD CONSTRAINT template_failure CHECK (title <> 'AI依頼の型') NOT VALID");
  try {
    await assert.rejects(new PostgresProjectReader(client,other).projectTemplate({
      kind:"clone",slug:saved.public_slug,key:crypto.randomUUID(),
    }), /template_failure/);
  } finally { await query("ALTER TABLE documents DROP CONSTRAINT template_failure"); }
  assert.equal((await query("SELECT id FROM projects WHERE user_id=$1",[other])).length,1);
  assert.equal((await call(null,"GET",path,200)).clone_count,1);
  assert.equal((await query("SELECT task_usage_count FROM users WHERE id=$1",[other]))[0].task_usage_count,2);

  const protect = id => query(`UPDATE documents SET excerpt='',protection_enabled=true,excerpt_ciphertext='protected',
    protection_key_version=1,protected_at=now() WHERE id=$1`,[id]);
  await protect(doc);
  const remaining = await call(null,"GET",path,200);
  assert.deepEqual(remaining.snapshot.documents.map(d=>d.title),["later"]);
  await call(owner,"PUT",route,422,input);
  assert.equal((await call(owner,"GET",route,200)).documents.find(d=>d.id===doc).ineligible_reason,"protected");
  const only = {title:"Only",document_ids:[later],publish:true,is_listed:true};
  await call(owner,"PUT",route,200,{...only,version:(await call(owner,"POST",route+"/preview",200,only)).version});
  const replaced = await call(owner,"GET",route,200);
  assert.ok(replaced.tasks.every(row => !row.selected));
  assert.equal(replaced.documents.find(row => row.id===later).selected_position,0);
  assert.equal(replaced.documents.find(row => row.id===doc).selected_position,null);
  await call(owner,"POST",clone,201);
  for (let i=1;i<20;i++) await call(other,"POST",clone,201);
  await call(other,"POST",clone,429);
  assert.deepEqual(await call(other,"POST",clone,201,undefined,key),copy);
  await protect(later);
  assert.equal((await call(owner, "GET", route, 200)).template.is_listed, false);
  await call(null,"GET",path,404);
  const final = {title:"Final",task_ids:[task],publish:true,is_listed:true};
  await call(owner,"PUT",route,200,{...final,version:(await call(owner,"POST",route+"/preview",200,final)).version});
  await deleteProject(client,owner,projectId);
  assert.ok(!(await call(other,"GET",gallery+"?q=Final",200)).templates.some(t=>t.public_slug===saved.public_slug));
  await call(null,"GET",path,200);
  const orphan = "/project-templates/"+saved.public_slug;
  assert.equal((await call(owner,"GET","/project-templates",200))[0].public_slug,saved.public_slug);
  assert.deepEqual(await call(other,"GET","/project-templates",200), []);
  await call(member,"PATCH",orphan,404,{is_published:false});
  await call(other,"DELETE",orphan,404);
  await call(null,"GET",path,200);
  await call(owner,"PATCH",orphan,200,{is_published:false});
  await call(null,"GET",path,404);
  await call(member,"POST",clone,404);
  await call(owner,"DELETE",orphan,200);
  assert.deepEqual(await call(owner,"GET","/project-templates",200), []);
  await call(null,"GET",path,404);
  assert.equal((await query("SELECT id FROM projects WHERE id=$1",[id])).length,1);
  const another = await call(owner,"PUT",`/projects/${second}/template`,200,{title:"account",publish:true,ai_prompts:input.ai_prompts});
  // Identical popularity must not skip templates at the page boundary.
  const tag = "gallery-" + owner;
  const listed = [];
  for (let i = 0; i < 20; i++) {
    const id = await seedProject(client, owner);
    const url = `/projects/${id}/template`;
    const draft = { title:"Plan "+i, tags:[tag], ai_prompts:input.ai_prompts, publish:true, is_listed:true };
    const {version} = await call(owner,"POST",url+"/preview",200,draft);
    listed.push((await call(owner,"PUT",url,200,{...draft,version})).public_slug);
  }
  await query(migration);
  await query("UPDATE project_templates SET clone_count=10 WHERE public_slug=$1",[listed[0]]);
  // All twenty timestamps fall within one millisecond. No JS Date rounding at the boundary.
  await query(`UPDATE project_templates t SET published_at = timestamptz '2026-01-01 00:00:00Z' + item.n * interval '1 microsecond'
    FROM unnest($1::text[]) WITH ORDINALITY AS item(slug,n) WHERE t.public_slug=item.slug`, [listed]);
  for (const sort of ["newest","popular"]) await t.test("gallery keeps paging after unlisting the boundary: " + sort, async () => {
    const url = gallery + "?q=" + tag + "&sort=" + sort;
    const page1 = await call(other,"GET",url,200);
    assert.equal(page1.templates.length,18);
    assert.equal(page1.templates[0].public_slug,sort === "newest" ? listed.at(-1) : listed[0]);
    const next = url + "&cursor=" + encodeURIComponent(page1.next_cursor);
    const page2 = await call(other,"GET",next,200);
    assert.equal(page2.next_cursor,null);
    assert.deepEqual([...page1.templates,...page2.templates].map(t=>t.public_slug).sort(), [...listed].sort());

    const boundary = page1.templates.at(-1).public_slug;
    const hidden = page2.templates[0].public_slug;
    try {
      await query("UPDATE project_templates SET is_listed=false WHERE public_slug=$1", [boundary]);
      assert.deepEqual(await call(other,"GET",next,200), page2);
      await query("UPDATE project_templates SET is_listed=false WHERE public_slug=$1", [hidden]);
      assert.deepEqual((await call(other,"GET",next,200)).templates, page2.templates.slice(1));
      const opposite = sort === "popular" ? "newest" : "popular";
      await call(other,"GET",next.replace("sort=" + sort, "sort=" + opposite),422);
    } finally {
      await query("UPDATE project_templates SET is_listed=true WHERE public_slug IN ($1,$2)", [boundary,hidden]);
    }
  });
  await query(readFileSync(new URL("../sql/product-events-lifecycle-production.sql", import.meta.url),"utf8"));
  await deleteAccount(client,[...subjects.keys()].find(key=>subjects.get(key)===owner));
  await call(null,"GET","/public/templates/"+another.public_slug,404);
});
