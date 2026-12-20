import assert from 'node:assert/strict';
import test from 'node:test';
import { SignJWT } from 'jose';
import { handleBotStyleSettings } from '../src/bot-style-http.ts';
import { BotStyleUnavailableError, BotStyleTargetError } from '../src/bot-style.ts';
import worker from '../src/index.ts';
const secret=crypto.randomUUID()+crypto.randomUUID();
const env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_JWT_SECRET:secret,FRONTEND_URLS:'https://app.example',MCP_STYLE_NOTE_ENABLED:'true',BOT_OAUTH_RATE:{limit:async()=>({success:true})}};
async function request(method='GET',patch={}){
 const token=await new SignJWT({role:'authenticated'}).setProtectedHeader({alg:'HS256'}).setSubject(crypto.randomUUID()).setIssuer(env.SUPABASE_URL+'/auth/v1').setAudience('authenticated').setExpirationTime('5m').sign(new TextEncoder().encode(secret));
 return new Request('https://api.example/api/v1/bot/style-settings'+(patch.search??''),{method,headers:{authorization:`Bearer ${token}`,origin:'https://app.example','content-type':'application/json',...patch.headers},...(!['GET','HEAD'].includes(method)?{body:patch.body??'{"style_document_id":"8"}'}:{})});
}
test("style routes default hidden and require browser JWT, never cookies/delegated MCP token",async()=>{
 for(const flag of [undefined,'false','TRUE'])assert.equal((await worker.fetch(await request(),{...env,MCP_STYLE_NOTE_ENABLED:flag})).status,404);
 for(const headers of [{},{cookie:'access_token=fixture'},{authorization:'Bearer delegated-bot-token'}])assert.equal((await handleBotStyleSettings(new Request('https://api.example/api/v1/bot/style-settings',{headers}),env)).status,401);
});
test("style mutations require Origin, JSON, bounded body and no URL query before touching DB",async()=>{
 let calls=0;const db=async()=>{calls++;throw Error('must not query');};
 for(const [patch,status] of [[{headers:{origin:'https://other.example'}},403],[{headers:{'content-type':'text/plain'}},400],[{body:'x'.repeat(1025)},413],[{body:'{'},400],[{search:'?user_id=2'},400]]){
  const r=await handleBotStyleSettings(await request('PUT',patch),env,db);assert.equal(r.status,status);assert.equal(r.headers.get('cache-control'),'no-store');
 }
 assert.equal(calls,0);
});
test("rate limiter fails closed; SQL missing returns preparation; target failure is generic",async()=>{
 assert.equal((await handleBotStyleSettings(await request(),{...env,BOT_OAUTH_RATE:{limit:async()=>({success:false})}})).status,429);
 assert.equal((await handleBotStyleSettings(await request(),{...env,BOT_OAUTH_RATE:undefined})).status,503);
 const missing=await handleBotStyleSettings(await request(),env,async()=>{throw new BotStyleUnavailableError();});assert.equal(missing.status,503);assert.equal((await missing.json()).error.code,'bot_style_unavailable');
 const denied=await handleBotStyleSettings(await request('PUT'),env,async()=>{throw new BotStyleTargetError();});assert.equal(denied.status,404);assert.equal((await denied.json()).error.code,'style_target_unavailable');
 const failed=await handleBotStyleSettings(await request('PUT'),env,async()=>{throw Error('PRIVATE_BODY_AND_NOTE');});assert.ok(!(await failed.text()).includes('PRIVATE'));
});
