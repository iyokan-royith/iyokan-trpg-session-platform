# 開発に参加する

開発環境の用意、起動、テストの実行は [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) にまとめています。画面を作る場合は [`docs/CLIENT-GUIDE.md`](docs/CLIENT-GUIDE.md) も参照してください。

## 変更の流れ

1. ブランチを切って変更します。
2. [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) の手順で `npm test` と `npm run typecheck` を通します。画面や参加者の操作に関わる変更では E2E も実行します。
3. Pull Request を作ります。変更の目的、主な変更点、実行したテストと結果を書いてください。

## 変更の大きさ

1 つの Pull Request では 1 つの目的に絞ってください。大きな変更や仕様に関わる変更は、先に Issue で相談してください。

## 秘密情報

実際の卓で使った招待 URL・トークン・鍵・チャット本文・個人情報は、コード、テスト、Issue、Pull Request に含めないでください。脆弱性の報告は [`SECURITY.md`](SECURITY.md) に従ってください。
