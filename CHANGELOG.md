# Changelog

## Unreleased

### 公開サーバの接続数・`GET /state` の同時数の上限
- 公開サーバ（`SERVER_PROFILE=public`）で、`GET /state` と WebSocket の同時数に上限を足しました。セルフホストの既定は無効で、従来どおりです。設定の一覧は `docs/SELF-HOSTING.md` です。
  - WebSocket の同時接続数（IP ごと 10・部屋ごと 200。`MAX_WS_CONNECTIONS_PER_IP`・`MAX_WS_CONNECTIONS_PER_ROOM`）。超過は Upgrade 前の `RATE_LIMITED` (HTTP 429、`Retry-After: 5`)。数えるのは認証できた接続だけで、無効なトークンや存在しない部屋への接続は枠を使わず、従来どおり close コードで断られます。
  - `GET /state` の同時送出数（全体 4・IP ごと 2）と送出期限（30 秒）（`MAX_CONCURRENT_STATE_RESPONSES`・`MAX_CONCURRENT_STATE_RESPONSES_PER_IP`・`STATE_RESPONSE_TIMEOUT_MS`）。超過は `SERVER_FULL` (HTTP 503、`Retry-After: 1`)。期限までに書き終わらない応答は接続ごと切ります。
- 守る範囲の限界: これらはメモリ全体の上限を保証しません。`GET /state` の枠（全体 4）は、IP を 2 つ使うだけで占有でき（IP ごとの上限 2 のため）、その間は他の利用者の `GET /state` が 503 になります。期限（30 秒）で枠は空きますが、占有は繰り返せます。WebSocket で読まずに送信待ちを溜める接続への対策（送信待ちの予算・停滞切断）は、この変更に含みません。

### Node.js
- Node.js 26 系は 26.15.1 以上を必須にしました（`package.json` の `engines`、`.nvmrc`、`docs/DEPLOY-PUBLIC.md` の導入例）。26.15.0 以前は `JSON.parse()` の脆弱性（CVE-2026-143945、Critical）の対象で、このサーバは外から届く JSON を解釈するため影響を受けます。22 系・24 系は対象外です。26 系で動かしている場合は 26.15.1 以上に上げて再起動してください。Docker は `node:26-bookworm-slim` を取り直して再ビルドしてください。

### 配信用オーバーレイの見本
- OBS のブラウザソースに重ねる配信画面の見本を 3 つ追加しました（`clients/examples/`）: 字幕風（`overlay-subtitle.html`）、ステータス風（`overlay-status.html`）、ノベルゲーム風（`overlay-novel.html`）。公開仕様（OpenAPI・events・`docs/CLIENT-GUIDE.md`）だけで書いた HTML 1 ファイルずつで、背景は透明、推奨サイズは 1920×1080 です。接続先は URL の query（`server`・`room`・`token`）で受け取るため、観戦用の招待リンクの `?` 以降をそのまま付け替えて使えます。秘話とシークレットダイスは表示せず、観戦用以外のトークンでは何も表示しません。
- `clients/examples/README.md` に、使い方・見た目の変え方・読んでいるイベント・AI に改造してもらう例を載せました。見本の写真は `node scripts/capture-overlay-images.mjs` で作ります。
- GitHub Pages では `examples/overlay-*.html` として配ります（`scripts/build-pages.mjs`）。
- E2E 試験（`e2e/overlay-examples.spec.mjs`）を追加しました。履歴（snapshot）に含まれる秘話・シークレットが、表示の移り変わりの途中を含めて画面に出ないことも確かめます。
- 見本は、接続後に追加されたキャラクターの顔画像も表示します（`state.images` は接続中に更新されないため、64 桁の hex なら取得を試みます）。https のページから http のサーバを指定したときは、接続せずに理由と対処を表示します。

### 画面の配布（GitHub Pages）
- Pages のトップを、公開サーバで試す人向けの紹介ページ（`site/index.html`）にしました。付属の画面は `/app/` に移りました。規約類（`terms.html`・`privacy.html`・`contact.html`）はトップと同じ階層のままで、`/app/` の画面からは `../terms.html` などで届きます。ソースの画面（`clients/standalone/index.html`）を `file://` や `npm start` で開く場合の動作は変わりません。
- 以前の公開 URL（トップが画面だった頃）で作った招待リンクは、トップを開くと query と hash を保ったまま `/app/` へ移ります。対象は `server`・`room`・`token`・`restore`・`view` のいずれかを含む場合です。これらを含まないトップは紹介ページを表示します。新しく作る招待リンクは `/app/` を指します。
- 紹介ページに OGP / X カード用のメタ情報と画像（1200×630）を付けました。画像 URL は環境変数 `PAGES_URL`（Actions では `actions/configure-pages` の `base_url`）で絶対 URL になります。`/app/` には説明文と `noindex` を付け、SNS カードは付けません（URL に招待トークンが入るため）。
- 紹介ページ用の画像は `node scripts/capture-site-images.mjs` で作ります。付属の画面でデモの部屋を作って撮影し、`site/assets/` に書き出します。
- README の「公開サーバで遊ぶ」を紹介ページへの案内に更新しました。

## 1.0.0-beta.20261202 — 2026-12-02

公開ベータの最初の版です。以下のサーバの上限や寿命の数値は、各設定の既定値です。多くは環境変数で変更できますが、プロトコルで決まっている上限は超えられません。変更できる項目は `docs/SELF-HOSTING.md` にあります。

### 公開サーバ向けの設定
- `SERVER_PROFILE=public` で、インターネットに公開する試用サーバ向けの既定値になります。画面は配らず API だけを提供し（`GET /` は 404）、部屋は同時に 20 まで、画像は WebP と JPEG だけを受け付けます（先頭のバイトで中身を検査、SVG は不可）。画像は 1 枚 10 MiB、1 部屋 100 MiB、サーバ全体で 1 GiB までです。環境変数の一覧は `docs/SELF-HOSTING.md` にあります。
- 部屋の寿命: 公開向けの設定では、全員が退出して 10 分、または作成から 24 時間で部屋が終了します。終了の 30 分前に `room.expiring` を配り、部屋の概要と `snapshot` に終了時刻 `expiresAt` を含めます。
- 運営者用の部屋削除 `DELETE /api/admin/rooms/{roomId}` を追加しました。`ADMIN_KEY`（32 文字以上）を `Authorization: Bearer` で渡します。`ADMIN_KEY` を設定していないサーバでは 404 を返します。
- 部屋の作成・WebSocket 接続・画像アップロードに、接続元 IP ごとの回数制限を追加しました。超えると 429 と `Retry-After` を返します。自分で立てるサーバの既定（`selfhost`）では無効です。接続元 IP は既定で接続してきた相手のアドレスを使い、`CLIENT_IP_HEADER` を指定した場合だけ前段のプロキシが付けるヘッダを使います。

### 部屋の状態と通信の上限
- 部屋の状態の大きさに上限を設けました（`selfhost` 64 MiB、`public` 16 MiB）。キャラクター・駒・パネルは各 500、タブ 32、メッセージ 5000、キャラクターの `ext` は 16 KiB までです。
- 部屋の参加者は、接続中と切断済みを合わせて 500 人までです。上限に達すると `STATE_LIMIT` を返してから WebSocket を close code 4429 で閉じます。
- WebSocket のメッセージは 1 件 1 MiB までです。公開向けの設定では、1 接続あたり毎秒 30 件（一時的に 60 件）までに制限します。
- 画像の登録数は 1 部屋 1000 件、サーバ全体で 20000 件までです。画像アップロードの同時受け付けは、サーバ全体で 8 件、IP ごとに 2 件までです。
- 画像の容量は本文を受け取る前に確保します。そのため容量が足りないときは、すでに登録済みの画像と同じものを送り直しても拒否されることがあります。

### 付属の画面（`clients/standalone/index.html`）
- 画像はアップロード前に WebP（品質 0.86）に変換し、ブラウザが WebP を作れないときは JPEG（0.88）にします。GIF と SVG は変換せずに送ります。入口の「画像をアップロード前に WebP / JPEG に変換する」で変換を止められます（自分で立てたサーバで PNG などを受け付けている場合向け）。変換に失敗したときは理由を表示し、送りません。
- サーバが拒否したときは、エラーコードごとの日本語の案内（`UNSUPPORTED_IMAGE`・`SERVER_FULL`・`STORAGE_FULL`・`RATE_LIMITED`・`PAYLOAD_TOO_LARGE` など）にサーバのメッセージを添えて表示します。
- 部屋に終了時刻があるときは、ヘッダーに終了時刻と、「控え・OBS」から控えを保存するよう促す案内を表示します。
- チャットの送信中に次の入力が消えることがある問題と、マップの駒を矢印キーで動かしたときの表示の問題を直しました。

### 画面の配布（GitHub Pages）
- `node scripts/build-pages.mjs` が `dist/pages/` に、付属の画面の複製（`index.html`）と `terms.html`・`privacy.html`・`contact.html` を出力します。複製した画面だけ、既定の接続先 `DEFAULT_SERVER` を公開 API の URL に置き換えます。Pages 自身のアドレスは API として扱いません。公開 API の URL は環境変数 `PAGES_API_URL`（`https://` のオリジン）で渡します。GitHub Actions ではリポジトリ変数 `PAGES_API_URL` を使い、未登録なら生成を止めます。接続先は画面の入力欄や `?server=` でも指定できます。`?server=` の値は、このページを配信したサーバ・保存済みの接続先・既定値と同じとき以外は、入口画面で「接続する／やめる」の確認を出し、承認するまで通信も保存もしません（承認すると保存済みの値より優先されます）。
- 規約類のページを追加しました: `docs/terms.html`（利用規約・免責）、`docs/privacy.html`（サーバに何が残るか）、`docs/contact.html`（連絡先）。

### 配備と CI
- `Dockerfile`・`compose.yaml`・`.dockerignore` を追加しました。`npm start` でサーバを起動します。既定ではホストの `127.0.0.1` にだけ公開し、永続ボリュームはありません（状態はメモリだけに置きます）。`SERVER_PROFILE`・`ADMIN_KEY`・`CLIENT_IP_HEADER` などは環境変数で渡します。
- systemd の設定例 `systemd/trpg-session.service.example` を追加しました。使う前に環境に合わせて見直してください。
- `.github/workflows/ci.yml` は `npm ci`、`npm test`、`npm run typecheck`、Chromium の導入、`npm run test:e2e` を実行します。Node は `.nvmrc`（26.12.1）に従い、E2E は失敗したときに 1 回まで再試行します。
- `.github/workflows/pages.yml` は `main` への push と手動実行で `scripts/build-pages.mjs` を実行し、`dist/pages` を GitHub Pages に配備します。
- 負荷試験の再現手順 `tools/load-public/` を追加しました。公開向けの設定で 20 部屋・画像の総量上限・BCDice の全システムを対象に、Docker のメモリ上限を付けて試験します。

### 文書
- 追加: `docs/USER-GUIDE.md`（付属の画面の使い方）、`docs/SELF-HOSTING.md`（自分でサーバを立てる方法と環境変数）、`docs/DEPLOY-PUBLIC.md`・`docs/OWNER-CHECKLIST.md`（公開サーバを運営する人向け）、`docs/CLIENT-GUIDE.md`（画面を自作する人向けの実装ガイド）、`docs/DEVELOPMENT.md`（開発とテスト）、`llms.txt`（AI 向けの入口）。

### 互換性
- Node.js 22 で `import { DynamicLoader } from 'bcdice'` が失敗する問題を、default import を使う形に変えて直しました（`src/server/bcdice.ts`）。

## spec の変更（1.0.0-beta.20261202）

spec の定義は `src/protocol/` にあり、`spec/openapi.json`・`spec/events.json` はそこから生成します。バージョンは `src/protocol/schemas.ts` の `SPEC_VERSION`、WebSocket の `protocolVersion` は 1 です。

### エンドポイント
| 追加・変更 | 内容 |
|---|---|
| `DELETE /api/admin/rooms/{roomId}`（`deleteRoom`） | 運営者用の部屋削除。認証は `Authorization: Bearer` のみ（クエリでは渡せない）。成功は 200 `{ok: true}`、鍵が無い・一致しない場合は 401、部屋が無い場合は 404。サーバに `ADMIN_KEY` が無ければどの入力にも 404。接続中の WebSocket は close code 4410（reason `room destroyed (admin)`）で閉じる。 |
| `POST /api/rooms` | 応答に 429（`RATE_LIMITED`）・503（`SERVER_FULL`）を追加。 |
| `POST /api/rooms/{roomId}/images` | 応答に 415（`UNSUPPORTED_IMAGE`）・429（`RATE_LIMITED`）・503（`STORAGE_FULL` など）を追加。 |
| `GET /api/rooms/{roomId}/ws` | 接続の切り替え前に 429（`RATE_LIMITED`、`Retry-After` 付き）を返すことがある。ブラウザの WebSocket API からは本文が見えず、接続失敗になる。 |

### イベント・項目
- イベント `room.expiring`: `{ expiresAt: number }`（終了時刻、epoch ms）。公開向けの設定では終了の 30 分前（`ROOM_EXPIRY_WARNING_MS`）に配る。state には載らない。
- `expiresAt`: `snapshot` と `GET /api/rooms/{roomId}`（`RoomSummary`）に任意の項目として追加。最大寿命の無いサーバ（`ROOM_MAX_LIFETIME_MS=0`、`selfhost` の既定）では付かない。
- WebSocket の close code: 4410 の reason は `room destroyed (expired)`・`room destroyed (admin)`・`room destroyed (idle)` など。4429 は参加者数の上限を表し、閉じる前に `STATE_LIMIT` を返す。

### エラーコード（`ErrorCode` への追加分）
| コード | HTTP | 意味 |
|---|---|---|
| `UNSUPPORTED_IMAGE` | 415 | 画像の形式が許可されていない、中身が宣言と違う、または判定できない |
| `SERVER_FULL` | 503 | 同時に存在できる部屋数の上限（満室） |
| `STORAGE_FULL` | 503 | サーバ全体の画像の容量または登録数の上限 |
| `RATE_LIMITED` | 429 | IP ごとの作成・WebSocket 接続・アップロードの回数制限、または同時アップロード数の上限。`Retry-After` の秒数だけ待つ |
| `STATE_LIMIT` | 413 | 部屋の状態・各一覧の上限、または部屋内の画像の登録数の上限。WebSocket の参加者数の上限でも返す |

これ以前からあるコード: `BAD_REQUEST`・`UNAUTHORIZED`・`FORBIDDEN`・`NOT_FOUND`・`CONFLICT`・`NOT_DICE`・`PAYLOAD_TOO_LARGE`・`INTERNAL`。

---

> バージョンは SemVer です。互換性が壊れる変更ではメジャーバージョンを上げます。ベータの間は `1.0.0-beta.YYYYMMDD` の形で版を出します。
