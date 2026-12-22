import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../../../', import.meta.url));
const requireFrontend = createRequire(join(frontend, 'package.json'));
const { build, stop } = requireFrontend('esbuild');
const { Window } = requireFrontend('happy-dom');
const dir = mkdtempSync(join(tmpdir(), 'renote-bot-account-'));
after(() => { stop(); rmSync(dir, { recursive: true, force: true }); });
const outfile = join(dir, 'fixture.cjs');
const mocks = {
  'next/link': `import React from 'react'; export default function Link({children, prefetch, ...props}) { return React.createElement('a',props,children); }`,
  '@/lib/supabase/client': `export const createSupabaseBrowserClient=()=>globalThis.__botAccountFixture.authClient;`,
  '@/lib/api/client': `export class ApiException extends Error {} export const readFreshBrowserSessionUserId=async()=>{const f=globalThis.__botAccountFixture;return f.readOwner?f.readOwner():f.subject}; export const apiFetch=(...args)=>globalThis.__botAccountFixture.api(...args); export const apiFetchForReauthenticatedBotOwner=(...args)=>globalThis.__botAccountFixture.api(...args); export const apiFetchForOwner=(...args)=>globalThis.__botAccountFixture.api(...args);`,
  '@/lib/auth/sign-out-client': `export const signOutAndRedirect=(...args)=>globalThis.__botAccountFixture.signOut(...args);`,
};
await build({
  absWorkingDir: frontend, outfile, platform: 'node', format: 'cjs', bundle: true, logLevel: 'silent',
  stdin: { contents: `export {act,createElement} from 'react'; export {createRoot} from 'react-dom/client'; export {BotConsentClient} from './src/components/bot/BotConsentClient'; export {BotConnectionsPanel} from './src/components/bot/BotConnectionsPanel';`, resolveDir: frontend, loader: 'tsx' },
  plugins: [{ name: 'account-boundaries', setup(build) {
    // Keep React's Node scheduler/act implementation in its native module.
    build.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, args => ({ path: requireFrontend.resolve(args.path), external: true }));
    build.onResolve({ filter: /^(?:next\/link|@\/lib\/(?:supabase\/client|api\/client|auth\/sign-out-client))$/ }, args => ({ path: args.path, namespace: 'mock' }));
    build.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js', resolveDir: frontend }));
    build.onResolve({ filter: /^@\/components\/common\/ConfirmDialogProvider$/ }, () => ({ path: 'confirm', namespace: 'confirm' }));
    build.onLoad({ filter: /.*/, namespace: 'confirm' }, () => ({ contents: 'export const useConfirmDialog=()=>async()=>false;', loader: 'js' }));
  } }],
});

const win = new Window({ url: 'https://app.example/oauth/bot/consent' });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Event', 'MouseEvent']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: name === 'window' ? win : win[name] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
after(() => win.happyDOM.close());
const { act, createElement, createRoot, BotConsentClient, BotConnectionsPanel } = createRequire(import.meta.url)(outfile);
const requestId = '11111111-1111-4111-8111-111111111111';

async function fixture({ settings = false, failIdentity = false, mismatchedIdentity = false, deferredFirst = false, deferredOwner = false } = {}) {
  const calls = [], signOuts = [], listeners = new Set();
  let release, releaseOwner, first = true;
  const f = {
    subject: 'owner-a', email: 'qa-a@example.com', failIdentity, failSignOut: false,
    api: async (path, owner) => {
      calls.push({ path, owner });
      if (path.endsWith('/passkeys')) return {bootstrapped:false,keys:[],can_add:true,recovery_available:false};
      if (path.endsWith('/connections')) return { connections: [], truncated: false };
      return { clientName: 'QA client', clientId: 'fixture-client', redirectHost: 'client.example', redirectUri: 'https://client.example/callback', scope: ['tasks:read'], availableScopes: ['tasks:read'], nonce: 'fixture', expiresAt: Date.now() + 300000 };
    },
    signOut: async path => { signOuts.push(path); if (f.failSignOut) throw new Error('private fixture'); },
    authClient: { auth: {
      onAuthStateChange: callback => { listeners.add(callback); return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } }; },
      getUser: async () => {
        if (deferredFirst && first) { first = false; return new Promise(resolve => { release = resolve; }); }
        return f.failIdentity ? { data: { user: null }, error: new Error('private fixture') } : { data: { user: { id: mismatchedIdentity ? 'another-owner' : f.subject, email: f.email } }, error: null };
      },
    } },
  };
  if (deferredOwner) f.readOwner = () => new Promise(resolve => { releaseOwner = resolve; });
  globalThis.__botAccountFixture = f;
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(settings ? BotConnectionsPanel : BotConsentClient, settings ? {} : { requestId })));
  const click = async label => {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent === label);
    assert.ok(button, `missing button: ${label}`);
    await act(async () => button.click());
  };
  return { f, calls, signOuts, container, click,
    switchToB: async () => { await act(async () => { f.subject = 'owner-b'; f.email = 'qa-b@example.com'; for (const cb of listeners) cb('SIGNED_IN', { user: { id: f.subject } }); }); },
    releaseOld: async () => { await act(async () => release({ data: { user: { id: 'owner-a', email: 'qa-a@example.com' } }, error: null })); },
    releaseOldOwner: async () => { await act(async () => releaseOwner('owner-a')); },
    close: async () => { await act(async () => root.unmount()); container.remove(); },
  };
}

test('consent shows verified identity and never prepares before explicit account confirmation; switching resets it', async () => {
  const f = await fixture();
  try {
    assert.match(f.container.textContent, /qa-a@example\.com/);
    assert.equal(f.calls.length, 0);
    await f.click('このアカウントで続ける');
    assert.deepEqual(f.calls.map(c => c.owner), ['owner-a','owner-a']);
    await f.switchToB();
    assert.match(f.container.textContent, /qa-b@example\.com/);
    assert.doesNotMatch(f.container.textContent, /qa-a@example\.com/);
    assert.equal(f.calls.length, 2);
    await f.click('このアカウントで続ける');
    assert.deepEqual(f.calls.map(c => c.owner), ['owner-a','owner-a','owner-b','owner-b']);
  } finally { await f.close(); }
});

test('identity failure or mismatched subject cannot render consent or load connections, and retry is possible', async () => {
  for (const settings of [false, true]) for (const mismatchedIdentity of [false, true]) {
    const f = await fixture({ settings, failIdentity: !mismatchedIdentity, mismatchedIdentity });
    try {
      assert.equal(f.calls.length, 0);
      assert.doesNotMatch(f.container.textContent, /private fixture|qa-a@example\.com|パスキーで確認して接続/);
      assert.match(f.container.textContent, /アカウントを確認できませんでした/);
      if (!mismatchedIdentity) { f.f.failIdentity = false; await f.click('もう一度試す'); assert.match(f.container.textContent, /qa-a@example\.com/); }
    } finally { await f.close(); }
  }
});

test('account switch uses the hardened signout and a new login, never prepares or shows raw errors', async () => {
  const f = await fixture();
  try {
    f.f.failSignOut = true;
    await f.click('別のアカウントに切り替える');
    assert.equal(f.calls.length, 0);
    assert.equal(f.signOuts.length, 1);
    const url = new URL(f.signOuts[0], 'https://app.example');
    assert.equal(url.pathname, '/login'); assert.equal(url.searchParams.get('mode'), 'login');
    assert.equal(url.searchParams.get('next'), '/settings/bots');
    assert.match(f.container.textContent, /切り替えられませんでした/);
    assert.doesNotMatch(f.container.textContent, /private fixture/);
  } finally { await f.close(); }
});

test('late verification for A cannot replace B identity or prepare a request', async () => {
  const f = await fixture({ deferredFirst: true });
  try {
    await f.switchToB(); await f.releaseOld();
    assert.match(f.container.textContent, /qa-b@example\.com/);
    assert.doesNotMatch(f.container.textContent, /qa-a@example\.com/);
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('a late initial session lookup cannot replace a later sign-in event', async () => {
  const f = await fixture({ deferredOwner: true });
  try {
    await f.switchToB(); await f.releaseOldOwner();
    assert.match(f.container.textContent, /qa-b@example\.com/);
    assert.doesNotMatch(f.container.textContent, /qa-a@example\.com|アカウントを確認できませんでした/);
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('connection settings identifies the verified account and loads only that owner without requiring consent confirmation', async () => {
  const f = await fixture({ settings: true });
  try {
    assert.match(f.container.textContent, /qa-a@example\.com/);
    assert.deepEqual(f.calls.map(c=>c.path).sort(), ['/api/v1/bot/connections','/api/v1/bot/passkeys']);
    assert.ok(f.calls.every(c=>c.owner==='owner-a'));
    await f.switchToB();
    assert.match(f.container.textContent, /qa-b@example\.com/);
    assert.equal(f.calls.at(-1).owner, 'owner-b');
  } finally { await f.close(); }
});
