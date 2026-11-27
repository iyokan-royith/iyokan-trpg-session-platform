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

### B2 — おてほん（`clients/standalone/index.html`）と Pages 配布
- 画像のアップロード前変換: 既定で WebP（品質 0.86）に変換し、ブラウザが WebP を作れないときは JPEG（0.88）にする。GIF と SVG は変換せずそのまま送る。入口の「画像をアップロード前に WebP / JPEG に変換する」で切れる（セルフホストで PNG などを許可している場合向け）。変換に失敗したときは理由を表示して送らない。
- サーバが拒否した理由の表示: エラーコードごとの日本語の案内（`UNSUPPORTED_IMAGE`・`SERVER_FULL`・`STORAGE_FULL`・`RATE_LIMITED`・`PAYLOAD_TOO_LARGE` ほか）に、サーバの message を添えて表示する。
- 終了予告の表示: snapshot の `expiresAt` と `room.expiring` イベントから、ヘッダーに終了時刻と「控え・OBS から控えを保存する」案内を出す。
- Pages 配布: `node scripts/build-pages.mjs` が `dist/pages/` に `index.html`（おてほんの複製）と `terms.html`・`privacy.html`・`contact.html` を出力する。複製側だけ `DEFAULT_SERVER` を公開 API の URL に置き換え、Pages 自身の origin は API として扱わない。公開 API URL の設定箇所は `scripts/build-pages.mjs` の `endpoint` 1 か所で、現在は `.invalid` の仮置き（実 URL は未定）。接続先は従来どおり入力欄または `?server=` でも指定できる（保存値より `?server=` が優先）。
- 規約類ページ: `docs/terms.html`（利用規約・免責）、`docs/privacy.html`（サーバに何が残るか）、`docs/contact.html`（連絡先。メールは未記入）。

### B3 — CI / Pages ワークフロー
- `.github/workflows/ci.yml`: `npm ci`、`npm test`、`npm run typecheck`、Chromium の導入、`npm run test:e2e`。Node は `.nvmrc`（26.12.1）に従う。
- `.github/workflows/pages.yml`: `main` への push と手動実行で `scripts/build-pages.mjs` を走らせ、`dist/pages` を GitHub Pages に配備する。Pages は静的クライアントの配布だけに使う。

### B4 — 配備と文書
- `Dockerfile`・`compose.yaml`・`.dockerignore`: 実際の `npm start` を起動する。既定は `127.0.0.1` への公開、永続ボリュームなし（状態はメモリのみ）。`SERVER_PROFILE`・`ADMIN_KEY`・`CLIENT_IP_HEADER` などは環境変数で渡す。
- `systemd/trpg-session.service.example`: systemd の例（適用前に見直す前提の例示）。
- 文書: `docs/CLIENT-GUIDE.md`（独立クライアント実装ガイド）、`llms.txt`（AI 向けの入口）、`docs/SELF-HOSTING.md`（プロファイル・環境変数一覧・Docker/systemd）、`docs/DEPLOY-PUBLIC.md`（公開サーバの構築手順書。運営者向け）、`docs/OWNER-CHECKLIST.md`（運営者が行う作業の一覧）。
- 互換性: Node 22 で `import { DynamicLoader } from 'bcdice'` が失敗する問題を、default import 経由に変えて直した（`src/server/bcdice.ts`）。

### B5 — 負荷試験ツール
- `tools/load-public/`: 公開プロファイルの 20 部屋・画像総量上限・BCDice 全システムを対象にした負荷試験の再現手順（Docker のメモリ上限付き）。結果は `docs/LOAD-TEST.md` と `docs/evidence/`。
- 公開サーバの上限値（総画像量など）は、利用者の判断待ちで変更していない。2 GB の VPS に収まるかは未確定。

### F1–F3 — 資源防御（4c2ee11）
- RoomState byte capを追加（selfhost 64 MiB / public 16 MiB）、collectionsをcharacters/pieces/panels=500各、tabs=32、messages=5000に制限。character `ext` は16 KiB。設定はprotocol hard maximaを越えられない。
- 参加者上限500は接続中+切断済み履歴を数える。上限時はWS close 4429、close前に `STATE_LIMIT` reply。
- WS message上限1 MiBに加え、頻度/burstを追加（selfhost 0/0=無効、public 30/秒・burst 60）。
- 画像metadata件数は1000/部屋・20000全体、upload body読込slotは8/process・2/IP。これらはimage byte capsと別制限。
- body読込前の容量予約により、容量不足時は既存hashの再送もbody読込前に拒否され得る。公開既定20部屋・floor(1.2 GiB)総画像byteは当時変更なし（2026-11-28に1 GiBへ変更）。


## spec の変更一覧（0.1.0。利用者向け）

実物は `src/protocol/` と `spec/openapi.json`・`spec/events.json`。バージョンは `SPEC_VERSION`、WebSocket の `protocolVersion` は 1。

### エンドポイント
| 追加・変更 | 内容 |
|---|---|
| `DELETE /api/admin/rooms/{roomId}`（`deleteRoom`） | 運営者用の部屋削除。認証は `Authorization: Bearer <ADMIN_KEY>` のみ（クエリ不可）。200 `{ok: true}`、鍵なし・不一致は 401、部屋なしは 404。サーバに `ADMIN_KEY` が無ければどの入力にも 404。接続中の WS は close 4410（reason `room destroyed (admin)`）で閉じる。 |
| `POST /api/rooms` | 応答に 429（`RATE_LIMITED`）・503（`SERVER_FULL`）を追加。 |
| `POST /api/rooms/{roomId}/images` | 応答に 415（`UNSUPPORTED_IMAGE`）・429（`RATE_LIMITED`）・503（`STORAGE_FULL` など）を追加。 |
| `GET /api/rooms/{roomId}/ws` | Upgrade 前の 429（`RATE_LIMITED`、`Retry-After` 付き）を追加。ブラウザの WebSocket API からは本文が見えず接続失敗になる。 |

### イベント・項目
- イベント `room.expiring`: `{ expiresAt: number }`（終了時刻、epoch ms）。公開プロファイルでは終了の 30 分前（`ROOM_EXPIRY_WARNING_MS`）に配られる。state には載らない。
- `expiresAt`: `snapshot` と `GET /api/rooms/{roomId}`（`RoomSummary`）に任意項目として追加。最大寿命が無いサーバ（`ROOM_MAX_LIFETIME_MS=0`、selfhost の既定）では付かない。
- WebSocket close codes: 4410のreason `room destroyed (expired)`・`room destroyed (admin)`・`room destroyed (idle)`などに加え、4429は参加者履歴上限を示す。4429 close前に `STATE_LIMIT` replyを送る。

### エラーコード（`ErrorCode` への追加分）
| コード | HTTP | 意味 |
|---|---|---|
| `UNSUPPORTED_IMAGE` | 415 | 画像の形式が許可されていない・中身が宣言と違う・判定できない |
| `SERVER_FULL` | 503 | 同時に存在できる部屋数の上限（満室） |
| `STORAGE_FULL` | 503 | サーバ全体の画像保存byte上限または画像metadata件数上限 |
| `RATE_LIMITED` | 429 | IP単位の作成/WS接続/upload制限および同時upload slot上限。`Retry-After` の秒数を待つ |
| `STATE_LIMIT` | 413 | RoomState/collection上限、または部屋内画像metadata件数上限。WebSocket参加者履歴上限時にもreplyで使う。 |

追加前から `BAD_REQUEST`・`UNAUTHORIZED`・`FORBIDDEN`・`NOT_FOUND`・`CONFLICT`・`NOT_DICE`・`PAYLOAD_TOO_LARGE`・`INTERNAL` がある。

### 公開プロファイル（`SERVER_PROFILE=public`）の要点
API のみ（`GET /` は 404）、20 部屋、画像は WebP / JPEG のみ（先頭バイトで検査、SVG は不可）、1 枚 10 MiB・1 部屋 100 MiB・全体 1 GiB、空室 10 分・最大 24 時間。環境変数の全一覧は `docs/SELF-HOSTING.md`。
