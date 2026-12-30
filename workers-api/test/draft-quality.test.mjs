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

test("match complete dates and time components and keep character ranges out of dates",()=>{
  for(const [wanted,wrong] of [["1月2日","11月2日"],["8:30","18:30"],["8時30分","18時30分"],["1/2","1/21"],["1月2日 8:30","11月2日 18:30"]]) {
    assert.equal(checkRules(wanted,wrong).date,"attention");
  }
  assert.equal(checkRules("1月2日 8:30","01月02日 08:30のお知らせ").date,"ok");
  assert.deepEqual(checkRules("10-15文字","0123456789"),{length:"ok"});
  assert.deepEqual(checkRules("10〜15字以内","短い"),{length:"attention"});
  assert.equal(checkRules("1月2日","2026年1月2日").date,"ok");
  assert.equal(checkRules("2026-01-02","2026-01-03").date,"attention");
});
test("consecutive quoted words are separate constraints and malformed specifications are not OK",()=>{
  for(const word of ["極秘","内密"]) {
    assert.equal(checkRules("「極秘」「内密」は使わない",word).forbidden,"attention");
    assert.equal(checkRules("禁止語：「極秘」「内密」",word).forbidden,"attention");
    assert.equal(checkRules("必須語：『極秘』『内密』",word).required,"attention");
  }
  assert.equal(checkRules('禁止語："短い" "長い"',"短い").forbidden,"attention");
  for (const spec of ["禁止語：「内密","禁止語：「」","禁止語：「内密」など","禁止語："]) {
    assert.equal(checkRules(spec,"本文").forbidden,"unchecked");
  }
  assert.equal(checkRules("禁止語：「内密」「極秘」","案内").forbidden,"ok");
});

test("dates require their own time and durations are not times of day",()=>{
  const wrong="1月2日 18:30、1月3日 8:30";
  assert.equal(checkRules("1月2日 8:30",wrong).date,"attention");
  assert.equal(checkRules("日付：1月2日　時刻：8:30",wrong).date,"attention");
  assert.equal(checkRules("1月2日8時30分、1月3日18時30分",wrong).date,"attention");
  assert.equal(checkRules("1月2日 8:30","2027/01/02 08時30分").date,"ok");
  assert.equal(checkRules("8時","所要時間は8時間").date,"attention");
  assert.deepEqual(checkRules("所要時間は8時間","本文"),{});
  assert.equal(checkRules("1月2日8時","1月2日8時間").date,"attention");
  assert.equal(checkRules("1月2日 午後8時半","1月2日 20:30から30分").date,"ok");
  for (const value of ["8:3","8:xx","8:60","25:00","8時99分","8時xx分","8時半ごろに変更予定のため未定","xx:30","午前八時","時間未定"]) {
    assert.equal(checkRules("1月2日 "+value,"1月2日 8:00").date,"unchecked",value);
  }
});

test("same-line requirements stop at the next unquoted heading",()=>{
  const prompt="禁止語：極秘　必須語：公開日";
  assert.deepEqual(checkRules(prompt,"極秘"),{forbidden:"attention",required:"attention"});
  assert.deepEqual(checkRules(prompt,"公開日"),{forbidden:"ok",required:"ok"});
  assert.deepEqual(checkRules("禁止語：「日時：1月3日」 必須語：「文字数：3文字」","文字数：3文字"),{forbidden:"ok",required:"ok"});
  assert.deepEqual(checkRules('必須語:「禁止語：秘密」 禁止ワード:"社外" 日時：1月2日 文字数：20文字以内',"禁止語：秘密 1月2日"),
    {required:"ok",forbidden:"ok",date:"ok",length:"ok"});
  assert.deepEqual(checkRules("禁止語：「極秘　必須語：公開日」 必須語：予告","予告"),{forbidden:"ok",required:"ok"});
  assert.deepEqual(checkRules("禁止語：　必須語：公開日","公開日"),{forbidden:"unchecked",required:"ok"});
  assert.deepEqual(checkRules("禁止語：「極秘　必須語：公開日","本文"),{forbidden:"unchecked"});
});

test("redo replaces the revised check and keeps untouched constraints across both request formats",async()=>{
  const {redoInstruction}=await import("../src/bot-inbox.ts");
  const {draftCorrection}=await import("../../frontend/src/lib/bot/conversations.ts");
  const {appendOvernightNote,OVERNIGHT_INSTRUCTION}=await import("../../shared/bot-overnight.ts");
  const first="10文字以内。必須語：旅費";
  const edit="文字数を20文字以内に変更";
  const turn={instruction:first,state:"completed",result_href:"/documents/1",draft_check:{state:"done",items:{length:"attention"}}};
  const task=draftCorrection(turn).replace(/：.*\n/u,"："+edit+"\n");
  const inbox=redoInstruction(edit,first);
  assert.equal(task,inbox);
  for (const prompt of [inbox,task,appendOvernightNote(OVERNIGHT_INSTRUCTION,task)]) {
    assert.deepEqual(checkRules(prompt,"旅費の目安をお知らせします"),{length:"ok",required:"ok"});
    assert.equal(checkRules(prompt,"目安をお知らせします").required,"attention");
    assert.equal(checkRules(prompt,"旅費"+"あ".repeat(19)).length,"attention");
  }
  assert.equal(checkRules(draftCorrection(turn),"旅費の目安をお知らせします").length,"attention");
  const parent="日時：1月2日 8:30。禁止語：極秘\n"+first;
  const revised=redoInstruction("日時を1月4日 9:30に変更",redoInstruction(edit,parent));
  assert.deepEqual(checkRules(revised,"旅費 1月4日 9:30"),{length:"ok",date:"ok",required:"ok",forbidden:"ok"});
  assert.equal(checkRules(revised,"旅費 1月2日 8:30").date,"attention");
  assert.equal(checkRules(redoInstruction("時刻を9:30に変更",parent),"1月5日 9:30").date,"attention");
  assert.equal(checkRules(redoInstruction("日時を1月2日 9:30に変更","1月1日 8:xx"),"1月2日 9:30").date,"ok");
  assert.equal(checkRules(redoInstruction("文字数を10文字以内から20文字以内に変更",first),"旅費の目安をお知らせします").length,"ok");
  assert.equal(checkRules(redoInstruction("日時を1月2日 8:30から1月3日 9:15に変更",parent),"1月3日 9:15").date,"ok");
  assert.equal(checkRules(redoInstruction("時刻を9:30に変更",parent),"1月2日 9:30").date,"ok");
  assert.equal(checkRules(redoInstruction("日時を1月4日 8:xxに変更",parent),"1月4日").date,"unchecked");
  assert.equal(checkRules(redoInstruction("前回の参照条件を守り、見出しを見直してください。","見出しは不要"),"本文").heading,"ok");
});

const revise = (parent,note) => "やり直し："+note+"\n\n"+parent;

test("redo adds each required and forbidden word without dropping earlier ones",()=>{
  const first="禁止語：極秘。必須語：公開日";
  const added=revise(revise(first,"追加で「内密」を禁止"),"追加で「会場」を必ず含める");
  assert.equal(checkRules(added,"極秘の公開日").forbidden,"attention");
  assert.equal(checkRules(added,"会場").required,"attention");
  assert.equal(checkRules(added,"内密な会場と公開日").forbidden,"attention");
  assert.equal(checkRules(added,"公開日").required,"attention");
  assert.deepEqual(checkRules(added,"公開日と会場"),{forbidden:"ok",required:"ok"});
  assert.deepEqual(checkRules(revise(first,"禁止語：内密。必須語：会場"),"極秘と会場"),
    {forbidden:"attention",required:"attention"});
});

test("redo replaces only a uniquely identified word and leaves other terms in force",()=>{
  const first="必須語：公開日、会場。禁止語：極秘、社外秘";
  for (const note of ["必須語の「公開日」を「開催日」に変更。禁止語を「極秘」から「内密」に変更",
                      "「公開日」を「開催日」に置換。禁止語：極秘→内密"]) {
    const updated=revise(first,note);
    assert.deepEqual(checkRules(updated,"極秘の開催日と会場"),{required:"ok",forbidden:"ok"});
    assert.deepEqual(checkRules(updated,"内密の公開日と会場"),{required:"attention",forbidden:"attention"});
    assert.deepEqual(checkRules(updated,"社外秘の開催日"),{required:"attention",forbidden:"attention"});
  }
  assert.equal(checkRules(revise(first,"必須語に「会期」を追加"),"公開日と会場").required,"attention");
  assert.equal(checkRules(revise(first,"「会期」も必ず含める"),"公開日と会場").required,"attention");
  assert.equal(checkRules(revise(first,"必須語を「会期」に変更"),"公開日と会場と会期").required,"unchecked");
  assert.equal(checkRules(revise(first,"禁止語の「不明」を「機密」に変更"),"本文").forbidden,"unchecked");
});

test("an edit to one date keeps every other appointment and rejects an ambiguous target",()=>{
  const first="日時：1月2日 8:30、1月3日 10:30";
  const updated=revise(first,"1月2日の時刻を9:30に変更。他の日程は維持");
  for(const draft of ["1月2日 9:30","1月2日 8:30、1月3日 10:30","1月2日 9:30、1月4日 10:30","1月2日 10:30、1月3日 9:30"]) {
    assert.equal(checkRules(updated,draft).date,"attention",draft);
  }
  assert.equal(checkRules(updated,"1月3日 10:30、1月2日 9:30").date,"ok");
  const moved=revise(updated,"日時を1月3日 10:30から1月5日 11:30に変更");
  assert.equal(checkRules(moved,"1月5日 11:30").date,"attention");
  assert.equal(checkRules(moved,"1月2日 9:30、1月5日 11:30").date,"ok");
  const movedDay=revise(first,"1月2日を1月5日に変更");
  assert.equal(checkRules(movedDay,"1月5日 8:30、1月3日 10:30").date,"ok");
  assert.equal(checkRules(movedDay,"1月5日 9:30、1月3日 10:30").date,"attention");
  assert.equal(checkRules(revise(first,"追加で1月4日 12:00"),"1月4日 12:00").date,"attention");
  for (const note of ["時刻を9:30に変更","1月4日の時刻を9:30に変更","1月2日の時刻を未定に変更","日時を9:xxに変更"]) {
    assert.equal(checkRules(revise(first,note),first+"、1月4日 9:30").date,"unchecked",note);
  }
  const multiple="1月2日 8時、1月2日 10時";
  assert.equal(checkRules(revise(multiple,"1月2日の時刻を9時に変更"),multiple+"、1月2日 9時").date,"unchecked");
});

test("time ranges retain their date and spaced AM and PM markers",()=>{
  for(const prompt of ["日時：1月2日 8時～10時","1月2日 08:00-10:00","1月2日 午前 8時から10時まで"]) {
    assert.equal(checkRules(prompt,"1月2日 8時、1月3日 10時").date,"attention");
    assert.equal(checkRules(prompt,"1月2日 8時").date,"attention");
    assert.equal(checkRules(prompt,"1月2日 8時〜10時").date,"ok");
  }
  assert.equal(checkRules("1月2日 8時","1月2日 8時\n- 会場").date,"ok");
  assert.equal(checkRules("1月2日 午後 8時","1月2日 8時").date,"attention");
  assert.equal(checkRules("1月2日 午後　8時","1月2日 20:00").date,"ok");
  assert.equal(checkRules("1月2日 午後 8時～10時","1月2日 20:00〜22:00").date,"ok");
  assert.equal(checkRules("1月2日 午前 12時","1月2日 0時").date,"ok");
  for(const note of ["1月2日 8時〜未定","1月2日 午後 25時","1月2日 8:30〜99:99","1月2日 午後 未定"]) {
    assert.equal(checkRules(note,"1月2日 8:30").date,"unchecked",note);
  }
});

test("labelled values keep operation words intact on the first request and redo",()=>{
  for(const [label,key] of [["必須語","required"],["禁止語","forbidden"]]) {
    for(const literal of ["新規追加","追加","追加を追加","再追記","日程変更","設定を変更","10時","見出し","20文字以内"]) {
      const prompt=label+"："+literal;
      for(const instruction of [prompt,revise("依頼文",prompt),revise(prompt,"元の条件を維持")]) {
        for(const present of [false,true]) {
          const body=present ? literal : literal.slice(0,-1);
          const verdict=present===(key==="required")?"ok":"attention";
          assert.deepEqual(checkRules(instruction,body),{[key]:verdict},instruction);
        }
      }
    }
  }
});

test("only explicit word operations affect the literal, even with dates and edit terms inside quotes",()=>{
  const parent="禁止語：社外秘。必須語：会場。日時：1月2日 8:30";
  for(const edit of ["必須語に「新規追加」を追加","必須語：「新規追加」を追加","必須語：新規追加","追加で『新規追加』も必ず含める"]) {
    const instruction=revise(parent,edit);
    assert.equal(checkRules(instruction,"会場 新規").required,"attention",edit);
    assert.equal(checkRules(instruction,"会場 新規追加").required,"ok",edit);
    assert.equal(checkRules(instruction,"新規追加").required,"attention",edit);
  }
  const added=revise(parent,"禁止語に「新規追加」を追加");
  assert.equal(checkRules(added,"会場 新規").forbidden,"ok");
  assert.equal(checkRules(added,"会場 新規追加").forbidden,"attention");
  const changed=revise(added,"禁止語の「新規追加」を「10時に変更」に変更");
  assert.deepEqual(checkRules(changed,"会場 1月2日 8:30 新規追加"),{date:"ok",forbidden:"ok",required:"ok"});
  assert.equal(checkRules(changed,"会場 1月2日 8:30 10時に変更").forbidden,"attention");
  assert.equal(checkRules(changed,"会場 1月2日 8:30 社外秘").forbidden,"attention");
  assert.equal(checkRules(revise(added,"禁止語を「更新」に変更"),"会場").forbidden,"unchecked");
});

test("quoted operands never become independent date, length or format instructions",()=>{
  const original="日時：1月2日 8:30";
  for(const word of ["「10時」","『10時』",'"10時"']) {
    const directive=word+"も必ず含める";
    for(const prompt of [original+"。"+directive,revise(original,directive)]) {
      assert.deepEqual(checkRules(prompt,"1月2日 10時"),{date:"attention",required:"ok"});
      assert.deepEqual(checkRules(prompt,"1月2日 8:30、説明会は10時"),{date:"ok",required:"ok"});
      assert.deepEqual(checkRules(prompt,"1月2日 8:30"),{date:"ok",required:"attention"});
    }
  }
  for (const literal of ["10時","日時：1月3日 9:30","1月3日 9:30も追記","日時を10時に変更","見出し","文字数を10文字以内に変更"]) {
    assert.deepEqual(checkRules("「"+literal+"」は禁止","本文"),{forbidden:"ok"});
    assert.deepEqual(checkRules(revise(original,"「"+literal+"」も必ず含める"),"1月2日 8:30 "+literal),{date:"ok",required:"ok"});
  }
  assert.deepEqual(checkRules(revise(original,"前稿の「10時」を変更しない"),"1月2日 8:30 10時","10時"),{date:"ok",preserve:"ok"});
});

test("schedule additions preserve the first appointment and edits still target the right date",()=>{
  const first="日時：1月2日 8:30";
  for (const note of ["1月3日 9:30も追記。元の日程は維持","追加で1月3日 9:30","追記：1月3日 9:30","1月3日 9:30を追加"]) {
    const both=revise(first,note);
    for (const missing of ["1月3日 9:30","1月2日 8:30","1月2日 9:30、1月3日 8:30"]) {
      assert.equal(checkRules(both,missing).date,"attention",note);
    }
    assert.equal(checkRules(both,"1月2日 8:30、1月3日 9:30").date,"ok",note);
    const update=revise(both,"1月3日の時刻を10:30に変更。1月2日はそのまま");
    assert.equal(checkRules(update,"1月2日 8:30、1月3日 10:30").date,"ok");
    assert.equal(checkRules(update,"1月3日 10:30").date,"attention");
  }
  assert.equal(checkRules(revise(first,"日時を1月3日 9:30に変更"),"1月3日 9:30").date,"ok");
  assert.equal(checkRules(revise(first,"1月2日 8:30は維持、1月3日 9:30も追記"),"1月3日 9:30").date,"attention");
  assert.equal(checkRules(revise(first,"1月2日 8:30は維持、1月3日 9:30も追記"),"1月2日 8:30、1月3日 9:30").date,"ok");
  assert.equal(checkRules(revise(first,"日時を変更しない"),"1月2日 8:30").date,"ok");
  for(const note of ["1月3日 9:30","9:30","1月3日 9:30に変更または追記","1月3日 9:30に変更","日時を未定に変更","1月3日 9:30は維持","日時を1月3日 9:30に変更または追記","日時を1月3日 9:30に変更しない"]) {
    assert.equal(checkRules(revise(first,note),"1月3日 9:30").date,"unchecked",note);
  }
});

test("only an operation on the date itself can replace the original schedule",()=>{
  const first="日時：1月2日 8:30";
  for (const note of ["1月2日 9:30の会場を変更","1月2日 9:30の設定変更","日時：1月2日 9:30 文字数を20文字に変更",
                      "1月2日 9:30も追記しない","1月2日 9:30に変更または維持","1月2日 9:30の会場も追加"]) {
    assert.equal(checkRules(revise(first,note),"1月2日 9:30").date,"unchecked",note);
  }
  for (const note of ["1月2日の時刻を9:30に修正","日時を1月2日 9:30へ変更","1月2日 8:30→1月2日 9:30"]) {
    assert.equal(checkRules(revise(first,note),"1月2日 9:30").date,"ok",note);
    assert.equal(checkRules(revise(first,note),"1月2日 8:30").date,"attention",note);
  }
});

test("quoted words and actual time edits can coexist in a single revision",()=>{
  const first="日時：1月2日 8:30。必須語：新規追加";
  const edit=revise(first,"「10時」も必ず含める。1月3日 9:30も追記。元の日程は維持");
  assert.deepEqual(checkRules(edit,"新規 1月3日 9:30 10時"),{required:"attention",date:"attention"});
  assert.deepEqual(checkRules(edit,"新規追加 1月2日 8:30、1月3日 9:30 10時"),{required:"ok",date:"ok"});
  for(const note of ["『10時』も必ず含めて日時を1月3日 9:30に変更","必須語に『10時』を追加して日時を1月3日 9:30に変更",
                     "日時を1月3日 9:30に変更し、必須語に「10時」追加"]) {
    const combined=revise(first,note);
    assert.deepEqual(checkRules(combined,"新規追加 1月3日 9:30 10時"),{required:"ok",date:"ok"},note);
    assert.deepEqual(checkRules(combined,"新規追加 1月2日 8:30"),{required:"attention",date:"attention"},note);
  }
  const mixed=revise(first,"『10時』も必ず含める、1月3日 9:30を追記");
  assert.deepEqual(checkRules(mixed,"新規追加 1月3日 9:30 10時"),{required:"ok",date:"attention"});
  assert.deepEqual(checkRules(mixed,"新規追加 1月2日 8:30、1月3日 9:30 10時"),{required:"ok",date:"ok"});
  const changed=revise(edit,"1月3日の時刻を11時に変更。「12時」は禁止");
  assert.deepEqual(checkRules(changed,"新規追加 1月2日 8:30、1月3日 11時 10時"),{required:"ok",forbidden:"ok",date:"ok"});
});

const quotePairs=[["",""],["「","」"],["『","』"],['"','"']];

test("explicit schedule and length checks agree with and without quotation marks",()=>{
  for (const [left,right] of quotePairs) {
    const q=value=>left+value+right;
    for (const [prompt,key,good,bad] of [
      ["日付：1月2日　時刻："+q("8:30"),"date","1月2日 8:30","1月2日 18:30"],
      ["日付："+q("1月2日")+"　時刻："+q("8:30"),"date","1月2日 8:30","1月2日 18:30、1月3日 8:30"],
      ["日時："+q("1月2日 午後 8時～10時"),"date","1月2日 20:00〜22:00","1月2日 20時、1月3日 22時"],
      ["時刻："+q("8:30"),"date","8:30","18:30"],
      ["日付："+q("1月2日"),"date","1月2日","11月2日"],
      ["文字数："+q("10文字以内"),"length","会場について","会場についてのお知らせです"],
      ["文字数："+q("3〜5字"),"length","会場😀","会場"],
    ]) {
      for (const request of [prompt,revise("案内文",prompt),revise(prompt,"前回の条件を維持")]) {
        assert.deepEqual(checkRules(request,good),{[key]:"ok"},request);
        assert.deepEqual(checkRules(request,bad),{[key]:"attention"},request);
      }
    }
    const limit="文字数："+q("10文字以内")+"。必須語：会場";
    assert.deepEqual(checkRules(limit,"会場についてのお知らせです"),{length:"attention",required:"ok"});
    assert.deepEqual(checkRules(limit,"会場について"),{length:"ok",required:"ok"});
  }
});

test("unknown or malformed labelled values stay unchecked without borrowing other constraints",()=>{
  for(const [prompt,key] of [
    ["日付：1月2日　時刻：「調整中」","date"],["時刻：『8:xx』","date"],["日時：「1月2日 未確定」","date"],
    ["日付：「8:30」","date"],["時刻：「1月2日」","date"],["時刻：「8:30","date"],
    ["文字数：「短め」","length"],["文字数：『』","length"],["文字数：「10文字以内","length"],
    ["文字数：「時刻：8:30」","length"],["日時：「文字数：10文字以内」","date"],
    ["時刻：調整中","date"],["文字数：短め","length"],
  ]) {
    const words="必須語：会場。「10時」も必ず含める";
    for (const request of [words+"。"+prompt,revise(words,prompt)]) {
      assert.deepEqual(checkRules(request,"会場 1月2日 8:30 10時"),{[key]:"unchecked",required:"ok"},request);
    }
  }
});

test("literal times and lengths remain words alongside quoted numeric constraints",()=>{
  const original='日付：「1月2日」 時刻：『8:30』 文字数："24文字以内"';
  const words="「10時」も必ず含める。禁止語：「11時」。前稿の『3文字』を変更しない";
  for(const prompt of [original+"。"+words,revise(original,words),revise(words,original)]) {
    for (const [draft,date,length,required] of [
      ["1月2日 18:30 10時 3文字","attention","ok","ok"],
      ["1月2日 8:30 3文字","ok","ok","attention"],
      ["1月2日 8:30 10時 3文字","ok","ok","ok"],
      ["1月2日 8:30 10時 3文字 追加のお知らせです","ok","attention","ok"],
    ]) assert.deepEqual(checkRules(prompt,draft,"3文字"),{date,length,required,forbidden:"ok",preserve:"ok"},prompt);
  }
  assert.deepEqual(checkRules("「時刻：8:30」も必ず含める。禁止語：「文字数：10文字以内」","時刻：8:30"),
    {required:"ok",forbidden:"ok"});
});

test("quoted changes and additions use their own operands and keep unrelated checks",()=>{
  const first="日時：1月2日 8:30。文字数：10文字以内。必須語：10時";
  for (const [left,right] of quotePairs) {
    const q=value=>left+value+right;
    for (const change of [
      "時刻を"+q("9:30")+"に変更。文字数を"+q("20文字以内")+"に変更",
      "日時を"+q("1月2日 8:30")+"から"+q("1月2日 9:30")+"に変更。文字数を"+q("10文字以内")+"から"+q("20文字以内")+"に変更",
    ]) {
      const request=revise(first,change);
      assert.deepEqual(checkRules(request,"1月2日 9:30 10時"),{date:"ok",length:"ok",required:"ok"},request);
      assert.deepEqual(checkRules(request,"1月2日 8:30 10時"),{date:"attention",length:"ok",required:"ok"},request);
    }
    const extra=revise(first,"日時："+q("1月3日 9:30")+"も追記");
    assert.equal(checkRules(extra,"1月3日 9:30 10時").date,"attention");
    assert.equal(checkRules(extra,"1月2日 8:30、1月3日 9:30 10時").date,"ok");
  }
  const unclear=revise(first,"時刻を「後ほど」に変更。文字数を『未定』に変更");
  assert.deepEqual(checkRules(unclear,"1月2日 8:30 10時"),{date:"unchecked",length:"unchecked",required:"ok"});
});

test("partial quotation keeps dates paired with their times without absorbing a required word",()=>{
  for (const prompt of ["日時：1月2日 「8:30」","日時：「1月2日」「8:30」","日時：『1月2日』 8:30"]) {
    for (const request of [prompt,revise("案内",prompt)]) {
      assert.deepEqual(checkRules(request,"1月2日 18:30、1月3日 8:30"),{date:"attention"},request);
      assert.deepEqual(checkRules(request,"1月2日 8:30"),{date:"ok"},request);
    }
  }
  assert.deepEqual(checkRules("日時：1月2日 「10時」も必ず含める","1月2日 お知らせは10時"),{date:"ok",required:"ok"});
  assert.deepEqual(checkRules("日時：1月2日 「調整中」","1月2日"),{date:"unchecked"});
  assert.deepEqual(checkRules("文字数：「10」文字以内","会場についてのお知らせです"),{length:"attention"});
  assert.deepEqual(checkRules("文字数：「10」文字以内","会場"),{length:"ok"});
  assert.deepEqual(checkRules("時刻：「8:30」または「9:30」","8:30"),{date:"unchecked"});
  assert.deepEqual(checkRules("文字数：「10文字以内」または「20文字以上」","会場"),{length:"unchecked"});
  assert.deepEqual(checkRules("日付：「1月2日」 時刻：「調整中」 文字数：「10文字以内」","1月2日 8:30"),{date:"unchecked",length:"ok"});
  assert.deepEqual(checkRules("日付：「1月2日」 時刻：「8:30」 文字数：「調整中」","1月2日 18:30"),{date:"attention",length:"unchecked"});
});

test("a quoted numeric value cannot also be collected as a word or preserved phrase",()=>{
  for (const [left,right] of quotePairs) {
    const q=value=>left+value+right;
    const prompt="文字数："+q("20文字以内")+"　「10時」も必ず含める";
    assert.deepEqual(checkRules(prompt,"10時"),{length:"ok",required:"ok"});
    assert.deepEqual(checkRules(prompt,"本文"),{length:"ok",required:"attention"});
    assert.deepEqual(checkRules("時刻："+q("08:30")+"を必ず含める","8:30"),{date:"ok"});
    assert.deepEqual(checkRules("日時："+q("1月2日 8:30")+"を変更しない","1月2日 8:30"),{date:"ok"});
  }
  const mixed="日時：「1月2日 8:30」 『10時』も必ず含める";
  assert.deepEqual(checkRules(mixed,"1月2日 08:30 10時"),{date:"ok",required:"ok"});
  assert.deepEqual(checkRules(mixed,"1月2日 18:30 10時"),{date:"attention",required:"ok"});
});

test("an explicit heading immediately followed by its quoted value keeps the check",()=>{
  for (const [left,right] of quotePairs.slice(1)) {
    const q=value=>left+value+right;
    const prompt="必須語：会場 日付"+q("1月2日")+"　時刻"+q("8:30")+" 文字数"+q("15文字以内");
    for(const request of [prompt,revise("案内",prompt)]) {
      assert.deepEqual(checkRules(request,"会場 1月2日 8:30"),{required:"ok",date:"ok",length:"ok"});
      assert.deepEqual(checkRules(request,"会場 1月2日 18:30、1月3日 8:30"),{required:"ok",date:"attention",length:"attention"});
    }
    assert.deepEqual(checkRules("文字数"+q("10文字以内")+"。必須語：会場","会場についてのお知らせです"),
      {length:"attention",required:"ok"});
    assert.deepEqual(checkRules("日付：1月2日 時刻"+q("調整中"),"1月2日"),{date:"unchecked"});
  }
});

test("every schedule list member is checked regardless of quotation placement",()=>{
  const dates=["1月2日 8:30","1月3日 9:30","1月4日 12:30","1月5日 13:30"];
  const quote=x=>"「"+x+"」";
  for (let n=2;n<=dates.length;n++) {
    const rows=dates.slice(0,n);
    for(const separator of ["、",", "]) {
      const forms=[
        list=>list.join(separator),
        list=>quote(list.join(separator)),
        list=>list.map(quote).join(separator),
        list=>list.map((row,i)=>i===1?row.replace(/ (.+)$/u," 『$1』"):row).join(separator),
        list=>list.map(row=>row.split(" ").map(quote).join(" ")).join(separator),
        list=>quote(list.slice(0,-1).join(separator))+separator+list.at(-1),
      ];
      for(const render of forms) {
        const request=list=>"日時："+render(list)+"。必須語：「10時」";
        const full=rows.toReversed().join("、");
        for(const prompt of [request(rows),revise("案内",request(rows)),revise(request(rows),"全日程を維持")]) {
          assert.deepEqual(checkRules(prompt,full+"、説明会は10時"),{date:"ok",required:"ok"},prompt);
          assert.deepEqual(checkRules(prompt,full),{date:"ok",required:"attention"},prompt);
          for(let i=0;i<n;i++) {
            const missing=rows.filter((_,j)=>j!==i).join("、")+"、説明会は10時";
            assert.deepEqual(checkRules(prompt,missing),{date:"attention",required:"ok"},prompt);
          }
        }
        for(let i=0;i<n;i++) {
          const unclear=request(rows.map((row,j)=>j===i?row.replace(/ .+$/u," 未定"):row));
          for(const prompt of [unclear,revise("案内",unclear)]) {
            assert.deepEqual(checkRules(prompt,full+"、説明会は10時"),{date:"unchecked",required:"ok"},prompt);
          }
        }
      }
    }
  }
});

test("a quoted range binds both endpoints to the same date throughout a list",()=>{
  for(const value of ["1月2日 8時〜10時","「1月2日 8時〜10時」","1月2日 『8時』〜『10時』",
      "1月2日 8時〜「10時」","「1月2日」「8時」「〜」「10時」","1月2日 「8時」から「10時」まで",
      "1月2日 「8時〜」「10時」"]) {
    for(const position of [0,1,2]) {
      const others=["1月3日 9:30","1月4日 11:30"];
      const prompt="日時："+others.toSpliced(position,0,value).join("、")+"。必須語：「10時」";
      for(const request of [prompt,revise("案内",prompt)]) {
        for(const [body,date] of [["1月2日 8時〜10時","ok"],["1月2日 8時、1月5日 10時","attention"],
            ["1月2日 8時","attention"],["1月2日 9時〜10時","attention"],["1月5日 8時〜10時","attention"]]) {
          assert.equal(checkRules(request,body+"、"+others.join("、")).date,date,request);
        }
      }
    }
  }
  for(const end of ["未定","「未定」","「25時」","「調整中」","「」"]) {
    assert.equal(checkRules("日時：1月2日 「8時」〜"+end,"1月2日 8時〜10時").date,"unchecked",end);
  }
});

test("a schedule field ends before other instructions and never borrows their quoted values",()=>{
  const dates="日時：「1月2日 8:30」、「1月3日 9:30」";
  for(const tail of ["、必須語：「10時」","　「10時」も必ず含める","、「10時」も必ず含める","、必須語に「10時」を追加"]) {
    const prompt=dates+tail+"。禁止語：「11時」。文字数：「30文字以内」";
    assert.deepEqual(checkRules(prompt,"1月2日 8:30、1月3日 9:30、説明会は10時"),
      {date:"ok",required:"ok",forbidden:"ok",length:"ok"},prompt);
    assert.deepEqual(checkRules(prompt,"1月2日 8:30、説明会は10時"),
      {date:"attention",required:"ok",forbidden:"ok",length:"ok"},prompt);
  }
  assert.deepEqual(checkRules(dates+"、「11時」は禁止","1月2日 8:30、1月3日 9:30"),{date:"ok",forbidden:"ok"});
  assert.deepEqual(checkRules(dates+"、前稿の「11時」を変更しない","1月2日 8:30、1月3日 9:30、別途11時","11時"),
    {date:"ok",preserve:"ok"});
  assert.equal(checkRules("日時：「1月2日 8:30」、「文字数：10文字以内」","1月2日 8:30").date,"unchecked");
  assert.equal(checkRules("日時：1月2日 8:30、調整中、1月4日 10時","1月2日 8:30、1月4日 10時").date,"unchecked");
});

test("a whole list can be appended then one of its previously quoted appointments changed",()=>{
  const original="日時：1月1日 7:30";
  for(const list of ["1月2日 8:30、1月3日 9:30","「1月2日 8:30、1月3日 9:30」","「1月2日 8:30」、「1月3日 9:30」"]) {
    const added=revise(original,"日時："+list+"を追記");
    const changed=revise(added,"1月3日の時刻を「11時」に変更");
    assert.equal(checkRules(added,"1月1日 7:30、1月2日 8:30").date,"attention",list);
    assert.equal(checkRules(added,"1月3日 9:30、1月2日 8:30、1月1日 7:30").date,"ok",list);
    assert.equal(checkRules(changed,"1月3日 11時、1月2日 8:30、1月1日 7:30").date,"ok",list);
    assert.equal(checkRules(changed,"1月3日 11時、1月1日 7:30").date,"attention",list);
  }
});

test("following format and word instructions stay outside a schedule list",()=>{
  for(const dates of ["日時：1月2日 8:30、1月3日 9:30","日時：「1月2日 8:30、1月3日 9:30」","日時：「1月2日 8:30」、「1月3日 9:30」"]) {
    const complete="1月2日 8:30、1月3日 9:30";
    const format=dates+"、見出しを付ける、箇条書きで。文字数：「40文字以内」";
    assert.deepEqual(checkRules(format,complete),{date:"ok",heading:"attention",list:"attention",length:"ok"});
    assert.deepEqual(checkRules(format,"# 日時\n- "+complete),{date:"ok",heading:"ok",list:"ok",length:"ok"});
    for(const note of ["、必須語「10時」「会場」","、「10時」「会場」を必ず含める"]) {
      const request=dates+note;
      assert.deepEqual(checkRules(request,complete+"、会場"),{date:"ok",required:"attention"},request);
      assert.deepEqual(checkRules(request,complete+"、会場は10時"),{date:"ok",required:"ok"},request);
    }
    assert.deepEqual(checkRules(dates+"、他の日程は維持",complete),{date:"ok"});
    assert.deepEqual(checkRules(dates+"、見出し不要",complete),{date:"ok",heading:"ok"});
  }
});

test("the last appointment is still a date when the whole list is required",()=>{
  for(const list of ["1月2日 8:30、1月3日 9:30","「1月2日 8:30、1月3日 9:30」","「1月2日 8:30」、「1月3日 9:30」"]) {
    const prompt="日時："+list+"を必ず含める。必須語：「10時」";
    assert.deepEqual(checkRules(prompt,"1月2日 8:30、説明会は10時"),{date:"attention",required:"ok"},list);
    assert.deepEqual(checkRules(prompt,"1月2日 8:30、1月3日 09:30、説明会は10時"),{date:"ok",required:"ok"},list);
  }
});

test("a quoted schedule edit keeps the other listed dates and the following word request",()=>{
  const parent="日時：「1月2日 8:30」、「1月3日 9:30」";
  for (const note of ["日時：1月2日 8:30→1月4日 8:30","日時：「1月2日 8:30」→「1月4日 8:30」"]) {
    const request=revise(parent,note);
    assert.equal(checkRules(request,"1月4日 8:30").date,"attention");
    assert.equal(checkRules(request,"1月4日 8:30、1月3日 9:30").date,"ok");
  }
  const kept=revise(parent,"日時を変更しない、「10時」を必ず含める");
  assert.deepEqual(checkRules(kept,"1月2日 8:30、1月3日 9:30"),{date:"ok",required:"attention"});
});

function appointmentForms(lastTime,left="「",right="」") {
  const quote=value=>left+value+right;
  const days=["1月2日","1月3日"];
  const times=["8:30",lastTime];
  const items=days.map((day,i)=>day+" "+times[i]);
  return [items.join("、"),quote(items.join("、")),items.map(quote).join("、"),
    days.map((day,i)=>day+quote(times[i])).join("、")];
}

test("a trailing instruction binds quoted clocks to their own day in all schedule forms",()=>{
  for (const [left,right] of quotePairs.slice(1)) for(const end of ["","を必ず含める","を含める","を必ず入れる","は必須","も必ず含める","も入れる"," を 必ず 含める"]) {
    for (const value of appointmentForms("9:30",left,right)) {
      const note="日時："+value+end;
      for (const prompt of [note,revise("案内",note),revise(note,"元の日程は維持")]) {
        for(const [body,date] of [
          ["1月2日 8:30、1月3日 9:30","ok"],
          ["1月2日 08:30、1月3日 9時30分","ok"],
          ["1月2日 8:30、1月3日 19:30","attention"],
          ["1月2日 8:30、1月3日 16:00、1月4日 9:30","attention"],
          ["1月2日 9:30、1月3日 8:30","attention"],
          ["1月2日 8:30、1月3日","attention"],
        ]) assert.deepEqual(checkRules(prompt,body),{date},prompt+" / "+body);
      }
    }
  }
});

test("an unreadable trailing clock cannot turn into a required word",()=>{
  for(const invalid of ["未定","調整中","9:xx","25:00"]) for(const value of appointmentForms(invalid)) {
    for(const end of ["","を必ず含める","も必ず含める"]) {
      const note="日時："+value+end;
      for(const prompt of [note,revise("案内",note)]) {
        assert.deepEqual(checkRules(prompt,"1月2日 8:30、1月3日 9:30"),{date:"unchecked"},prompt);
        assert.deepEqual(checkRules(prompt,"1月2日 8:30、1月3日 "+invalid),{date:"unchecked"},prompt);
      }
    }
  }
});

test("a separate quoted word remains independent from all schedule operands and trailing verbs",()=>{
  for(const value of appointmentForms("9:30")) for(const end of ["","を必ず含める"]) {
    const schedule="日時："+value+end;
    for(const tail of ["。「10時」も必ず含める","、「10時」も必ず含める","　「10時」も必ず含める","。必須語：「10時」"]) {
      const note=schedule+tail;
      for(const prompt of [note,revise("案内",note),revise(schedule,"「10時」も必ず含める")]) {
        assert.deepEqual(checkRules(prompt,"1月2日 8:30、1月3日 19:30、説明会は10時"),{date:"attention",required:"ok"},prompt);
        assert.deepEqual(checkRules(prompt,"1月2日 8:30、1月3日 9時30分"),{date:"ok",required:"attention"},prompt);
        assert.deepEqual(checkRules(prompt,"1月2日 8:30、1月3日 9時30分、説明会は10時"),{date:"ok",required:"ok"},prompt);
      }
    }
  }
});

test("a pending day, quoted date and time range use the same boundary as the word checks",()=>{
  for(const value of ["1月3日 『9:30』","「1月3日」「9:30」","1月3日（水）「9:30」","1月3日の「9:30」"]) {
    const prompt="日時："+value+"を必ず含める";
    assert.deepEqual(checkRules(prompt,"1月3日 19:30"),{date:"attention"},prompt);
    assert.deepEqual(checkRules(prompt,"1月3日 9時30分"),{date:"ok"},prompt);
  }
  for(const gap of ["","　"]) {
    const two="日時：1月2日 「8:30」、1月3日"+gap+"「9:30」も必ず含める";
    assert.deepEqual(checkRules(two,"1月2日 8:30、1月3日 19:30"),{date:"attention"});
    assert.deepEqual(checkRules(two,"1月2日 8:30、1月3日 9時30分"),{date:"ok"});
  }
  const range="日時：1月3日「8時」〜「10時」を必ず含める";
  assert.deepEqual(checkRules(range,"1月3日 08:00〜10:00"),{date:"ok"});
  assert.deepEqual(checkRules(range,"1月3日 8時、1月4日 10時"),{date:"attention"});
  const mixed="日時：1月3日「9:30」を必ず含める。「10時」「会場」も必ず含める。『11時』は禁止。前稿の「12時」を変更しない";
  assert.deepEqual(checkRules(mixed,"1月3日 9時30分、10時 会場 12時","12時"),
    {date:"ok",required:"ok",forbidden:"ok",preserve:"ok"});
});

test("a broken time never consumes an independent word after a comma or space",()=>{
  const base="日時：1月2日『8:30』、1月3日『9:xx』";
  const body="1月2日 8:30、1月3日 9:30";
  for(const sep of ["、",", ","。","　"," "]) {
    const prompt=base+sep+"「10時」も必ず含める";
    assert.deepEqual(checkRules(prompt,body),{date:"unchecked",required:"attention"},prompt);
    assert.deepEqual(checkRules(prompt,body+"、10時"),{date:"unchecked",required:"ok"},prompt);
    assert.deepEqual(checkRules(base+sep+"「10時」は禁止",body+"、10時"),{date:"unchecked",forbidden:"attention"});
  }
  // Failure on an earlier date must not prevent binding a later time.
  assert.deepEqual(checkRules("日時：1月2日『9:xx』、1月3日『9:30』を必ず含める",body),{date:"unchecked"});
});

test("a trailing 必須 predicate and a 必須 heading are different instructions",()=>{
  const body="1月2日 8:30、1月3日 9:30";
  for(const end of ["は必須","は 必須","も必須"]) {
    const prompt="日時：1月2日『8:30』、1月3日『9:30』"+end+"　『10時』も必ず含める";
    assert.deepEqual(checkRules(prompt,body),{date:"ok",required:"attention"},prompt);
    assert.deepEqual(checkRules(prompt,body+"、10時"),{date:"ok",required:"ok"},prompt);
  }
  for (const heading of ["必須：","必須","必須語：","必須語 "]) {
    assert.deepEqual(checkRules(heading+"「10時」",body),{required:"attention"});
    assert.deepEqual(checkRules("日時：1月2日 8:30 "+heading+"「10時」",body+"、10時"),{date:"ok",required:"ok"});
  }
});

test("independent date and word verdicts survive different quoting, separators and redos",()=>{
  for(const time of ["9:30","未定","9:xx","25:00","9:65"]) {
    for(const dates of appointmentForms(time,"『","』")) {
      for(const end of ["","は必須","も必須","を必ず含める"]) {
        const base="日時："+dates+end;
        for(const [clock,match] of [["9:30","ok"],["19:30","attention"]]) {
          const date=time==="9:30" ? match : "unchecked";
          const body="1月2日 8:30、1月3日 "+clock;
          assert.deepEqual(checkRules(base,body),{date},base);
          for(const sep of ["。","、",", "," ","　","\n"]) {
            const note=base+sep+"「10時」も必ず含める";
            for(const prompt of [note,revise("案内",note),revise(note,"前回の条件を維持")]) {
              assert.deepEqual(checkRules(prompt,body),{date,required:"attention"},prompt);
              assert.deepEqual(checkRules(prompt,body+"、10時"),{date,required:"ok"},prompt);
            }
          }
        }
      }
    }
  }
});

test("a following prohibition or preservation request never claims the preceding clock",()=>{
  for(const [clock,date] of [["9:30","attention"],["9:xx","unchecked"],["未定","unchecked"]]) {
    const base="日時：1月2日「8:30」、1月3日「"+clock+"」";
    const body="1月2日 8:30、1月3日 19:30";
    for(const sep of ["、","　","。"]) {
      const forbidden=base+sep+"『10時』は禁止";
      const kept=base+sep+"『10時』を変更しない";
      assert.deepEqual(checkRules(forbidden,body),{date,forbidden:"ok"},forbidden);
      assert.deepEqual(checkRules(forbidden,body+"、10時"),{date,forbidden:"attention"},forbidden);
      assert.deepEqual(checkRules(kept,body,"10時"),{date,preserve:"attention"},kept);
      assert.deepEqual(checkRules(kept,body+"、10時","10時"),{date,preserve:"ok"},kept);
    }
  }
});
