# 開発とテスト

このリポジトリを手元で動かし、変更を試す人向けの手引きです。サーバの設定は [`SELF-HOSTING.md`](SELF-HOSTING.md)、プロトコルは `spec/` と [`CLIENT-GUIDE.md`](CLIENT-GUIDE.md) を参照してください。

## 必要なもの

- Node.js 22 以上（`package.json` の `engines`。CI と Docker は Node 26）
- npm
- E2E を行う場合は Playwright 用の Chromium

## 起動

```sh
npm install
npm start
```

`SERVER_PROFILE=public npm start` で、公開サーバ用の設定を試せます。

## テスト

変更を確認するときは、まず単体・統合テストと型検査を実行します。画面や参加者の操作に関わる変更では、続けて E2E も実行してください。

```sh
npm test
npm run typecheck
npx playwright install chromium   # Chromium がまだない場合
npm run test:e2e
```

- `npm test`: `test/` の単体・統合テスト
- `npm run typecheck`: TypeScript の型検査
- `npm run test:e2e`: 実サーバと Chromium を起動し、付属の画面を `file://` で開いて検査します。

失敗した場合は、出力にあるテスト名や対象領域を手掛かりに該当テストを確認し、E2E は個別 spec に絞って再実行できます。

```sh
npm run test:e2e -- e2e/standalone-map.spec.mjs
```

E2E の spec は `e2e/` にあります。たとえば `standalone-chat` はチャット、`standalone-map` はマップ操作、`standalone-backup-obs` は控えと OBS 表示、`standalone-served` はサーバ配信画面の接続を確認します。詳しい検査内容は各 spec を参照してください。

画面の見た目を確認したいときは、環境変数 `STANDALONE_SHOT_DIR` にディレクトリを指定します。`standalone-map`・`standalone-backup-obs`・`standalone-foreground` が、そこへスクリーンショットを出力します。

## 既知の制約

既知の制約と、再検証の条件は [`KNOWN-ISSUES.md`](KNOWN-ISSUES.md) に記録しています。
