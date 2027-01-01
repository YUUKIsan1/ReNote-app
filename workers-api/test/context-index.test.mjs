import assert from "node:assert/strict";
import test from "node:test";
import { paragraphs, findSimilar, embed, namespace, parseMatches, semanticProbe } from "../src/context-embeddings.ts";
import { consumeContextBatch, scheduleContextIndex } from "../src/context-index.ts";
import { buildContextPack } from "../src/bot-context-pack.ts";

const contextChunks = (...args) => Array.from(paragraphs(...args), p => p.text);
const revision = crypto.randomUUID();
const vector = Array(1024).fill(0.25);
function bindings() {
  return {
    CONTEXT_SEMANTIC_ENABLED: "true",
    CONTEXT_QUEUE: { send: async () => {} },
    AI: { run: async (model, {text}) => {
      assert.equal(model,"@cf/baai/bge-m3");
      return { data: text.map(() => vector) };
    }},
    VECTORIZE: {query:async (_,options) => {
      assert.equal(options.namespace, namespace("8"));
      assert.equal(options.returnValues, false);
      return {matches:[{id:revision+":3",score:0.8}]};
    }, getByIds:async()=>[], upsert: async () => {}, deleteByIds: async () => {}},
  };
}

test("headings, empty lines and Unicode split into bounded reproducible excerpts", () => {
  const parts = contextChunks("題名", "見積り\r\n\r\n## 費用\n旅費\n" + "🍎".repeat(780));
  assert.deepEqual(parts.slice(0, 4), ["題名","見積り","## 費用","旅費"]);
  assert.ok(parts.every(s => Array.from(s).length <= 640));
  assert.equal(parts.slice(4).join(""), "🍎".repeat(780));
  assert.deepEqual(contextChunks(null,""), []);
});

test("semantic lookup is owner-scoped, bounded and uses only validated ids and scores", async () => {
  assert.notEqual(namespace("8"), namespace("9"));
  assert.deepEqual(await findSimilar(bindings(),"8","予算"), [{revision,part:3,score:0.8}]);
  assert.deepEqual(parseMatches([
    {id:"forged",score:0.99}, {id:revision+":-1",score:1}, {id:revision+":0",score:NaN},
    {id:revision+":7",score:0.7,metadata:{body:"untrusted"}}, {id:revision+":3",score:0.86},
  ]), [{revision,part:3,score:0.86}]);
  const text = buildContextPack([{kind:"document",id:"10",title:"出典",body:"該当の段落",reason:"意味の近さ",updated_at:"now"}],
    ["費用"],{max_chars:5,limit:1});
  assert.equal(text.items[0].excerpt, "該当の");
  assert.ok(text.truncated);
});

test("scoped probes validate namespace, requested ids, dimension and cosine and reuse the embedding", async () => {
  const env=bindings(), ids=Array.from({length:70},(_,i)=>revision+":"+i);
  const calls=[];
  let embeds=0;
  env.AI.run=async()=>{embeds++;return {data:[vector]}};
  env.VECTORIZE.getByIds=async keys=>{
    calls.push(keys);
    const row=(n,values,ns=namespace("8"))=>({id:ids[n],namespace:ns,values});
    return [row(0,vector,namespace("9")),row(1,[1]),row(2,Array(1024).fill(0)),row(3,Array(1024).fill(NaN)),
      row(4,vector.map(n=>-n)),row(5,new Float32Array(1024).fill(3)),row(65,vector)];
  };
  const probe=semanticProbe(env,"8","旅費");
  await probe();
  const result=await probe(ids);
  assert.equal(embeds,1);
  assert.deepEqual(calls,[ids.slice(0,64)]);
  assert.deepEqual(result.seen,ids.slice(4,6));
  assert.equal(result.belowThreshold,1);
  assert.equal(result.rejected,5);
  assert.deepEqual(result.matches,[{revision,part:5,score:1}]);
  env.VECTORIZE.getByIds=async()=>new Promise(()=>{});
  assert.equal((await probe(ids)).status,"vectorize_timeout");
});

test("direct ID reads overlap query embedding only for eligible owners", async t => {
  const env=bindings(), ids=[revision+":0"];
  const pending=Promise.withResolvers();
  const read=t.mock.method(env.VECTORIZE,"getByIds",async()=>[
    {id:ids[0],namespace:namespace("8"),values:vector},
  ]);
  const run=t.mock.method(env.AI,"run",()=>pending.promise);
  env.CONTEXT_SEMANTIC_ENABLED="owner:8";
  assert.equal((await semanticProbe(env,"9","旅費")(ids)).status,"disabled");
  assert.equal(run.mock.calls.length+read.mock.calls.length,0);
  const result=semanticProbe(env,"8","旅費")(ids);
  assert.equal(run.mock.calls.length,1);
  const overlapping=read.mock.calls.length;
  pending.resolve({data:[vector]});
  assert.deepEqual((await result).matches,[{revision,part:0,score:1}]);
  assert.equal(overlapping,1);
  assert.equal(read.mock.calls.length,1);
});

test("pending comparisons reserve a place for the query and never send partial or clipped batches", async t=>{
  const env=bindings(), run=t.mock.method(env.AI,"run");
  const probe=semanticProbe(env,"8","旅費");
  const source={revision,version:"1",state:"pending",title:null,body:Array(15).fill("費用").join("\n"),clipped:false};
  for(const edit of [{state:"ready"},{title:"旅費"},{clipped:true},{body:source.body+"\n追加\n末尾"}]){
    assert.equal(await probe.batch([{...source,...edit}]),null);
  }
  assert.equal(run.mock.calls.length,0);
  const batch=await probe.batch([source]);
  assert.deepEqual(batch.compare().complete,[revision+":1"]);
  assert.equal(run.mock.calls[0].arguments[1].text.length,16);
  await probe();
  assert.equal(run.mock.calls.length,1);
});

test("missing bindings, opt-out, malformed vectors and service failures keep lexical search", async () => {
  for (const patch of [{CONTEXT_SEMANTIC_ENABLED:"false"},{AI:undefined},{VECTORIZE:undefined},{CONTEXT_QUEUE:undefined},
    {AI:{run:async()=>({data:[[1]]})}},{VECTORIZE:{query:async()=>{throw Error("private")}}}]) {
    assert.deepEqual(await findSimilar({...bindings(),...patch},"8","本文"),[]);
  }
  await assert.rejects(embed({run:async()=>({data:[Array(1024).fill(Infinity)]})},["text"]));
  await assert.rejects(embed({run:async()=>({data:[]})},["text"]));
});

test("unconfigured cron opens no DB, and invalid messages cannot nominate a record", async () => {
  const ctx = {waitUntil: () => assert.fail("unexpected dispatch")};
  scheduleContextIndex({},ctx);
  let acked=0;
  await consumeContextBatch({messages:[{body:{user_id:7,document_id:1},ack(){acked++},retry(){assert.fail()}}]}, bindings());
  assert.equal(acked,1);
});

test("owner-only search checks the authenticated owner before sending any query", async () => {
  const env = bindings();
  const run = env.AI.run;
  const queries = [];
  env.AI.run = async (...args) => { queries.push(...args[1].text); return run(...args); };
  for (const value of ["owner:9","owner:","owner:0","owner:08","owner:8 ", "owner:8,9",
    "owner:9223372036854775808", "owner:8\n", "true "]) {
    assert.deepEqual(await findSimilar({...env,CONTEXT_SEMANTIC_ENABLED:value},"8","他人"),[]);
  }
  assert.deepEqual(queries,[]);
  env.CONTEXT_SEMANTIC_ENABLED = "owner:8";
  assert.deepEqual(await findSimilar(env,"8","旅費"),[{revision,part:3,score:0.8}]);
  assert.deepEqual(queries,["旅費"]);
});
