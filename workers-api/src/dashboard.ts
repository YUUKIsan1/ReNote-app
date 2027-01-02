import type { PoolClient } from "pg";

const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1_000;
const EMPTY_STATS = { approved: 0, total: 0, savedMinutes: 0, focusMinutes: 0, inProgress: 0, awaitingApproval: 0 };

export const OPERATOR_ANNOUNCEMENTS = [
  { id: "beta-feedback", title: "ReNote β版を公開中です", body: "気になった点や機能のアイデアは、問い合わせからお寄せください。", href: "/settings/feedback" },
  { id: "update-20270101-project-timeline", title: "アップデート情報", body: "・プロジェクトとタスクのタイムラインで締切の重なりを確認できます。スマホではプロジェクトごとにタスクを開けます。\n・ドキュメントとメモの本文を暗号化し、認証アプリでロックを解除できます。端末ごとのアプリロックも選べます。\n・ドキュメントを一覧から開き、変更履歴で差分の確認や復元ができます。限定共有リンクでは、気になる箇所にコメントできます。\n・プロジェクトをテンプレートにしてリンクで共有・複製できます。無料ギャラリーには全体公開を選んだものだけが並びます。\n・全体検索に予定とジャーナルを追加しました。種類での絞り込みや検索履歴を使えます。週・月のふりかえりから下書きも作れます。\n・対応端末の共有メニューからメモやタスクを保存できます。オフラインでの閲覧と再接続時の同期に対応し、CSVの取り込み口も追加しました。\n・チャンネルでメンバーを探しやすくなり、集中タイマーにひとことを添えて完了記録を残せます。\n・タスクからBotの下書きを直接開けます。Botの接続一覧には最初に接続中のものだけを表示します。\n・ログイン前に日本語と英語のデモを試せます。スマホでの読み込みを改善し、投稿を非表示にした画面のメニューも整理しました。", published_at: "2027-01-01T22:00:00+09:00", href: "/projects" },
  { id: "update-20261220-calendar-sharing-memos", title: "アップデート情報", body: "「予定ラベル」から招待リンクを送り、相手1人と予定を共有できるようになりました。共有したラベルでは、お互いに予定のタイトルと説明を確認できます。予定ラベルや個々の予定にメモを残せます。予定の参加者も、その予定のメモを読んだり書いたりできます。", published_at: "2026-12-20T19:15:00+09:00", href: "/calendar" },
  { id: "update-20261210-mobile-calendar-history", title: "アップデート情報", body: "スマートフォンのカレンダーは、週の日付と、選んだ日の予定・ジャーナルを分けて見られるようになりました。予定には「予定」「Google カレンダー」「Taskの期限」「祝日」の区別が付きます。その日に出すDocumentがあるときは「制作物へ進む」から開け、「ジャーナルを開く」からその日のジャーナルへ進めます。TaskとDocumentの「履歴一覧」では、その項目の依頼履歴だけを表示します。「依頼する」に戻すと、隠していた本文が戻ります。Homeのお知らせは、右下のマスコットに隠れないように余白を取りました。Taskの一覧と詳細から、関連Documentの件数表示を外しました。新しいDocumentでは、見出しだけの間は見出しの種類を選び直せます。", published_at: "2026-12-10T08:00:00+09:00", href: "/calendar" },
  { id: "update-20261208-bot-request-composer", title: "アップデート情報", body: "「Ai Botに依頼」で、指示に出力形式とトーンを足せるようになりました。「資料を追加・連携する」から複数の資料を選べ、タイトルとリンクを指示に加えます。資料の本文は渡しません。指示は1,000文字までで、超えた入力は切り捨てずに送信を止めます。対応するブラウザでは音声で指示を入力でき、履歴を開く、閉じる、送るときに止まります。担当は依頼画面の右上から選べます。", published_at: "2026-12-08T10:00:00+09:00", href: "/tasks" },
  { id: "update-20261206-item-history-bot-choice", title: "アップデート情報", body: "TaskとDocumentの依頼では、「依頼する」と「履歴一覧」を分けました。その項目の履歴は「履歴一覧」で確認できます。保存したあとの結果もそこから見られます。使うBotは依頼画面で選びます。接続の追加と解除は、設定の「Bot接続」で行います。", published_at: "2026-12-06T20:00:00+09:00", href: "/tasks" },
  { id: "update-20261205-bot-request-history", title: "アップデート情報", body: "マスコットの「Botに頼む」に「履歴一覧」を追加しました。TaskとDocumentへの依頼をまとめて見て、1件を開くとその依頼と返信を確認できます。入力中の依頼文は、履歴を見ても残ります。接続の承認に失敗したときは、理由が操作ボタンの近くに出ます。", published_at: "2026-12-05T11:30:00+09:00", href: "/tasks" },
  { id: "update-20261129-sheets-bot-request", title: "アップデート情報", body: "ドキュメントの新規作成からスプシを作れるようになりました。はじめの構成は「インスタ運用」か「カスタムシート」です。行を追加して保存でき、開き直しても残ります。公開はしません。Botへの依頼画面は「Ai Botに依頼」になり、対象のタイトルと状態、担当、指示、渡す資料を確認してから保存します。今すぐ質問は、通知できる接続のときだけ表示します。それ以外は期限を指定して依頼できます。", published_at: "2026-11-29T16:40:00+09:00", href: "/documents" },
  { id: "update-20261127-bot-request-guidance", title: "アップデート情報", body: "未処理のBot依頼があるときは、Botが取得して結果をReNoteへ保存するまで未処理だと案内します。通知を受け付けたことは、作業の完了ではありません。Taskへの依頼では、保存済みの目的、判断・問題・成果、説明も渡せます。関連資料と、まだ保存していない内容は含みません。期限を指定した依頼と、完了した依頼への再依頼も保存できます。今すぐ質問できるのは、通知に対応した接続だけです。", published_at: "2026-11-27T13:30:00+09:00", href: "/tasks" },
  { id: "update-20261126-mascot-memo", title: "アップデート情報", body: "Projectのメモは、マスコットのメニューから残せます。そこで保存したメモは、開いているProjectに紐づきます。Homeで残したメモはProjectへ持ち越しません。Taskの画面に重なっていたマスコットは外しました。", published_at: "2026-11-26T08:20:00+09:00", href: "/projects" },
  { id: "update-20261124-bot-mascot", title: "アップデート情報", body: "「Botに頼む」はマスコットのメニューから開きます。TaskかDocumentを選んでから、依頼内容を書いて保存できます。モバイルのProjectとDocumentでもマスコットから開け、開いているTaskではその画面のマスコットを使います。モバイルのProjectで追加したタスクは、一覧にすぐ表示されます。表示できないときは「追加したタスクを再取得」からやり直せます。", published_at: "2026-11-24T21:50:00+09:00", href: "/tasks" },
  { id: "update-20261124-task-bot-entry", title: "アップデート情報", body: "画面上部の中央から「Botに頼む」を開けるようになりました。開いているTaskやDocumentを引き継いで依頼でき、Taskを開いたまま結果や設定は別のタブで確認できます。使うBotは依頼画面で選びます。接続の追加・解除は設定の「Bot接続」で行います。Taskの状態・期限・目安は詳細から保存でき、期限は入力した時刻のまま保存されます。プロジェクトへタスクを追加すると一覧にすぐ反映され、新しいプロジェクトは名前と目指すことを空欄から始めます。Taskの関連Documentは、既存の資料を紐づけて読む形になりました。作成はプロジェクトのドキュメントから行います。", published_at: "2026-11-24T13:00:00+09:00", href: "/tasks" },
  { id: "update-20261123-project-create-delete", title: "アップデート情報", body: "プロジェクトのタスクは、詳細からシートを開いて追加できるようになりました。タイトルに加えて、説明・期日・サブタスクも入れられます。ドキュメントは「新規作成」からページを作れ、保存するとそのプロジェクトに戻ります。削除したプロジェクトは、一覧やボードに残らなくなります。", published_at: "2026-11-23T18:45:00+09:00", href: "/projects" },
  { id: "update-20261122-project-ui-completion", title: "アップデート情報", body: "プロジェクト一覧をリスト・ボードで切り替えられるようになりました。詳細は「概要」「タスク」「ドキュメント」の3タブで確認でき、プロジェクトにメモを残せます。オーナーはプロジェクトを完了・再開できます。タスクがすべて完了しても、プロジェクトは自動では完了しません。既存のプロジェクトも、オーナーが明示的に完了するまでは「進行中」と表示します。タスクの内容や進捗は変わりません。", published_at: "2026-11-22T22:30:00+09:00", href: "/projects" },
  { id: "update-20261119-muse-request-core", title: "アップデート情報", body: "Museへの依頼画面をシンプルにしました。担当のMuseを確認・固定してから、依頼文とDocumentのタイトル・保存本文を渡せます。返事は依頼の履歴で状態を再確認し、結果を開いて確認できます。", published_at: "2026-11-19T12:00:00+09:00", href: "/documents" },
  { id: "update-20261119-bot-request-panel", title: "アップデート情報", body: "Botへの依頼画面を見直しました。依頼画面を開くと、最近の未処理の依頼と依頼元へのリンクを表示します。Documentの依頼では、依頼文とあわせてタイトルと保存済みの本文を毎回Botへ渡します。本文を渡すかを選ぶ項目はなくなりました（未保存の編集内容は渡しません。保存済みの本文が16KBを超えるDocumentは依頼できません）。Taskの依頼で渡すのは依頼文とタイトルだけで、説明文は含みません。設定のBot接続は一覧を先に表示し、状態を「接続中」「未接続」「要対応」で、許可している権限を日本語で表示します。", published_at: "2026-11-19T07:30:00+09:00", href: "/documents" },
  { id: "update-20261115-bot-request-copy", title: "アップデート情報", body: "Botへの依頼を保存したあとの案内を、依頼したBotへ確認を頼む文言にしました。Documentでは、タイトルと保存本文を渡すかを選べます。初期状態では渡しません。", published_at: "2026-11-15T21:15:00+09:00", href: "/tasks" },
  { id: "update-20261029-task-status-sync", title: "アップデート情報", body: "Taskを変更したあと、Projectのボード・概要とDocumentの残りのTaskにも反映されるようにしました。あわせて、Taskの詳細で状態が未設定のときに先頭の状態が選ばれて見える問題と、状態だけを変えたときにProjectの状態の表示が外れる問題を直しました。", published_at: "2026-10-29T09:27:22+09:00", href: "/tasks" },
  { id: "update-20261028-task-list-sync", title: "アップデート情報", body: "Taskの詳細で状態を変更すると、一覧にも変更が反映されるようにしました。", published_at: "2026-10-28T20:22:21+09:00", href: "/tasks" },
  { id: "update-20261019-privacy-bot", title: "アップデート情報", body: "プライバシーポリシーに、外部Bot連携を提供する場合の取り扱いを追加しました。Botへの接続は、まだ使えません。提供を始めるときは、あらためて案内します。", published_at: "2026-10-19T22:00:00+09:00", href: "/privacy" },
  { id: "update-20261019-home-simple", title: "アップデート情報", body: "Homeをシンプルにし、「続きから始める」とお知らせだけにしました。予定はカレンダー、作業はTask、メモは「メモ」画面か右下の作成ボタン、ジャーナルとFocusはそれぞれの画面から使えます。Homeのビューの追加・並べ替えは終了しました。", published_at: "2026-10-19T21:00:00+09:00", href: "/dashboard" },
  { id: "update-20261018-update-prompt-app-only", title: "アップデート情報", body: "アプリの更新案内を、ログイン後の画面だけに表示するようにしました。ほかのダイアログを操作している間は、閉じてから更新案内を表示します。", published_at: "2026-10-18T21:00:00+09:00", href: "/dashboard" },
  { id: "update-20261015-obsidian-offline", title: "アップデート情報", body: "ObsidianのノートをDocumentに取り込めるようになりました。フォルダまたはzipを選ぶと、Markdownの本文・タグ・別名と画像を取り込みます（画像は自動で縮小します。無料プランでは本文5MB・画像20MBまで）。プレビューと詳細では、[[リンク]]・埋め込み・calloutを表示し、リンクから自分のDocumentへ移動できます。オフライン時は画面上部に送信待ちの件数を表示し、一覧から再送・コピー・削除ができます。電波が弱いときは、ページが開くまで待たずにオフライン画面を表示します。あわせて、退会時にはアップロードした画像とアイコンも削除するようになりました。", published_at: "2026-10-15T21:00:00+09:00", href: "/documents" },
  { id: "update-20261013-preview-reading", title: "アップデート情報", body: "Documentと投稿の本文表示をそろえ、編集画面にプレビューを追加しました。PC・タブレットでは、本文を書きながら横で仕上がりを確認できます。スマートフォンでは本文を読みやすくし、長い文書に目次を追加しました。Google スライド・Canvaはプレビューから新しいタブで開くことができ、対応ブラウザでは全画面表示も使えます。PDFはカードから新しいタブで開けます。", published_at: "2026-10-13T21:00:00+09:00", href: "/dashboard" },
  { id: "update-20261013-mobile-first", title: "アップデート情報", body: "スマートフォンで操作しやすいよう、Home・作業・メモ・Project・Documentの画面を改善しました。Homeは「続きから始める」「今日の作業」「メモ入力」の順で表示し、作業一覧は行全体から詳細を開けます。メモは保存後も続けて入力でき、オフラインで作成したメモの送信待ち状態が分かるようになりました。Documentには見出し・箇条書き・チェックと保存をまとめた編集ツールバー、未保存の変更を離れる前の確認を追加しました。", published_at: "2026-10-13T21:00:00+09:00", href: "/dashboard" },
  { id: "update-20261012-update-modal-home", title: "アップデート情報", body: "アプリの更新案内を画面中央のダイアログに変え、見逃しにくくしました（「あとで」で閉じると次回また案内します）。設定に「カレンダー」の項目を追加し、祝日の表示切替はここから行えます。Homeの「やること」は期限切れと今日の作業に区切って表示します。右下のマスコットからは、メモと予定の作成を開けます。", published_at: "2026-10-12T21:00:00+09:00", href: "/settings" },
  { id: "update-20261011-offline-create-holiday", title: "アップデート情報", body: "電波の届かない場所（機内モードなど）でメモや作業を新規作成したとき、下書きとして保存されず失敗することがある不具合を修正しました。作成した内容は下書きとして保存され、オンラインに戻ると自動で送信されます。あわせて、カレンダー上部にあった「祝日を表示」の切り替えを設定メニューの「アプリ」内へ移動し、日付が見えやすくなりました。", published_at: "2026-10-11T21:00:00+09:00", href: "/settings" },
  { id: "update-20261011-pwa-offline", title: "アップデート情報", body: "ReNoteをホーム画面に追加して、アプリのように使えるようになりました。設定画面の「アプリとして使う」から追加できます（Androidでは追加候補が表示され、iPhoneでは共有メニューの手順を案内します）。電波の届かない場所でも、開いている画面の表示に加えて、メモと作業の新規作成が下書きとして保存され、オンラインに戻ると自動で送信されます。アプリの更新があるときは画面の案内からその場で最新版へ切り替えられます。", published_at: "2026-10-11T12:00:00+09:00", href: "/settings" },
  { id: "update-20261010-settings-unified-onboarding", title: "アップデート情報", body: "設定画面を見やすく整理しました。サイドバーやマイページから開く設定が、項目を選んで各設定へ進むメニュー形式に統一されました。あわせて、初回設定の名前入力を改善し、表示名を入力するとユーザー名が自動で提案されるようになりました。", published_at: "2026-10-10T12:00:00+09:00", href: "/settings" },
  { id: "update-20261008-security-hardening", title: "アップデート情報", body: "初回の設定画面で、左上のロゴを押すと設定を閉じてホームへ戻れるようになりました（設定は途中でも後からやり直せます）。あわせて、不審な連続リクエストへの制限や通信の保護強化など、セキュリティを全体的に高めました。", published_at: "2026-10-08T19:00:00+09:00", href: "/dashboard" },
  { id: "update-20261007-ios-zoom-fix", title: "アップデート情報", body: "iPhoneなどのタッチ端末で、検索バーや入力欄をタップしたときに画面が拡大され、別のページに移っても拡大されたままになる問題を修正しました。", published_at: "2026-10-07T23:00:00+09:00", href: "/dashboard" },
  { id: "update-20261007-rejoin-required", title: "アップデート情報", body: "退会後のGoogleログインや同じメールアドレスでの新規登録を試みると、「アカウントを作り直してください」の案内画面が表示されるようになりました。「アカウントを作り直す」ボタンから、初期状態のアカウントで使い始められます。", published_at: "2026-10-07T20:00:00+09:00", href: "/login" },
  { id: "update-20261007-login-withdrawal-security", title: "アップデート情報", body: "メールアドレスやパスワードが正しくない場合のエラーを、日本語で表示するようになりました。ログインエラー時には、新規登録へ進める案内も表示します。退会後には、削除の完了と再登録の方法を案内します。あわせて、保持する情報を必要最小限にするため、使われなくなった古いデータの整理を進めています。", published_at: "2026-10-07T12:00:00+09:00", href: "/login" },
  { id: "update-20261005-resume-card", title: "アップデート情報", body: "Homeの最上部に「続きから始める」カードを追加しました。期限を過ぎた作業や途中の作業、最後に開いたDocument・Task・メモ、委託の下書き、Projectの残件を最大3件まで表示し、カードを開くとその作業へそのまま戻れます。あわせて、Taskの作成数にあった月5件までの上限を撤廃し、メモから作る委託の下書き文面を中立的な表現に整え、使われなくなった旧AI関連の画面と表示を整理しました。", published_at: "2026-10-05T19:00:00+09:00", href: "/dashboard" },
  { id: "update-20261003-journal-push-ship-badges", title: "アップデート情報", body: "ジャーナルのリマインドをWebプッシュでも届けられるようになりました（設定で通知を許可した端末に届きます）。Homeの「今日の記録」から、その日の記録を集めたDocumentの下書きを1アクションで起こせます。Document詳細には同じProjectの残りTaskの一覧が出ます。DocumentとPostには「今日出す」の日付を付けられ、当日分がHomeの今日欄に並びます。Project一覧とサイドバーの最近のProjectには、Ready・Blockedと公開できるPostの残件バッジが出ます。", published_at: "2026-10-03T12:00:00+09:00", href: "/dashboard" },
  { id: "update-20260930-notification-panel-fix", title: "アップデート情報", body: "設定の「プッシュ通知」が読み込み中のまま止まることがある不具合を修正しました。状態の確認に時間がかかる場合は、エラーの表示と「再試行する」ボタンが出ます。", published_at: "2026-09-30T23:00:00+09:00", href: "/settings/notifications" },
  { id: "update-20260928-daily-record-focus", title: "アップデート情報", body: "Homeに「今日の記録」カードを追加しました。メモ・ジャーナル・Focusの3項目について、今日の記録状況を「N/3」で確認でき、未記録の項目からその画面へ進めます。3つとも記録すると「今日の記録がそろいました。」と表示されます。今日の予定のタイムラインは折りたためるようになりました。Focusは終了後に「今日のジャーナルを書く」からそのままジャーナルを書き始められ、開始画面と完了画面に連続記録（連続 N日）を表示します。あわせて、Project一覧を見やすいグループリストに、Meページの設定リンクをボタンに見直しました。Projectのストーリー表示では、Readyや完了などの定型遷移をコンパクトな1行にまとめ、作成・手直し・Blockedなどの重要なイベントが見つけやすくなりました。", published_at: "2026-09-28T19:00:00+09:00", href: "/dashboard" },
  { id: "update-20260927-document-shelf-post", title: "アップデート情報", body: "Documentで完了したものを「棚にしまう」で一覧や残作業から外し、Document一覧の「棚」フィルタで見返せるようにしました。「棚から戻す」でいつでも元に戻せます。あわせて、Document詳細の「Postを作成」を押すとそのまま投稿の下書きになり編集画面が開きます。公開は従来どおり「承認して公開」の確認から行い、投稿の下書きは「Documentに戻す」で元のDocumentに戻せます。", published_at: "2026-09-27T19:00:00+09:00", href: "/documents" },
  { id: "update-20260925-today-calendar", title: "アップデート情報", body: "Homeは「今日」の予定とタスクを同じ時間軸に並べ、タスクはその場で完了できます。カレンダーは日本の祝日を標準で表示し（設定からオフにもできます）、共有予定は編集画面から参加者を招待して参加・辞退・未回答を確認できます。Meet調整で登録した候補日時は「この枠で参加」または「この枠で確定」を選ぶと予定が決まります。予定とタスクのリマインドは設定で通知を許可するとWebプッシュで届きます。あわせて、Projectの削除とTaskの管理操作を追加し、使われなくなった旧AI関連の画面を整理しています。", published_at: "2026-09-25T19:00:00+09:00", href: "/dashboard" },
  { id: "update-20260924-landing-redesign", title: "アップデート情報", body: "トップページを新しい構成にしました。中央の大きな見出しとプロダクトプレビューでReNoteの画面をひと目で確認でき、「捕まえる・つなぐ・再開する・完了する」の流れと、メモが仕事の文脈へつながる様子をスクロールでたどれます。機能紹介はカード型のグリッドにまとめ直しました。", published_at: "2026-09-24T23:00:00+09:00", href: "/" },
  { id: "update-20260924-task-create-project-mobile", title: "アップデート情報", body: "Taskの作成をタイトルと任意の日時だけの入力に簡素化し、メモやラベルは「詳細」にまとめました。Project一覧はモバイルで操作を絞り、設定は「設定」パネルに集約、進捗サマリーは折りたためます。カレンダーでGoogleの予定をタップすると内容を確認でき、投稿の下書き一覧から作成画面へ戻れます。モバイルで入力時に画面が拡大されないようにし、以前削除できなかったTaskも消せるようにしています。あわせて、Taskプレビューを閉じた後のフォーカス移動と、成果メモの保存に失敗したときのエラー表示を直しました。", published_at: "2026-09-24T22:00:00+09:00", href: "/projects" },
  { id: "update-20260923-login-redesign", title: "アップデート情報", body: "ログイン画面を新しくしました。マスコットが迎える選択画面から、ログインとサインアップを選んで進めます。投稿の「投稿を作成」ボタンは作成画面を直接開き、下書きは作成画面の右上から開けます。", published_at: "2026-09-23T20:30:00+09:00", href: "/login" },
  { id: "update-20260923-google-login-post-menu", title: "アップデート情報", body: "Googleログインボタンから認証画面へ確実に移動するよう改善しました。投稿の下書きは「投稿を作成」メニュー内から開けます。下書き画面は未公開の原稿だけを表示し、公開済み投稿はマイページにまとめました。", published_at: "2026-09-23T18:01:00+09:00", href: "/posts" },
  { id: "update-20260923-posts-calendar", title: "アップデート情報", body: "投稿タブは公開タイムラインを最初に表示し、投稿を作成するボタンの横から下書きを開けるようにしました。投稿画面の検索をなくし、自分の投稿はマイページから確認できます。Googleカレンダー接続は、サーバーの起動待ちで失敗しにくくしました。", published_at: "2026-09-23T16:47:00+09:00", href: "/posts" },
  { id: "update-20260922-splash-slides-calendar", title: "アップデート情報", body: "アプリを開くとスプラッシュが表示されます。公開投稿のスライドはサムネイルから「見る」でモーダル表示できます。カレンダーはGoogleの応答を待たずに表示し、接続確認が止まりにくくなりました。", published_at: "2026-09-22T15:45:00+09:00", href: "/dashboard" },
  { id: "update-20260922-posts-calendar-home", title: "アップデート情報", body: "公開投稿にスライドURLのプレビューが出るようになり、自分の公開投稿を削除できるようにしました。接続したGoogleカレンダーの予定が日・週・月のカレンダーに表示されます。Homeの今日枠は Today's Action になり、閉じられます。通知の重複を整理し、Task追加の途中で概要やDocumentを開いても右下から再開できます。", published_at: "2026-09-22T11:30:00+09:00", href: "/dashboard" },
  { id: "update-20260921-project-posts", title: "アップデート情報", body: "Project一覧からDocumentを外し、詳細は概要タブと右端の管理から開けるようにしました。一言メモは保存されます。Taskは一覧の操作とフィルターを見やすくし、Documentは検索と種別で絞り込めます。Googleカレンダーは失敗しても読み込み中のままにせず、再読み込みできます。公開投稿はフィード型になり、「投稿を作成」の右から下書きへ切り替えられます。投稿がないときは「まだ投稿されていません」と表示します。", published_at: "2026-09-21T16:00:00+09:00", href: "/projects" },
  { id: "update-20260920-project-task", title: "アップデート情報", body: "Homeの案内とProject入口を整理し、ProjectはTaskとDocumentを中心に見られるようにしました。Taskの作成をタイトル・期限・Project中心に簡素化し、作成した作業が一覧に見えるようにしました。Project一覧は成果と作業件数を密に表示し、Documentと管理操作へ進みやすくしています。カレンダーではProjectで予定を絞れます。以前削除できなかった移行前のTaskも消せるようにしています。", published_at: "2026-09-20T19:15:00+09:00", href: "/projects" },
  { id: "update-20260917-password", title: "アップデート情報", body: "ログイン画面からパスワード再設定メールを送れるようになり、設定画面からもパスワードを変更できるようになりました。あわせて、Memoの初回読み込みとTaskに関連するDocument表示の安定性を改善しました。", published_at: "2026-09-17T23:30:00+09:00", href: "/settings/account#settings-password" },
  { id: "update-20260909-project-loading", title: "アップデート情報", body: "ProjectのTaskとDocumentを、ヘッダの読み込み完了を待たずに表示するようにしました。件数が多い一覧は50件ずつ表示し、「さらに読み込む」で続きを確認できます。Taskの履歴はストーリー表示時に取得し、ボードの進捗集計と「聞く」画面での不要な読み込みも減らしました。", published_at: "2026-09-09T07:37:00+09:00", href: "/projects" },
  { id: "update-20260822-me", title: "アップデート情報", body: "マイページを、今月の取り組み・Activity・自分の投稿・設定の一覧に変えました。プロフィール写真も保存できるようにしています。右下の作成ボタンはマスコットから、メモ・Task・投稿を選べます。", published_at: "2026-08-22T18:00:00+09:00", href: "/me" },
  { id: "update-20260822-channel", title: "アップデート情報", body: "Channelは宣言して集中する場所になり、作成から確認、25分の円タイマー、招待リンクで参加できるようにしました。タブ・ホーム画面・ヘッダーのアイコンをマスコットに揃えています。すでに追加済みのホーム画面アイコンは、付け直しまで古い場合があります。", published_at: "2026-08-22T12:00:00+09:00" },
  { id: "update-20260820-posts", title: "アップデート情報", body: "投稿の作成・編集をカレンダーと同じ操作に揃え、下書きと公開済みは管理画面にまとめました。公開タイムラインの見出しを日本語にし、スライドの共有URLはスライド形式のときだけ出します。プロジェクトの「次の一手」右上にあった＋は外しています。", published_at: "2026-08-20T18:00:00+09:00" },
  { id: "update-20260820", title: "アップデート情報", body: "カレンダーの月表示を日付ドットと当日の予定一覧に変え、日・週は 8:00–21:00 の時間レーンで予定をブロック表示します。予定の追加と Meet調整の画面を揃え、長い予定や日をまたぐ予定がつながって見えるようにしました。", published_at: "2026-08-20T12:00:00+09:00" },
  { id: "update-20260818", title: "アップデート情報", body: "Projectがまだないときは作成画面から始められます。Projectのトップは「次の一手」になり、Taskの詳細は説明として残します。", published_at: "2026-08-18T12:00:00+09:00" },
  { id: "update-20260816", title: "アップデート情報", body: "Homeを自分で整える形に変え、今日とProjectのTaskは最大5件まで表示します。クイックメモは書く・検索する・読み返すだけになり、保存したメモは別の端末でも残ります。モバイルの下部ナビを Home / Project / Calendar / 投稿 / Channel に揃え、カレンダーとJournalでは + を出さないようにしました。ProjectのDocumentではスライドをその場で確認できます。", published_at: "2026-08-16T12:00:00+09:00" },
  { id: "update-20260813", title: "アップデート情報", body: "記録リマインドを通知で受け取れるようにし、Inboxを「通知」に改めました。プロフィール写真の設定とヘッダー表示、Peopleからの戻り導線も改善しています。", published_at: "2026-08-13T12:00:00+09:00" },
  { id: "update-20260811", title: "アップデート情報", body: "Dashboard・People・Projectの導線を整理し、Project内のDocument作成後の戻り先、クイックメモ、Task作成の操作性を改善しました。", published_at: "2026-08-11T12:00:00+09:00" },
] as const;

function iso(value: unknown): string | null {
  if (value == null) return null;
  return (value instanceof Date ? value : new Date(String(value))).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function boundaries(now: Date) {
  const date = new Date(now.getTime() + TOKYO_OFFSET_MS).toISOString().slice(0, 10);
  const day = new Date(`${date}T00:00:00+09:00`);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const week = new Date(day.getTime() - ((weekday + 6) % 7) * 86_400_000);
  const month = new Date(`${date.slice(0, 8)}01T00:00:00+09:00`);
  return { date, day, week, month };
}

function emptyDashboard() {
  return {
    tasks: [] as Record<string, unknown>[], memos: [] as Record<string, unknown>[], achievement: { day: { ...EMPTY_STATS }, week: { ...EMPTY_STATS }, month: { ...EMPTY_STATS } },
    insight: null as { text: string } | null, daily_reminders: [] as Record<string, string>[], operator_announcements: [...OPERATOR_ANNOUNCEMENTS], documents: [] as Record<string, unknown>[], projects: [] as Record<string, unknown>[], notifications: [] as Record<string, unknown>[],
  };
}

function reminders(row: Record<string, unknown>) {
  const result: Record<string, string>[] = [];
  if (!row.has_memo) result.push({ id: "memo", title: "今日のメモを残しましょう", body: "気になったことを、ひとことでも記録しておけます。", href: "/memos" });
  if (!row.has_journal) result.push({ id: "journal", title: "今日のジャーナルを書きましょう", body: "今日の出来事や気づきを振り返れます。", href: "/journal" });
  if (!row.has_focus) result.push({ id: "focus", title: "Focusを始めましょう", body: "短い集中時間から、今日の作業を進められます。", href: "/me" });
  return result;
}

function project(row: Record<string, unknown>) {
  return { id: String(row.id), name: row.name, description: row.description, active_task_count: Number(row.active_task_count), awaiting_approval_count: Number(row.awaiting_approval_count), last_activity_at: iso(row.last_activity_at) };
}

function presentJson(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value as object).length === 0) return null;
  return value;
}

function stats(row: Record<string, unknown>) {
  return { approved: Number(row.approved), total: Number(row.total), savedMinutes: Number(row.saved_minutes), focusMinutes: Number(row.focus_minutes), inProgress: Number(row.in_progress), awaitingApproval: Number(row.awaiting_approval) };
}

function insight(row: Record<string, unknown> | undefined) {
  const awaiting = Number(row?.awaiting_total ?? 0);
  if (awaiting > 0) return { text: `${awaiting}件のタスクが承認待ちです。成果を確認して、次の判断を進めましょう。` };
  const inProgress = Number(row?.in_progress_total ?? 0);
  if (inProgress > 0) return { text: `${inProgress}件のタスクが進行中です。詰まりがないか、優先度を見直しましょう。` };
  const memo = String(row?.latest_memo_text ?? "").trim().replace(/\s+/g, " ");
  if (!memo) return null;
  const chars = [...memo];
  const excerpt = chars.length > 48 ? `${chars.slice(0, 47).join("")}…` : memo;
  return { text: `最新のメモ「${excerpt}」を次のタスクやドキュメントに整理できます。` };
}

export async function queryDashboard(
  client: PoolClient,
  userId: string,
  options: { lite?: boolean; announcementsOnly?: boolean; now?: Date } = {},
) {
  // announcements_only is the current Home. Announcements are static, so this
  // path runs no aggregation queries. lite=1 keeps the previous Home shape:
  // missing daily_reminders mean "already recorded" to that client.
  if (options.announcementsOnly) return emptyDashboard();

  const now = options.now ?? new Date();
  const range = boundaries(now);
  const reminderResult = await client.query(
    `SELECT
       EXISTS (SELECT 1 FROM memos WHERE user_id = $1::bigint AND (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')::date = $2::date) AS has_memo,
       EXISTS (SELECT 1 FROM journal_entries WHERE user_id = $1::bigint AND entry_date = $2::date) AS has_journal,
       EXISTS (SELECT 1 FROM focus_sessions WHERE user_id = $1::bigint AND (started_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tokyo')::date = $2::date) AS has_focus`, [userId, range.date],
  );
  const projectResult = await client.query(
    `SELECT id, name, description, active_task_count, awaiting_approval_count, last_activity_at
     FROM projects WHERE user_id = $1::bigint ORDER BY last_activity_at DESC LIMIT 5`, [userId],
  );
  const payload = emptyDashboard();
  payload.daily_reminders = reminders(reminderResult.rows[0] ?? {});
  payload.projects = projectResult.rows.map(project);
  if (options.lite) return payload;

  const taskResult = await client.query(
    `SELECT id, title, status, delegation_type, time_budget_minutes, scheduled_at, created_at, approved_at, source_memo_text, objective, expected_output, ai_plan, checklist
     FROM tasks WHERE user_id = $1::bigint ORDER BY created_at DESC LIMIT 12`, [userId],
  );
  const memoResult = await client.query(
    `SELECT m.id, m.memo_text, m.protection_enabled, m.protection_label, m.status, m.created_at, p.name AS project_name, m.ai_suggestion
     FROM memos m LEFT JOIN projects p ON p.id = m.project_id WHERE m.user_id = $1::bigint ORDER BY m.created_at DESC LIMIT 5`, [userId],
  );
  const notificationResult = await client.query(
    `SELECT id, kind, title, body, created_at, is_read, cta FROM notifications WHERE user_id = $1::bigint ORDER BY created_at DESC LIMIT 20`, [userId],
  );
  const achievementResult = await client.query(
    `WITH periods(period, started_at) AS (VALUES ('day', $2::timestamptz), ('week', $3::timestamptz), ('month', $4::timestamptz))
     SELECT periods.period,
       COUNT(tasks.id) FILTER (WHERE tasks.status = 'approved')::int AS approved, COUNT(tasks.id)::int AS total,
       COALESCE(SUM(tasks.time_budget_minutes) FILTER (WHERE tasks.status = 'approved'), 0)::int AS saved_minutes,
       (SELECT COALESCE(SUM(f.duration_seconds), 0)::int / 60 FROM focus_sessions f WHERE f.user_id = $1::bigint AND f.status = 'completed' AND f.ended_at BETWEEN (periods.started_at AT TIME ZONE 'UTC') AND ($5::timestamptz AT TIME ZONE 'UTC')) AS focus_minutes,
       COUNT(tasks.id) FILTER (WHERE tasks.status = 'in_progress')::int AS in_progress,
       COUNT(tasks.id) FILTER (WHERE tasks.status = 'waiting_approval')::int AS awaiting_approval,
       (SELECT COUNT(*)::int FROM tasks WHERE user_id = $1::bigint AND status = 'waiting_approval') AS awaiting_total,
       (SELECT COUNT(*)::int FROM tasks WHERE user_id = $1::bigint AND status = 'in_progress') AS in_progress_total,
       (SELECT memo_text FROM memos WHERE user_id = $1::bigint AND status = 'stored' ORDER BY created_at DESC LIMIT 1) AS latest_memo_text
     FROM periods LEFT JOIN tasks ON tasks.user_id = $1::bigint AND tasks.created_at BETWEEN (periods.started_at AT TIME ZONE 'UTC') AND ($5::timestamptz AT TIME ZONE 'UTC')
     GROUP BY periods.period, periods.started_at`,
    [userId, range.day.toISOString(), range.week.toISOString(), range.month.toISOString(), now.toISOString()],
  );
  payload.tasks = taskResult.rows.map((row) => ({ id: String(row.id), title: row.title, status: row.status, delegation_type: row.delegation_type, time_budget_minutes: row.time_budget_minutes, scheduled_at: iso(row.scheduled_at), created_at: iso(row.created_at), approved_at: iso(row.approved_at), source_memo: row.source_memo_text, objective: row.objective, expected_output: row.expected_output, ai_plan: row.ai_plan, checklist: row.checklist }));
  payload.memos = memoResult.rows.map((row) => ({ id: String(row.id), memo_text: row.protection_enabled ? row.protection_label : row.memo_text, ...(row.protection_enabled ? { protection_enabled: true, locked: true } : {}), status: row.status, created_at: iso(row.created_at), project_name: row.project_name, ai_suggestion: presentJson(row.ai_suggestion) }));
  payload.notifications = notificationResult.rows.map((row) => ({ id: String(row.id), kind: row.kind, title: row.title, body: row.body, created_at: iso(row.created_at), is_read: row.is_read, cta: presentJson(row.cta) }));
  for (const row of achievementResult.rows) payload.achievement[row.period as "day" | "week" | "month"] = stats(row);
  payload.insight = insight(achievementResult.rows[0]);
  return payload;
}
