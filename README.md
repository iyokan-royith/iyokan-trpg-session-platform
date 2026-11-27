# TRPG セッション基盤（公開ベータ）

サーバ（REST + WebSocket）と UI を分離した、TRPG オンラインセッション用基盤です。公開ベータ（spec 0.1.0。0.x の間は破壊的変更があり得ます。[`CHANGELOG.md`](CHANGELOG.md)）で、試用の公開サーバとセルフデプロイの 2 通りで使えます。ボイス・ビデオは扱いません。UI は `clients/standalone/index.html`（単独クライアント、通称おてほん）の 1 つだけで、サーバに同梱の別 UI はありません（2026-11-27 に削除。[`docs/DECISIONS.md`](docs/DECISIONS.md)）。進捗と確定仕様は [`PROGRESS.md`](PROGRESS.md) / [`docs/CONCEPT.md`](docs/CONCEPT.md) を参照してください。

## 使い方は 2 通り

1. **試用の公開サーバ（API のみ）**: 運営者が置く試験用のサーバです。**予告なく停止・変更・削除され、部屋やデータが消えることがあり、無保証**です。公開サーバの URL は未定で、このリポジトリには書いていません。サーバは API だけを配り（`GET /` は 404）、画面（おてほん）は別に静的配布された版か手元の `clients/standalone/index.html` を開き、サーバのアドレス欄（または `?server=` クエリ）に公開サーバの URL を入れて使います。公開サーバは部屋数・画像量・寿命（空室 10 分・作成から最大 24 時間）などに上限があります。重要な記録は必ず「控え・OBS」から JSON を保存してください。利用条件は [`docs/terms.html`](docs/terms.html)（利用規約・免責）、[`docs/privacy.html`](docs/privacy.html)（サーバに何が残るか）、連絡先は [`docs/contact.html`](docs/contact.html)。
2. **セルフデプロイ**: 自分のマシンやサーバで `npm start`（または Docker Compose / systemd）を動かします。既定ではサーバが `GET /` で画面も配ります。手順と環境変数は [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md)。

### サーバの設定: `SERVER_PROFILE`

環境変数 `SERVER_PROFILE`（`selfhost` または `public`）で既定値の組を選びます。個別の環境変数で上書きでき、不正な値は起動時にエラーで止まります。

- **`selfhost`（既定）**: 従来のセルフホスト向け挙動。画面を `/` で配る、空室 30 分で破棄、作成からの期限なし、IP 単位のレート制限・部屋数・全体画像バイト上限は無効/無制限、1 枚 20 MiB・1 部屋 200 MiB、PNG / JPEG / GIF / WebP / SVG を許可（宣言の Content-Type を信頼）。ただしroom state・各要素数・チャット/参加者履歴・WS message size/frequency・画像metadata件数・同時upload読み込みには上限があります。
- **`public`**: 公開サーバ用。API のみ、空室 10 分・最大 24 時間（終了 30 分前に `room.expiring`）、20 部屋、画像は WebP / JPEG のみ（先頭バイトで検査。SVG は不可）、1 枚 10 MiB・1 部屋 100 MiB・全体 1.2 GiB、IP ごとのレート制限、管理鍵 `ADMIN_KEY` による部屋の削除（`DELETE /api/admin/rooms/{roomId}`）。state・WS・metadata件数・同時uploadの上限も適用します。

両profileの追加資源設定と既定値は [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md) を参照してください。画像容量判定はrequest body読込前に行われる場合があり、容量不足時には既に保存された同一hashの再送も `STORAGE_FULL` で拒否され得ます。publicの20部屋・floor(1.2 GiB)既定は変更していません。

環境変数の全一覧と既定値は [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md) を参照してください。

## 文書

- [`docs/CLIENT-GUIDE.md`](docs/CLIENT-GUIDE.md): 独立クライアントを作る人向けの実装ガイド（認証・ロール・REST/WS の流れ・エラー処理）
- [`llms.txt`](llms.txt): AI 向けの入口（spec と文書の索引）
- [`spec/openapi.json`](spec/openapi.json) / [`spec/events.json`](spec/events.json): REST と WebSocket の正本（`src/protocol/` から生成）
- [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md): セルフデプロイ（プロファイル、環境変数、Docker Compose、systemd）
- [`docs/DEPLOY-PUBLIC.md`](docs/DEPLOY-PUBLIC.md): 公開サーバと静的配布（Pages）の構築手順書（運営者向け）、[`docs/OWNER-CHECKLIST.md`](docs/OWNER-CHECKLIST.md): 運営者の作業チェックリスト
- [`docs/LOAD-TEST.md`](docs/LOAD-TEST.md): 公開プロファイルの負荷試験（上限値の最終判断は保留中）
- [`CHANGELOG.md`](CHANGELOG.md): 変更履歴と spec の変更一覧
- [`docs/terms.html`](docs/terms.html) / [`docs/privacy.html`](docs/privacy.html) / [`docs/contact.html`](docs/contact.html): 利用規約・保持データ・連絡先（連絡先メールは未記入）

## 必要環境

- Node.js 22 以上（`package.json` の `engines`。開発・CI・Docker は Node 26）
- npm
- E2E を行う場合は Playwright 用 Chromium（下記参照）

## 起動（セルフデプロイ）

```sh
npm install
npm start
# 公開用の設定で試す場合: SERVER_PROFILE=public npm start
```

起動すると端末に `open: http://…` の URL が（localhost・LAN・VPN の分）表示されます。ブラウザでそのどれかを開くと、サーバが `GET /` で単独クライアントを配ります（配るのは `/` と `/index.html` だけ。`Cache-Control: no-cache`）。サーバのアドレス欄の初期値は開いたページの origin です。既定ポートは 8787（環境変数 `PORT`）。配る HTML を差し替えたいときは `CLIENT_FILE`、配らないときは `SERVE_CLIENT=false`（`public` では API のみ）。サーバは部屋と画像をメモリ上だけで保持します。

サーバを経由せず `clients/standalone/index.html` を直接開いても使えます（file://。サーバのアドレス欄の初期値は `http://localhost:8787`。サーバは別途 `npm start`）。サーバ配信版と file:// 版は同じ部屋に同時に入れます。

**他の PC から入る人がいるなら、`localhost` ではなく LAN / VPN のアドレスで部屋を作ってください。** 招待リンクは、部屋を作ったときに開いていたページのアドレスで作られます（`localhost` で作ると他の PC では開けません）。LAN からの接続は OS のファイアウォールで止まることがあります（[`docs/KNOWN-ISSUES.md`](docs/KNOWN-ISSUES.md) V011）。

## 遊び方

1. 部屋名と BCDice システムを選んで「部屋を作る」を押します。
2. 自分は GM のリンクで入室し、PL と観戦者には各リンクを別途配ります。アカウント登録はありません。
3. GM / PL はチャット、BCDice コマンド、キャラクター、マップ上の駒・パネルを利用できます。観戦は読み取り専用です。
4. チャットの「秘話」と「シークレットダイス」は表示上の配慮です。詳細は「重要な制約」を読んでください。

画像は GM・PL がアップロードできます（観戦は不可。`selfhost` の既定は 1枚20 MiB・部屋合計200 MiBまで、`public` は 10 MiB・100 MiB。人ごとの上限は無し）。おてほんは画像をアップロード前に WebP（できなければ JPEG）へ変換します（GIF・SVG は変換しません。入口のチェックで切れます）。サーバが拒否したときは理由を表示します。背景画像・前景画像は GM のマップ設定から設定します（下の「背景と前景」）。画像、駒、パネル、キャラクター、チャットは接続中の参加者間で同期されます。ココフォリア形式のキャラクター JSON は取り込めます。

## 単独クライアント（おてほん）

`clients/standalone/index.html` は、HTTP と WebSocket だけで動く 1 ファイルのクライアントです（ビルド不要・外部依存なし。`spec/` だけを根拠に書いています）。サーバから `GET /` で開くか、ファイルをダブルクリックして開き（file://）サーバのアドレスを入力して使います。招待リンクは開いたページ自身を指します。計画と spec の不足は [`docs/STANDALONE-PLAN.md`](docs/STANDALONE-PLAN.md)、進捗は [`PROGRESS.md`](PROGRESS.md)。

使える機能:

- **部屋と参加**（終了予告: 期限のあるサーバでは、ヘッダーに部屋の終了時刻と控えを促す表示が出ます）: 部屋作成（名前・BCDice システム検索）、GM / PL / 観戦の招待リンク、再接続、参加者一覧、部屋名・システムの変更（GM）。入口に「作った部屋」の一覧（このブラウザの localStorage。招待トークンも残るので、共用 PC では「一覧から消す」を使ってください）。
- **チャット**: タブ（GM が追加・改名・削除）、発言者の選択、文字色、秘話、シークレットダイス、BCDice 結果、`dice.roll`、未読。秘話・シークレットは画面が隠すだけです（通信上は全員に届きます）。
- **キャラクター**: ステータス・パラメータ・メモ・チャットパレット・画像、ココフォリア JSON の取り込み。
- **マップ**: 背景・前景・グリッド、駒・パネル（ドラッグ・矢印キー・ズーム・パン・ロック・重なり順）。
  - **背景と前景**（2026-11-27 に意味を決め直しました）: **背景（`background`）は盤面より後ろで、マップの表示領域（画面）全体に広がる画像**です。ズーム・パンには動かず、縦横比を保ったまま中央基準で表示領域を覆い、盤面の外に置いた駒の後ろにも見えます。**前景（`foreground`）は盤面（幅×高さのマス）に表示する画像**で、グリッドと駒がその上に重なります。前景は縦横比を保ち、GM のマップ設定で「全体を収める（余白あり）」（`foregroundFit: contain`、省略時）か「盤面を埋める（はみ出しは切る）」（`cover`）を選び、余白・切り取りをどちら寄せにするかの基準点（中央・上下左右・四隅の 3×3、`foregroundAnchor`、省略時は中央）を選びます。通常画面と OBS で同じ描き方です。以前の `foregroundRect`（前景の範囲指定）は廃止しました。
  - **駒とキャラクターは 1 対 1** です（サーバが守ります）。すべての駒は必ず 1 人のキャラクターに紐づき（`characterId` 必須）、キャラクターは駒を 0 または 1 個だけ持ちます（2 個目の `piece.add` は `CONFLICT`、存在しないキャラは `NOT_FOUND`、`characterId` の付け替えは駒を持たないキャラにだけ可、`PUT /state` で違反する state は 400）。駒を置くのはキャラクターカードの「駒を置く」で、駒があるカードは「駒へ移動」「駒を下げる」（キャラクターは残ります）。キャラクターを削除すると駒も消えます。右クリック・Delete は「盤面から下げる」です。
- **控えと復元**: サーバの部屋はメモリ上だけです。ヘッダーの「控え・OBS」から **JSON を書き出し**（画像込み・招待トークンは入りません。全員可）、**この部屋を控えで置き換え**（GM）できます。GM のブラウザは **IndexedDB に自動で控え**ます（状態が変わって 2 秒後、続けて変わっても 10 秒で保存。ヘッダーに「控え: 保存済み」等が出ます）。入口の「4. 控えから復元」で、JSON ファイルまたは IndexedDB の控えから**新しい部屋**を作って画像ごと戻せます（元の部屋の ID・招待トークンは引き継がず、参加者 ID が変わるので**過去の秘話は復元後は誰にも表示されません**）。部屋が終了した画面（4404/4410/1001）にも復元へのリンクが出ます。壊れた JSON・画像の欠落・画像の改変は、エラーで止まり部屋は作られません。**file:// で開いたこのファイルの IndexedDB は、サーバから配られる同じ画面（`http://…`）の IndexedDB とは別の領域**で、互いの控えは見えません（持ち運ぶときは JSON ファイル）。削除した旧同梱 UI の形式（`format` なし）の JSON も読めます。
  - **旧控えの移行**: 控えファイルの `version` は 2 です（2026-11-27〜）。version 1 の控え（と `format` なしの旧形式。IndexedDB に残る旧控えを含む）は、読み込むときに新形式へ入れ替えます: 旧の背景（盤面いっぱいの画像）→ 新の前景（`cover`・中央）、旧の前景 → 新の背景、`foregroundRect` は捨てます。駒は、キャラ無し・存在しないキャラを指すものを同じ位置・大きさ・画像・ラベル（→ 文字）のパネルに変換し、同じキャラの駒が複数あれば `z` が最大の 1 個だけ残して他をパネルにします。変換した件数は復元の前（概要）と後（「復元しました」）に表示されます。規則の全文は [`docs/STANDALONE-PLAN.md`](docs/STANDALONE-PLAN.md) の G32。
- **OBS 観戦表示**: 同じ `index.html` に `?view=obs` を付けて開くと、背景が透明な観戦専用の表示になります（操作 UI なし。秘話は出さず、シークレットは「シークレットダイス」と表示）。**観戦トークン**で開きます。URL は GM 画面の「控え・OBS」ダイアログの「OBS 用 URL」か、部屋作成・復元の直後の招待欄で作れます（作った部屋の記録が無い部屋では、観戦の招待リンクを貼り付けると URL ができます）。形は `index.html?view=obs&server=http://localhost:8787&room=<部屋ID>&token=<観戦トークン>` で、`&map=0`（マップ全体）・`&chat=0`・`&bg=0`・`&grid=0`・`&pieces=0`・`&panels=0`・`&fg=0` で隠せ、`&chatbg=0` でチャットの下地を無くし、`&lines=N` でチャットの最大行数（既定 30）を決めます。OBS のブラウザソースの URL 欄に貼ってください（「ローカルファイル」指定はクエリを受けない可能性があります。実際の OBS では未確認）。OBS 表示も観戦者として参加者一覧に `OBS` の名前で出ます。

## テスト

```sh
npm test
npm run typecheck
npx playwright install chromium   # 初回のみ
npm run test:e2e
npm run test:e2e -- e2e/standalone-chat.spec.mjs   # spec を指定して単体で実行
```

`npm run test:e2e` は空きローカルポートを選び、実サーバ（`npm start`）と Chromium を起動します。単独クライアントを file:// で開いて検査します。

- `standalone-chat`: 部屋作成・招待入室・チャット・ダイス・秘話・シークレットダイス・タブ・再接続・seq 欠番の取り直し。
- `standalone-characters`: 部屋名・システム変更、PL のキャラ作成と画像、ステータス増減、キャラ発言、チャットパレット、ココフォリア JSON の取り込み、観戦者の編集不可。
- `standalone-map`: マップ設定（背景・前景・グリッド）、駒（キャラごとに 1 個・駒を下げる・駒へ移動）・パネルの追加/編集/削除、ドラッグ・矢印キー・スナップ、ズーム・パン、ロック、盤面外への配置（座標は `GET /state` でも照合）。
- `standalone-backup-obs`: JSON の実ダウンロード（招待トークン非包含）と別の新しい部屋への復元（画像バイト一致）、IndexedDB 控えからの復元、壊れた JSON のエラー、部屋終了の案内、`?view=obs` の透過・描画・秘話の非表示・操作 UI なし。
- `standalone-foreground`: 背景が表示領域全体（cover・中央・ズームパンに追従せず盤面外の駒の後ろにも見える）、前景が盤面に縦横比を保って収まる/埋まる（縦長・横長の実 PNG × contain/cover × 基準点 9 通りの描画位置を数値で照合）、全ロールと OBS への同期、描画順（前景 < グリッド < 駒）、駒と 1 対 1（UI と、実サーバへ直接送った 2 個目・キャラ無し・付け替え・`PUT /state` 違反の拒否）。
- `standalone-legacy-backup`: 旧形式（version 1）の控えの移行（背景/前景の入れ替え・駒のパネル変換・件数表示。ファイル・`format` なし・IndexedDB の旧控え・部屋の上書き）。
- `standalone-css-color`: 受信した色が CSS 宣言を注入できないこと。
- `standalone-beta-notices`: 公開プロファイルの専用サーバに対する画像の WebP / JPEG 変換（JPEG への切り替えを含む）、SVG 拒否（415）の案内、終了時刻の表示と `room.expiring` の表示。
- `standalone-pages-public`: 静的配信した Pages 版から、別の公開 API サーバへ接続できること（`?server=` を含む）。
- `standalone-served`: サーバが `GET /` と `/index.html` だけで単独クライアントを配ること、サーバ配信版でサーバ欄の初期値が origin・招待リンクが開いたページ基準になること、サーバ配信版と file:// 版の相互運用。

スクリーンショットは、環境変数 `STANDALONE_SHOT_DIR` にディレクトリを指定したときだけ、`standalone-map`・`standalone-backup-obs`・`standalone-foreground` がそこへ出力します（追跡対象の画面証跡はありません）。

現在（2026-11-27 実測、Node 26）の `npm test` は単体・統合 70 件が成功。ブラウザ E2E は `e2e/` に 10 本の spec があります（件数は `npm run test:e2e` の出力を見てください）。独立監査は [`docs/AUDIT-v0-final.md`](docs/AUDIT-v0-final.md)（削除前の同梱 UI に対する記録）。OBS ソフト実機、ココフォリア実ルームからのコピー出力は未検証です。既知の制約と再検証条件は [`docs/KNOWN-ISSUES.md`](docs/KNOWN-ISSUES.md) に記録しています。

## 重要な制約

- 部屋の正本はサーバのメモリだけです。サーバ再起動、最後の参加者が抜けて TTL が経過、またはプロセス終了で部屋は消えます。長期保管にはブラウザ控えか JSON エクスポートを使ってください。
- **秘匿性はありません。** `secret` / `to` のフラグや本文はサーバから全クライアントへ配布されます。画面上の非表示は UI の規則にすぎず、暗号化・アクセス制御・改ざん防止ではありません。信頼できる内輪でのみ利用してください。
- `selfhost`（既定）には部屋数・画像総量・レート制限がなく、内輪での利用向けです。インターネットへ公開するときは `SERVER_PROFILE=public`、HTTPS の前段、ファイアウォール、ログにクエリ（`?token=`）を残さない設定が要ります（[`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md)、[`docs/DEPLOY-PUBLIC.md`](docs/DEPLOY-PUBLIC.md)）。公開サーバは試用で、予告なく消え、無保証です。2 GB 級の VPS に上限値が収まるかは未確定です（[`docs/LOAD-TEST.md`](docs/LOAD-TEST.md)）。
- 画像配布はサーバ経由です。P2P 配布、アカウント、シーン切替は未実装です。
- 招待リンクには権限トークンが含まれます。リンクを公開画面・ログ・スクリーンショットに出さず、意図した相手にだけ配ってください。

## ライセンス

MIT
