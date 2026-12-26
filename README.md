# ReNote

ReNote はプロジェクト、タスク、予定、ドキュメント、メモをまとめて扱えるアプリです。

開発に参加する方は [変更の提出方法](CONTRIBUTING.md) を確認してください。通常の PR の宛先は `integration/prod-phase2` です。

## ローカルでの確認

Node.js 22.23.5 と pnpm 10.28.1 を使用します。ルートのワークスペースには frontend と workers-api が含まれます。

```sh
pnpm install --frozen-lockfile --ignore-scripts
bin/check
bin/check-workers
pnpm -C frontend build
pnpm -C frontend dev
```

フロントエンドは localhost のポート3000で起動します。ログインとAPI接続には別途サービス設定が必要です。Google カレンダー連携では、Google に登録したコールバックと Worker のリダイレクト設定を各環境で一致させてください。

## 検証環境へのデプロイ

Workers は、対象の変更が `integration/prod-phase2` にマージされると、検査の成功後に GitHub の `staging` 環境のシークレットを使って検証環境（STG）にのみ自動デプロイされます。対象ファイルは [STG デプロイのワークフロー](.github/workflows/deploy-workers-staging.yml) の `paths` を参照してください。本番環境へのデプロイ権限や設定はこのリポジトリに含めません。

## 認可とデータベース

認可テストは**破棄可能な専用のローカル PostgreSQL 16** を使用します。テストはスキーマを作り直すため、データの入った DB を指定しないでください。作成したテスト用 DB の接続先を `AUTHZ_TEST_DATABASE_URL` に設定して `pnpm -C workers-api test:authz` を実行します。CI では SQL の更新・権限の検査と PostgreSQL 17 のスキーマ比較も行います。

## デザイン

```sh
pnpm --dir melta-ui install --frozen-lockfile --ignore-scripts
pnpm --dir melta-ui design:ci
pnpm --dir melta-ui test:mcp
```

[デザイン契約](melta-ui/DESIGN.md) と [Liquid Glass の利用範囲](frontend/vendor/liquid-glass/README.md) を参照してください。各同梱ライブラリのライセンスと著作権表示を保持してください。
