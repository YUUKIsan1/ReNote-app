# Issue #46 の確認結果

2026-12-27。開始時の基準: integration/prod-phase2 / 154df55。作業中に統合された起動時ロックを含む 4386081 を取り込んで追加検証。SQL・Workers API・外部依存・lockfile の変更なし。

## 確認コマンド

Node.js 22.23.5、pnpm 10.28.1、frozen lockfile で実施。

| コマンド | 結果 |
| --- | --- |
| `bin/check` | 成功（33 tests、harness） |
| `bin/check frontend` | 成功（harness・lint・build） |
| `pnpm -C frontend test:documents` | 成功（352 tests） |
| `pnpm -C frontend test:pwa` | 成功（114 tests） |
| `pnpm -C frontend test:quick-memo` | 成功（8 tests） |
| `pnpm -C frontend lint --max-warnings=0` | 成功（警告なし） |
| `pnpm -C frontend build` | 成功 |
| `pnpm -C frontend test:share` | 成功（26 tests） |
| `pnpm -C frontend test:auth` | 成功（36 tests） |
| `pnpm -C frontend test:observability` | 成功（18 tests） |
| `pnpm -C frontend test:project` | 成功（299 tests） |
| `pnpm -C frontend test:create-fab` | 成功（22 tests） |
| `pnpm -C frontend exec tsc --noEmit -p tsconfig.sw.json` | 成功 |
| `git diff --check` | 成功 |

macOS の一時ディレクトリが symlink の場合、既存の Project 再読み込みテストで require cache が消えない。基準ブランチでも同じ6件の失敗を再現し、`TMPDIR=/private/tmp` で基準・変更後とも成功した。テストの期待値は変更していない。

## 受け入れ条件

| 条件 | 確認結果 |
| --- | --- |
| manifest の GET /share と既存設定維持 | テスト成功、実際の manifest に追加。既存項目の差分なし |
| Android のインストール済み PWA の共有メニュー | 実機未確認。GET /share の画面表示・初期値はブラウザーで確認 |
| 危険な URL・認証情報付き URL・HTML | 整形/保存/UIテスト成功。external_url に入れずプレーンテキストとして扱う |
| メモ/タスク保存と outbox | ブラウザーから既存作成関数→ローカル API fixture→完了表示を確認。オフライン保存→送信待ち表示も確認 |
| 未ログインとログイン復帰 | proxy/画面テスト成功。ブラウザーで next のクエリ保持とセッション復帰後の同一内容を確認 |
| オフラインで共有内容を維持 | SW 制御中にネットワーク切断→クエリ付き共有→画面表示→outbox保存を確認 |
| 起動時ロック対象 | 実際の lockablePath で対象であることをテスト。PINでロックを設定し、ブラウザーで共有内容と保存操作の非表示、解除後の同一内容復帰を確認 |
| Referer・Sentry・ログ | /share と /login の no-referrer/private no-store を実レスポンスで確認。Sentry request/navigation/fetch のクエリ除去テスト成功。新規の本文ログ/計測なし |
| 共有内容を SW に残さない | 実 CacheStorage のキーは /share のみ。本文に架空共有テキストを含まない。HTML/RSC分離・redirect拒否・旧preload無効化をテスト |
| 一覧から取り込みダイアログ | capability 有効時のみ表示し、/documents/new?format=sheet&import=1 で既存ダイアログを自動表示。ブラウザーで確認 |
| 既存スプシ取り込みを維持 | parser/上限/追記/置き換え/数式保護/往復互換の既存テストを保持。ブラウザーでも貼り付け→プレビュー→新規シートへの適用を確認 |
| モバイル | 375px/320px で share/一覧/取り込みダイアログの横スクロールなし。新規保存操作・取り込み入口は44px以上。共有画面で FAB が重ならない |
| SQL変更なし | SQL・Workers API・shared の差分なし |

## 確認の範囲

ブラウザー検証は production build と架空アカウント・ローカル API fixture を使用した。実 Supabase のメール/Google 認証、実データの永続化、本番配信基盤のアクセスログ、Android の OS 共有メニューは未確認。iOS の共有メニュー、ファイル/画像共有、xlsx の直接読込、外部 URL の内容取得は対象外。

## セキュリティ

owner 固定と保存直前照合、URL検証、入力上限、二重送信、private cache、クエリ/Referer/観測データを確認した。DB/RLS/GRANT、公開API、CORS/OAuth連携の変更はなく、それらの追加権限検査は対象外。新しい依存・管理 credential は追加していない。

## スクリーンショット

すべて架空の内容を使用。

| 画面 | 375px | 320px |
| --- | --- | --- |
| 共有保存 | [画像](share-375.png) | [画像](share-320.png) |
| ドキュメント一覧 | [画像](documents-375.png) | [画像](documents-320.png) |
| 取り込みダイアログ | [画像](import-375.png) | [画像](import-320.png) |

[共有保存のロック画面（375px）](share-locked-375.png)
