# セルフホスティング

このガイドでは、サーバを自分の環境で起動し、身内や仲間と使う方法を説明します。Node.js 22 以上が必要です。`npm start` が `tsx src/server/main.ts` を起動します。インターネットへ公開する運営者は [`DEPLOY-PUBLIC.md`](DEPLOY-PUBLIC.md) を参照してください。

このサーバは単一プロセスで動作し、部屋・招待トークン・チャット・アップロード画像をメモリに保持します。再起動や部屋の終了で、進行中の部屋と画像は失われます。画像の上限は、サーバが使うメモリ量に直結します。複数のサーバを並べて動かす構成には対応していません。

## 画面を開く

`npm start` で起動すると、端末に `open: http://…` の形で、このマシンで開ける URL が表示されます。そのどれかをブラウザで開くと、付属の画面が表示されます。ほかの PC から参加してもらうときは、`localhost` ではなく、ほかの PC からも届くアドレスで画面を開いてから部屋を作ってください。招待リンクは、そのとき開いていたアドレスで作られます。サーバ機のファイアウォールが、ほかの PC からの接続を止めることがあります。

画面のファイル `clients/standalone/index.html` を直接ブラウザで開いて使うこともできます。この場合、画面のサーバ欄に接続先のアドレスを入力してください。

## プロファイルを選ぶ

- **既定: `SERVER_PROFILE=selfhost`**。現在のセルフホスト向け設定です。画面を `/` と `/index.html` で配信し、部屋は 30 分の空室後に終了します。部屋数・合計画像容量・IP 単位のレート制限は既定で無制限です。1 枚 20 MiB、1 部屋 200 MiB。宣言された MIME を信頼し、PNG/JPEG/GIF/WebP/SVG を受け付けます。部屋の状態、履歴、各コレクション数、メッセージサイズ、画像メタデータ数、同時アップロード読み込みには上限があります。接続ごとのメッセージ頻度制限は既定で無効です。必要に応じて明示的に設定してください。
- **公開向け: `SERVER_PROFILE=public`**。API 専用で、`GET /` は 404 になります。空室 10 分、部屋の最長期間 24 時間。部屋作成は 1 時間に 10 回、WebSocket 接続と画像アップロードは各 10 分に 120 回まで。部屋数 20、画像合計 1 GiB、1 枚 10 MiB、1 部屋 100 MiB。画像は WebP/JPEG のみで、実データを検査します。`VERIFY_IMAGE_CONTENT=false` と SVG は使えません。状態、WebSocket、メタデータ数、同時アップロードの既定上限は下表を参照してください。

既定値は `src/server/config.ts` に定義されています。対応する環境変数で変更できますが、値は検証されます。`SERVER_PROFILE=public` を指定すると公開向けの既定値が選ばれます。公開サーバの構築は [`DEPLOY-PUBLIC.md`](DEPLOY-PUBLIC.md) を参照してください。

## Docker Compose

`Dockerfile`、`.dockerignore`、`compose.yaml` をソース一式の隣に置くか、チェックアウトへ追加します。`.env` はアクセス制限し、リポジトリへ登録しないでください。部屋削除用の管理 API を使う場合だけ、管理キーを作成します。

```sh
umask 077
openssl rand -base64 48
```

出力をシークレット管理ツールか権限を制限した `.env` に `ADMIN_KEY=<generated-value>` として保存します。32 文字以上が必要です。未設定なら削除 API は無効になり 404 を返します。公開向け設定で未設定の場合、サーバは警告を出します。

Compose はホスト側の `127.0.0.1:8787` に接続します。ホスト側の公開先は `BIND_ADDRESS`（既定 `127.0.0.1`）と `PUBLISH_PORT`（既定 `8787`）で変更できます。既定のままでは同じマシンからしか届かないため、ほかの PC から参加してもらうときは `BIND_ADDRESS=0.0.0.0` などを指定してください（コンテナ内の待ち受けは常に `0.0.0.0:8787` 固定）。

コンテナへ渡る環境変数は、`compose.yaml` の `environment:` に書かれた `SERVER_PROFILE`・`ADMIN_KEY`・`CLIENT_IP_HEADER`・`SELF_HOST_URL`（と固定の `NODE_ENV`・`HOST`・`PORT`）だけです。`env_file` は指定していないため、`.env` はこれらの `${...}` 展開用です。下の環境変数表のそのほかの変数（`MAX_ROOMS`、`RATE_LIMIT_*` など）を Docker で変えるには、`compose.yaml` の `environment:` に追記してください。追記しない場合は、選んだプロファイルの既定値になります。

セルフホスト設定で起動:

```sh
docker compose up -d --build
```

公開向けの既定値セットで起動します。公開サーバの構築は [`DEPLOY-PUBLIC.md`](DEPLOY-PUBLIC.md) を参照してください。

```sh
SERVER_PROFILE=public PUBLISH_PORT=18787 docker compose up -d --build
```

PowerShell では先に `$env:SERVER_PROFILE='public'` を設定します。`ADMIN_KEY` は環境変数または `.env` でも設定できます。`docker compose down` はサーバを停止し、進行中の部屋と画像を消去します。`restart: unless-stopped` は障害後にプロセスを再起動しますが、メモリ上のデータは復元しません。

## 環境変数

手元で試す場合は、環境変数を追加せずに既定値で起動できます。設定値の一覧は次のとおりです。公開サーバの構築は [`DEPLOY-PUBLIC.md`](DEPLOY-PUBLIC.md) を参照してください。

値は `src/server/config.ts` に基づきます。サイズはバイト、時間はミリ秒です。`MAX_TOTAL_IMAGE_BYTES` と `MAX_ROOMS` の `0` は無制限、レート制限の `*_MAX` の `0` は制限無効を表します。

| 環境変数 | セルフホスト既定値 | 公開向け既定値 | 説明 |
|---|---:|---:|---|
| `SERVER_PROFILE` | `selfhost` | `public` を明示指定 | 既定値セットを選択。`selfhost` または `public` |
| `PORT` | `8787` | `8787` | 待ち受けポート |
| `HOST` | `0.0.0.0` | `0.0.0.0` | 待ち受けアドレス。コンテナ内では `0.0.0.0` にバインドする必要があります |
| `ROOM_IDLE_TTL_MS` | `1800000` | `600000` | 部屋が空になってから破棄するまでの時間 |
| `ROOM_MAX_LIFETIME_MS` | `0` (無制限) | `86400000` | 部屋の絶対存続時間。0 は無効 |
| `ROOM_EXPIRY_WARNING_MS` | `1800000` | `1800000` | 強制終了前に警告する時間 |
| `ADMIN_KEY` | 未設定 | 未設定 | 管理者削除キー。32 文字以上。未設定なら削除エンドポイントは無効 (404) |
| `CLIENT_IP_HEADER` | 未設定 | 未設定 | 信頼するクライアント IP のヘッダー名。接続元ヘッダーを上書きし、Nodeへの直接接続を遮断したプロキシの背後でのみ設定（公開手順はCaddyのX-Real-IP上書きを使用） |
| `RATE_LIMIT_ROOM_CREATE_MAX` | `0` | `10` | 期間あたりの部屋作成回数 |
| `RATE_LIMIT_ROOM_CREATE_WINDOW_MS` | `3600000` | `3600000` | 部屋作成回数を数える期間 |
| `RATE_LIMIT_WS_CONNECT_MAX` | `0` | `120` | 期間あたりの WebSocket 接続数 |
| `RATE_LIMIT_WS_CONNECT_WINDOW_MS` | `600000` | `600000` | WebSocket 接続数を数える期間 |
| `RATE_LIMIT_IMAGE_UPLOAD_MAX` | `0` | `120` | 期間あたりの画像アップロード数 |
| `RATE_LIMIT_IMAGE_UPLOAD_WINDOW_MS` | `600000` | `600000` | 画像アップロード数を数える期間 |
| `MAX_IMAGE_BYTES` | `20971520` | `10485760` | 画像 1 枚の最大サイズ |
| `MAX_ROOM_IMAGE_BYTES` | `209715200` | `104857600` | 1 部屋あたりの画像合計サイズ上限 |
| `MAX_TOTAL_IMAGE_BYTES` | `0` (無制限) | `1073741824` | 全部屋の画像合計サイズ上限 (公開向け既定値は 1 GiB) |
| `MAX_ROOMS` | `0` (無制限) | `20` | 同時に作成できる部屋数 |
| `ALLOWED_IMAGE_TYPES` | `image/png,image/jpeg,image/gif,image/webp,image/svg+xml` | `image/webp,image/jpeg` | 許可する MIME タイプのカンマ区切り一覧。公開向けでは SVG 不可 |
| `VERIFY_IMAGE_CONTENT` | `false` | `true` | 画像の署名と申告 MIME タイプを検証。公開向けでは無効化不可 |
| `SERVE_CLIENT` | `true` | `false` | `/` と `/index.html` で付属クライアントを配信 |
| `CLIENT_FILE` | `clients/standalone/index.html` | 同じ | `SERVE_CLIENT=true` のとき配信するファイル |
| `SELF_HOST_URL` | `https://github.com/iyokan-royith/iyokan-trpg-session-platform` | 同じ | 容量上限エラーに表示する案内 URL |
| `WS_MAX_MESSAGE_BYTES` | `1048576` | `1048576` | WebSocket メッセージの最大サイズ |
| `MAX_JSON_BYTES` | `16777216` | `16777216` | `PUT /state` の JSON 本文の最大サイズ |
| `MAX_ROOM_STATE_BYTES` | `67108864` | `16777216` | シリアライズした部屋状態の最大サイズ |
| `MAX_ROOM_CHARACTERS` | `500` | `500` | 1 部屋あたりのキャラクター数 (プロトコル上限) |
| `MAX_ROOM_PIECES` | `500` | `500` | 1 部屋あたりのピース数 (プロトコル上限) |
| `MAX_ROOM_PANELS` | `500` | `500` | 1 部屋あたりのパネル数 (プロトコル上限) |
| `MAX_ROOM_TABS` | `32` | `32` | 1 部屋あたりのタブ数。最小値 1 |
| `MAX_ROOM_MESSAGES` | `5000` | `5000` | 1 部屋に保持するチャットメッセージ数 |
| `MAX_CHARACTER_EXT_BYTES` | `16384` | `16384` | キャラクターごとのシリアライズ済み `ext` のサイズ |
| `MAX_ROOM_PARTICIPANTS` | `500` | `500` | 接続中の参加者と切断済み参加者履歴の合計 |
| `RATE_LIMIT_WS_MESSAGES_PER_SECOND` | `0` | `30` | 接続ごとの受信 WS メッセージ数/秒。0 は無効 |
| `RATE_LIMIT_WS_BURST` | `0` | `60` | 接続ごとの受信 WS バースト許容量。`RATE_LIMIT_WS_MESSAGES_PER_SECOND` が 1 以上のときは 1 以上が必須（0 だと起動時エラー）。超過が 3 回続くと接続を切るが、10 秒超過が無ければ回数は戻る |
| `MAX_CONCURRENT_IMAGE_UPLOADS` | `8` | `8` | プロセス全体で同時に読み込むアップロード本文数 |
| `MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP` | `2` | `2` | クライアント IP ごとに同時に読み込むアップロード本文数 |
| `WS_STALL_BUFFERED_BYTES` | `0` (無効) | `1048576` | WS の停滞切断の閾値（バイト）。送信待ちがこれを超えたまま `WS_STALL_CHECKS` 周期（死活確認は 30 秒ごと）減らない接続は、pong を返していても切る。実測では、読まない WS 1 本が 16 MiB の部屋で RSS を約 48 MiB 押し上げ、120 秒切られなかった |
| `WS_STALL_CHECKS` | `2` | `2` | 停滞とみなす連続周期数（閾値超えを初めて見た周期は数えない）。`WS_STALL_BUFFERED_BYTES` が 1 以上のときは 1 以上が必須 |
| `MAX_WS_CONNECTIONS_PER_IP` | `0` (無制限) | `10` | クライアント IP ごとの同時 WS 接続数。超過は Upgrade 前に `RATE_LIMITED` (HTTP 429)。プロキシの後ろで `CLIENT_IP_HEADER` が未設定だと全員が同じ IP として数えられる |
| `MAX_WS_CONNECTIONS_PER_ROOM` | `0` (無制限) | `200` | 部屋ごとの同時 WS 接続数（`MAX_ROOM_PARTICIPANTS` とは別）。超過は Upgrade 前に `RATE_LIMITED` (HTTP 429) |
| `WS_SNAPSHOT_BUFFER_BUDGET_BYTES` | `0` (無制限) | `134217728` | WS 接続直後に送る snapshot（全状態）のうち、まだ送り終えていない（OS に渡していない）分の、プロセス全体の合計の上限（バイト。大きさは部屋状態の JSON で見積もる）。超えるときは新しい接続を参加させずに先着順で待たせ、10 秒以内に空かなければ close `1013`（reason `snapshot send budget exhausted`）で閉じる。ほかに送信待ちが無ければ予算より大きい snapshot も送る。送り終えた分と、送り終える前に切れた接続の分はその時点で戻る。公開値は 16 MiB の状態 8 本分（実測では読まない WS 1 本が RSS を約 50 MiB 押し上げたので、約 400 MiB） |
| `MAX_ROOM_IMAGES` | `1000` | `1000` | 1 部屋あたりの画像メタデータ数 |
| `MAX_TOTAL_IMAGES` | `20000` | `20000` | 全部屋の画像メタデータ数 |

不正な値では起動に失敗します。公開向け設定では画像内容の検査を無効にできず、SVG も許可されません。レート制限を有効にするときは対応する時間幅を正の値にしてください。`MAX_ROOM_TABS` は 32 以下です。プロトコル上限と `MAX_CHARACTER_EXT_BYTES` は上限値であり、環境変数で引き上げられません。同時アップロード数は正の値が必要です。

バイト数・件数・同時処理数は別々の上限です。`MAX_IMAGE_BYTES`（1 枚）や `MAX_ROOM_IMAGE_BYTES`（1 部屋の合計）の超過は `PAYLOAD_TOO_LARGE` (HTTP 413)、`MAX_ROOM_IMAGES` 超過は `STATE_LIMIT` (HTTP 413)、`MAX_TOTAL_IMAGES` や合計画像容量の超過は `STORAGE_FULL` (HTTP 503)、部屋数超過は `SERVER_FULL` (HTTP 503) です。同時アップロード上限は `RATE_LIMITED` (HTTP 429、`Retry-After: 1`) になります。WS の同時接続数の上限は Upgrade 前の `RATE_LIMITED` (HTTP 429、`Retry-After: 5`)、停滞切断は close フレームを送らずに接続を切ります（クライアントからは 1006）。部屋状態やコレクションの上限超過は `STATE_LIMIT` (HTTP 413) です。

画像容量はリクエスト本文を読み込む前に確認・確保されます。そのため、保存済みハッシュと同じ画像を再送する場合でも、該当する容量が不足していれば本文を読む前に `STORAGE_FULL` で拒否されることがあります。重複ハッシュでも受け入れ前の容量確認は省略されません。

## URL とアクセスログ

招待リンクには `server`、`room`、`token` の各クエリが含まれます。接続時の WebSocket URL と画像取得 URL にも権限を表す `token` がクエリとして含まれ、REST の GET でも `?token=` による認証が使えます。前段のプロキシなどがリクエスト URL をアクセスログへ記録すると、トークンも記録されることがあります。アクセスログを他人に渡さず、クエリを記録しない設定にしてください。

## メモリと運用上の制約

部屋の状態とアップロード画像はプロセスのメモリに保持され、再起動や部屋の終了で失われます。画像の合計容量上限はメモリ使用量に関わる設定ですが、必要なメモリ量は画像以外の使用量にも左右されます。対応する構成は単一プロセス・単一インスタンスです。複数台に分けて運用することはできません。

## systemd の例

サンプルユニットは `systemd/trpg-session.service.example` にあります。専用の `trpg` ユーザーと `/opt/trpg-session-platform` のチェックアウトを想定し、npm は `/usr/local/bin/npm` にある前提です。異なる場所にインストールした場合は `command -v npm` で確認したパスに `ExecStart` を合わせてください。そこで `npm ci --omit=dev` を実行し、実行時に必要な依存関係が残ることを確認します。ユニットは `package.json` と同じ `npm start` を使います。導入前にパス、所有者、環境変数を確認してください。

例ユニットは公開サーバ向けの値で書かれています。そのまま使うと `SERVER_PROFILE=public`（`GET /` は 404、画像は WebP/JPEG のみ）、`HOST=127.0.0.1`（同じマシンからしか届かない。リバースプロキシ前提）、`PORT=8787` で起動し、[`DEPLOY-PUBLIC.md`](DEPLOY-PUBLIC.md) の Caddy 設定の中継先 `127.0.0.1:8787` とそのままつながります。付属画面を使うセルフホスト用途では、`SERVER_PROFILE`・`HOST`・`PORT` の行を目的に合わせて書き換えます。

`EnvironmentFile=/etc/trpg-session-platform/trpg.env` は `-` 接頭辞がないため、ファイルが無いとサービスは起動しません。`ADMIN_KEY` や `CLIENT_IP_HEADER` などをここへ書きます。最小の手順は次のとおりです（パスは例ユニットのままの場合）。

```sh
sudo useradd --system --home /opt/trpg-session-platform --shell /usr/sbin/nologin trpg
# /opt/trpg-session-platform にチェックアウトし、trpg が読める所有者で npm ci --omit=dev を実行
sudo install -d -m 0750 /etc/trpg-session-platform
sudo install -m 0600 /dev/null /etc/trpg-session-platform/trpg.env
sudo cp systemd/trpg-session.service.example /etc/systemd/system/trpg-session.service
sudo systemctl daemon-reload
sudo systemctl enable --now trpg-session
```

例ユニットは `ProtectSystem=strict` で書き込みを `ReadWritePaths`（`/opt/trpg-session-platform`）に限り、`After=network-online.target` で起動します。配置先が [`DEPLOY-PUBLIC.md`](DEPLOY-PUBLIC.md) のユニット（`/srv/trpg`）と異なるのは、チェックアウトの場所に合わせているためです。公開サーバでは DEPLOY-PUBLIC の手順に従ってください。

## エンドポイントの確認

`selfhost` では `GET /` と `/index.html` が付属画面を配信します。画面ファイルは `CLIENT_FILE` で変更でき、`SERVE_CLIENT=false` で配信を止められます。`public` では設計上 `GET /` は 404 です。API の疎通は `GET /api/systems` で確認し、200 と JSON が返ることを確かめます。
