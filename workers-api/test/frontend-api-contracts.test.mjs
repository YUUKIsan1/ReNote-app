import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectFrontendApiContracts } from './helpers/frontend-api-contracts.mjs';

function collect(t, source) {
  const root = mkdtempSync(path.join(tmpdir(), 'renote-frontend-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'requests.ts'), source);
  return collectFrontendApiContracts(root).map(({ path, method }) => ({ path, method }));
}

test('source contracts retain default GET and options after the owner argument', t => {
  assert.deepEqual(collect(t, `
    apiFetch('/api/v1/channels/focus/invite');
    apiFetch('/api/v1/posts', { 'method': 'POST' });
    apiFetchForOwner('/api/v1/bot/requests/assignees', owner, { method: 'PUT' });
    apiFetchForReauthenticatedBotOwner('/api/v1/bot/passkeys/registration/authorize', owner, fresh, { method: 'POST' });
  `), [
    { path: '/api/v1/channels/focus/invite', method: 'GET' },
    { path: '/api/v1/posts', method: 'POST' },
    { path: '/api/v1/bot/requests/assignees', method: 'PUT' },
    { path: '/api/v1/bot/passkeys/registration/authorize', method: 'POST' },
  ]);
});

test('source contracts follow local paths, returned builders and nested init methods', t => {
  assert.deepEqual(collect(t, `
    function load() { const path = '/api/v1/posts'; return apiFetch(path); }
    function listPath() { return '/api/v1/memos'; }
    apiFetchForOwner(listPath(), owner, { cache: 'no-store' });
    const OAUTH_PATH = '/api/v1/integrations/google_calendar/oauth/start';
    function oauth() { return { path: OAUTH_PATH, init: { method: 'POST' } }; }
  `), [
    { path: '/api/v1/posts', method: 'GET' },
    { path: '/api/v1/memos', method: 'GET' },
    { path: '/api/v1/integrations/google_calendar/oauth/start', method: 'POST' },
  ]);
});

test('source contracts fail for unresolved options or methods rather than inferring from routes', t => {
  for (const source of [
    "apiFetch('/api/v1/posts', options);",
    "apiFetch('/api/v1/posts', { method: chosenMethod });",
    "apiFetch('/api/v1/posts', { method });",
    "apiFetch('/api/v1/posts', { ...options });",
    "apiFetch('/api/v1/posts', { method: 'GET', ...options });",
    "apiFetch('/api/v1/posts', { [key]: 'POST' });",
    "apiFetch('/api/v1/posts', { get method() { return 'POST'; } });",
    "const path = '/api/v1/posts'; unrecognizedTransport(path);",
  ]) assert.throws(() => collect(t, source), /explicit.*contract|unresolved API method/);
});
