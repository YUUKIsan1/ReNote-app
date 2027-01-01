import assert from "node:assert/strict";
import test from "node:test";
import { OPERATOR_ANNOUNCEMENTS, queryDashboard } from "../src/dashboard.ts";

function clientWith(rowsByQuery) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      return { rows: rowsByQuery.shift() ?? [] };
    },
  };
}

function recordedCount(reminders) {
  return ["memo", "journal", "focus"].filter((id) => !reminders.some((item) => item.id === id)).length;
}

test("dashboard lite keeps daily reminders and projects for older Home clients", async () => {
  const now = new Date("2026-09-17T12:00:00Z");
  const client = clientWith([
    [{ has_memo: false, has_journal: false, has_focus: false }],
    [{ id: 3, name: "Launch", description: "Goal", active_task_count: "2", awaiting_approval_count: "1", last_activity_at: now }],
  ]);

  const payload = await queryDashboard(client, "7", { lite: true, now });

  assert.equal(client.calls.length, 2);
  assert.match(client.calls[0].text, /Asia\/Tokyo/);
  assert.match(client.calls[1].text, /LIMIT 5/);
  assert.deepEqual(payload.daily_reminders.map((item) => item.id), ["memo", "journal", "focus"]);
  assert.equal(recordedCount(payload.daily_reminders), 0);
  assert.deepEqual(payload.projects.map((item) => item.id), ["3"]);
  assert.deepEqual(payload.tasks, []);
  assert.deepEqual(payload.memos, []);
  assert.equal(payload.insight, null);
  assert.equal(payload.operator_announcements[0].id, "beta-feedback");
});

test("dashboard announcements_only skips aggregation and is not the old daily-record shape", async () => {
  const client = clientWith([
    [{ has_memo: false, has_journal: false, has_focus: false }],
  ]);

  const payload = await queryDashboard(client, "7", { announcementsOnly: true, lite: true });

  assert.equal(client.calls.length, 0);
  assert.deepEqual(payload.daily_reminders, []);
  assert.deepEqual(payload.projects, []);
  assert.deepEqual(payload.tasks, []);
  // An empty reminder list is "3/3 recorded" for the old Home. That client must keep using lite=1.
  assert.equal(recordedCount(payload.daily_reminders), 3);
  assert.deepEqual(payload.operator_announcements, [...OPERATOR_ANNOUNCEMENTS]);
  assert.deepEqual(Object.keys(payload).sort(), [
    "achievement", "daily_reminders", "documents", "insight", "memos", "notifications", "operator_announcements", "projects", "tasks",
  ]);
});

test("dashboard announcements_only returns a fresh announcements list each time", async () => {
  const first = await queryDashboard(clientWith([]), "7", { announcementsOnly: true });
  first.operator_announcements.length = 0;
  const second = await queryDashboard(clientWith([]), "7", { announcementsOnly: true });
  assert.equal(second.operator_announcements.length, OPERATOR_ANNOUNCEMENTS.length);
});

test("dashboard full preserves Rails envelopes, limits, and insight priority", async () => {
  const now = new Date("2026-09-17T12:00:00Z");
  const client = clientWith([
    [{ has_memo: false, has_journal: false, has_focus: false }],
    [{ id: 3, name: "Launch", description: "Goal", active_task_count: "2", awaiting_approval_count: "1", last_activity_at: now }],
    [{ id: 9, title: "Review", status: "waiting_approval", delegation_type: "review", time_budget_minutes: 30, scheduled_at: null, created_at: now, approved_at: null, source_memo_text: "", objective: "", expected_output: "", ai_plan: [], checklist: [] }],
    [{ id: 4, memo_text: "Memo", status: "stored", created_at: now, project_name: "Launch", ai_suggestion: {} }],
    [{ id: 5, kind: "system", title: "Notice", body: "Body", created_at: now, is_read: false, cta: {} }],
    [
      { period: "day", approved: "1", total: "3", saved_minutes: "30", focus_minutes: "25", in_progress: "1", awaiting_approval: "1", awaiting_total: "1", in_progress_total: "1", latest_memo_text: "Memo" },
      { period: "week", approved: "1", total: "3", saved_minutes: "30", focus_minutes: "25", in_progress: "1", awaiting_approval: "1", awaiting_total: "1", in_progress_total: "1", latest_memo_text: "Memo" },
      { period: "month", approved: "1", total: "3", saved_minutes: "30", focus_minutes: "25", in_progress: "1", awaiting_approval: "1", awaiting_total: "1", in_progress_total: "1", latest_memo_text: "Memo" },
    ],
  ]);

  const payload = await queryDashboard(client, "7", { now });

  assert.equal(client.calls.length, 6);
  // The full payload (Focus timer) still computes the daily record and project list.
  assert.match(client.calls[0].text, /Asia\/Tokyo/);
  assert.deepEqual(payload.daily_reminders.map((item) => item.id), ["memo", "journal", "focus"]);
  assert.deepEqual(payload.projects.map((item) => item.id), ["3"]);
  assert.ok(client.calls.every((call) => call.values[0] === "7"));
  assert.match(client.calls[1].text, /LIMIT 5/);
  assert.match(client.calls[2].text, /LIMIT 12/);
  assert.match(client.calls[4].text, /LIMIT 20/);
  assert.equal(payload.tasks[0].id, "9");
  assert.equal(payload.memos[0].ai_suggestion, null);
  assert.equal(payload.notifications[0].cta, null);
  assert.equal(payload.achievement.day.focusMinutes, 25);
  assert.match(payload.insight.text, /1件のタスクが承認待ち/);
  assert.deepEqual(payload.documents, []);
});

test("dashboard announcements are owned by the Workers contract", () => {
  const ids = OPERATOR_ANNOUNCEMENTS.map((item) => item.id);
  assert.deepEqual(ids.slice(0, 22), [
    "beta-feedback",
    "update-20270101-project-timeline",
    "update-20261220-calendar-sharing-memos",
    "update-20261210-mobile-calendar-history",
    "update-20261208-bot-request-composer",
    "update-20261206-item-history-bot-choice",
    "update-20261205-bot-request-history",
    "update-20261129-sheets-bot-request",
    "update-20261127-bot-request-guidance",
    "update-20261126-mascot-memo",
    "update-20261124-bot-mascot",
    "update-20261124-task-bot-entry",
    "update-20261123-project-create-delete",
    "update-20261122-project-ui-completion",
    "update-20261119-muse-request-core",
    "update-20261119-bot-request-panel",
    "update-20261115-bot-request-copy",
    "update-20261029-task-status-sync",
    "update-20261028-task-list-sync",
    "update-20261019-privacy-bot",
    "update-20261019-home-simple",
    "update-20261018-update-prompt-app-only",
  ]);
  assert.equal(new Set(ids).size, ids.length);
  const release = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20270101-project-timeline");
  assert.equal(release.title, "アップデート情報");
  assert.equal(release.published_at, "2027-01-01T22:00:00+09:00");
  assert.equal(release.href, "/projects");
  assert.equal(release.body, "・プロジェクトとタスクのタイムラインで締切の重なりを確認できます。スマホではプロジェクトごとにタスクを開けます。\n・ドキュメントとメモの本文を暗号化し、認証アプリでロックを解除できます。端末ごとのアプリロックも選べます。\n・ドキュメントを一覧から開き、変更履歴で差分の確認や復元ができます。限定共有リンクでは、気になる箇所にコメントできます。\n・プロジェクトをテンプレートにしてリンクで共有・複製できます。無料ギャラリーには全体公開を選んだものだけが並びます。\n・全体検索に予定とジャーナルを追加しました。種類での絞り込みや検索履歴を使えます。週・月のふりかえりから下書きも作れます。\n・対応端末の共有メニューからメモやタスクを保存できます。オフラインでの閲覧と再接続時の同期に対応し、CSVの取り込み口も追加しました。\n・チャンネルでメンバーを探しやすくなり、集中タイマーにひとことを添えて完了記録を残せます。\n・タスクからBotの下書きを直接開けます。Botの接続一覧には最初に接続中のものだけを表示します。\n・ログイン前に日本語と英語のデモを試せます。スマホでの読み込みを改善し、投稿を非表示にした画面のメニューも整理しました。");
  const sharing = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261220-calendar-sharing-memos");
  assert.equal(sharing.title, "アップデート情報");
  assert.equal(sharing.href, "/calendar");
  assert.equal(sharing.published_at, "2026-12-20T19:15:00+09:00");
  assert.equal(sharing.body, "「予定ラベル」から招待リンクを送り、相手1人と予定を共有できるようになりました。共有したラベルでは、お互いに予定のタイトルと説明を確認できます。予定ラベルや個々の予定にメモを残せます。予定の参加者も、その予定のメモを読んだり書いたりできます。");
  const calendarHistory = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261210-mobile-calendar-history");
  assert.ok(Date.parse(sharing.published_at) > Date.parse(calendarHistory.published_at));
  assert.equal(calendarHistory.title, "アップデート情報");
  assert.equal(calendarHistory.href, "/calendar");
  assert.equal(calendarHistory.published_at, "2026-12-10T08:00:00+09:00");
  assert.equal(calendarHistory.body, "スマートフォンのカレンダーは、週の日付と、選んだ日の予定・ジャーナルを分けて見られるようになりました。予定には「予定」「Google カレンダー」「Taskの期限」「祝日」の区別が付きます。その日に出すDocumentがあるときは「制作物へ進む」から開け、「ジャーナルを開く」からその日のジャーナルへ進めます。TaskとDocumentの「履歴一覧」では、その項目の依頼履歴だけを表示します。「依頼する」に戻すと、隠していた本文が戻ります。Homeのお知らせは、右下のマスコットに隠れないように余白を取りました。Taskの一覧と詳細から、関連Documentの件数表示を外しました。新しいDocumentでは、見出しだけの間は見出しの種類を選び直せます。");
  assert.ok(Number.isFinite(Date.parse(calendarHistory.published_at)));
  assert.ok(Date.parse(calendarHistory.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261208-bot-request-composer").published_at));
  const composer = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261208-bot-request-composer");
  assert.equal(composer.title, "アップデート情報");
  assert.equal(composer.href, "/tasks");
  assert.equal(composer.published_at, "2026-12-08T10:00:00+09:00");
  assert.equal(composer.body, "「Ai Botに依頼」で、指示に出力形式とトーンを足せるようになりました。「資料を追加・連携する」から複数の資料を選べ、タイトルとリンクを指示に加えます。資料の本文は渡しません。指示は1,000文字までで、超えた入力は切り捨てずに送信を止めます。対応するブラウザでは音声で指示を入力でき、履歴を開く、閉じる、送るときに止まります。担当は依頼画面の右上から選べます。");
  assert.ok(Number.isFinite(Date.parse(composer.published_at)));
  assert.ok(Date.parse(composer.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261206-item-history-bot-choice").published_at));
  const itemHistory = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261206-item-history-bot-choice");
  assert.equal(itemHistory.title, "アップデート情報");
  assert.equal(itemHistory.href, "/tasks");
  assert.equal(itemHistory.published_at, "2026-12-06T20:00:00+09:00");
  assert.equal(itemHistory.body, "TaskとDocumentの依頼では、「依頼する」と「履歴一覧」を分けました。その項目の履歴は「履歴一覧」で確認できます。保存したあとの結果もそこから見られます。使うBotは依頼画面で選びます。接続の追加と解除は、設定の「Bot接続」で行います。");
  assert.ok(Number.isFinite(Date.parse(itemHistory.published_at)));
  assert.ok(Date.parse(itemHistory.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261205-bot-request-history").published_at));
  const history = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261205-bot-request-history");
  assert.equal(history.title, "アップデート情報");
  assert.equal(history.href, "/tasks");
  assert.equal(history.published_at, "2026-12-05T11:30:00+09:00");
  assert.equal(history.body, "マスコットの「Botに頼む」に「履歴一覧」を追加しました。TaskとDocumentへの依頼をまとめて見て、1件を開くとその依頼と返信を確認できます。入力中の依頼文は、履歴を見ても残ります。接続の承認に失敗したときは、理由が操作ボタンの近くに出ます。");
  assert.ok(Number.isFinite(Date.parse(history.published_at)));
  assert.ok(Date.parse(history.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261129-sheets-bot-request").published_at));
  const sheets = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261129-sheets-bot-request");
  assert.equal(sheets.title, "アップデート情報");
  assert.equal(sheets.href, "/documents");
  assert.equal(sheets.published_at, "2026-11-29T16:40:00+09:00");
  assert.equal(sheets.body, "ドキュメントの新規作成からスプシを作れるようになりました。はじめの構成は「インスタ運用」か「カスタムシート」です。行を追加して保存でき、開き直しても残ります。公開はしません。Botへの依頼画面は「Ai Botに依頼」になり、対象のタイトルと状態、担当、指示、渡す資料を確認してから保存します。今すぐ質問は、通知できる接続のときだけ表示します。それ以外は期限を指定して依頼できます。");
  assert.ok(Number.isFinite(Date.parse(sheets.published_at)));
  assert.ok(Date.parse(sheets.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261127-bot-request-guidance").published_at));
  const guidance = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261127-bot-request-guidance");
  assert.equal(guidance.title, "アップデート情報");
  assert.equal(guidance.href, "/tasks");
  assert.equal(guidance.published_at, "2026-11-27T13:30:00+09:00");
  assert.equal(guidance.body, "未処理のBot依頼があるときは、Botが取得して結果をReNoteへ保存するまで未処理だと案内します。通知を受け付けたことは、作業の完了ではありません。Taskへの依頼では、保存済みの目的、判断・問題・成果、説明も渡せます。関連資料と、まだ保存していない内容は含みません。期限を指定した依頼と、完了した依頼への再依頼も保存できます。今すぐ質問できるのは、通知に対応した接続だけです。");
  assert.ok(Number.isFinite(Date.parse(guidance.published_at)));
  assert.ok(Date.parse(guidance.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261126-mascot-memo").published_at));
  const mascotMemo = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261126-mascot-memo");
  assert.equal(mascotMemo.title, "アップデート情報");
  assert.equal(mascotMemo.href, "/projects");
  assert.equal(mascotMemo.published_at, "2026-11-26T08:20:00+09:00");
  assert.equal(mascotMemo.body, "Projectのメモは、マスコットのメニューから残せます。そこで保存したメモは、開いているProjectに紐づきます。Homeで残したメモはProjectへ持ち越しません。Taskの画面に重なっていたマスコットは外しました。");
  assert.ok(Number.isFinite(Date.parse(mascotMemo.published_at)));
  assert.ok(Date.parse(mascotMemo.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261124-bot-mascot").published_at));
  const botMascot = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261124-bot-mascot");
  assert.equal(botMascot.title, "アップデート情報");
  assert.equal(botMascot.href, "/tasks");
  assert.equal(botMascot.published_at, "2026-11-24T21:50:00+09:00");
  assert.equal(botMascot.body, "「Botに頼む」はマスコットのメニューから開きます。TaskかDocumentを選んでから、依頼内容を書いて保存できます。モバイルのProjectとDocumentでもマスコットから開け、開いているTaskではその画面のマスコットを使います。モバイルのProjectで追加したタスクは、一覧にすぐ表示されます。表示できないときは「追加したタスクを再取得」からやり直せます。");
  assert.ok(Number.isFinite(Date.parse(botMascot.published_at)));
  assert.ok(Date.parse(botMascot.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261124-task-bot-entry").published_at));
  const taskBotEntry = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261124-task-bot-entry");
  assert.equal(taskBotEntry.title, "アップデート情報");
  assert.equal(taskBotEntry.href, "/tasks");
  assert.equal(taskBotEntry.published_at, "2026-11-24T13:00:00+09:00");
  assert.equal(taskBotEntry.body, "画面上部の中央から「Botに頼む」を開けるようになりました。開いているTaskやDocumentを引き継いで依頼でき、Taskを開いたまま結果や設定は別のタブで確認できます。使うBotは依頼画面で選びます。接続の追加・解除は設定の「Bot接続」で行います。Taskの状態・期限・目安は詳細から保存でき、期限は入力した時刻のまま保存されます。プロジェクトへタスクを追加すると一覧にすぐ反映され、新しいプロジェクトは名前と目指すことを空欄から始めます。Taskの関連Documentは、既存の資料を紐づけて読む形になりました。作成はプロジェクトのドキュメントから行います。");
  assert.ok(Number.isFinite(Date.parse(taskBotEntry.published_at)));
  assert.ok(Date.parse(taskBotEntry.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261123-project-create-delete").published_at));
  const projectCreate = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261123-project-create-delete");
  assert.equal(projectCreate.title, "アップデート情報");
  assert.equal(projectCreate.href, "/projects");
  assert.equal(projectCreate.published_at, "2026-11-23T18:45:00+09:00");
  assert.equal(projectCreate.body, "プロジェクトのタスクは、詳細からシートを開いて追加できるようになりました。タイトルに加えて、説明・期日・サブタスクも入れられます。ドキュメントは「新規作成」からページを作れ、保存するとそのプロジェクトに戻ります。削除したプロジェクトは、一覧やボードに残らなくなります。");
  assert.ok(Number.isFinite(Date.parse(projectCreate.published_at)));
  assert.ok(Date.parse(projectCreate.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261122-project-ui-completion").published_at));
  const projectUpdate = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261122-project-ui-completion");
  assert.equal(projectUpdate.title, "アップデート情報");
  assert.equal(projectUpdate.href, "/projects");
  assert.equal(projectUpdate.published_at, "2026-11-22T22:30:00+09:00");
  assert.ok(Number.isFinite(Date.parse(projectUpdate.published_at)));
  assert.ok(Date.parse(projectUpdate.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261119-muse-request-core").published_at));
  assert.match(projectUpdate.body, /リスト・ボード/);
  assert.match(projectUpdate.body, /「概要」「タスク」「ドキュメント」/);
  assert.match(projectUpdate.body, /既存のプロジェクトも.*明示的に完了するまでは「進行中」/);
  const muse = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261119-muse-request-core");
  assert.equal(muse.title, "アップデート情報");
  assert.equal(muse.body, "Museへの依頼画面をシンプルにしました。担当のMuseを確認・固定してから、依頼文とDocumentのタイトル・保存本文を渡せます。返事は依頼の履歴で状態を再確認し、結果を開いて確認できます。");
  assert.equal(muse.href, "/documents");
  assert.equal(muse.published_at, "2026-11-19T12:00:00+09:00");
  assert.ok(Number.isFinite(Date.parse(muse.published_at)));
  assert.ok(Date.parse(muse.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261119-bot-request-panel").published_at));
  const botPanel = OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261119-bot-request-panel");
  assert.equal(botPanel.title, "アップデート情報");
  assert.equal(botPanel.body, "Botへの依頼画面を見直しました。依頼画面を開くと、最近の未処理の依頼と依頼元へのリンクを表示します。Documentの依頼では、依頼文とあわせてタイトルと保存済みの本文を毎回Botへ渡します。本文を渡すかを選ぶ項目はなくなりました（未保存の編集内容は渡しません。保存済みの本文が16KBを超えるDocumentは依頼できません）。Taskの依頼で渡すのは依頼文とタイトルだけで、説明文は含みません。設定のBot接続は一覧を先に表示し、状態を「接続中」「未接続」「要対応」で、許可している権限を日本語で表示します。");
  assert.equal(botPanel.href, "/documents");
  assert.equal(botPanel.published_at, "2026-11-19T07:30:00+09:00");
  assert.ok(Number.isFinite(Date.parse(botPanel.published_at)));
  assert.ok(Date.parse(botPanel.published_at) > Date.parse(OPERATOR_ANNOUNCEMENTS.find((item) => item.id === "update-20261115-bot-request-copy").published_at));
  assert.doesNotMatch(botPanel.body, /初期状態では渡しません|渡すかを選べます/);
  const ANN = [OPERATOR_ANNOUNCEMENTS[0], ...OPERATOR_ANNOUNCEMENTS.slice(ids.indexOf("update-20261115-bot-request-copy"))];
  assert.equal(ANN[1].title, "アップデート情報");

  assert.equal(ANN[1].body, "Botへの依頼を保存したあとの案内を、依頼したBotへ確認を頼む文言にしました。Documentでは、タイトルと保存本文を渡すかを選べます。初期状態では渡しません。");
  assert.equal(ANN[1].href, "/tasks");
  assert.equal(ANN[1].published_at, "2026-11-15T21:15:00+09:00");
  assert.ok(Number.isFinite(Date.parse(ANN[1].published_at)));

  assert.equal(ANN[2].title, "アップデート情報");
  assert.equal(ANN[2].body, "Taskを変更したあと、Projectのボード・概要とDocumentの残りのTaskにも反映されるようにしました。あわせて、Taskの詳細で状態が未設定のときに先頭の状態が選ばれて見える問題と、状態だけを変えたときにProjectの状態の表示が外れる問題を直しました。");
  assert.equal(ANN[2].href, "/tasks");
  assert.equal(ANN[2].published_at, "2026-10-29T09:27:22+09:00");

  assert.equal(ANN[3].title, "アップデート情報");
  assert.equal(ANN[3].body, "Taskの詳細で状態を変更すると、一覧にも変更が反映されるようにしました。");
  assert.equal(ANN[3].href, "/tasks");
  assert.equal(ANN[3].published_at, "2026-10-28T20:22:21+09:00");
  assert.equal(ANN[4].title, "アップデート情報");
  assert.equal(ANN[4].body, "プライバシーポリシーに、外部Bot連携を提供する場合の取り扱いを追加しました。Botへの接続は、まだ使えません。提供を始めるときは、あらためて案内します。");
  assert.equal(ANN[4].published_at, "2026-10-19T22:00:00+09:00");
  assert.equal(ANN[4].href, "/privacy");
  assert.equal(ANN[5].title, "アップデート情報");
  assert.equal(ANN[5].body, "Homeをシンプルにし、「続きから始める」とお知らせだけにしました。予定はカレンダー、作業はTask、メモは「メモ」画面か右下の作成ボタン、ジャーナルとFocusはそれぞれの画面から使えます。Homeのビューの追加・並べ替えは終了しました。");
  assert.equal(ANN[5].published_at, "2026-10-19T21:00:00+09:00");
  assert.equal(ANN[5].href, "/dashboard");
  assert.equal(ANN[6].title, "アップデート情報");
  assert.equal(ANN[6].body, "アプリの更新案内を、ログイン後の画面だけに表示するようにしました。ほかのダイアログを操作している間は、閉じてから更新案内を表示します。");
  assert.equal(ANN[6].published_at, "2026-10-18T21:00:00+09:00");
  assert.equal(ANN[6].href, "/dashboard");
  assert.equal(ANN[7].body, "ObsidianのノートをDocumentに取り込めるようになりました。フォルダまたはzipを選ぶと、Markdownの本文・タグ・別名と画像を取り込みます（画像は自動で縮小します。無料プランでは本文5MB・画像20MBまで）。プレビューと詳細では、[[リンク]]・埋め込み・calloutを表示し、リンクから自分のDocumentへ移動できます。オフライン時は画面上部に送信待ちの件数を表示し、一覧から再送・コピー・削除ができます。電波が弱いときは、ページが開くまで待たずにオフライン画面を表示します。あわせて、退会時にはアップロードした画像とアイコンも削除するようになりました。");
  assert.equal(ANN[7].published_at, "2026-10-15T21:00:00+09:00");
  assert.equal(
    ANN[8].body,
    "Documentと投稿の本文表示をそろえ、編集画面にプレビューを追加しました。PC・タブレットでは、本文を書きながら横で仕上がりを確認できます。スマートフォンでは本文を読みやすくし、長い文書に目次を追加しました。Google スライド・Canvaはプレビューから新しいタブで開くことができ、対応ブラウザでは全画面表示も使えます。PDFはカードから新しいタブで開けます。",
  );
  assert.equal(ANN[8].published_at, "2026-10-13T21:00:00+09:00");
  assert.equal(
    ANN[9].body,
    "スマートフォンで操作しやすいよう、Home・作業・メモ・Project・Documentの画面を改善しました。Homeは「続きから始める」「今日の作業」「メモ入力」の順で表示し、作業一覧は行全体から詳細を開けます。メモは保存後も続けて入力でき、オフラインで作成したメモの送信待ち状態が分かるようになりました。Documentには見出し・箇条書き・チェックと保存をまとめた編集ツールバー、未保存の変更を離れる前の確認を追加しました。",
  );
  assert.equal(
    ANN[10].body,
    "アプリの更新案内を画面中央のダイアログに変え、見逃しにくくしました（「あとで」で閉じると次回また案内します）。設定に「カレンダー」の項目を追加し、祝日の表示切替はここから行えます。Homeの「やること」は期限切れと今日の作業に区切って表示します。右下のマスコットからは、メモと予定の作成を開けます。",
  );
  assert.equal(
    ANN[14].body,
    "初回の設定画面で、左上のロゴを押すと設定を閉じてホームへ戻れるようになりました（設定は途中でも後からやり直せます）。あわせて、不審な連続リクエストへの制限や通信の保護強化など、セキュリティを全体的に高めました。",
  );
});
