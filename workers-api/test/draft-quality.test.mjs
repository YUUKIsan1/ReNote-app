import assert from "node:assert/strict";
import test from "node:test";
import { checkRules, assessDraft } from "../src/draft-quality-rules.ts";

test("draft checks use explicit constraints, Unicode lengths and fixed reasons", () => {
  const request = "必須語：公開日\n禁止語：「極秘」\n日時：12月31日 8:30\n見出しと箇条書き。20〜45文字";
  const yes = checkRules(request, "# 公開日\n- 12月31日 8:30のお知らせ");
  assert.deepEqual(yes,{required:"ok",forbidden:"ok",date:"ok",heading:"ok",list:"ok",length:"ok"});
  const no = checkRules(request,"極秘");
  assert.equal(Object.keys(no).length,6);
  assert.ok(Object.values(no).every(s=>s==="attention"));
  assert.deepEqual(checkRules("2文字以内。「広告」は使わないで","😀😀"),{length:"ok",forbidden:"ok"});
  assert.equal(checkRules("「初回」を必ず含める","").required,"attention");
  assert.equal(checkRules("10文字以上","短文").length,"attention");
  assert.equal(checkRules("見出し不要、箇条書き禁止","- 1").list,"attention");
  assert.equal(checkRules("前稿の「第1回」を変更しない","第2回","第1回").preserve,"attention");
  assert.equal(checkRules("前稿の「第1回」を変更しない","第2回").preserve,"unchecked");
  assert.deepEqual(checkRules("自由に書く","本文"),{});
});

test("only fixed assessments survive invalid replies and unavailable inference", async () => {
  const data={instruction:"必須語：非公開指示",body:"秘密の本文",style:["文体"],sources:["抜粋"]};
  const fallback={required:"attention",style:"unchecked",sources:"unchecked"};
  assert.deepEqual(await assessDraft(data,{}),fallback);
  const env={DRAFT_CHECK_MODEL:"test",AI:{run:async(_,input)=>{
    assert.doesNotMatch(JSON.stringify(input),/非公開指示/);
    return {response:"秘密の本文"};
  }}};
  assert.deepEqual(await assessDraft(data,env),fallback);
  assert.deepEqual(await assessDraft({...data,body:"文".repeat(9000)},env),fallback);
});
