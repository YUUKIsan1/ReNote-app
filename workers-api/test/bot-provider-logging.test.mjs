import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
// The real provider's helper API is platform-independent; only the Worker entrypoint base needs a Node shim.
registerHooks({resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export class WorkerEntrypoint {}',shortCircuit:true};
  return next(specifier,context);
}});
globalThis.Cloudflare={compatibilityFlags:{global_fetch_strictly_public:true}};
const {botAuthorizationServer}=await import('../src/bot-oauth-provider.ts');
test('pinned OAuth provider warnings never contain client URLs, grant IDs or upstream errors',async t=>{
  const warnings=[];const warn=console.warn;const fetch=globalThis.fetch;
  console.warn=(...args)=>warnings.push(args);globalThis.fetch=async()=>{throw new Error('PRIVATE_UPSTREAM_BODY');};
  t.after(()=>{console.warn=warn;globalThis.fetch=fetch;});
  const env={MCP_PUBLIC_ORIGIN:'https://bot.example',BOT_OAUTH_ISSUER:'https://bot.example',BOT_CONSENT_FRONTEND_ORIGIN:'https://app.example',FRONTEND_URLS:'https://app.example',OAUTH_KV:{async list(){throw new Error('PRIVATE_KV_BODY');},async get(){throw new Error('PRIVATE_KV_BODY');}}};
  const helpers=botAuthorizationServer(env).getOAuthApi(env);
  await assert.rejects(helpers.lookupClient('https://connector.example/PRIVATE_CLIENT@example.invalid/client.json'));
  // Failure paths are dependency internals; keep this pinned-version regression until upstream offers a safe logger.
  const impl=helpers.provider;
  await assert.rejects(impl.callTokenExchangeCallback({props:null,requestedScope:['tasks:read'],grantType:'authorization_code',grantId:'PRIVATE_GRANT',userId:'PRIVATE_CONNECTION'},env));
  const now=Math.floor(Date.now()/1000);
  await impl.renewClientRegistrationIfDue(env,{clientId:'PRIVATE_CLIENT',registrationExpiresAt:now+1},now);
  assert.equal(warnings.length,3);assert.doesNotMatch(JSON.stringify(warnings),/PRIVATE_|@|https:|Error/);
  assert.deepEqual(warnings,[['[bot-oauth] cimd_fetch_failed'],['[bot-oauth] grant_cleanup_failed'],['[bot-oauth] client_renewal_failed']]);
});

test('MCP global switch stops OAuth issuance/discovery before storage; resource discovery follows read switch',async()=>{
  const {default:entrypoint}=await import('../src/entrypoint.ts');let calls=0;
  const off={MCP_ENABLED:'false',BOT_OAUTH_ENABLED:'true',get OAUTH_KV(){calls++;throw new Error('unexpected storage');}};
  for(const path of ['/oauth/bot/authorize','/oauth/bot/register','/oauth/bot/token','/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp']){
    const response=await entrypoint.fetch(new Request('https://bot.example'+path),off);assert.equal(response.status,503);assert.equal(response.headers.get('cache-control'),'no-store');
  }
  assert.equal(calls,0);
  const env={MCP_ENABLED:'true',BOT_OAUTH_ENABLED:'true',OAUTH_KV:{},BOT_OAUTH_STATE:{},BOT_OAUTH_RATE:{async limit(){return{success:true};}},MCP_PUBLIC_ORIGIN:'https://bot.example',BOT_OAUTH_ISSUER:'https://bot.example',BOT_CONSENT_FRONTEND_ORIGIN:'https://app.example',FRONTEND_URLS:'https://app.example'};
  for(const [flag,expected] of [['false',[]],['true',['tasks:read','resume:read']]]){
    const response=await entrypoint.fetch(new Request('https://bot.example/.well-known/oauth-protected-resource/mcp'),{...env,MCP_READ_ENABLED:flag});assert.equal(response.status,200);assert.deepEqual((await response.json()).scopes_supported,expected);
  }
});

test('AS and resource metadata advertise the same independently enabled read/write scopes', async () => {
  const { default: entrypoint } = await import('../src/entrypoint.ts');
  const reads = ['tasks:read', 'resume:read'], writes = ['documents:draft:create', 'tasks:status:update'];
  const env = { MCP_ENABLED:'true', BOT_OAUTH_ENABLED:'true', OAUTH_KV:{}, BOT_OAUTH_STATE:{}, BOT_OAUTH_RATE:{ async limit(){return {success:true};} }, MCP_PUBLIC_ORIGIN:'https://bot.example', BOT_OAUTH_ISSUER:'https://bot.example', BOT_CONSENT_FRONTEND_ORIGIN:'https://app.example', FRONTEND_URLS:'https://app.example' };
  const enabled = { MCP_READ_ENABLED:'true', MCP_WRITE_ENABLED:'true', MCP_AUDIT_POLICY_APPROVED:'true', MCP_RATE_WRITE:{ async limit(){return {success:true};} } };
  const cases = [
    [{}, []],
    [{MCP_READ_ENABLED:'true'}, reads],
    [enabled, [...reads, ...writes]],
    [{...enabled, MCP_READ_ENABLED:'false'}, writes],
    [{...enabled, MCP_WRITE_ENABLED:'false'}, reads],
    [{...enabled, MCP_AUDIT_POLICY_APPROVED:'false'}, reads],
    [{...enabled, MCP_RATE_WRITE:undefined}, reads],
    [{...enabled, MCP_WRITE_ENABLED:'TRUE'}, reads],
    [{...enabled, MCP_BOT_REQUESTS_ENABLED:'true'}, [...reads, ...writes, 'bot_requests:read']],
    [{...enabled, MCP_BOT_REQUESTS_ENABLED:'false'}, [...reads, ...writes]],
    [{...enabled, MCP_BOT_REQUESTS_ENABLED:'TRUE'}, [...reads, ...writes]],
  ];
  for (const [flags, expected] of cases) {
    for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const response = await entrypoint.fetch(new Request('https://bot.example'+path), {...env, ...flags});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual((await response.json()).scopes_supported, expected, `${path} ${JSON.stringify(flags)}`);
    }
  }
});

test('DO consent prepare derives available scopes from trusted current environment', async () => {
  const { BotOAuthState } = await import('../src/bot-oauth-state.ts');
  const saved = new Map();
  const state = { storage: { get:async k=>structuredClone(saved.get(k)), put:async(k,v)=>saved.set(k,structuredClone(v)), delete:async k=>saved.delete(k), setAlarm:async()=>{} }, blockConcurrencyWhile:callback=>callback() };
  const env = { MCP_ENABLED:'true', MCP_READ_ENABLED:'true', MCP_WRITE_ENABLED:'true', MCP_AUDIT_POLICY_APPROVED:'false', MCP_RATE_WRITE:{}, MCP_PUBLIC_ORIGIN:'https://bot.example', BOT_OAUTH_ISSUER:'https://bot.example', BOT_CONSENT_FRONTEND_ORIGIN:'https://app.example', FRONTEND_URLS:'https://app.example' };
  const object = new BotOAuthState(state, env);
  const scope = ['tasks:read', 'tasks:status:update'];
  const post = (path, body) => object.fetch(new Request('https://internal'+path,{method:'POST',body:JSON.stringify(body)}));
  assert.equal((await post('/start',{id:'request',request:{scope},details:{scope}})).status, 200);
  // Keep the same actor across configuration changes.
  const actor = {subject:crypto.randomUUID(),userId:'1'};
  const first = await post('/prepare',{actor});
  assert.equal(first.status, 200);
  const view = await first.json();
  assert.deepEqual(view.availableScopes, ['tasks:read']);
  const blockedWrite = await post('/passkey',{actor,body:{nonce:view.nonce,scopes:['tasks:status:update']}});
  assert.equal(blockedWrite.status, 400);
  assert.equal((await blockedWrite.json()).error.code, 'invalid_consent');
  env.MCP_AUDIT_POLICY_APPROVED = 'true';
  assert.deepEqual((await (await post('/prepare',{actor})).json()).availableScopes, scope);
  env.MCP_ENABLED = 'false';
  assert.deepEqual((await (await post('/prepare',{actor})).json()).availableScopes, []);
  const blockedRead = await post('/decision',{actor,body:{nonce:view.nonce,decision:'approve',scopes:['tasks:read'],response:{},lifetime_days:90}});
  assert.equal(blockedRead.status, 400);
  assert.equal((await blockedRead.json()).error.code, 'invalid_consent');
});
