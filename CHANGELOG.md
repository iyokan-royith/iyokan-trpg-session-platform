# Changelog

本書は公開ベータの変更履歴です。spec のバージョンは `src/protocol/schemas.ts` の `SPEC_VERSION` を唯一の定義元とし、OpenAPI と events spec に同じ値を生成します。0.x の間は破壊的変更があり得ます。

## 0.1.0 — 2026-11-27

### B1a — 公開サーバ用プロファイル
- `SERVER_PROFILE=public` を追加。部屋数・画像総量・画像形式/内容・画像サイズの公開用制限と API 専用配信を提供。

### B3 — 信頼性修正
- チャット送信中に次の入力が消える競合を修正。
- マップ矢印移動の先行表示を修正。CI では E2E を最大 1 回再試行。

### B1b — 部屋寿命・管理削除・IP レート制限
- public の空室 TTL を 10 分、作成からの最大寿命を 24 時間に設定し、終了 30 分前に `room.expiring` を配信。概要と snapshot に `expiresAt` を含める。
- `DELETE /api/admin/rooms/{roomId}` を追加。`ADMIN_KEY` は 32 文字以上、Authorization Bearer のみ。未設定時は 404。
- 部屋作成・WebSocket 接続・画像 upload に IP 単位の制限、429 と `Retry-After` を追加。selfhost の既定では無効。
- IP 信頼元は既定で接続元。`CLIENT_IP_HEADER` を指定した場合のみ前段ヘッダを利用。
