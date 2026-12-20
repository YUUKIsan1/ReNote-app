import assert from "node:assert/strict";
import test from "node:test";
import {
  beginAssertion,
  verifyAssertion,
} from "../src/bot-passkey-ceremony.ts";
import { authenticator } from "./helpers/bot-passkey-authenticator.mjs";
import { BotConsent, ConsentError } from "../src/bot-consent.ts";
const owner = { subject: crypto.randomUUID(), userId: "1" };
const input = {
  clientId: "client",
  redirectUri: "https://client.example/callback",
  scope: ["tasks:read", "tasks:status:update"],
  state: "state",
  responseType: "code",
};
const details = {
  clientId: "client",
  clientName: "Client",
  redirectUri: input.redirectUri,
  redirectHost: "client.example",
  redirectIsLoopback: false,
  scope: input.scope,
};
function fixture() {
  const saved = new Map();
  let completed = 0,
    created = 0,
    revoked = 0,
    now = 1000;
  const storage = {
    get: async (k) => structuredClone(saved.get(k)),
    put: async (k, v) => saved.set(k, structuredClone(v)),
    delete: async (k) => saved.delete(k),
  };
  const a = authenticator();
  let options;
  let available = ["tasks:read", "resume:read"];
  const config = { rpID: "passkey.example", origin: "https://passkey.example" };
  const snapshot = () =>
    Promise.resolve({ bootstrapped: true, keys: [a.record], total: 1 });
  const binding = (id, request, actor, scopes) => ({
    subject: actor.subject,
    purpose: "consent",
    request: id,
    client: request.clientId,
    scopes,
  });
  const dependencies = {
    availableScopes: () => available,
    beginPasskey: async (id, request, actor, scopes) =>
      (options = await beginAssertion(
        storage,
        binding(id, request, actor, scopes),
        await snapshot(),
        config,
        now,
      )),
    verifyPasskey: async (id, request, actor, scopes, response) =>
      verifyAssertion(
        storage,
        binding(id, request, actor, scopes),
        response,
        snapshot,
        config,
        now,
      ),
    now: () => now,
    complete: async () => {
      completed++;
      return {
        redirectTo: "https://client.example/callback?code=opaque",
        providerGrantId: "grant",
      };
    },
    create: async () => {
      created++;
    },
    revoke: async () => {
      revoked++;
    },
    deny: async () => "https://client.example/callback?error=access_denied",
  };
  const consent = new BotConsent(storage, dependencies);
  return {
    consent,
    assertion: () => a.assertion(options),
    saved,
    dependencies,
    setAvailable: (scopes) => (available = scopes),
    counts: () => ({ completed, created, revoked }),
    expire: () => (now += 300001),
  };
}
async function ready(f, display = details) {
  await f.consent.start("request", input, display);
  const view = await f.consent.prepare(owner);
  await f.consent.preparePasskey(owner, {
    nonce: view.nonce,
    scopes: ["tasks:read"],
  });
  return view;
}
test("consent: exact requested read subset, subject + internal account + nonce, one use", async () => {
  const f = fixture();
  const view = await ready(f);
  for (const actor of [
    { ...owner, subject: crypto.randomUUID() },
    { ...owner, userId: "2" },
  ])
    await assert.rejects(
      f.consent.decide(actor, {
        nonce: view.nonce,
        decision: "approve",
        response: f.assertion(),
        scopes: ["tasks:read"],
      }),
      ConsentError,
    );
  for (const body of [
    {
      nonce: "wrong",
      decision: "approve",
      response: f.assertion(),
      scopes: ["tasks:read"],
    },
    {
      nonce: view.nonce,
      decision: "approve",
      response: f.assertion(),
      scopes: ["resume:read"],
    },
    {
      nonce: view.nonce,
      decision: "approve",
      response: f.assertion(),
      scopes: ["tasks:status:update"],
    },
    {
      nonce: view.nonce,
      decision: "approve",
      response: f.assertion(),
      scopes: [],
    },
    {
      nonce: view.nonce,
      decision: "approve",
      response: f.assertion(),
      scopes: ["tasks:read", "tasks:read"],
    },
    {
      nonce: view.nonce,
      decision: "approve",
      response: f.assertion(),
      scopes: ["tasks:read"],
      redirectUri: "https://evil.example",
    },
  ])
    await assert.rejects(f.consent.decide(owner, body), ConsentError);
  assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
  await f.consent.decide(owner, {
    nonce: view.nonce,
    decision: "approve",
    response: f.assertion(),
    scopes: ["tasks:read"],
    lifetime_days: 90,
  });
  // Durable spent state survives a new controller, as on object restart.
  await assert.rejects(
    new BotConsent(f.consent.storage, f.dependencies).decide(owner, {
      nonce: view.nonce,
      decision: "approve",
      response: f.assertion(),
      scopes: ["tasks:read"],
    }),
    ConsentError,
  );
  assert.deepEqual(f.counts(), { completed: 1, created: 1, revoked: 0 });
});
test("consent: deny and expiry never issue grants; preparing again retains binding and nonce", async () => {
  const f = fixture();
  const view = await ready(f);
  assert.deepEqual(await f.consent.prepare(owner), view);
  await assert.rejects(
    f.consent.prepare({ ...owner, subject: crypto.randomUUID() }),
    ConsentError,
  );
  const result = await f.consent.decide(owner, {
    nonce: view.nonce,
    decision: "deny",
    scopes: [],
  });
  assert.match(result.redirectTo, /access_denied/);
  assert.equal(f.counts().completed, 0);
  await assert.rejects(f.consent.decide(owner, {
    nonce: view.nonce, decision: "approve", response: f.assertion(), scopes: ["tasks:read"],
  }), ConsentError);
  assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
  const expired = fixture();
  await ready(expired);
  expired.expire();
  await assert.rejects(expired.consent.prepare(owner), ConsentError);
});
test("consent: failed SQL creation never returns code, revokes provider and consumes request", async () => {
  const f = fixture();
  const view = await ready(f);
  f.dependencies.create = async () => {
    throw new Error("private SQL detail");
  };
  await assert.rejects(
    f.consent.decide(owner, {
      nonce: view.nonce,
      decision: "approve",
      response: f.assertion(),
      scopes: ["tasks:read"],
      lifetime_days: 90,
    }),
  );
  assert.equal(f.counts().revoked, 1);
  await assert.rejects(f.consent.prepare(owner), ConsentError);
});

test("consent: saved session + valid nonce alone cannot approve and proof cannot change selected scopes", async () => {
  for (const missing of [true, false]) {
    const f = fixture(),
      view = await ready(f);
    if (!missing)
      await f.consent.preparePasskey(owner, {
        nonce: view.nonce,
        scopes: ["tasks:read"],
      });
    await assert.rejects(
      f.consent.decide(owner, {
        nonce: view.nonce,
        decision: "approve",
        scopes: ["tasks:read"],
        ...(missing ? {} : { response: { verified: true } }),
      }),
    );
    assert.equal(f.counts().completed, 0);
    assert.equal(f.counts().created, 0);
  }
});

test("consent: an assertion for one valid read scope cannot authorize another requested read scope", async () => {
  const f = fixture();
  await f.consent.start(
    "request",
    { ...input, scope: ["tasks:read", "resume:read"] },
    { ...details, scope: ["tasks:read", "resume:read"] },
  );
  const view = await f.consent.prepare(owner);
  await f.consent.preparePasskey(owner, {
    nonce: view.nonce,
    scopes: ["tasks:read"],
  });
  await assert.rejects(
    f.consent.decide(owner, {
      nonce: view.nonce,
      decision: "approve",
      scopes: ["resume:read"],
      response: f.assertion(),
    }),
  );
  assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
});

const allScopes = ["tasks:read", "resume:read", "documents:draft:create", "tasks:status:update"];
async function writeReady(f, selected, requested = allScopes) {
  await f.consent.start("request", { ...input, scope: requested }, { ...details, scope: requested });
  const view = await f.consent.prepare(owner);
  await f.consent.preparePasskey(owner, { nonce: view.nonce, scopes: selected });
  return { nonce: view.nonce, decision: "approve", scopes: selected, response: f.assertion(), lifetime_days: 90 };
}

test("consent prepare separates requested scopes from currently available scopes", async () => {
  const f = fixture();
  await f.consent.start("request", input, details);
  const first = await f.consent.prepare(owner);
  assert.deepEqual(first.scope, input.scope);
  assert.deepEqual(first.availableScopes, ["tasks:read"]);
  f.setAvailable([]);
  const stopped = await f.consent.prepare(owner);
  assert.deepEqual(stopped.availableScopes, []);
  assert.equal(stopped.nonce, first.nonce);
});

test("consent grants only the explicitly selected offered write subset with its passkey proof", async () => {
  for (const selected of [["documents:draft:create"], ["tasks:status:update"], ["tasks:read", "tasks:status:update"]]) {
    const f = fixture();
    f.setAvailable(allScopes);
    const issued = [], created = [];
    const complete = f.dependencies.complete, create = f.dependencies.create;
    f.dependencies.complete = (...args) => { issued.push(args[3]); return complete(...args); };
    f.dependencies.create = (...args) => { created.push(args[3]); return create(...args); };
    const body = await writeReady(f, selected);
    await f.consent.decide(owner, body);
    assert.deepEqual(issued, [selected]);
    assert.deepEqual(created, [selected]);
    assert.deepEqual(f.counts(), { completed: 1, created: 1, revoked: 0 });
    await assert.rejects(f.consent.decide(owner, body), ConsentError);
  }
});

test("consent rejects unavailable or unrequested write scopes before a passkey challenge", async () => {
  for (const [requested, available, selected] of [
    [allScopes, ["tasks:read"], ["tasks:status:update"]],
    [allScopes, [], ["tasks:read"]],
    [["tasks:read"], allScopes, ["documents:draft:create"]],
    [allScopes, allScopes, ["tasks:status:update", "tasks:status:update"]],
    [allScopes, allScopes, ["tasks:delete"]],
  ]) {
    const f = fixture();
    f.setAvailable(available);
    await f.consent.start("request", { ...input, scope: requested }, { ...details, scope: requested });
    const view = await f.consent.prepare(owner);
    f.dependencies.beginPasskey = async () => assert.fail("unavailable selection must not start a challenge");
    await assert.rejects(f.consent.preparePasskey(owner, { nonce: view.nonce, scopes: selected }), ConsentError);
    await assert.rejects(f.consent.decide(owner, { nonce: view.nonce, decision: "approve", scopes: selected, response: {} }), ConsentError);
    assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
  }
});

test("consent cannot substitute an offered write scope into an assertion for a read scope", async () => {
  const f = fixture();
  f.setAvailable(allScopes);
  const body = await writeReady(f, ["tasks:read"]);
  await assert.rejects(f.consent.decide(owner, { ...body, scopes: ["tasks:status:update"] }));
  assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
});

test("consent rejects a client-supplied override of available permissions", async () => {
  const f = fixture();
  await f.consent.start("request", input, details);
  const view = await f.consent.prepare(owner);
  await assert.rejects(f.consent.decide(owner, {
    nonce: view.nonce, decision: "approve", scopes: ["tasks:status:update"],
    availableScopes: allScopes, response: {},
  }), ConsentError);
  assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
});

test("consent rechecks availability after prepare, after proof verification and after provider issuance", async () => {
  for (const stopAt of ["before_decision", "after_proof", "after_issuance"]) {
    const f = fixture();
    f.setAvailable(allScopes);
    const body = await writeReady(f, ["tasks:status:update"]);
    if (stopAt === "before_decision") f.setAvailable(["tasks:read"]);
    if (stopAt === "after_proof") {
      const verify = f.dependencies.verifyPasskey;
      f.dependencies.verifyPasskey = async (...args) => { const proof = await verify(...args); f.setAvailable([]); return proof; };
    }
    if (stopAt === "after_issuance") {
      const complete = f.dependencies.complete;
      f.dependencies.complete = async (...args) => { const result = await complete(...args); f.setAvailable([]); return result; };
    }
    await assert.rejects(f.consent.decide(owner, body), ConsentError);
    assert.deepEqual(f.counts(), { completed: stopAt === "after_issuance" ? 1 : 0, created: 0, revoked: stopAt === "after_issuance" ? 1 : 0 });
    assert.equal(f.saved.has("uncommitted"), false);
  }
});

test("consent denial remains possible when all requested permissions stop", async () => {
  const f = fixture();
  await f.consent.start("request", input, details);
  const view = await f.consent.prepare(owner);
  f.setAvailable([]);
  const result = await f.consent.decide(owner, { nonce: view.nonce, decision: "deny", scopes: [] });
  assert.match(result.redirectTo, /access_denied/);
  assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
});


test("consent accepts only 1, 7, 30, or 90 days and schedules cleanup after that lifetime", async () => {
  for (const days of [1, 7, 30, 90]) {
    const f = fixture();
    const seen = [];
    f.dependencies.complete = async (...args) => {
      seen.push(args.at(-1));
      return { redirectTo: "https://client.example/callback?code=opaque", providerGrantId: "grant" };
    };
    f.dependencies.create = async (...args) => {
      seen.push(structuredClone(f.saved.get("uncommitted")));
      seen.push(args.at(-1));
    };
    const view = await ready(f);
    await f.consent.decide(owner, {
      nonce: view.nonce, decision: "approve", response: f.assertion(), scopes: ["tasks:read"], lifetime_days: days,
    });
    assert.deepEqual(seen, [
      days,
      { id: "request", grantId: "grant", subject: owner.subject, until: 1000 + (days + 1) * 86400000 },
      days,
    ]);
  }
  for (const lifetime_days of [0, 2, 91, 365, "90", 90.5, null, true, [90]]) {
    const f = fixture();
    const view = await ready(f);
    await assert.rejects(f.consent.decide(owner, {
      nonce: view.nonce, decision: "approve", response: f.assertion(), scopes: ["tasks:read"], lifetime_days,
    }), ConsentError);
    assert.deepEqual(f.counts(), { completed: 0, created: 0, revoked: 0 });
    assert.equal(f.saved.get("pending").spent, undefined);
  }
  const omitted = fixture();
  const omittedView = await ready(omitted);
  await assert.rejects(omitted.consent.decide(owner, {
    nonce: omittedView.nonce, decision: "approve", response: omitted.assertion(), scopes: ["tasks:read"],
  }), ConsentError);
  assert.deepEqual(omitted.counts(), { completed: 0, created: 0, revoked: 0 });
  const denied = fixture();
  const deniedView = await ready(denied);
  await assert.rejects(denied.consent.decide(owner, {
    nonce: deniedView.nonce, decision: "deny", scopes: [], lifetime_days: 90,
  }), ConsentError);
  assert.deepEqual(denied.counts(), { completed: 0, created: 0, revoked: 0 });
});

test("consent persists only the displayed name and the validated redirect hostname", async () => {
  const f = fixture();
  let display;
  f.dependencies.create = async (...args) => { display = args[7]; };
  const view = await ready(f, {...details, clientDisplayName: "Muse", redirectHost: "ignored.example"});
  await f.consent.decide(owner, {decision: "approve", nonce: view.nonce, scopes: ["tasks:read"], response: f.assertion(), lifetime_days: 90});
  assert.deepEqual(display, {clientName: "Muse", redirectHost: "client.example"});
});

test('new Document/read and request/create scopes need an offered fresh consent and cannot enlarge an old request', async()=>{
  const scopes=[...allScopes,'bot_requests:read','documents:read','bot_requests:create'];
  const f=fixture();f.setAvailable(scopes);
  const issued=[],created=[];const complete=f.dependencies.complete,create=f.dependencies.create;
  f.dependencies.complete=(...args)=>{issued.push(args[3]);return complete(...args);};
  f.dependencies.create=(...args)=>{created.push(args[3]);return create(...args);};
  const body=await writeReady(f,scopes,scopes);await f.consent.decide(owner,body);
  assert.deepEqual(issued,[scopes]);assert.deepEqual(created,[scopes]);
  const old=fixture();old.setAvailable(scopes);const view=await ready(old);
  await assert.rejects(old.consent.decide(owner,{nonce:view.nonce,decision:'approve',scopes:['tasks:read','documents:read'],response:old.assertion(),lifetime_days:90}),ConsentError);
  const stopped=fixture();stopped.setAvailable(scopes);const pending=await writeReady(stopped,['documents:read'],scopes);
  stopped.setAvailable(['tasks:read']);await assert.rejects(stopped.consent.decide(owner,pending),ConsentError);
  assert.deepEqual(stopped.counts(),{completed:0,created:0,revoked:0});
});
