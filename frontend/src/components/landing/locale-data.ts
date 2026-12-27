export const sections = ["features", "workflow", "trust", "faq"] as const
export const stages = ["document", "calendar", "review", "focus", "search"] as const
export type Stage = typeof stages[number]
export type Locale = "ja" | "en"
export const localeKey = "renote-landing-locale"
export const startHref = "/login?next=%2Fdashboard"

export const localeData = {
  ja: {
    metadata: {
      title: "ReNote | つくる日々に、余白を。",
      description: "プロジェクトと予定、集中する作業部屋、日々の記録をひとつに。考える時間から週末の振り返りまでを支える制作ワークスペース。",
    },
    nav: { features: "機能", workflow: "1日の流れ", trust: "安心設計", faq: "FAQ" },
    menu: "メニュー", close: "閉じる", language: "言語を切り替える", login: "ログイン", start: "無料で始める",
    hero: ["つくる日々に、", "余白を。"],
    intro: ["プロジェクトも、予定も、日々の記録も。", "仲間と集中する、静かな作業部屋も。"],
    explore: "機能を見る",
    proofs: ["オフライン対応 PWA", "本文の AES-256-GCM 保護", "Markdown / CSV 書き出し"],
    preview: "ワークスペースのプレビュー",
    tabs: { document: "制作 & 履歴", calendar: "予定 & イベント", review: "ふりかえり", focus: "もくもく作業部屋", search: "検索 & 保護" },
    short: { document: "制作", calendar: "予定", review: "記録", focus: "集中", search: "検索" },
    features: "ひとつの制作を、六つの視点から。",
    pillars: [
      ["迷ったら、前の一行へ。", "概要・タスク・ドキュメントをプロジェクトに集約。モーダルで編集し、変更履歴で差分を確認して以前の版に戻せます。Markdown や CSV にも書き出せます。"],
      ["予定を、一緒につくる。", "Google カレンダーと連携。予定ラベルを共有してメモを添えたり、定員付きの無料イベントの申し込みページを作ったり。参加者は .ics や Google カレンダーに予定を追加できます。"],
      ["小さな進捗が、見えてくる。", "日々のジャーナルから、週次・月次の完了タスク、集中時間、記録日数を自動集計。ヒートマップで日々を振り返り、ワンタップでドキュメントの下書きに。"],
      ["話さずに、一緒に集中。", "招待制でもオープンでも。ひとこと宣言してポモドーロを始めると、仲間の宣言が見えます。予定時間まで集中して終えたら、自動で完了ログに。"],
      ["自分の書き方を、下書きにも。", "MCP 対応の AI に、文体ノートを参考にした下書きを依頼。やり直しを頼み、学んだことをノートに残せます。連携は許可した範囲だけ。保護中の本文は渡しません。"],
      ["書きかけに、すぐ戻れる。", "⌘K / Ctrl+K で横断検索。種類別の絞り込み、一致箇所の強調、最近の検索から探せます。PWA なら対応するドキュメントをオフラインで編集でき、再接続時に自動で同期します。"],
    ],
    workflow: "朝の予定から、週末の振り返りまで。",
    steps: [
      ["朝", "予定を見渡す", "カレンダーで締め切りと空き時間を見て、今日進めたいことを決めます。"],
      ["作業中", "ひとこと宣言", "作業部屋で「写真を選ぶ」と宣言。まずは25分、仲間と静かに集中します。"],
      ["制作", "言葉を磨く", "AI に頼んだ下書きをドキュメントで編集。変更履歴を見比べて、伝わる一文を選びます。"],
      ["週末", "一週間を残す", "自動でまとまった記録をドキュメントの下書きに。来週試したいことを一行添えます。"],
    ],
    trust: "仕事の本音を、安心して書けるように。",
    safeguards: [
      ["本文だけを暗号化", "保護を選んだドキュメントやメモの本文は、サーバー上で AES-256-GCM を使って暗号化して保存。認証アプリの2段階認証（2FA）で開きます。検索用のタイトルは平文で残り、保護中の本文は外部 AI からも遮断されます。"],
      ["端末での起動時ロック", "アプリロックは初期状態ではオフです。端末ごとに PIN を設定すると、起動時に画面をロックできます。対応端末では生体認証でも解除できます。"],
      ["接続が途切れても", "端末に保存した対応ドキュメントは、オフラインでも編集できます。接続が戻ると自動で同期し、変更が競合したときはお知らせします。"],
      ["広告のない作業面", "集中を妨げる広告はありません。文章は Markdown、表は CSV で手元に書き出して、別のツールでも使えます。"],
    ],
    faq: "よくある質問",
    questions: [
      ["無料で使い始められますか？", "はい。アカウントを作成して、プロジェクトや日々の記録から始められます。"],
      ["スマートフォンで、電波がなくても使えますか？", "ホーム画面に追加すると、オフラインでも端末に保存した保護されていないメモを読んだり、新しいメモを作成したりできます。対応するドキュメントは編集もできます。既存のメモを編集するには接続が必要です。"],
      ["大切なメモはどう守れますか？", "個人メモで「暗号化して保護」を選び、認証アプリを設定します。タイトルは検索用に残るため、機密情報は本文に書いてください。"],
      ["データを持ち出せますか？", "ドキュメントの文章は Markdown、スプレッドシートは CSV で書き出せます。"],
      ["作業部屋では、会話が必要ですか？", "必要ありません。宣言も完了メモも任意です。チャットの返信に追われることなく、自分の作業に集中できます。"],
    ],
    closing: "次の一行を、ここから。",
    about: "考える、つくる、振り返る。静かな制作のための場所。",
    legal: { "/privacy": "プライバシー", "/terms": "利用規約", "/contact": "お問い合わせ" },
  },
  en: {
    metadata: {
      title: "ReNote | Room to create.",
      description: "A quiet workspace for projects, plans, shared focus sessions and journals. From the first idea to your weekly review.",
    },
    nav: { features: "Features", workflow: "Workflow", trust: "Privacy", faq: "FAQ" },
    menu: "Menu", close: "Close", language: "Switch language", login: "Log in", start: "Start for free",
    hero: ["Make room ", "to create."],
    intro: ["Projects, plans and a journal in one place.", "A quiet room to focus together."],
    explore: "See features",
    proofs: ["Offline PWA", "AES-256-GCM protection", "Markdown / CSV export"],
    preview: "Workspace preview",
    tabs: { document: "Editor & history", calendar: "Calendar & events", review: "Reviews", focus: "Focus room", search: "Search & privacy" },
    short: { document: "Write", calendar: "Plan", review: "Review", focus: "Focus", search: "Search" },
    features: "Six ways to move one project forward.",
    pillars: [
      ["Find the line you liked better.", "Keep the brief, tasks and documents together. Edit in a pop-up. Compare versions and restore an earlier version. Export to Markdown or CSV."],
      ["Make plans together.", "Connect Google Calendar, share labels and add notes. Create a public signup page for a free event with limited seats. Guests can add it via .ics or Google Calendar."],
      ["See small steps add up.", "Journal each day. Weekly and monthly reviews tally completed tasks, focus time and days logged. See the pattern in a heatmap and turn it into a draft with one tap."],
      ["Work together in silence.", "Join an open or invite-only channel. Share a goal, start a Pomodoro and see what others are working on. Finish a full session to log it automatically."],
      ["Keep your voice in the draft.", "Ask an MCP assistant to draft with your style notes, request revisions and save what it learns. Access stays within your permissions and protected text stays out."],
      ["Pick up where you left off.", "Search across your workspace with ⌘K / Ctrl+K. Filter by type, see highlighted matches or revisit recent queries. Edit supported documents offline in the PWA. Changes sync when you reconnect."],
    ],
    workflow: "From morning plans to a weekly review.",
    steps: [
      ["Morning", "Plan the day", "Check deadlines and open time on your calendar. Pick one thing to move forward."],
      ["Focus", "Set an intention", "Write “Choose photos” in the focus room. Spend 25 quiet minutes working alongside others."],
      ["Create", "Refine your draft", "Edit an AI draft in your project. Compare versions to find the sentence that works."],
      ["Weekend", "Reflect on the week", "Turn your automatic review into a draft document. Add one thing to try next week."],
    ],
    trust: "A private place to think out loud.",
    safeguards: [
      ["Encrypt the contents", "When you protect a document or memo, its body is encrypted on the server using AES-256-GCM. Unlock it with an authenticator app (2FA). Titles stay in plain text for search. External AI cannot read protected text."],
      ["Lock on launch", "App lock is off by default. Set a PIN on each device to lock the screen when ReNote opens. On supported devices, you can also unlock it with biometrics."],
      ["Keep working offline", "You can edit supported documents saved on your device even when you’re offline. ReNote syncs your changes when you reconnect and flags any conflicts."],
      ["Your work travels with you", "Work without ads. Take your writing with you as Markdown and your spreadsheets as CSV."],
    ],
    faq: "Frequently asked questions",
    questions: [
      ["Can I start for free?", "Yes. Create an account to start a project or make your first journal entry."],
      ["Can I use it offline on my phone?", "Add ReNote to your home screen as a PWA. Offline, you can read unprotected memos saved on your device, create new memos and edit supported documents. Editing existing memos requires a connection."],
      ["How do I protect a sensitive note?", "Choose protection on a personal memo and set up an authenticator app. Keep sensitive details in the body, since the title stays searchable."],
      ["Can I take my work with me?", "Export written documents as Markdown and spreadsheets as CSV."],
      ["Do I need to chat in a focus room?", "No. Intentions and closing notes are optional. Work at your own pace without keeping up with chat."],
    ],
    closing: "Start with a single line.",
    about: "A quiet place to think, create and reflect.",
    legal: { "/privacy": "Privacy", "/terms": "Terms", "/contact": "Contact" },
  },
}

export type Copy = typeof localeData[Locale]
