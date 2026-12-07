# クライアント実装ガイド（spec 1.x）

この文書は `spec/openapi.json`・`spec/events.json` に従ってREST/WSクライアントを実装する開発者向けの手引きです。仕様の規範的な型・制約は各JSONを参照してください。接続先は利用環境に合わせて設定し、特定のサーバURLを決め打ちしないでください。

配信画面の作例として、この仕様だけで書いた OBS 用オーバーレイが [`clients/examples/`](../clients/examples/README.md) にあります（観戦者としての接続、秘話とシークレットダイスのマスク、再接続、部屋の終了表示の実装例）。

## 1. プロトコルの前提と安全境界

- OpenAPI / events のバージョンは **1.0.0-beta.20261202**、WebSocket `protocolVersion` は **1**。互換性が壊れる変更ではメジャーバージョンを上げます。生成物を手編集せず、バージョン差を検査してください。
- 部屋状態の基準となるデータはサーバのメモリ上にあります。プロセス終了・部屋破棄で失われ得ます。クライアント側控えは別途実装が必要です。
- アカウント認証ではなく、部屋作成時の招待 bearer token が権限です。`gm` / `pl` / `spectator` の各トークンは別物です。作成応答に3つ全てが返るので秘密として扱い、URL・ログ・分析イベント・エラー報告に露出させないでください。
- Authorization bearerで認証します。HTTP GETは `?token=` でも認証できます（OpenAPIではOBS・imgタグ向けに説明されていますが、GET全般で許可されます）。WebSocketは必須クエリ `token`。トークン入りURLはアクセスログや履歴に残り得ます。
- 管理削除の `ADMIN_KEY` は部屋トークンと別種の運営秘密鍵です。`DELETE /api/admin/rooms/{roomId}` のみ `Authorization: Bearer ***` を受け付け、クエリtokenは使いません。管理鍵は一般利用者クライアントへ配布せず、環境変数で運営者だけが保持します。
- `secret` と `to` は表示上の機能です。イベント本文を含む全メッセージが観戦者を含む全接続へ配布されます（利用者向けの説明は [USER-GUIDE](USER-GUIDE.md#秘話とシークレットダイス)）。付属画面の表示規則は次のとおりです。秘話は発言者本人と指定宛先だけ表示（GM特例なし）、シークレットは発言者とGMだけ詳細表示し他者には「シークレットダイス」とマスクします。秘話と secret の両方なら秘話規則を先に適用します。独自クライアントで付属画面と同じ見え方にする場合は、この表示規則を実装してください。観戦者向けに表示する場合は、利用者が表示範囲を選べるようにしてください。
- 観戦は読み取り専用として扱います。OpenAPI の `x-roles` があるREST操作と events の説明が根拠です。未定義の権限を類推で拡張しないでください。

## 2. REST エンドポイント

全パスはサーバ origin からの相対パスです。エラーJSONは `{ "error": { "code": ..., "message": ... } }`。要求・応答の厳密なschemaは OpenAPI を参照します。

| メソッド・パス | 認証/用途 |
|---|---|
| `POST /api/rooms` | 認証なし。JSON `{name?,system?}` で作成。応答 `{roomId,tokens:{gm,pl,spectator}}`。作成回数レート制限 429、容量/サーバ状態により413/503等。 |
| `GET /api/rooms/{roomId}` | 各部屋ロール。概要・自分のrole・participants・任意の`expiresAt`。 |
| `GET /api/rooms/{roomId}/state` | 各部屋ロール。`RoomState` 全体を読む。控え/初期同期。 |
| `PUT /api/rooms/{roomId}/state` | GMのみ。`RoomState` 全置換。成功 `{ok:true}`。接続中クライアントに`state.replaced`。413あり。 |
| `POST /api/rooms/{roomId}/images` | GM/PLのみ。許可Content-Type: PNG/JPEG/GIF/WebP/SVG。生バイトを送る。応答はsha256小文字hex、mime、size。1画像/全体上限はspecに数値なし。 |
| `GET /api/rooms/{roomId}/images/{hash}` | 全ロール。`hash` は64桁小文字hex。生バイト、`Cache-Control: immutable`。GETだけ`?token=`可。 |
| `GET /api/rooms/{roomId}/ws` | WS。下記参照。 |
| `GET /api/systems` | 認証なし。`{systems:[{id,name,sortKey?}]}`。部屋作成/変更には選んだsystem文字列を使う。 |
| `DELETE /api/admin/rooms/{roomId}` | 運営者専用。管理鍵はヘッダBearerのみ。鍵未設定なら404、設定済みだが欠落/不正なら401。成功で部屋・画像を解放しWS close 4410 admin。 |

HTTP応答コードは各OpenAPI operationの `responses` が基準です。GET query tokenは実装では全GETで許可され、POST/PUTでは許可されません。

## 3. WebSocket ライフサイクル

接続 `ws(s)://<server>/api/rooms/{roomId}/ws?token=...`。任意 `pid` は前回snapshotの`self.id`、任意`name`は表示名。接続すると暗黙に参加し、直後にsnapshot、以後はeventとreplyを受けます。`hello`は表示名設定でありjoinではありません。

```json
{"type":"chat.send","reqId":"r-1","tabId":"tab-id","speaker":{"kind":"player","name":"Alice"},"text":"こんにちは"}
```

`reqId`は任意ですが、指定したらreplyとの対応に使用します。サーバeventは `{type:"event",seq,event:{...}}`。snapshotのseqを初期値とし、各eventは `seq + 1` の連続値で検査します。欠番・不正JSON・未知形式で状態を推測補修せず、再接続して新snapshotから全状態を置き換えるのが安全です。event更新は完全オブジェクトなので部分マージではなく対象を差し替えます。replyの失敗時は`error.code/message`を利用者へ示します。

再接続には同ロールの参加者idを`pid`で渡せます。保存の粒度（例: タブ単位sessionStorage）はクライアント判断で、別タブ同一人物を同じpidにする仕様はありません。指数バックオフ等を用い、永久再試行は避けます。

- `4401`: 無効トークン。再接続せず資格を確認。
- `4404`: 部屋なし。再接続せず、控えから新規部屋へ復元する案内を出します。
- `4410`: 部屋破棄。reason `room destroyed (expired)` は寿命、`(admin)` は管理削除、`(idle)` は空室TTLによる破棄、無印はその他。
- `4429`: 参加者履歴上限。サーバはclose前に `STATE_LIMIT` replyを送ります。再接続を繰り返さず、参加履歴上限として扱ってください。
- `1001`: サーバ停止。close後の扱いはユーザーに説明し、無条件の再接続ループにしない。
- `1009`: メッセージ過大。ペイロードを小さくします。
- `1013`（reason `slow consumer`）/ `1006`（closeフレームなし）: 受信が追いつかない接続の切断。サーバは送信待ちが溜まりすぎた接続を1013で閉じ、さらに設定（public既定: 送信待ち1 MiB超が死活確認2周期=約60〜90秒減らない）では、pongを返していても予告なしに切ります（クライアントからは1006）。受信を止めずに処理していれば起きません。再接続して新snapshotから置き換えます。
- `1013`（reason `snapshot send budget exhausted`）: 接続直後のsnapshotを、サーバ全体の送信待ちが混んでいて一定時間内に送り出せなかった（設定は SELF-HOSTING.md の `WS_SNAPSHOT_BUFFER_BUDGET_BYTES`）。snapshotの前なので参加者にはなっておらず、`participant.joined` も配られていません。指数バックオフで再接続してください。待っている間は接続が開いたままsnapshotが届かないので、snapshot待ちのタイムアウトはこの待ちより長くしてください。
- WS接続の `429 RATE_LIMITED` はUpgrade前HTTP応答でRetry-Afterあり。接続頻度（IP単位）のほか、同時接続数の上限（IPごと・部屋ごと。`Retry-After: 5`）でも返ります。ブラウザWebSocket APIから本文/ヘッダが読めない場合があり、その場合は単なる接続失敗としてバックオフします。使わない接続（タブ）は閉じてください。

## 4. REST/WS payload の読み方

全項目対応表は `docs/client-guide-coverage.json` にあります。specの規範的な型・制約はOpenAPI/events JSONを参照してください。

- `RoomState` version=1: room,map,characters,pieces,panels,tabs,messages,images。参加者・トークンは含みません。tabsは最低1件。
- `MapState`: width/heightは正数のマス数、x/y/サイズはマス単位。backgroundはズーム・パン非追従で表示領域全体、foregroundは盤面上でグリッド/駒の下。foregroundFitはcontain/cover、anchorは中央/上下左右/四隅の9値。gridSizeは正数だが保存専用、描画に使わない。古いforegroundRectは廃止（PUT/snapshotでは無視、map.updateではBAD_REQUEST）。
- `Piece`: 必須characterId。キャラと駒は1対1、存在しないキャラNOT_FOUND、重複CONFLICT、キャラ削除で駒も削除。label/image省略時の標準表示はキャラ名/画像（なければ名前の頭文字）。座標は盤面外も可。
- 画像の許可形式はREST schema上5種ですが、`src/server/config.ts` の既定値はprofile依存です。`selfhost` は20 MiB/枚、200 MiB/部屋、総量・部屋数無制限、PNG/JPEG/GIF/WebP/SVG、内容検査false。`public` は10 MiB/枚、100 MiB/部屋、総量1 GiB、最大20部屋、WebP/JPEGのみ、先頭バイト検査true。これらは実装config値であり、API spec単独の保証事項とは区別してください。
- 終了時刻のある部屋（最大寿命が設定されたサーバ）では、概要/WS snapshotの`expiresAt`と`room.expiring`で終了時刻を伝えます。イベントは全接続へ終了時刻(epoch ms)を通知し、その時刻に4410 expiredで終了します。状態に保存されません。新規参加者はsnapshot/GET summaryで確認します。

### 控え（クライアント固有形式でありAPI仕様ではない）

クライアント固有のJSON控え v2 は `{format:"trpg-standalone-backup",version:2,exportedAt,state,images:{[sha256]:{mime,data}}}`。dataはbase64画像バイト、招待tokenは含めません。読み込み時に全画像hashを照合（Web Crypto利用不可なら検査を省略する実装のため、完全性保証とは言えません）。保存媒体・頻度・IndexedDB構造は製品独自で、相互運用を要すればJSONファイルを使います。復元順は新部屋作成→全画像POST→PUT /state。途中失敗では部屋が残り得るので明示します。

旧version 1およびformatなし形式をversion 2へ移行: 旧background（盤面画像）→foreground（contain/centerではなく旧見た目優先のcover/center）、旧foreground→background、foregroundRect破棄。キャラなし/不正キャラの駒は位置・大きさ・z・locked・画像・labelを引き継ぐパネルへ。重複キャラ駒は最大zの1個を残し、同zなら配列先頭を残して残りをパネル化。古い部屋/参加者idは新規部屋へ付け替えません。復元した秘話の宛先・authorIdは旧参加者を指すため誰にも表示されず、自分の過去発言判定も変わります。シークレットのGM判定は維持。

## 5. 画像・レート制限・寿命

specで規定されるupload MIMEは5種（上記）。サーバ実装が保持するのはメモリ上のみ。specの`413`/`415`が示す以外のサイズ値を推定しないこと。`ImageMeta.size`はバイト数。`Sha256`は小文字hex64文字。GET画像はhashが変わらない前提のimmutable cache。実装上のprofile別サイズ上限・metadata件数上限・並列upload数は [`SELF-HOSTING.md`](./SELF-HOSTING.md) を参照してください。これらはspec単独が保証する値とは区別します。

部屋作成・画像アップロード・WS接続にはIPごとの429 `RATE_LIMITED` と `Retry-After`（秒）があります。回数はOpenAPIに固定されず、`selfhost` profileでは3種類とも無効、`public` profileでは作成10/時、WS120/10分、画像120/10分/IPです（設定値は `src/server/config.ts`）。上書き可能な環境変数やproxy IP header設定に注意してください。

WebSocketの接続頻度（IP単位429）とは別に、各接続の受信message頻度も制限されます（public 30/秒・burst60、selfhostは無効）。画像metadata件数は1000/部屋・20000全体、upload bodyの同時読込は8/process・2/IPで、画像byte上限とは別です。容量判定/予約がrequest body読込前に行われるため、すでに保存された同一hashの再送も容量不足時にはbody受信前に `STORAGE_FULL` で拒否され得ます。

寿命予告イベントと削除の詳細は上記WS節に記載。アイドルTTLや公開サーバURLはspecで規定されていないため、値を決め打ちしないでください。

## 6. エラー処理

ErrorCode enum（全13）: `BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `NOT_DICE`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_IMAGE`, `SERVER_FULL`, `STORAGE_FULL`, `RATE_LIMITED`, `STATE_LIMIT`, `INTERNAL`. 意味はHTTP status/operation contextとmessageを併せて判断し、未記載のコード意味を捏造しないでください。特に:

- 400 BAD_REQUEST: schema違反・廃止フィールド等。画像アップロードの `Content-Type` が対応する5種（png/jpeg/gif/webp/svg+xml）以外の場合や、エンドポイントに対するメソッド違い（405 ではなく 400）もここに含まれます。
- 401 UNAUTHORIZED: トークン/管理鍵の不正。
- 403 FORBIDDEN: ロール権限なし。
- 404 NOT_FOUND: 部屋/対象なし、または管理鍵機能無効時の隠蔽。
- 409 CONFLICT: 状態競合（例: 同キャラへの2個目の駒）。
- 413 PAYLOAD_TOO_LARGE: アップロードのbyte limitまたは他のpayload size超過。profileごとのbyte値は `docs/SELF-HOSTING.md` にあり、protocol specの数値保証ではなく実装設定です。
- 413 STATE_LIMIT: room-state/collection limit（部屋の画像metadata件数を含む）。WSの参加者履歴上限はclose 4429の前に `STATE_LIMIT` replyとして返されます。
- 415 UNSUPPORTED_IMAGE: `Content-Type` は対応する5種のいずれかだが、そのサーバで許可されていない形式、画像として判別できない、または申告と中身が一致しない場合。5種以外の `Content-Type` は 400 です。
- 429 RATE_LIMITED: Retry-Afterを待って再試行（同時upload上限時は `Retry-After: 1`、WS同時接続数の上限時は `Retry-After: 5`）。
- 503 `SERVER_FULL`: 部屋数上限。`STORAGE_FULL`: サーバ全体の画像bytesまたは画像metadata件数上限。自動再試行の頻度を抑える。
- `NOT_DICE`: dice.rollで不正または非ダイスのときに返る可能性はありますが、厳密な対応はspecで定めていません。messageを表示してください。サーバはイベントループ保護のため、500文字を超える式、および繰り返し接頭辞（`x3`/`repeat3`/`rep3`）の「回数×式の長さ」が2000を超える式を評価しません（実装上の上限でspecの値ではありません）。dice.rollでは `NOT_DICE`、chat.sendでは通常発言のままダイス結果なし（`dice` 無し）になります。

## 7. 実装チェックリスト

1. OpenAPIとeventsのバージョンを検査し、全schemaを厳密にparse。
2. 部屋tokenをロールごとに安全に保存し、管理鍵を一般クライアントから排除。
3. snapshotでstate/participants/self/seqを初期化し、以後eventを連番適用・完全オブジェクト置換。
4. `secret`/`to` は全接続に届く前提で、見せない相手には表示マスクを適用。
5. image hash照合、アップロード形式、エラー、Retry-Afterを扱う。
6. expiryを画面で知らせ、4410/4404時に復元可能性を示す。4429/`STATE_LIMIT`は参加者履歴上限として扱う。
7. versioned backup移行、画像先行再アップロード、参加者ID不一致の注意を実装。
8. protocol型・制約はOpenAPI/eventsに従い、設定可能な資源上限とprofile defaultsは `src/server/config.ts` および `docs/SELF-HOSTING.md` を参照。specだけからruntime値を推測しない。

## 8. 部屋作成リクエスト例

部屋を作成するリクエストの例です。`system` には `GET /api/systems` が返すシステムIDを指定してください。

```http
POST /api/rooms
Content-Type: application/json

{"name":"卓","system":"<GET /api/systems の実在id>"}
```

応答のroomIdと対応するトークンを安全に取得し、GETやWSへ渡してください。

## 9. spec が決めていない挙動

- OpenAPIではGET query tokenの用途を「OBS・imgタグ用」と説明していますが、GET全般で許可されています。クライアントはAuthorization bearerを優先し、query tokenを使う場合はURLがアクセスログや履歴に残り得る点に注意してください。
- `CreateRoomRequest` schemaではnameとsystemは任意です。付属の画面（`clients/standalone/index.html`）には別の入力規則があります。省略時の既定値は推測しないでください。
- `hello`成功後に`participant.updated`が必ず配られる保証、patch配列のマージ規則、タブ削除時の発言扱い、`participant.left`の意味などはspecで不足しています。以下のG1〜G36は、spec が決めていないため自分のクライアントで扱いを決める必要がある点です。付属の画面での扱いを添えた項目は一つの実装例であり、spec の規定ではありません。


### 自分のクライアントで決める点（G1–G36）

- **G1** — 秘話・シークレットダイスを誰に見せるかの規則が spec に無い。spec は「秘匿性は無い（secret/to は全員に配られるフラグ）」としか書かず、UI がどう隠すかは決めていない（GM の扱いなど）。
- **G2** — シークレットダイスの「公開」操作が無い。付属の画面にも無い。spec にコマンド・イベントが無いので実現できない。
- **G3** — `DiceResult.secret` の意味が spec に書かれていない（`ChatMessage.secret` との関係）。
- **G4** — ロールごとの権限表が spec に無い（tab.*・map.update・PUT /state が GM 専用であることは description に断片的にしか無い。`room.update` は「GM のみ」とある）。
- **G5** — `tab.remove` で**そのタブの発言も消える**（サーバ実装で確認済み。`tab.removed` を受けたクライアントも自分の発言リストから捨てる）こと、最後の 1 枚の削除が拒否される（CONFLICT）ことが spec に書かれていない。あわせて、発言は最大 5000 件で、超えると古い順に黙って落ちる（通知なし）ことも spec に無い。付属の画面は同じ規則で状態を畳み、控えの復元前にも「存在しないタブを指す発言」「5000 件超」を弾く。
- **G6** — `participant.left` が「参加者を消す」のか「切断中にする」のかが spec に書かれていない。
- **G7** — 招待 URL の形式が spec に無い。クライアントごとに自由で、付属の画面は `?server=&room=&token=` を使う。
- **G8** — 再接続用 pid の保存先が spec に無い（`?pid=` は前回の snapshot.self.id としか書かれていない）。同じ人が複数タブで入る場合の扱いも不明。
- **G9** — 既定のサーバアドレス（8787）が spec に無い（README にある）。file:// には origin が無いので入力が要る。
- **G10** — サーバが古い発言を知らせずに捨てる（上限 5000）が spec に無い。再接続後の snapshot と手元の履歴が食い違い得る。
- **G11** — `chat.send` の `tabId` に何を入れるかは、`state.tabs[].id`（スキーマ上は Id）であることは読み取れるが、どのタブを既定にするか・タブ削除後の扱いは spec に無い。
- **G12** — `speaker.kind='character'` のとき `characterId` が必須かどうか（スキーマは任意）、`name` がキャラ名と一致する必要があるかが不明。
- **G13** — システム一覧の取得タイミング・既定システムが spec に無い（`system` を省略すると何になるかも不明）。
- **G14** — ココフォリア JSON の取り込み規則（K5）は spec に無く、サーバに取り込み用の入口（REST・コマンド）も無い。
- **G15** — 画像を駒・マップに付ける手順（POST /images → hash を piece.image 等へ）は spec から読み取れるが、`state.images` に載る条件（参照されているメタだけ）が spec に無い。
- **G16** — `hello`（表示名の変更）が `participant.updated` を配ることが spec に書かれていない（reply は `{ok}` だけ）。
- **G17** — `dice.roll` が非ダイスのとき返るエラーコード `NOT_DICE` は ErrorCode にあるが、どのコマンドで返るかは spec に無い（chat.send は非ダイスでも通常発言になる）。
- **G18** — キャラクター系コマンドのロール別権限と `owner` の意味が spec に無い（`character.*` は誰が実行できるか、PL は他人のキャラを触れるか、`owner` の既定値）。
- **G19** — `commands`（チャットパレット）の書式が spec に無い（型は string だけ）。`{ラベル}` の置換規則も無い。
- **G20** — 発言色にキャラ色を使うかどうかが spec に無い（`Character.color` と `chat.send.color` の関係）。
- **G21** — `character.update` の patch のマージ規則が `CharacterPatch` のスキーマだけでは読めない（配列は丸ごと置換か、`ext` は浅い上書きか、`null` は項目削除か）。
- **G22** — キャラの `image`（hash）が `state.images` に載る条件・存在しない hash の扱いが spec に無い（G15 の続き）。画像の削除手段も無く、外したキャラの画像はサーバのメモリに残る。
- **G23** — 座標・大きさの単位が spec に無い（`Piece`/`Panel` の `x,y,width,height`、`MapState.width,height`。すべて `number`）。「マス」とも「px」とも書かれていない。
- **G24** — spec の `MapState.gridSize` はグリッドの基準サイズ（ピクセル）を表し、サーバと付属の画面は描画には使わず保存する。グリッド線は width × height のマスごとに引く。`gridColor` は64文字までの文字列だが、CSS色であるとは定められていない。
- **G25** — `foregroundRect` と `Rect` は廃止。`background` は盤面より後ろの画面全体の画像、`foreground` は盤面（width × height マス）の画像。前景は `foregroundFit`（`contain` / `cover`。省略時 contain）と `foregroundAnchor`（`center` / `top` / `bottom` / `left` / `right` / 四隅。省略時 center）で縦横比を保って当てはめる。古い入力の `foregroundRect` は `PUT /state`・snapshot では無視、`map.update` の patch では `BAD_REQUEST`。
- **G26** — 駒の絵と名前の決め方（`piece.image` と `character.image`、`piece.label` と `character.name` の優先）。駒は必ずキャラに紐づく（`characterId` 必須）。spec の `Piece` の `image`・`label` の説明では、省略時にキャラの画像／名前で描くことを標準的な表示としている。優先順位の細部〔画像が無ければ頭文字を色の地に、名前は label → キャラ名〕は規則として書かれていない。
- **G27** — 駒に出すバー（HP など）がどのステータスかが spec に無い。
- **G28** — 移動の規則（範囲外への扱い、吸着の有無、ドラッグ中の送信頻度、矢印 1 回の距離）が spec に無い。サーバの座標は有限の数なら負値・盤面外も受理する（spec 上は `number`）。
- **G29** — 駒・パネル・マップのロール別権限と `locked` の意味が spec に無い。
- **G30** — `z` の意味（大きいほど前面か、駒とパネルで共通か、重複・負数・小数の扱い）が spec に無い。`PieceInput` の「z 省略時は最前面」の「最前面」が、駒とパネルを通した順かも不明。
- **G31** — 画像の大きさ上限・使える形式の確認方法が spec に数値で無い（413 のレスポンスがあるだけ。許可する Content-Type は 5 種と読み取れる）。
- **G32** — 控えファイルの形式・IndexedDB の構造・自動控えの頻度が spec に無い（spec にあるのは `RoomState` と画像の REST だけ。画像の実体を含む「書き出し」の形式は定めていない）。また (a) `GET /images/{hash}` は spec 上 `application/octet-stream` だが、サーバは保存した `Content-Type`（`image/png` 等）を返す。(b) `GET /state` の `state.images` は「登録済みかつ参照中」の画像だけで、キャラ・駒・パネルへの割り当て直後は載らないことがある（G15・G22 の続き）。(c) `PUT /state` は未登録の画像を参照する state も受け付け、受理後の `state.images` は登録済みの参照画像に絞られる。`room.id` と `createdAt` は流し込み先の部屋のものが残り、`room.name` は state の値に置き換わる。`room.system` は新しい部屋を同じ system で作る場合のため、差異はありません。
- **G33** — 観戦トークンを後から知る手段が無い。招待トークンは部屋作成の応答でしか手に入らず、GM の URL（GM トークン）から観戦トークンは辿れない。`GET /api/rooms/{id}` も `GET /state` もトークンを返さない。
- **G34** — OBS観戦表示の仕様が spec に無い（URL・クエリ・どこまで描くか・チャットの並びと件数）。付属の画面は `index.html?view=obs&server=…&room=…&token=<観戦トークン>` で開き、`map` `chat` `bg` `fg` `grid` `pieces` `panels` `chatbg` `lines` の各パラメータで表示を絞れる（詳細は `docs/USER-GUIDE.md`）。
- **G35** — 読み取り専用の観戦者でも WS 接続すると「参加者」になり、全員の参加者一覧に出る（spec に「見えない接続」が無い）。OBS 表示も `name=OBS` の観戦者として一覧に出る。再読み込みごとに増えるのを避けるため pid を sessionStorage に持つが、OBS のブラウザソースを作り直せば別の参加者になる。
- **G36** — 復元した state の `messages[].authorId` / `to` が指す参加者 id は、新しい部屋では存在しない（参加者 id は部屋ごとに作られ、state に参加者は含まれない）。復元した部屋では、過去の秘話は誰にも見えず（宛先 id が一致しない）、自分の過去発言も「自分のもの」とは判定されない。シークレットは GM にだけ見える（GM の役割で判定するので変わらない）。`PUT /state` が大きすぎるときの上限（413 のレスポンスはあるが数値が無い）も不明。

## 11. Public/selfhost profile の実装設定

| 設定 | selfhost既定 | public既定 |
|---|---:|---:|
| 部屋idle TTL | 30分 | 10分 |
| 作成後の最大寿命 | 0（無期限） | 24時間 |
| 終了予告 | 30分 | 30分 |
| 部屋作成rate limit | 無効 | 10/IP/時 |
| WS接続rate limit | 無効 | 120/IP/10分 |
| 画像upload rate limit | 無効 | 120/IP/10分 |
| 画像1枚上限 | 20 MiB | 10 MiB |
| 部屋内画像上限 | 200 MiB | 100 MiB |
| 全体画像合計 | 無制限 | 1 GiB = 1,073,741,824 bytes |
| 部屋数 | 無制限 | 20 |
| MIME | PNG/JPEG/GIF/WebP/SVG | WebP/JPEG |
| 先頭バイト検査 | false | true（publicでは無効化不可） |
| クライアント配信 | true | false（`/`は404） |
| RoomState byte上限 | 64 MiB | 16 MiB |
| characters / pieces / panels | 500 / 500 / 500 | 500 / 500 / 500 |
| tabs / messages | 32 / 5000 | 32 / 5000 |
| character `ext` byte上限 | 16 KiB | 16 KiB |
| participant履歴（接続中+切断） | 500 | 500 |
| WS message byte上限 | 1 MiB | 1 MiB |
| WS message頻度 / burst | 無効（0 / 0） | 30/秒 / 60 |
| 画像metadata件数（room / total） | 1000 / 20000 | 1000 / 20000 |
| upload同時body read（process / IP） | 8 / 2 | 8 / 2 |
| WS同時接続数（IP / room） | 無制限 / 無制限 | 10 / 200 |
| WS停滞切断（送信待ち閾値 / 減らない周期数） | 無効 | 1 MiB / 2周期（30秒ごと） |

`src/server/config.ts` の `PROFILE_DEFAULTS` による値です。profileは `SERVER_PROFILE=selfhost|public`（既定selfhost）。個別環境変数で上書き可能。追加既定: `PORT=8787`、`HOST=0.0.0.0`、WSメッセージ上限1 MiB、JSON body上限16 MiB（`PUT /state`用）、終了予告30分。publicではSVG許可と内容検査無効化を拒否。管理鍵は任意ですが、設定時は32文字以上です。未設定なら管理削除は404で無効です。`CLIENT_IP_HEADER`未設定でproxy下に置くと、全接続が同一IP扱いとなる警告があります。詳細な環境変数名とHTTP statusは `docs/SELF-HOSTING.md` を参照してください。

## 12. query token の仕様対実装差

`src/server/http.ts` はAuthorization bearerを優先し、REST GETではquery tokenを許可します。GET methodでは `bearer(req,url,true)` を呼ぶため `GET /api/rooms/{roomId}/state?token=...` も認証されます。一方OpenAPIはquery tokenを「OBS・imgタグ用」と例示し、state取得への用途を明示していません。

## 13. schema field coverage の範囲

`docs/client-guide-coverage.json` は全schemaのproperty名、必須/任意、JSON型、enum/const、spec宣言済みの長さ・数値・配列・pattern制約をまとめた機械索引です。各field用途を散文で個別に説明したものではありません。descriptionが無い項目の意味・マージ規則は創作せず、specを基準にしてください。

## 14. 機械網羅インベントリ

各要素の定義・制約は元specが基準です。次の名称は対応表用インベントリ。

### OpenAPI schemas

- Character
- ChatMessage
- ChatTab
- CreateRoomRequest
- CreateRoomResponse
- DiceRand
- DiceResult
- ErrorBody
- ErrorCode
- ErrorResponse
- ForegroundAnchor
- ForegroundFit
- Id
- ImageMeta
- ImageUploadResponse
- MapState
- OkResponse
- Panel
- Param
- Participant
- Piece
- Role
- Room
- RoomState
- RoomSummary
- Sha256
- Speaker
- Status
- SystemInfo
- SystemsResponse

### WebSocket schema definitions

- Character
- CharacterInput
- CharacterPatch
- ChatMessage
- ChatTab
- ClientMessage
- DiceRand
- DiceResult
- ErrorBody
- ErrorCode
- EventMessage
- ForegroundAnchor
- ForegroundFit
- Id
- ImageMeta
- MapPatch
- MapState
- Panel
- PanelInput
- PanelPatch
- Param
- Participant
- Piece
- PieceInput
- PiecePatch
- Reply
- Role
- Room
- RoomEvent
- RoomPatch
- RoomState
- ServerMessage
- Sha256
- SnapshotMessage
- Speaker
- Status
- TabPatch

### Client commands

- hello
- chat.send
- dice.roll
- character.add
- character.update
- character.remove
- piece.add
- piece.update
- piece.remove
- panel.add
- panel.update
- panel.remove
- map.update
- tab.add
- tab.update
- tab.remove
- room.update

### Server events

- chat.message
- character.added
- character.updated
- character.removed
- piece.added
- piece.updated
- piece.removed
- panel.added
- panel.updated
- panel.removed
- map.updated
- tab.added
- tab.updated
- tab.removed
- room.updated
- participant.joined
- participant.left
- participant.updated
- state.replaced
- room.expiring


## 10. 全schemaフィールド辞書

各行はschemaのpropertiesに対応するフィールド単位の説明です。必須/任意は当該schemaのrequired配列、型・制約はschemaの値に基づきます。descriptionがある場合はその文言を保持し、無い項目は推測を避けて意味の範囲を明記しています。参照型・enum・数値/長さ制約・配列items・format/default・union枝は制約欄に記載しています。union枝の判別に必要な識別子がspecに無い場合は枝の値を列挙しています。

| Field path | Field | 要否 | 型 | 日本語の意味 | 制約・枝対応 |
|---|---|---|---|---|---|
| `OpenAPI.Character.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `OpenAPI.Character.name` | `name` | 必須 | `string` | キャラクターの表示名 | minLength=1; maxLength=200 |
| `OpenAPI.Character.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `OpenAPI.Character.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `OpenAPI.Character.status` | `status` | 必須 | `array` | ステータス一覧 | maxItems=200; items=ref Status |
| `OpenAPI.Character.params` | `params` | 必須 | `array` | 文字列パラメータ一覧 | maxItems=200; items=ref Param |
| `OpenAPI.Character.memo` | `memo` | 必須 | `string` | 自由記述メモ | maxLength=50000 |
| `OpenAPI.Character.commands` | `commands` | 必須 | `string` | 改行区切りのチャットパレット | maxLength=50000 |
| `OpenAPI.Character.initiative` | `initiative` | 任意 | `number` | イニシアティブ値 | — |
| `OpenAPI.Character.ext` | `ext` | 必須 | `object` | サーバが解釈しない拡張データ | — |
| `OpenAPI.Character.owner` | `owner` | 任意 | `ref Id` | 所有者の参加者ID（v0では表示用で、権限強制には使わない） | ref=Id |
| `OpenAPI.ChatMessage.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `OpenAPI.ChatMessage.tabId` | `tabId` | 必須 | `ref Id` | 所属チャットタブのID | ref=Id |
| `OpenAPI.ChatMessage.speaker` | `speaker` | 必須 | `ref Speaker` | 発言者の種別・名前・任意キャラクターID | ref=Speaker |
| `OpenAPI.ChatMessage.text` | `text` | 必須 | `string` | 本文または表示テキスト | maxLength=10000 |
| `OpenAPI.ChatMessage.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `OpenAPI.ChatMessage.to` | `to` | 任意 | `array` | 秘話の宛先参加者ID一覧（全員に配信される） | maxItems=100; items=ref Id |
| `OpenAPI.ChatMessage.secret` | `secret` | 任意 | `boolean` | シークレットダイス表示用フラグ（全員に配信される） | — |
| `OpenAPI.ChatMessage.dice` | `dice` | 任意 | `ref DiceResult` | ダイス結果詳細 | ref=DiceResult |
| `OpenAPI.ChatMessage.createdAt` | `createdAt` | 必須 | `integer` | 作成時刻（epochミリ秒） | minimum=-9007199254740991; maximum=9007199254740991 |
| `OpenAPI.ChatMessage.authorId` | `authorId` | 必須 | `ref Id` | 発言者の参加者ID | ref=Id |
| `OpenAPI.ChatTab.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `OpenAPI.ChatTab.name` | `name` | 必須 | `string` | チャットタブの表示名 | minLength=1; maxLength=200 |
| `OpenAPI.CreateRoomRequest.name` | `name` | 任意 | `string` | 作成する部屋の表示名 | maxLength=200 |
| `OpenAPI.CreateRoomRequest.system` | `system` | 任意 | `string` | BCDiceシステムID | minLength=1; maxLength=100 |
| `OpenAPI.CreateRoomResponse.roomId` | `roomId` | 必須 | `ref Id` | 対象部屋のID | ref=Id |
| `OpenAPI.CreateRoomResponse.tokens` | `tokens` | 必須 | `object` | tokensの値 | — |
| `OpenAPI.DiceRand.kind` | `kind` | 必須 | `string` | 種別識別子 | maxLength=50 |
| `OpenAPI.DiceRand.sides` | `sides` | 必須 | `integer` | ダイスの面数 | minimum=-9007199254740991; maximum=9007199254740991 |
| `OpenAPI.DiceRand.value` | `value` | 必須 | `integer` | このダイスの出目 | minimum=-9007199254740991; maximum=9007199254740991 |
| `OpenAPI.DiceResult.system` | `system` | 必須 | `string` | BCDiceシステムID | minLength=1; maxLength=100 |
| `OpenAPI.DiceResult.command` | `command` | 必須 | `string` | 実行したダイスコマンド | maxLength=2000 |
| `OpenAPI.DiceResult.result` | `result` | 必須 | `string` | ダイス結果の表示文字列 | maxLength=10000 |
| `OpenAPI.DiceResult.success` | `success` | 任意 | `boolean` | 成功判定フラグ | — |
| `OpenAPI.DiceResult.failure` | `failure` | 任意 | `boolean` | 失敗判定フラグ | — |
| `OpenAPI.DiceResult.critical` | `critical` | 任意 | `boolean` | クリティカル判定フラグ | — |
| `OpenAPI.DiceResult.fumble` | `fumble` | 任意 | `boolean` | ファンブル判定フラグ | — |
| `OpenAPI.DiceResult.secret` | `secret` | 任意 | `boolean` | シークレットダイス表示用フラグ（全員に配信される） | — |
| `OpenAPI.DiceResult.rands` | `rands` | 任意 | `array` | 個々のダイス出目一覧 | maxItems=1000; items=ref DiceRand |
| `OpenAPI.ErrorBody.code` | `code` | 必須 | `ref ErrorCode` | エラーコード | ref=ErrorCode |
| `OpenAPI.ErrorBody.message` | `message` | 必須 | `string` | エラーまたはチャットの説明文 | — |
| `OpenAPI.ErrorResponse.error` | `error` | 必須 | `ref ErrorBody` | エラー情報オブジェクト | ref=ErrorBody |
| `OpenAPI.ImageMeta.hash` | `hash` | 必須 | `ref Sha256` | 画像のSHA-256識別子 | ref=Sha256 |
| `OpenAPI.ImageMeta.mime` | `mime` | 必須 | `string` | 画像のMIMEタイプ | maxLength=100 |
| `OpenAPI.ImageMeta.size` | `size` | 必須 | `integer` | 画像サイズ（バイト） | minimum=0; maximum=9007199254740991 |
| `OpenAPI.MapState.background` | `background` | 任意 | `ref Sha256` | 画面全体に広がる盤面外背景画像 | ref=Sha256 |
| `OpenAPI.MapState.foreground` | `foreground` | 任意 | `ref Sha256` | 盤面上に重ねる画像 | ref=Sha256 |
| `OpenAPI.MapState.foregroundFit` | `foregroundFit` | 任意 | `ref ForegroundFit` | 前景画像の盤面への当てはめ方法 | ref=ForegroundFit |
| `OpenAPI.MapState.foregroundAnchor` | `foregroundAnchor` | 任意 | `ref ForegroundAnchor` | 前景画像の位置合わせ基準 | ref=ForegroundAnchor |
| `OpenAPI.MapState.gridSize` | `gridSize` | 必須 | `number` | 保存専用のグリッド基準サイズ（ピクセル） | exclusiveMinimum=0 |
| `OpenAPI.MapState.gridColor` | `gridColor` | 任意 | `string` | グリッド線の色 | maxLength=64 |
| `OpenAPI.MapState.showGrid` | `showGrid` | 必須 | `boolean` | グリッド線の表示状態 | — |
| `OpenAPI.MapState.width` | `width` | 必須 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `OpenAPI.MapState.height` | `height` | 必須 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `OpenAPI.OkResponse.ok` | `ok` | 必須 | `boolean` | 処理成功を示す値 | — |
| `OpenAPI.Panel.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `OpenAPI.Panel.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `OpenAPI.Panel.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `OpenAPI.Panel.text` | `text` | 任意 | `string` | 本文または表示テキスト | maxLength=2000 |
| `OpenAPI.Panel.x` | `x` | 必須 | `number` | 盤面上の横座標（マス単位） | — |
| `OpenAPI.Panel.y` | `y` | 必須 | `number` | 盤面上の縦座標（マス単位） | — |
| `OpenAPI.Panel.width` | `width` | 必須 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `OpenAPI.Panel.height` | `height` | 必須 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `OpenAPI.Panel.z` | `z` | 必須 | `number` | 重なり順の値 | — |
| `OpenAPI.Panel.locked` | `locked` | 任意 | `boolean` | 操作ロック状態 | — |
| `OpenAPI.Param.label` | `label` | 必須 | `string` | 表示用ラベル | maxLength=200 |
| `OpenAPI.Param.value` | `value` | 必須 | `string` | パラメータ文字列 | maxLength=2000 |
| `OpenAPI.Participant.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `OpenAPI.Participant.name` | `name` | 必須 | `string` | 参加者の表示名 | minLength=1; maxLength=200 |
| `OpenAPI.Participant.role` | `role` | 必須 | `ref Role` | 参加者ロール | ref=Role |
| `OpenAPI.Participant.connected` | `connected` | 必須 | `boolean` | 接続中かどうか | — |
| `OpenAPI.Piece.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `OpenAPI.Piece.characterId` | `characterId` | 必須 | `ref Id` | 対象キャラクターのID | ref=Id |
| `OpenAPI.Piece.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `OpenAPI.Piece.x` | `x` | 必須 | `number` | 盤面上の横座標（マス単位） | — |
| `OpenAPI.Piece.y` | `y` | 必須 | `number` | 盤面上の縦座標（マス単位） | — |
| `OpenAPI.Piece.width` | `width` | 必須 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `OpenAPI.Piece.height` | `height` | 必須 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `OpenAPI.Piece.z` | `z` | 必須 | `number` | 重なり順の値 | — |
| `OpenAPI.Piece.label` | `label` | 任意 | `string` | 表示用ラベル | maxLength=200 |
| `OpenAPI.Piece.locked` | `locked` | 任意 | `boolean` | 操作ロック状態 | — |
| `OpenAPI.Room.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `OpenAPI.Room.name` | `name` | 必須 | `string` | 部屋の表示名 | maxLength=200 |
| `OpenAPI.Room.system` | `system` | 必須 | `string` | BCDiceシステムID | minLength=1; maxLength=100 |
| `OpenAPI.Room.createdAt` | `createdAt` | 必須 | `integer` | 作成時刻（epochミリ秒） | minimum=-9007199254740991; maximum=9007199254740991 |
| `OpenAPI.RoomState.version` | `version` | 必須 | `number` | 状態データ形式の版 | — |
| `OpenAPI.RoomState.room` | `room` | 必須 | `ref Room` | 部屋情報 | ref=Room |
| `OpenAPI.RoomState.map` | `map` | 必須 | `ref MapState` | マップ設定 | ref=MapState |
| `OpenAPI.RoomState.characters` | `characters` | 必須 | `array` | キャラクター一覧 | items=ref Character |
| `OpenAPI.RoomState.pieces` | `pieces` | 必須 | `array` | キャラクター駒一覧 | items=ref Piece |
| `OpenAPI.RoomState.panels` | `panels` | 必須 | `array` | 自由配置パネル一覧 | items=ref Panel |
| `OpenAPI.RoomState.tabs` | `tabs` | 必須 | `array` | チャットタブ一覧 | minItems=1; items=ref ChatTab |
| `OpenAPI.RoomState.messages` | `messages` | 必須 | `array` | チャット履歴 | items=ref ChatMessage |
| `OpenAPI.RoomState.images` | `images` | 必須 | `array` | 状態から参照されている画像メタデータ | items=ref ImageMeta |
| `OpenAPI.RoomSummary.room` | `room` | 必須 | `ref Room` | 部屋情報 | ref=Room |
| `OpenAPI.RoomSummary.role` | `role` | 必須 | `ref Role` | 参加者ロール | ref=Role |
| `OpenAPI.RoomSummary.participants` | `participants` | 必須 | `array` | 部屋の参加者一覧 | items=ref Participant |
| `OpenAPI.RoomSummary.expiresAt` | `expiresAt` | 任意 | `integer` | 部屋の有効期限（epochミリ秒） | minimum=-9007199254740991; maximum=9007199254740991 |
| `OpenAPI.Speaker.kind` | `kind` | 必須 | `string` | 種別識別子 | enum=character, player |
| `OpenAPI.Speaker.characterId` | `characterId` | 任意 | `ref Id` | 対象キャラクターのID | ref=Id |
| `OpenAPI.Speaker.name` | `name` | 必須 | `string` | 発言者として表示する名前 | minLength=1; maxLength=200 |
| `OpenAPI.Status.label` | `label` | 必須 | `string` | 表示用ラベル | maxLength=200 |
| `OpenAPI.Status.value` | `value` | 必須 | `number` | 現在のステータス値 | — |
| `OpenAPI.Status.max` | `max` | 任意 | `number` | ステータスの最大値 | — |
| `OpenAPI.SystemInfo.id` | `id` | 必須 | `string` | 識別子 | — |
| `OpenAPI.SystemInfo.name` | `name` | 必須 | `string` | システムの表示名 | — |
| `OpenAPI.SystemInfo.sortKey` | `sortKey` | 任意 | `string` | 一覧表示順の並べ替えキー | — |
| `OpenAPI.SystemsResponse.systems` | `systems` | 必須 | `array` | systemsの値 | items=ref SystemInfo |
| `WS.Character.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `WS.Character.name` | `name` | 必須 | `string` | キャラクターの表示名 | minLength=1; maxLength=200 |
| `WS.Character.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `WS.Character.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `WS.Character.status` | `status` | 必須 | `array` | ステータス一覧 | maxItems=200; items=ref Status |
| `WS.Character.params` | `params` | 必須 | `array` | 文字列パラメータ一覧 | maxItems=200; items=ref Param |
| `WS.Character.memo` | `memo` | 必須 | `string` | 自由記述メモ | maxLength=50000 |
| `WS.Character.commands` | `commands` | 必須 | `string` | 改行区切りのチャットパレット | maxLength=50000 |
| `WS.Character.initiative` | `initiative` | 任意 | `number` | イニシアティブ値 | — |
| `WS.Character.ext` | `ext` | 必須 | `object` | サーバが解釈しない拡張データ | — |
| `WS.Character.owner` | `owner` | 任意 | `ref Id` | 所有者の参加者ID（v0では表示用で、権限強制には使わない） | ref=Id |
| `WS.CharacterInput.name` | `name` | 必須 | `string` | キャラクターの表示名 | minLength=1; maxLength=200 |
| `WS.CharacterInput.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `WS.CharacterInput.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `WS.CharacterInput.status` | `status` | 任意 | `array` | ステータス一覧 | maxItems=200; items=ref Status |
| `WS.CharacterInput.params` | `params` | 任意 | `array` | 文字列パラメータ一覧 | maxItems=200; items=ref Param |
| `WS.CharacterInput.memo` | `memo` | 任意 | `string` | 自由記述メモ | maxLength=50000 |
| `WS.CharacterInput.commands` | `commands` | 任意 | `string` | 改行区切りのチャットパレット | maxLength=50000 |
| `WS.CharacterInput.initiative` | `initiative` | 任意 | `number` | イニシアティブ値 | — |
| `WS.CharacterInput.ext` | `ext` | 任意 | `object` | サーバが解釈しない拡張データ | — |
| `WS.CharacterInput.owner` | `owner` | 任意 | `ref Id` | 所有者の参加者ID（v0では表示用で、権限強制には使わない） | ref=Id |
| `WS.CharacterPatch.name` | `name` | 任意 | `string` | キャラクターの表示名 | minLength=1; maxLength=200 |
| `WS.CharacterPatch.image` | `image` | 任意 | `union` | 画像のSHA-256参照 | anyOf枝=#/$defs/Sha256; null |
| `WS.CharacterPatch.color` | `color` | 任意 | `union` | 表示色 | anyOf枝=string; null |
| `WS.CharacterPatch.status` | `status` | 任意 | `array` | ステータス一覧 | maxItems=200; items=ref Status |
| `WS.CharacterPatch.params` | `params` | 任意 | `array` | 文字列パラメータ一覧 | maxItems=200; items=ref Param |
| `WS.CharacterPatch.memo` | `memo` | 任意 | `string` | 自由記述メモ | maxLength=50000 |
| `WS.CharacterPatch.commands` | `commands` | 任意 | `string` | 改行区切りのチャットパレット | maxLength=50000 |
| `WS.CharacterPatch.initiative` | `initiative` | 任意 | `['number', 'null']` | イニシアティブ値 | — |
| `WS.CharacterPatch.ext` | `ext` | 任意 | `object` | サーバが解釈しない拡張データ | — |
| `WS.CharacterPatch.owner` | `owner` | 任意 | `union` | 所有者の参加者ID（v0では表示用で、権限強制には使わない） | anyOf枝=#/$defs/Id; null |
| `WS.ChatMessage.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `WS.ChatMessage.tabId` | `tabId` | 必須 | `ref Id` | 所属チャットタブのID | ref=Id |
| `WS.ChatMessage.speaker` | `speaker` | 必須 | `ref Speaker` | 発言者の種別・名前・任意キャラクターID | ref=Speaker |
| `WS.ChatMessage.text` | `text` | 必須 | `string` | 本文または表示テキスト | maxLength=10000 |
| `WS.ChatMessage.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `WS.ChatMessage.to` | `to` | 任意 | `array` | 秘話の宛先参加者ID一覧（全員に配信される） | maxItems=100; items=ref Id |
| `WS.ChatMessage.secret` | `secret` | 任意 | `boolean` | シークレットダイス表示用フラグ（全員に配信される） | — |
| `WS.ChatMessage.dice` | `dice` | 任意 | `ref DiceResult` | ダイス結果詳細 | ref=DiceResult |
| `WS.ChatMessage.createdAt` | `createdAt` | 必須 | `integer` | 作成時刻（epochミリ秒） | minimum=-9007199254740991; maximum=9007199254740991 |
| `WS.ChatMessage.authorId` | `authorId` | 必須 | `ref Id` | 発言者の参加者ID | ref=Id |
| `WS.ChatTab.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `WS.ChatTab.name` | `name` | 必須 | `string` | チャットタブの表示名 | minLength=1; maxLength=200 |
| `WS.DiceRand.kind` | `kind` | 必須 | `string` | 種別識別子 | maxLength=50 |
| `WS.DiceRand.sides` | `sides` | 必須 | `integer` | ダイスの面数 | minimum=-9007199254740991; maximum=9007199254740991 |
| `WS.DiceRand.value` | `value` | 必須 | `integer` | このダイスの出目 | minimum=-9007199254740991; maximum=9007199254740991 |
| `WS.DiceResult.system` | `system` | 必須 | `string` | BCDiceシステムID | minLength=1; maxLength=100 |
| `WS.DiceResult.command` | `command` | 必須 | `string` | 実行したダイスコマンド | maxLength=2000 |
| `WS.DiceResult.result` | `result` | 必須 | `string` | ダイス結果の表示文字列 | maxLength=10000 |
| `WS.DiceResult.success` | `success` | 任意 | `boolean` | 成功判定フラグ | — |
| `WS.DiceResult.failure` | `failure` | 任意 | `boolean` | 失敗判定フラグ | — |
| `WS.DiceResult.critical` | `critical` | 任意 | `boolean` | クリティカル判定フラグ | — |
| `WS.DiceResult.fumble` | `fumble` | 任意 | `boolean` | ファンブル判定フラグ | — |
| `WS.DiceResult.secret` | `secret` | 任意 | `boolean` | シークレットダイス表示用フラグ（全員に配信される） | — |
| `WS.DiceResult.rands` | `rands` | 任意 | `array` | 個々のダイス出目一覧 | maxItems=1000; items=ref DiceRand |
| `WS.ErrorBody.code` | `code` | 必須 | `ref ErrorCode` | エラーコード | ref=ErrorCode |
| `WS.ErrorBody.message` | `message` | 必須 | `string` | エラーまたはチャットの説明文 | — |
| `WS.EventMessage.type` | `type` | 必須 | `string` | WSメッセージの種別（この枝の識別子） | — |
| `WS.EventMessage.seq` | `seq` | 必須 | `integer` | イベント連番 | maximum=9007199254740991; exclusiveMinimum=0 |
| `WS.EventMessage.event` | `event` | 必須 | `ref RoomEvent` | サーバから配信するイベント本体 | ref=RoomEvent |
| `WS.ImageMeta.hash` | `hash` | 必須 | `ref Sha256` | 画像のSHA-256識別子 | ref=Sha256 |
| `WS.ImageMeta.mime` | `mime` | 必須 | `string` | 画像のMIMEタイプ | maxLength=100 |
| `WS.ImageMeta.size` | `size` | 必須 | `integer` | 画像サイズ（バイト） | minimum=0; maximum=9007199254740991 |
| `WS.MapPatch.background` | `background` | 任意 | `union` | 画面全体に広がる盤面外背景画像 | anyOf枝=#/$defs/Sha256; null |
| `WS.MapPatch.foreground` | `foreground` | 任意 | `union` | 盤面上に重ねる画像 | anyOf枝=#/$defs/Sha256; null |
| `WS.MapPatch.foregroundFit` | `foregroundFit` | 任意 | `union` | 前景画像の盤面への当てはめ方法 | anyOf枝=#/$defs/ForegroundFit; null |
| `WS.MapPatch.foregroundAnchor` | `foregroundAnchor` | 任意 | `union` | 前景画像の位置合わせ基準 | anyOf枝=#/$defs/ForegroundAnchor; null |
| `WS.MapPatch.gridSize` | `gridSize` | 任意 | `number` | 保存専用のグリッド基準サイズ（ピクセル） | exclusiveMinimum=0 |
| `WS.MapPatch.gridColor` | `gridColor` | 任意 | `union` | グリッド線の色 | anyOf枝=string; null |
| `WS.MapPatch.showGrid` | `showGrid` | 任意 | `boolean` | グリッド線の表示状態 | — |
| `WS.MapPatch.width` | `width` | 任意 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.MapPatch.height` | `height` | 任意 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.MapState.background` | `background` | 任意 | `ref Sha256` | 画面全体に広がる盤面外背景画像 | ref=Sha256 |
| `WS.MapState.foreground` | `foreground` | 任意 | `ref Sha256` | 盤面上に重ねる画像 | ref=Sha256 |
| `WS.MapState.foregroundFit` | `foregroundFit` | 任意 | `ref ForegroundFit` | 前景画像の盤面への当てはめ方法 | ref=ForegroundFit |
| `WS.MapState.foregroundAnchor` | `foregroundAnchor` | 任意 | `ref ForegroundAnchor` | 前景画像の位置合わせ基準 | ref=ForegroundAnchor |
| `WS.MapState.gridSize` | `gridSize` | 必須 | `number` | 保存専用のグリッド基準サイズ（ピクセル） | exclusiveMinimum=0 |
| `WS.MapState.gridColor` | `gridColor` | 任意 | `string` | グリッド線の色 | maxLength=64 |
| `WS.MapState.showGrid` | `showGrid` | 必須 | `boolean` | グリッド線の表示状態 | — |
| `WS.MapState.width` | `width` | 必須 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.MapState.height` | `height` | 必須 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.Panel.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `WS.Panel.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `WS.Panel.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `WS.Panel.text` | `text` | 任意 | `string` | 本文または表示テキスト | maxLength=2000 |
| `WS.Panel.x` | `x` | 必須 | `number` | 盤面上の横座標（マス単位） | — |
| `WS.Panel.y` | `y` | 必須 | `number` | 盤面上の縦座標（マス単位） | — |
| `WS.Panel.width` | `width` | 必須 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.Panel.height` | `height` | 必須 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.Panel.z` | `z` | 必須 | `number` | 重なり順の値 | — |
| `WS.Panel.locked` | `locked` | 任意 | `boolean` | 操作ロック状態 | — |
| `WS.PanelInput.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `WS.PanelInput.color` | `color` | 任意 | `string` | 表示色 | maxLength=64 |
| `WS.PanelInput.text` | `text` | 任意 | `string` | 本文または表示テキスト | maxLength=2000 |
| `WS.PanelInput.x` | `x` | 必須 | `number` | 盤面上の横座標（マス単位） | — |
| `WS.PanelInput.y` | `y` | 必須 | `number` | 盤面上の縦座標（マス単位） | — |
| `WS.PanelInput.width` | `width` | 任意 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.PanelInput.height` | `height` | 任意 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.PanelInput.z` | `z` | 任意 | `number` | 重なり順の値 | — |
| `WS.PanelInput.locked` | `locked` | 任意 | `boolean` | 操作ロック状態 | — |
| `WS.PanelPatch.image` | `image` | 任意 | `union` | 画像のSHA-256参照 | anyOf枝=#/$defs/Sha256; null |
| `WS.PanelPatch.color` | `color` | 任意 | `union` | 表示色 | anyOf枝=string; null |
| `WS.PanelPatch.text` | `text` | 任意 | `union` | 本文または表示テキスト | anyOf枝=string; null |
| `WS.PanelPatch.x` | `x` | 任意 | `number` | 盤面上の横座標（マス単位） | — |
| `WS.PanelPatch.y` | `y` | 任意 | `number` | 盤面上の縦座標（マス単位） | — |
| `WS.PanelPatch.width` | `width` | 任意 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.PanelPatch.height` | `height` | 任意 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.PanelPatch.z` | `z` | 任意 | `number` | 重なり順の値 | — |
| `WS.PanelPatch.locked` | `locked` | 任意 | `['boolean', 'null']` | 操作ロック状態 | — |
| `WS.Param.label` | `label` | 必須 | `string` | 表示用ラベル | maxLength=200 |
| `WS.Param.value` | `value` | 必須 | `string` | パラメータ文字列 | maxLength=2000 |
| `WS.Participant.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `WS.Participant.name` | `name` | 必須 | `string` | 参加者の表示名 | minLength=1; maxLength=200 |
| `WS.Participant.role` | `role` | 必須 | `ref Role` | 参加者ロール | ref=Role |
| `WS.Participant.connected` | `connected` | 必須 | `boolean` | 接続中かどうか | — |
| `WS.Piece.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `WS.Piece.characterId` | `characterId` | 必須 | `ref Id` | 対象キャラクターのID | ref=Id |
| `WS.Piece.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `WS.Piece.x` | `x` | 必須 | `number` | 盤面上の横座標（マス単位） | — |
| `WS.Piece.y` | `y` | 必須 | `number` | 盤面上の縦座標（マス単位） | — |
| `WS.Piece.width` | `width` | 必須 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.Piece.height` | `height` | 必須 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.Piece.z` | `z` | 必須 | `number` | 重なり順の値 | — |
| `WS.Piece.label` | `label` | 任意 | `string` | 表示用ラベル | maxLength=200 |
| `WS.Piece.locked` | `locked` | 任意 | `boolean` | 操作ロック状態 | — |
| `WS.PieceInput.characterId` | `characterId` | 必須 | `ref Id` | 対象キャラクターのID | ref=Id |
| `WS.PieceInput.image` | `image` | 任意 | `ref Sha256` | 画像のSHA-256参照 | ref=Sha256 |
| `WS.PieceInput.x` | `x` | 必須 | `number` | 盤面上の横座標（マス単位） | — |
| `WS.PieceInput.y` | `y` | 必須 | `number` | 盤面上の縦座標（マス単位） | — |
| `WS.PieceInput.width` | `width` | 任意 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.PieceInput.height` | `height` | 任意 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.PieceInput.z` | `z` | 任意 | `number` | 重なり順の値 | — |
| `WS.PieceInput.label` | `label` | 任意 | `string` | 表示用ラベル | maxLength=200 |
| `WS.PieceInput.locked` | `locked` | 任意 | `boolean` | 操作ロック状態 | — |
| `WS.PiecePatch.characterId` | `characterId` | 任意 | `ref Id` | 対象キャラクターのID | ref=Id |
| `WS.PiecePatch.image` | `image` | 任意 | `union` | 画像のSHA-256参照 | anyOf枝=#/$defs/Sha256; null |
| `WS.PiecePatch.x` | `x` | 任意 | `number` | 盤面上の横座標（マス単位） | — |
| `WS.PiecePatch.y` | `y` | 任意 | `number` | 盤面上の縦座標（マス単位） | — |
| `WS.PiecePatch.width` | `width` | 任意 | `number` | 幅（マス単位） | exclusiveMinimum=0 |
| `WS.PiecePatch.height` | `height` | 任意 | `number` | 高さ（マス単位） | exclusiveMinimum=0 |
| `WS.PiecePatch.z` | `z` | 任意 | `number` | 重なり順の値 | — |
| `WS.PiecePatch.label` | `label` | 任意 | `union` | 表示用ラベル | anyOf枝=string; null |
| `WS.PiecePatch.locked` | `locked` | 任意 | `['boolean', 'null']` | 操作ロック状態 | — |
| `WS.Reply.type` | `type` | 必須 | `string` | WSメッセージの種別（この枝の識別子） | — |
| `WS.Reply.reqId` | `reqId` | 任意 | `string` | 要求と応答を対応付ける任意の要求ID | — |
| `WS.Reply.ok` | `ok` | 必須 | `boolean` | 処理成功を示す値 | — |
| `WS.Reply.result` | `result` | 任意 | `object` | ダイス結果の表示文字列 | — |
| `WS.Reply.error` | `error` | 任意 | `ref ErrorBody` | エラー情報オブジェクト | ref=ErrorBody |
| `WS.Room.id` | `id` | 必須 | `ref Id` | 識別子 | ref=Id |
| `WS.Room.name` | `name` | 必須 | `string` | 部屋の表示名 | maxLength=200 |
| `WS.Room.system` | `system` | 必須 | `string` | BCDiceシステムID | minLength=1; maxLength=100 |
| `WS.Room.createdAt` | `createdAt` | 必須 | `integer` | 作成時刻（epochミリ秒） | minimum=-9007199254740991; maximum=9007199254740991 |
| `WS.RoomPatch.name` | `name` | 任意 | `string` | 表示名 | maxLength=200 |
| `WS.RoomPatch.system` | `system` | 任意 | `string` | BCDiceシステムID | minLength=1; maxLength=100 |
| `WS.RoomState.version` | `version` | 必須 | `number` | 状態データ形式の版 | — |
| `WS.RoomState.room` | `room` | 必須 | `ref Room` | 部屋情報 | ref=Room |
| `WS.RoomState.map` | `map` | 必須 | `ref MapState` | マップ設定 | ref=MapState |
| `WS.RoomState.characters` | `characters` | 必須 | `array` | キャラクター一覧 | items=ref Character |
| `WS.RoomState.pieces` | `pieces` | 必須 | `array` | キャラクター駒一覧 | items=ref Piece |
| `WS.RoomState.panels` | `panels` | 必須 | `array` | 自由配置パネル一覧 | items=ref Panel |
| `WS.RoomState.tabs` | `tabs` | 必須 | `array` | チャットタブ一覧 | minItems=1; items=ref ChatTab |
| `WS.RoomState.messages` | `messages` | 必須 | `array` | チャット履歴 | items=ref ChatMessage |
| `WS.RoomState.images` | `images` | 必須 | `array` | 状態から参照されている画像メタデータ | items=ref ImageMeta |
| `WS.SnapshotMessage.type` | `type` | 必須 | `string` | WSメッセージの種別（この枝の識別子） | — |
| `WS.SnapshotMessage.seq` | `seq` | 必須 | `integer` | イベント連番 | minimum=0; maximum=9007199254740991 |
| `WS.SnapshotMessage.state` | `state` | 必須 | `ref RoomState` | stateの値 | ref=RoomState |
| `WS.SnapshotMessage.self` | `self` | 必須 | `ref Participant` | 接続者自身の参加者情報 | ref=Participant |
| `WS.SnapshotMessage.participants` | `participants` | 必須 | `array` | 部屋の参加者一覧 | items=ref Participant |
| `WS.SnapshotMessage.expiresAt` | `expiresAt` | 任意 | `integer` | 部屋の有効期限（epochミリ秒） | minimum=-9007199254740991; maximum=9007199254740991 |
| `WS.Speaker.kind` | `kind` | 必須 | `string` | 種別識別子 | enum=character, player |
| `WS.Speaker.characterId` | `characterId` | 任意 | `ref Id` | 対象キャラクターのID | ref=Id |
| `WS.Speaker.name` | `name` | 必須 | `string` | 発言者として表示する名前 | minLength=1; maxLength=200 |
| `WS.Status.label` | `label` | 必須 | `string` | 表示用ラベル | maxLength=200 |
| `WS.Status.value` | `value` | 必須 | `number` | 現在のステータス値 | — |
| `WS.Status.max` | `max` | 任意 | `number` | ステータスの最大値 | — |
| `WS.TabPatch.name` | `name` | 任意 | `string` | 表示名 | minLength=1; maxLength=200 |
