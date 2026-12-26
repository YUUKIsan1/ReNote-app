# 共有保存と表の取り込み入口

## 目的と範囲
Issue #46。Android の Web Share Target と、ドキュメント一覧から既存スプシ取り込みへの入口を追加する。統合先は integration/prod-phase2。SQL・Workers API・依存関係は変更しない。

## 実装
- GET /share の本文なし画面枠。サーバーで searchParams を読まず、ブラウザーで整形後に画面の state へ取り込み、history.state を維持した replaceState でクエリを消す。未ログイン時は元のクエリ付き next でログインへ案内する。
- title 200、text 10,000、url 2,048 文字を上限とする。改行・タブ以外の制御文字を除去し、http(s) かつ認証情報なしの URL だけ external_url に使う。不正 URL もプレーンテキストには残す。切り詰めは画面に通知する。
- メモ本文とタスク名は編集可能。既存 createMemo / createTask / outbox を使用し、表示時の owner を保存時にも照合する。同期 ref で二重送信を防ぎ、保存完了と送信待ちを区別する。アカウントが変わった画面からは送信しない。
- /share は通常の保護画面のまま。起動時ロックが統合された 4386081 を取り込み、実際の境界でロック中非表示・保存操作の遮断・解除後の共有内容復帰を確認する。shellless / 公開 allowlist には加えない。共有画面では既存の focused route 判定で FAB を隠し、保存ボタンとの重なりを防ぐ。
- SW は共有用 handler で query/hash/Referer/Next のナビゲーション state を除去して画面枠だけを取得する。HTML/RSC を分けた固定キーに正常な画面枠だけ保存する。redirect は保存せず、認証先への復帰には元の next を使う。navigation preload は raw query の別取得を防ぐため無効にする。他ルートのキャッシュ分類は維持する。ログイン済みオンライン時と SW 更新・再接続時に clean shell の取得を促し、初回共有の前に準備する。既存登録の preload も activate で無効化する。
- /share と next に内容を持つ /login は private, no-store / no-referrer。Sentry は既存 scrub を利用し query を残さない。本文・URL をログや計測に渡さず、外部コンテンツの取得もしない。
- SheetCreateLink に初期取り込み用フラグを追加し既存の account capability 判定をそのまま再利用する。import=1 を新規画面のダイアログ初期状態へ渡し、準備完了後のみ表示する。パーサー、上限、追記、置き換え、数式保護は変更しない。

## 検証
入力整形、URL拒否、初期値、長さと制御文字、保存 payload、二重送信、失敗時保持、owner変更、ログイン復帰、SW の取得先・キー・レスポンス・offline fallback、Sentry、取り込み入口を検証する。既存 documents / PWA / quick-memo を維持し、指定チェックと 375px / 320px の画面確認を実施する。実端末 Android の共有選択と実 Supabase 認証は確認限界として明記する。

## セキュリティ確認
認証・owner固定・入力・URL・観測データ・キャッシュを対象とする。新規公開API、DB/RLS/GRANT、OAuth/CORSの変更、外部依存や管理 credential の追加はない。ローカル UI テストの架空セッションを実認証の検証として扱わない。
