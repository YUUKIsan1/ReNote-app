import assert from "node:assert/strict";
import test from "node:test";
import { paragraphs, findSimilar, embed, namespace, parseMatches } from "../src/context-embeddings.ts";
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
