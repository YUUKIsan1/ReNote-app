export type Locale = "en" | "ja"
export type ShowcaseStage = "home" | "project" | "document" | "publish" | "profile"

type LandingLocale = {
  languageName: string
  metadata: {
    title: string
    description: string
  }
  a11y: {
    home: string
    languageSwitcher: string
    primaryNavigation: string
    productShowcase: string
    stageNavigation: string
    loop: string
  }
  header: {
    nav: Array<{ label: string; href: string }>
    signIn: string
    start: string
    openMenu: string
    closeMenu: string
  }
  hero: {
    eyebrow: string
    release: string
    titleMain: string
    titleEmphasis: string
    lede: string
    primaryCta: string
    secondaryCta: string
    proofs: string[]
    liveLabel: string
    liveTitle: string
    liveBody: string
    liveStages: Array<[string, string]>
    liveAction: string
  }
  loop: {
    items: Array<[string, string]>
  }
  showcase: {
    eyebrow: string
    title: string
    titleEmphasis: string
    lede: string
    openSurface: string
    shell: {
      search: string
      navigation: string
      items: Array<[ShowcaseStage, string]>
    }
    stages: Array<{
      id: ShowcaseStage
      label: string
      shortLabel: string
      kicker: string
      title: string
      body: string
      href: string
    }>
    home: {
      eyebrow: string
      title: string
      body: string
      metrics: Array<[string, string]>
      queueTitle: string
      queue: Array<[string, string, string]>
      action: string
    }
    project: {
      space: string
      title: string
      progress: string
      tabs: string[]
      columns: Array<{
        title: string
        count: string
        cards: Array<[string, string, string]>
      }>
    }
    document: {
      breadcrumb: string
      state: string
      title: string
      body: string
      tags: string[]
      sideTitle: string
      sideItems: Array<[string, string]>
      save: string
    }
    publish: {
      breadcrumb: string
      title: string
      formatLabel: string
      formats: string[]
      postTitle: string
      postBody: string
      previews: Array<{ title: string; body: string }>
      urlLabel: string
      url: string
      approval: string
      draft: string
      publish: string
    }
    profile: {
      label: string
      name: string
      handle: string
      bio: string
      count: string
      posts: Array<[string, string, string]>
      viewAll: string
    }
  }
  workflow: {
    eyebrow: string
    title: string
    titleEmphasis: string
    lede: string
    steps: Array<[string, string, string]>
  }
  memoFlow: {
    eyebrow: string
    title: string
    titleEmphasis: string
    lede: string
    cards: Array<[string, string, string, string]>
  }
  capabilities: {
    eyebrow: string
    title: string
    titleEmphasis: string
    lede: string
    items: Array<[string, string, string, string[]]>
  }
  publishing: {
    eyebrow: string
    title: string
    titleEmphasis: string
    lede: string
    formats: Array<[string, string, string]>
    note: string
    cta: string
  }
  principles: {
    eyebrow: string
    title: string
    titleEmphasis: string
    items: Array<[string, string]>
  }
  finalCta: {
    eyebrow: string
    title: string
    titleEmphasis: string
    body: string
    primary: string
    secondary: string
    footnote: string
  }
  footer: {
    description: string
    groups: Array<{
      title: string
      links: Array<[string, string]>
    }>
    copyright: string
    closing: string
  }
}

export const localeData: Record<Locale, LandingLocale> = {
  ja: {
    languageName: "日本語",
    metadata: {
      title: "ReNote | 考えを置く。仕事が続く。",
      description:
        "プロジェクト、タスク、カレンダー、ドキュメント、メモをひとつにつなぎ、途中の仕事へ迷わず戻れるワークスペース。",
    },
    a11y: {
      home: "ReNote ホーム",
      languageSwitcher: "言語を選択",
      primaryNavigation: "メインナビゲーション",
      productShowcase: "ReNoteの主要画面を切り替えて確認",
      stageNavigation: "プロダクト画面を選択",
      loop: "ReNoteの仕事の流れ",
    },
    header: {
      nav: [
        { label: "プロダクト", href: "#product" },
        { label: "使い方", href: "#workflow" },
        { label: "メモから再開", href: "#memo-flow" },
        { label: "設計思想", href: "#principles" },
        { label: "投稿を見る", href: "/posts" },
      ],
      signIn: "ログイン",
      start: "無料ではじめる",
      openMenu: "メニューを開く",
      closeMenu: "メニューを閉じる",
    },
    hero: {
      eyebrow: "WORK THAT KEEPS MOVING",
      release: "途中の仕事へ、迷わず戻る",
      titleMain: "考えを置く。",
      titleEmphasis: "仕事が続く。",
      lede:
        "プロジェクトに目的を置き、タスクとカレンダーで進め、メモとドキュメントに判断を残す。ReNoteは、今日の途中から明日の次の一手までをつなぎます。",
      primaryCta: "無料ではじめる",
      secondaryCta: "プロダクトを見る",
      proofs: ["次の作業が見える", "メモから再開できる", "完了まで文脈が残る"],
      liveLabel: "PUBLISHING FLOW",
      liveTitle: "公開までの現在地",
      liveBody: "分散していた作業と原稿を、同じ文脈のまま公開へ進めます。",
      liveStages: [
        ["00", "ホーム"],
        ["01", "プロジェクト"],
        ["02", "ドキュメント"],
        ["03", "投稿"],
        ["04", "プロフィール"],
      ],
      liveAction: "公開準備が整いました",
    },
    loop: {
      items: [
        ["01", "捕まえる"],
        ["02", "つなぐ"],
        ["03", "再開する"],
        ["04", "完了する"],
      ],
    },
    showcase: {
      eyebrow: "PRODUCT TOUR",
      title: "見るだけでなく、",
      titleEmphasis: "切り替えて確かめる。",
      lede:
        "ホームを起点に、プロジェクト、ドキュメント、必要な場合だけ公開へ進む流れを、実際の画面に近い形で確認できます。",
      openSurface: "この画面を開く",
      shell: {
        search: "作業、プロジェクト、ドキュメントを検索...",
        navigation: "アプリの主要画面",
        items: [
          ["home", "ホーム"],
          ["project", "プロジェクト"],
          ["document", "ドキュメント"],
          ["publish", "投稿"],
          ["profile", "プロフィール"],
        ],
      },
      stages: [
        {
          id: "home",
          label: "ホーム",
          shortLabel: "入口",
          kicker: "00 / START",
          title: "今日進める仕事を、まず見える状態に。",
          body: "ホームでは、最近の作業、公開待ち、次の判断がひと目で分かります。プロジェクトやドキュメントへ迷わず入れる入口です。",
          href: "/dashboard",
        },
        {
          id: "project",
          label: "プロジェクト",
          shortLabel: "整理",
          kicker: "01 / ORGANIZE",
          title: "仕事の全体像を、ひとつの画面に。",
          body: "作業・ドキュメント・進捗をプロジェクトの文脈でまとめ、次に進めることを見失いません。",
          href: "/projects",
        },
        {
          id: "document",
          label: "ドキュメント",
          shortLabel: "編集",
          kicker: "02 / DEVELOP",
          title: "途中の思考を、残る成果へ。",
          body: "メモや判断を編集可能なドキュメントとして育て、プロジェクトの知識を散らしません。",
          href: "/documents",
        },
        {
          id: "publish",
          label: "Publish",
          shortLabel: "承認",
          kicker: "03 / APPROVE",
          title: "公開は、必ず人の判断から。",
          body: "記事またはスライドを選び、下書きを確認してから自前URLへ公開します。",
          href: "/posts",
        },
        {
          id: "profile",
          label: "プロフィール",
          shortLabel: "蓄積",
          kicker: "04 / BUILD",
          title: "公開した仕事が、あなたの顔になる。",
          body: "プロフィールと投稿タイムラインに成果が積み上がり、知識と実績をひとつのURLで届けられます。",
          href: "/posts",
        },
      ],
      home: {
        eyebrow: "TODAY",
        title: "今日の作業盤",
        body: "進行中のプロジェクト、今日のタスク、最近のメモをひとつの入口から確認できます。",
        metrics: [
          ["3", "進行中"],
          ["2", "今日のタスク"],
          ["5", "最近のメモ"],
        ],
        queueTitle: "次に見るもの",
        queue: [
          ["プロジェクト", "ReNote ローンチ", "72%"],
          ["タスク", "プロダクト導線を確認", "今日"],
          ["メモ", "トップコピーの判断", "9:42"],
        ],
        action: "プロジェクトを開く",
      },
      project: {
        space: "PRODUCT LAUNCH",
        title: "ReNote ローンチ",
        progress: "72% 完了",
        tabs: ["作業", "ドキュメント", "概要"],
        columns: [
          {
            title: "予定",
            count: "2",
            cards: [
              ["LPのメッセージを確定", "今日", "Human"],
              ["公開前チェックリスト", "明日", "Review"],
            ],
          },
          {
            title: "進行中",
            count: "2",
            cards: [
              ["プロダクト紹介を編集", "編集中", "ドキュメント"],
              ["スライドを最終確認", "承認待ち", "投稿"],
            ],
          },
          {
            title: "完了",
            count: "2",
            cards: [
              ["公開プロフィールを整える", "完了", "プロフィール"],
              ["記事の構成を決める", "完了", "Decision"],
            ],
          },
        ],
      },
      document: {
        breadcrumb: "ReNote ローンチ / ドキュメント",
        state: "保存済み",
        title: "つくる過程も、公開後も残る仕事にする",
        body:
          "ReNoteでは、プロジェクトの判断とドキュメントの原稿を切り離しません。背景を保ったまま編集し、必要な成果だけを投稿として公開できます。",
        tags: ["#product", "#launch", "#writing"],
        sideTitle: "このドキュメント",
        sideItems: [
          ["プロジェクト", "ReNote ローンチ"],
          ["種類", "公開原稿"],
          ["更新", "たった今"],
        ],
        save: "変更を保存",
      },
      publish: {
        breadcrumb: "投稿 / 新しい投稿",
        title: "新しい働き方を、プロダクトの中から発信する",
        formatLabel: "投稿形式",
        formats: ["ARTICLE", "SLIDES"],
        postTitle: "記事として読むか、資料として見るか。",
        postBody:
          "伝えたい内容に合わせて形式を選択。どちらも下書きとして保存し、人が承認したものだけを公開します。",
        previews: [
          {
            title: "記事として読む、背景まで伝える。",
            body: "見出しと本文で、知見や判断の背景をじっくり読めるArticleとして公開します。",
          },
          {
            title: "資料として見る、要点を届ける。",
            body: "CanvaやGoogle Slidesの共有資料を、視覚で伝わるSlidesとして公開します。",
          },
        ],
        urlLabel: "公開URL",
        url: "renote.app/p/creator-workspace",
        approval: "Human approval",
        draft: "下書きを保存",
        publish: "承認して公開",
      },
      profile: {
        label: "公開プロフィール",
        name: "test uesr",
        handle: "@test",
        bio: "つくる過程を整理し、残る知識として公開しています。",
        count: "投稿12件",
        posts: [
          ["ARTICLE", "考えを公開できる成果へ変える", "5分で読めます"],
          ["SLIDES", "ReNote Product Update", "18 slides"],
          ["ARTICLE", "プロジェクトとドキュメントを分ける理由", "7分で読めます"],
        ],
        viewAll: "すべての投稿を見る",
      },
    },
    workflow: {
      eyebrow: "ONE CONTINUOUS FLOW",
      title: "思いついた瞬間から、",
      titleEmphasis: "完了するまで。",
      lede:
        "次に開いたとき、何をしていたかを思い出すところから始めない。ReNoteは仕事の背景と次の行動を同じ場所に残します。",
      steps: [
        ["01", "プロジェクトに目的を置く", "期限、タスク、カレンダー、関連資料をひとつの仕事の文脈にまとめます。"],
        ["02", "メモで途中を残す", "思いつきや判断をすぐ記録し、関係するプロジェクトやドキュメントへつなぎます。"],
        ["03", "次の作業から再開する", "ホームで現在地と次の一手を確認し、迷わず作業へ戻ります。"],
        ["04", "完了を知識に変える", "成果と判断をドキュメントに残し、必要なものだけ人の承認で公開します。"],
      ],
    },
    memoFlow: {
      eyebrow: "作業にひもづくメモ",
      title: "メモが、",
      titleEmphasis: "次に戻れる場所になる。",
      lede: "一行のメモを孤立させず、目的・期限・次の行動へつなぐ。スクロールすると、断片が仕事の文脈へ変わっていきます。",
      cards: [
        ["CAPTURE", "まず、考えを逃さない。", "会話の途中でも、移動中でも。一行から置いて、整理はあとでできます。", "今日 09:42 · クイックメモ"],
        ["CONNECT", "プロジェクトの背景につなぐ。", "メモを『秋のリリース』へ関連付け、判断の理由を作業と同じ場所に残します。", "プロジェクト · 秋のリリース"],
        ["RESUME", "次の一手を明確にする。", "期限とタスクが加わると、ホームを開いた瞬間に再開地点が分かります。", "次の作業 · 導線を確認"],
        ["COMPLETE", "終わった仕事を残す。", "結論をドキュメントへまとめ、完了後も参照できる知識に変えます。", "ドキュメント · 導線設計の判断"],
      ],
    },
    capabilities: {
      eyebrow: "BUILT FOR REAL WORK",
      title: "機能を増やすのではなく、",
      titleEmphasis: "仕事をつなぐ。",
      lede:
        "整理・編集・公開が別々の体験にならないよう、各機能は同じ仕事の文脈を受け渡します。",
      items: [
        ["プロジェクト", "タスク、カレンダー、ドキュメントをまとめ、ひとつの目標を前へ進めます。", "プロジェクト", ["一覧とボードを切り替え", "担当と期限を明確にする", "プロジェクト内の成果を一か所に集約"]],
        ["ドキュメント", "下書き、判断、知識を編集可能な正本として残し、プロジェクトから参照できます。", "ドキュメント", ["プロジェクトとの紐づきを保持", "下書きと公開済みを明示", "編集履歴と作成元を追跡"]],
        ["Article + Slides", "Markdown記事とCanva・Google Slidesなどの共有資料を、形式が分かる投稿として公開します。", "投稿", ["ARTICLEとSLIDESを区別", "共有URLからスライドを掲載", "公開投稿一覧へ自動で蓄積"]],
        ["公開プロフィール", "紹介文と公開投稿を自分のURLへ蓄積し、外部へ共有できます。", "プロフィール", ["公開済み投稿だけを表示", "記事とスライドを同じタイムラインへ", "自分専用URLで共有"]],
        ["Human approval", "公開前の確認・修正・承認を明示し、意図しない公開を防ぎます。", "CONTROL", ["下書きは外部から非公開", "本文を確認してから承認", "公開後も正本から追跡"]],
        ["Portable knowledge", "Notionとつながり、ドキュメントはMarkdownで持ち出せる設計で、知識を既存の運用から切り離しません。", "CONNECT", ["Notion同期に対応", "ドキュメントをMarkdownで持ち出し", "ReNoteだけに知識を閉じ込めない"]],
      ],
    },
    publishing: {
      eyebrow: "PUBLISH IN YOUR FORMAT",
      title: "文章も、スライドも、",
      titleEmphasis: "同じタイムラインへ。",
      lede:
        "伝え方はひとつではありません。読む投稿と見る投稿を明確に分けながら、同じプロフィールに並べられます。",
      formats: [
        ["ARTICLE", "Markdownで深く伝える", "知見、判断、ストーリーを読みやすい記事として公開。"],
        ["SLIDES", "視覚で素早く伝える", "Canva、Google Slides、公開PDFの共有URLを資料主体の投稿へ。"],
      ],
      note: "どちらの形式も、下書き → 確認 → 人の承認 → 公開URLという同じ安全な流れで進みます。",
      cta: "みんなの記事を読む",
    },
    principles: {
      eyebrow: "DESIGNED WITH BOUNDARIES",
      title: "便利さより先に、",
      titleEmphasis: "信頼できる境界を。",
      items: [
        ["公開は人が決める", "下書きの保存と外部公開を分け、最後の判断を曖昧にしません。"],
        ["非公開の仕事を混ぜない", "プロフィールへ出すのは公開済み投稿だけ。プロジェクトや内部作業は公開APIから分離します。"],
        ["成果を正本として残す", "投稿の元になるドキュメントを保持し、公開後も編集と追跡ができます。"],
      ],
    },
    finalCta: {
      eyebrow: "FROM WORK TO PUBLISHED WORK",
      title: "次のアイデアを、",
      titleEmphasis: "公開できる形に。",
      body:
        "プロジェクトをつくり、ドキュメントを磨き、人の判断で投稿を公開する。ReNoteで、今日の仕事を明日の実績へ変えてください。",
      primary: "無料ではじめる",
      secondary: "投稿を見る",
      footnote: "プロジェクト · ドキュメント · 人による承認 · 公開プロフィール",
    },
    footer: {
      description:
        "つくる途中の文脈から、公開後のプロフィールまでをつなぐクリエイターワークスペース。",
      groups: [
        {
          title: "Product",
          links: [
            ["プロダクト", "#product"],
            ["使い方", "#workflow"],
            ["公開", "#publishing"],
          ],
        },
        {
          title: "Explore",
          links: [
            ["投稿を見る", "/posts"],
            ["ログイン", "/login"],
            ["無料ではじめる", "/login?next=%2Fdashboard"],
          ],
        },
        {
          title: "Legal",
          links: [
            ["プライバシー", "/privacy"],
            ["利用規約", "/terms"],
            ["お問い合わせ", "/contact"],
          ],
        },
      ],
      copyright: "© 2026 ReNote",
      closing: "Make the work worth remembering.",
    },
  },
  en: {
    languageName: "English",
    metadata: {
      title: "ReNote | Put ideas down. Keep work moving.",
      description:
        "Connect Projects, Tasks, Calendar, Documents, and Memos so you can return to work without rebuilding the context.",
    },
    a11y: {
      home: "ReNote home",
      languageSwitcher: "Choose language",
      primaryNavigation: "Primary navigation",
      productShowcase: "Explore ReNote core product screens",
      stageNavigation: "Choose a product screen",
      loop: "How work moves through ReNote",
    },
    header: {
      nav: [
        { label: "Product", href: "#product" },
        { label: "Workflow", href: "#workflow" },
        { label: "Resume from a memo", href: "#memo-flow" },
        { label: "Principles", href: "#principles" },
        { label: "View posts", href: "/posts" },
      ],
      signIn: "Sign in",
      start: "Start free",
      openMenu: "Open menu",
      closeMenu: "Close menu",
    },
    hero: {
      eyebrow: "WORK THAT KEEPS MOVING",
      release: "Return to the work, not the setup",
      titleMain: "Put ideas down.",
      titleEmphasis: "Keep work moving.",
      lede:
        "Set the intent in a Project, move it with Tasks and Calendar, and keep decisions in Memos and Documents. ReNote connects today’s unfinished work to tomorrow’s next action.",
      primaryCta: "Start free",
      secondaryCta: "Explore the product",
      proofs: ["See the next action", "Resume from any memo", "Keep context through completion"],
      liveLabel: "PUBLISHING FLOW",
      liveTitle: "Where the work is now",
      liveBody: "Move scattered tasks and drafts toward publication without losing their context.",
      liveStages: [
        ["00", "Home"],
        ["01", "Project"],
        ["02", "Document"],
        ["03", "Post"],
        ["04", "Profile"],
      ],
      liveAction: "Ready for publication",
    },
    loop: {
      items: [
        ["01", "Capture"],
        ["02", "Connect"],
        ["03", "Resume"],
        ["04", "Complete"],
      ],
    },
    showcase: {
      eyebrow: "PRODUCT TOUR",
      title: "Do not just look.",
      titleEmphasis: "Switch and explore.",
      lede:
        "Interact with ReNote’s core surfaces, starting from Home, and see how organized work becomes a public body of work.",
      openSurface: "Open this surface",
      shell: {
        search: "Search work, Projects, and Documents...",
        navigation: "Primary app screens",
        items: [
          ["home", "Home"],
          ["project", "Projects"],
          ["document", "Documents"],
          ["publish", "Posts"],
          ["profile", "Profile"],
        ],
      },
      stages: [
        {
          id: "home",
          label: "Home",
          shortLabel: "Start",
          kicker: "00 / START",
          title: "See what needs attention before you move.",
          body: "Home gives the team a clear entry point into recent work, pending reviews, and the next decisions across Projects and Documents.",
          href: "/dashboard",
        },
        {
          id: "project",
          label: "Project",
          shortLabel: "Organize",
          kicker: "01 / ORGANIZE",
          title: "See the whole body of work in one place.",
          body: "Keep tasks, Documents, progress, and decisions connected to the same Project context.",
          href: "/projects",
        },
        {
          id: "document",
          label: "Document",
          shortLabel: "Develop",
          kicker: "02 / DEVELOP",
          title: "Turn working thoughts into durable output.",
          body: "Develop notes and decisions as editable Documents without scattering the knowledge behind them.",
          href: "/documents",
        },
        {
          id: "publish",
          label: "Publish",
          shortLabel: "Approve",
          kicker: "03 / APPROVE",
          title: "Publishing always begins with a human decision.",
          body: "Choose an article or slide format, review the draft, and publish it to a durable URL.",
          href: "/posts",
        },
        {
          id: "profile",
          label: "Profile",
          shortLabel: "Build",
          kicker: "04 / BUILD",
          title: "Published work becomes your public identity.",
          body: "Your Profile and Post timeline turn durable output into one link you can keep sharing.",
          href: "/posts",
        },
      ],
      home: {
        eyebrow: "TODAY",
        title: "Today’s workspace",
        body: "See active Projects, today’s Tasks, and recent Memos from one clear starting point.",
        metrics: [
          ["3", "In progress"],
          ["2", "Tasks today"],
          ["5", "Recent Memos"],
        ],
        queueTitle: "Next up",
        queue: [
          ["Project", "ReNote launch", "72%"],
          ["Task", "Review the product flow", "Today"],
          ["Memo", "Homepage copy decision", "09:42"],
        ],
        action: "Open Project",
      },
      project: {
        space: "PRODUCT LAUNCH",
        title: "ReNote launch",
        progress: "72% complete",
        tabs: ["Work", "Documents", "Overview"],
        columns: [
          {
            title: "Planned",
            count: "2",
            cards: [
              ["Finalize homepage message", "Today", "Human"],
              ["Pre-publish checklist", "Tomorrow", "Review"],
            ],
          },
          {
            title: "In progress",
            count: "2",
            cards: [
              ["Edit product story", "Editing", "Document"],
              ["Review slide deck", "Approval", "Post"],
            ],
          },
          {
            title: "Done",
            count: "2",
            cards: [
              ["Complete public Profile", "Done", "Profile"],
              ["Lock article structure", "Done", "Decision"],
            ],
          },
        ],
      },
      document: {
        breadcrumb: "ReNote launch / Document",
        state: "Saved",
        title: "Make the process as durable as the published outcome",
        body:
          "ReNote keeps Project decisions connected to the draft. Develop the work with its context intact, then publish only the outcome that should be public.",
        tags: ["#product", "#launch", "#writing"],
        sideTitle: "This Document",
        sideItems: [
          ["Project", "ReNote launch"],
          ["Type", "Publication draft"],
          ["Updated", "Just now"],
        ],
        save: "Save changes",
      },
      publish: {
        breadcrumb: "Posts / New Post",
        title: "Share a new way of working, directly from the product",
        formatLabel: "Post format",
        formats: ["ARTICLE", "SLIDES"],
        postTitle: "Make it something to read—or something to see.",
        postBody:
          "Choose the format that fits the idea. Save either as a draft and publish only after a human review.",
        previews: [
          {
            title: "Make the context readable.",
            body: "Publish the reasoning, decisions, and details as an Article people can read at their own pace.",
          },
          {
            title: "Make the key points visible.",
            body: "Turn a shared Canva or Google Slides deck into a visual Post people can scan quickly.",
          },
        ],
        urlLabel: "Public URL",
        url: "renote.app/p/creator-workspace",
        approval: "Human approval",
        draft: "Save draft",
        publish: "Approve & publish",
      },
      profile: {
        label: "PUBLIC PROFILE",
        name: "test uesr",
        handle: "@test",
        bio: "Organizing the work of making and publishing it as durable knowledge.",
        count: "12 Posts",
        posts: [
          ["ARTICLE", "Turn ideas into published work", "5 min read"],
          ["SLIDES", "ReNote Product Update", "18 slides"],
          ["ARTICLE", "Why Projects and Documents are different", "7 min read"],
        ],
        viewAll: "View all Posts",
      },
    },
    workflow: {
      eyebrow: "ONE CONTINUOUS FLOW",
      title: "From the first thought",
      titleEmphasis: "to work completed.",
      lede:
        "Do not begin by reconstructing what happened last time. ReNote keeps the background and the next action together.",
      steps: [
        ["01", "Set the intent in a Project", "Keep deadlines, Tasks, Calendar, and related material in one working context."],
        ["02", "Leave the thread in a Memo", "Capture a thought quickly, then connect it to the relevant Project or Document."],
        ["03", "Resume from the next action", "Open Home, see where the work stopped, and move without searching for context."],
        ["04", "Turn completion into knowledge", "Keep outcomes in Documents and publish only what a human chooses to share."],
      ],
    },
    memoFlow: {
      eyebrow: "MEMO, WITH CONTEXT",
      title: "A memo becomes",
      titleEmphasis: "a place to resume.",
      lede: "Connect one captured line to its purpose, deadline, and next action. As you scroll, a fragment becomes working context.",
      cards: [
        ["CAPTURE", "Catch the thought first.", "In a conversation or on the move, start with one line. Organize it when the moment is right.", "Today 09:42 · Quick Memo"],
        ["CONNECT", "Attach it to the Project.", "Connect the memo to ‘Autumn release’ so the reason stays beside the work.", "Project · Autumn release"],
        ["RESUME", "Make the next move explicit.", "Add a Task and deadline, and Home shows exactly where to pick up next time.", "Next action · Review the flow"],
        ["COMPLETE", "Leave completed work useful.", "Move the conclusion into a Document so the decision remains available after completion.", "Document · Navigation decision"],
      ],
    },
    capabilities: {
      eyebrow: "BUILT FOR REAL WORK",
      title: "Not more features.",
      titleEmphasis: "A connected way of working.",
      lede:
        "Every surface passes the context forward, so organizing, editing, and publishing never become isolated experiences.",
      items: [
        ["Project workspace", "Combine boards, work, and Documents to move one shared objective forward.", "PROJECT", ["Switch between list and board", "Make project ownership explicit", "Keep every outcome in its Project"]],
        ["Documents", "Keep drafts, decisions, and knowledge as an editable source of truth connected to Projects.", "DOCUMENT", ["Keep the Project relationship", "Distinguish drafts from published work", "Trace edits and source lineage"]],
        ["Article + Slides", "Publish Markdown articles and shared Canva or Google Slides decks as clearly labeled Posts.", "POST", ["Label ARTICLE and SLIDES clearly", "Embed decks from shared URLs", "Add every publication to Posts"]],
        ["Public Profile", "Collect your bio and published Posts on one public URL that is ready to share.", "PROFILE", ["Show published Posts only", "Unify articles and slides in one timeline", "Share one personal URL"]],
        ["Human approval", "Separate saving from publishing with explicit review, revision, and approval.", "CONTROL", ["Keep drafts private", "Review the body before approval", "Trace publications back to their source"]],
        ["Portable knowledge", "Stay compatible with Notion and keep Documents portable as Markdown instead of trapping organizational knowledge.", "CONNECT", ["Sync with Notion", "Export Documents as Markdown", "Avoid product lock-in"]],
      ],
    },
    publishing: {
      eyebrow: "PUBLISH IN YOUR FORMAT",
      title: "Words and slides.",
      titleEmphasis: "One timeline.",
      lede:
        "Not every idea should look the same. Keep reading-first and visual Posts distinct while building one coherent Profile.",
      formats: [
        ["ARTICLE", "Go deep with Markdown", "Publish knowledge, decisions, and stories as readable long-form Posts."],
        ["SLIDES", "Communicate visually", "Turn shared Canva, Google Slides, or public PDF links into presentation-first Posts."],
      ],
      note: "Both formats follow the same safe path: draft → review → human approval → public URL.",
      cta: "Read what people are writing",
    },
    principles: {
      eyebrow: "DESIGNED WITH BOUNDARIES",
      title: "Trustworthy boundaries",
      titleEmphasis: "before convenience.",
      items: [
        ["Humans decide what publishes", "Saving and public release stay separate, so the final decision is never ambiguous."],
        ["Private work stays private", "Profiles expose published Posts only. Projects and internal work remain outside the public API."],
        ["The source stays durable", "Documents remain the editable source behind Posts, preserving traceability after publication."],
      ],
    },
    finalCta: {
      eyebrow: "FROM WORK TO PUBLISHED WORK",
      title: "Shape the next idea",
      titleEmphasis: "for the world to see.",
      body:
        "Create a Project, develop the Document, and publish the Post by human decision. Turn today’s work into tomorrow’s body of work.",
      primary: "Start free",
      secondary: "View posts",
      footnote: "Project · Document · Human approval · Public Profile",
    },
    footer: {
      description:
        "A creator workspace connecting the context of making with the Profile people see.",
      groups: [
        {
          title: "Product",
          links: [
            ["Product", "#product"],
            ["Workflow", "#workflow"],
            ["Publishing", "#publishing"],
          ],
        },
        {
          title: "Explore",
          links: [
            ["View posts", "/posts"],
            ["Sign in", "/login"],
            ["Start free", "/login?next=%2Fdashboard"],
          ],
        },
        {
          title: "Legal",
          links: [
            ["Privacy", "/privacy"],
            ["Terms", "/terms"],
            ["Contact", "/contact"],
          ],
        },
      ],
      copyright: "© 2026 ReNote",
      closing: "Make the work worth remembering.",
    },
  },
}
