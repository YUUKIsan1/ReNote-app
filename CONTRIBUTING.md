# ReNote に変更を提出する

アプリのコード、SQL 定義、テスト、利用者向けの文書はこのリポジトリで管理します。通常の変更は **`integration/prod-phase2` 宛ての PR** で提出してください。GitHub で既定の `main` が選ばれている場合は、作成前に変更してください。

## 作業を始める

[開発環境](README.md#ローカルでの確認) を準備し、最新の統合ブランチから作業ブランチを作ります。以下は `origin` が `YUUKIsan1/ReNote-app` の場合の例です。フォークから作業する場合は取得元に本体のリモートを指定してください。

```sh
git status --short
git fetch origin integration/prod-phase2
git switch -c fix/example FETCH_HEAD
```

## 提出前に確認する

- 変更の目的を一つに絞り、不具合修正には再発を検出するテストを追加します。
- `bin/check` を実行し、変更に応じてフロントエンドは `bin/check frontend`、Workers は `bin/check-workers` で検証します。[認可テスト](README.md#認可とデータベース) は使い捨てのローカル DB で実行します。
- このリポジトリのコミット、Issue、PR、添付、CI ログは公開されます。個人情報、認証情報、非公開リンク、運用資料、実データを含めず、再現には架空のデータを使います。画像とコミットの作者情報も確認してください。
- push 前に送信先と全コミットを確認し、秘密情報が含まれないか検査します。上の例では `git log origin/integration/prod-phase2..HEAD` と `git diff origin/integration/prod-phase2...HEAD` で確認できます。機密情報が途中のコミットに残っている場合は公開を止めてください。

## PR と CI

PR には変更の目的、確認手順、結果、未確認の範囲を書きます。画面の変更はスマートフォン幅でも確認してください。

| チェック | 実行条件 |
| --- | --- |
| [harness・security](.github/workflows/harness-check.yml) | 全 PR。統合ブランチへのマージに両方の成功が必要 |
| [authz-db](.github/workflows/authz-db.yml) | Workers、共有コードなどの変更 |
| [schema-fingerprint-pg17](.github/workflows/schema-fingerprint-pg17.yml) | SQL、スキーマ検証関連などの変更 |
| [melta-design](.github/workflows/melta-design.yml) | デザイン関連などの変更 |

条件付きジョブは各 workflow の `paths` を参照してください。ルートのロックファイル変更などで複数が起動することがあります。失敗した検査は原因を確認し、修正してからマージします。

統合ブランチへの直接 push、強制 push、ブランチ削除は禁止です。PR の検証は公開できるコードとテストデータだけで完結させ、外部の非公開リポジトリへのアクセス権やデプロイ権限を付けません。本番環境へのデプロイ権限や設定はこのリポジトリに含めません。

## Workers の STG デプロイ

検証環境（STG）へのデプロイ元は、このリポジトリの `integration/prod-phase2` に統一します。[STG デプロイのワークフロー](.github/workflows/deploy-workers-staging.yml) の `paths` に該当する変更をマージすると、マージ後のコミットで `bin/check` と `bin/check-workers` を実行し、両方が成功した場合にのみ自動デプロイします。手動で再実行する場合も同じブランチを使用します。

STG の設定と認証情報は GitHub の `staging` 環境のシークレットで管理し、権限は STG へのデプロイに必要な範囲に限定します。設定値や接続先をコード、PR、ログに記載しないでください。

- 通常配備では `staging` 環境の `STAGING_WRANGLER_CONFIG` を元に一時ファイルを作ります。接続先、データベース・KV の割り当ては稼働中の Worker と照合し、不一致なら配備を止めます。
- Bot・MCP の動作設定は稼働中の STG を正とします。`preflight --preserve-live-flags` が確認済みのフラグだけを、未設定の状態も含めて一時ファイルに反映してから照合します。保存済みのシークレットは書き換えません。稼働側の対象フラグが不正・重複している場合や未確認のフラグで有効状態が異なる場合は配備を止めます。動作モードの切り替えは配備とは別に行ってください。
- 意味検索用の索引と Queue は STG 専用の同名リソースを使い、共通名を staging 環境のシークレット `STAGING_CONTEXT_RESOURCE` に登録します。配備時に AI・索引・Queue の接続を稼働値と照合し、消費設定と索引用の定期実行を一時ファイルに補います。競合した場合は配備を止めます。検索の停止中も削除処理に必要なため、稼働側の接続が残っている間は専用名を保持します。
- 初回の切り替え前とトークン更新時に、管理者は環境の対象ブランチが `integration/prod-phase2` のみであることと、トークンの対象アカウント・権限を確認します。STG 専用の資格情報を使用し、メタデータの確認と Worker の配備に必要な範囲に絞ります。本番やトークン管理の権限は付与しません。
- 別経路での保守が必要な場合は、先に `staging` 環境の変数 `STAGING_DEPLOY_PAUSED` を `true` に設定し、実行中・待機中の配備がなくなるまで待ちます。保守終了後は別経路を停止し、設定の一致を確認してから変数を削除します。保守中の変更は統合ブランチの最新コミットを手動実行して反映します。
- 配備後に `/up` の応答を検査し、Actions の Summary に配備したコミットと検査結果を残します。検査失敗時も配備は完了しているため、状態を確認してから再実行してください。
