import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { SignJWT } from 'jose';
import { collectFrontendApiContracts } from './helpers/frontend-api-contracts.mjs';
import { WORKERS_API_ROUTES, resolveApiBaseUrl } from '../../frontend/src/lib/api/api-routing.ts';
import { createWorker } from '../src/index.ts';
import { DatabaseUnavailableError } from '../src/db.ts';

const frontend = fileURLToPath(new URL('../../frontend/src/', import.meta.url));
const config = { workersUrl: 'https://workers.invalid' };
const worker = createWorker(() => { throw new DatabaseUnavailableError(); });
// No credentials or live bindings: private routes stop at auth; public reads
// use the throwing reader above. Enable feature gates only for the local route inventory.
const env = { FRONTEND_URLS: 'https://frontend.invalid', APP_AI_ENABLED: 'true', BOT_REQUESTS_UI_ENABLED: 'true', MCP_STYLE_NOTE_ENABLED: 'true',
  MCP_ENABLED: 'true', MCP_READ_ENABLED: 'true', MCP_DOCUMENT_READ_ENABLED: 'true', MCP_CONTEXT_PACK_ENABLED: 'true' };

async function assertWorkerRoute(path, method, context) {
  const response = await worker.fetch(new Request(config.workersUrl + path, { method }), env);
  // Calendar memo routes intentionally hide even their existence from anonymous users.
  // Prove registration with a local signed session and a successful handler dispatch.
  if (/^\/api\/v1\/calendar\/(lists|events)\/\d+\/memos$/.test(path)) {
    assert.equal(response.status, 404);
    const secret = crypto.randomUUID();
    const token = await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' })
      .setIssuer('https://auth.invalid/auth/v1').setSubject(crypto.randomUUID())
      .setAudience('authenticated').setExpirationTime('1m').sign(new TextEncoder().encode(secret));
    const signed = createWorker(() => ({ calendarMemos: async target => target }));
    const probe = await signed.fetch(new Request(config.workersUrl + path, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: method === 'POST' ? JSON.stringify({ memo: { memo_text: 'fixture' } }) : undefined,
    }), { ...env, SUPABASE_URL: 'https://auth.invalid', SUPABASE_JWT_SECRET: secret });
    assert.equal(probe.status, method === 'GET' ? 200 : 201);
    const [, , , , kind, id] = path.split('/');
    assert.deepEqual(await probe.json(), { kind, id });
    return;
  }
  assert.notEqual(response.status, 404, `${context}: unregistered ${method} ${path}`);
  assert.notEqual(response.status, 500, `${context}: unexpected handler failure ${method} ${path}`);
}

test('frontend call sites/builders have explicit Workers method/path contracts', async t => {
  t.mock.method(globalThis, 'fetch', async () => { assert.fail('route contract must not make HTTP requests'); });
  const contracts = collectFrontendApiContracts(frontend);
  assert.ok(contracts.length >= 120, 'all frontend API helpers, Bot UI and builders must be inventoried');
  const covered = new Set();
  for (const contract of contracts) {
    const context = `${contract.file}:${contract.line}`;
    const route = WORKERS_API_ROUTES.find(r => r.path.test(contract.path) && contract.method === r.method);
    assert.ok(route, `${context}: no Workers route for ${contract.method} ${contract.path}`);
    const method = contract.method;
    assert.equal(resolveApiBaseUrl(contract.path, { method }, config), config.workersUrl, context);
    covered.add(`${method} ${contract.path}`);
  }
  assert.ok(covered.has('GET /api/v1/channels/42/invite'));
  assert.ok(covered.has('POST /api/v1/events'));
  assert.ok(covered.has('POST /api/v1/integrations/google_calendar/oauth/start'));
  for (const route of WORKERS_API_ROUTES) covered.add(`${route.method} ${route.samplePath}`);
  // Anonymous probes cover path-family registration only; handler method
  // semantics are verified by the existing Workers endpoint suites.
  for (const key of covered) {
    const space = key.indexOf(' ');
    await assertWorkerRoute(key.slice(space + 1), key.slice(0, space), 'frontend contract');
  }
  const missing = await worker.fetch(new Request(config.workersUrl + '/api/v1/unregistered-contract-path'), env);
  assert.equal(missing.status, 404, 'test must distinguish unregistered paths');
});
