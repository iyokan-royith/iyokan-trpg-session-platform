# 配信用オーバーレイの見本

OBS のブラウザソースに重ねて使う、配信画面の見本が 3 つあります。どれも HTML 1 ファイルで、ビルドも外部のライブラリもありません。公開仕様（[`spec/openapi.json`](../../spec/openapi.json)・[`spec/events.json`](../../spec/events.json)）と [`docs/CLIENT-GUIDE.md`](../../docs/CLIENT-GUIDE.md) だけを根拠に書いてあり、コピーして自分の配信に合わせて作り変えられます。

| 見本 | 内容 | 画面 |
|---|---|---|
| [`overlay-subtitle.html`](overlay-subtitle.html) | 画面の下に、最新の発言とダイス結果を字幕のように大きく出します。成功・失敗・クリティカル・ファンブルが分かるダイスは色付きのラベルで強調し、一定時間たつと消えます。 | ![字幕風](images/overlay-subtitle.jpg) |
| [`overlay-status.html`](overlay-status.html) | キャラクターの顔・名前・HP などのバーを一覧にし、右下に直近のダイス結果を出します。キャラクターの値が変わると、その行が光って即座に反映されます。 | ![ステータス風](images/overlay-status.jpg) |
| [`overlay-novel.html`](overlay-novel.html) | 発言したキャラクターの顔を大きく出し、下の枠に名前と台詞を表示します。台詞は 1 文字ずつ表示されます。 | ![ノベルゲーム風](images/overlay-novel.jpg) |

スクリーンショット内のキャラクターのイラスト: [いらすとや](https://www.irasutoya.com/)。このイラストは MIT ライセンスの対象外です。

画像は、秘話とシークレットダイスを含むデモの部屋に観戦者として接続して撮ったものです。秘話は画面に出ず、シークレットダイスは「シークレットダイス」とだけ表示されます。背景は撮影用に描いたもので、実際のオーバーレイは背景が透明です。

## OBS で使う

推奨サイズは **幅 1920 × 高さ 1080** です。幅を変えても、長さを `rem` で書いてあるので比率は保たれます。

1. 付属の画面（[紹介ページ](https://iyokan-royith.github.io/iyokan-trpg-session-platform/)から開けます）で部屋を作ると、作った直後に 3 つの見本へのリンクが、観戦用の招待リンクつきで出ます。選ぶだけで接続するので、2 の貼り付けは不要です。開いたあとのアドレス欄の URL を OBS に貼るのは 3 と同じです。すでに観戦用の招待リンクを持っているときは、使いたい見本の HTML を開きます（GitHub Pages の `examples/overlay-subtitle.html`・`overlay-status.html`・`overlay-novel.html` のどれか。ダウンロードした HTML をブラウザで開いてもかまいません）。接続情報が無いので、招待リンクを貼る欄が出ます。
2. GM から受け取った **観戦用の招待リンク**を欄に貼り、「開く」を押す（または Enter）。貼れるのは次のどの形でも構いません（前後の空白・改行と `#` 以降は無視します。値は例です）。

   ```
   https://iyokan-royith.github.io/iyokan-trpg-session-platform/app/?server=https%3A%2F%2Fapi.example.com&room=AbCd1234&token=SPECTATOR-TOKEN
   ?server=https%3A%2F%2Fapi.example.com&room=AbCd1234&token=SPECTATOR-TOKEN
   server=https%3A%2F%2Fapi.example.com&room=AbCd1234&token=SPECTATOR-TOKEN
   ```

   招待リンクから `server`・`room`・`token`（と、あれば `name`）だけを取り出し、見本自身の URL のクエリにして開き直します。接続できている間は、欄は画面に出ません。足りないものがあるときは、欄の中に何が足りないかを表示します。
3. 開き直したあとのアドレス欄の URL を、そのまま OBS のブラウザソースの URL 欄に貼ります。幅を 1920、高さを 1080 にします。OBS の中では背景が透明になり、ゲーム画面やカメラの上に重ねられます。普通のブラウザで開いたときは、文字が見えるように確認用の市松模様を敷きます。OBS 以外の配信ソフトで透明にしたいときは、URL の末尾に `&transparent=1` を足してください。

### オプション（URL のクエリ）

| オプション | 効果 |
|---|---|
| `map=1` | 部屋のマップの画像を背景に敷きます（下記）。 |
| `transparent=1` | OBS 以外のブラウザや配信ソフトでも背景を透明にします。普通のブラウザで開いたときの確認用の市松模様を出しません。 |
| `name=名前` | 参加者一覧に出る名前を変えます（既定は `オーバーレイ`）。 |

貼り付けパネルは、いまのページにある `map=1`・`transparent=1` を開き直した URL に引き継ぎます。招待リンクから取り込むのは `server`・`room`・`token`・`name` だけです。

### ゲームのマップと同期した背景を出す

`&map=1` を付けると、GM が部屋で設定したマップの画像が、配信画面の背景として出ます。GM がマップを差し替えると、画面も追従します。例: `…/overlay-status.html?server=…&room=…&token=…&map=1`

- 一番後ろに、マップの「背景」（盤面の後ろの全面画像）を、画面全体を覆うように中央で敷きます（`cover`）。
- その上に「前景」（盤面の画像）を重ねます。画面全体を盤面とみなして、マップ設定の「収める / 埋める」（`foregroundFit`、省略時は収める）と基準点（`foregroundAnchor`、省略時は中央）で、縦横比を保って置きます。
- グリッド・駒・パネルは描きません。見本の字幕・ステータス・ノベルの表示は、この画像の上に重なります。
- 読み込めない画像は出しません。画像が 1 枚も無いときは、`map=1` を付けないときと同じ背景（OBS では透明、普通のブラウザでは市松模様）です。
- 卓のマップ画像をそのまま配信の背景にしたいときに使います。マップ画像と文字は同じブラウザソースに描かれるので、このソースをゲーム映像やカメラより上に置くと、それらはマップ画像で覆われます。ゲーム映像などを見せたいときは `map=1` を付けずに使ってください。

### 欄を使わずに URL を作る

招待リンクの `?` より前を、見本の URL に付け替えても同じ URL になります。`?` 以降はそのまま使います。

```
https://iyokan-royith.github.io/iyokan-trpg-session-platform/examples/overlay-subtitle.html?server=https%3A%2F%2Fapi.example.com&room=AbCd1234&token=SPECTATOR-TOKEN
```

### サーバの種類による制約

`server=` に書かれたサーバが `http://` で、見本を `https://`（上の GitHub Pages の URL）で開いている場合は、ブラウザが接続を遮断するため、見本が理由と対処を画面に出します（`localhost`・`127.0.0.1`・`[::1]` は混在コンテンツとしては遮断されないので、見本もそのまま接続します。ただし Chromium 系のブラウザは、公開ページから自分の PC のサーバへの接続に許可を求めることがあります。許可してください）。自分で立てた `http://` のサーバに接続するときは、見本の HTML をダウンロードして `file://` で開くか、サーバを `https://` にしてください。このリポジトリの HTML を OBS から開くには、URL 欄に `file:///` から始まるパスで指定します。「ローカルファイル」にチェックを入れると、`?` 以降が渡らないことがあります。

### 使うときの注意

- OBS に貼るのは観戦用の URL です。観戦用のリンクで入った人は、発言・ダイス・キャラクターなどの操作ができません（サーバが受け付けません）。URL が漏れても、卓の中身を書き換えられることはありません。ただし観戦者も接続すると参加者一覧に名前付きで並び、部屋の参加枠を使います。悪意のある人が接続を繰り返すと、一覧が埋まったり、新しい参加者が入れなくなったりすることがあります。秘話・シークレットダイスの扱いは[利用ガイド](../../docs/USER-GUIDE.md#秘話とシークレットダイス)を参照してください。URL を不要に広めたくないときは、配信に映したり公開の場所に貼ったりしないでください。見本のコードはトークンを画面にもコンソールにも出さず、`<meta name="referrer" content="no-referrer">` で外部へ送らないようにしています。ただし WebSocket の接続や、顔画像・マップ画像の取得に失敗すると、ブラウザ自身がトークン入りの URL をコンソールに出し、OBS のログにも残り得ます（トークンを query に付ける作りは仕様で決まっています）。サーバに存在しない顔画像を指定されると取得が 404 になり、その URL もコンソールに残ります。ログを共有するときは `token=` 以降を消してください。
- 接続すると、観戦者として参加者一覧に `オーバーレイ` の名前で出ます（URL に `&name=名前` を足すと変えられます）。
- 表示するのは観戦用リンクのときだけです。GM・PL のリンクは卓を操作できる権限を持ちます。OBS に置くのは観戦用のリンクにしてもらうため、GM・PL のリンクでは何も表示せず、観戦用リンクを貼り直す欄を出します。トークンが無効なとき・部屋が見つからないときも、理由と一緒に同じ欄を出します。
- 部屋が終了したときは、理由を画面に表示します。
- 切断したときは、1 秒から 30 秒まで間隔を延ばしながら最大 10 回つなぎ直します。10 回で戻らなければ、ブラウザソースの更新を案内します。

## 見た目を変える

各 HTML の先頭付近の `<style>` が見た目です。色・大きさ・位置・書体にコメントが付いています。長さは `rem`（幅 1920px のとき 1rem = 16px）です。振る舞いは `<script>` の末尾にある定数で変えられます。

| 見本 | 定数 | 意味 |
|---|---|---|
| 字幕風 | `SHOW_MS`・`MAX_LINES` | 1 件を出しておく時間（ミリ秒）・同時に出す件数 |
| ステータス風 | `MAX_CHARS`（先頭から 8 人を出します。配信に出したくないキャラクターがいるときは、`renderChars()` の `state.characters.slice(0, MAX_CHARS)` を絞り込みに変えます）・`MAX_BARS`・`MAX_DICE` | 並べるキャラクター数・1 人あたりのステータス数・出すダイス結果の数 |
| ノベルゲーム風 | `TYPE_MS` | 文字送りの間隔（ミリ秒）。0 で一度に表示 |

## 改造の入口

各 HTML は、前半の「共通部」と後半の「見た目の部分」に分かれています。共通部は 3 つで同じです。接続し、状態を更新し、秘話とシークレットダイスを隠したうえで、`start(onChange)` に変更を知らせます。

```js
start((state, ev) => { /* state: 部屋の状態、ev: 届いたイベント（接続直後は undefined） */ });
```

### 読んでいるもの

接続情報の query の形式（`server`・`room`・`token`）は、付属の画面が作る招待リンクの形式です。spec には招待リンクの形式が無いので（CLIENT-GUIDE の G7）、別の画面の招待リンクでは付け替えが必要になります。


| 種類 | 使う項目 | 用途 |
|---|---|---|
| WebSocket `snapshot` | `state`・`seq`・`self.role` | 初期状態。`self.role` が `spectator` のときだけ表示します |
| イベント `chat.message` | `message.speaker`・`text`・`color`・`dice`・`to`・`secret` | 発言とダイス結果 |
| イベント `character.added` / `character.updated` / `character.removed` | `character`（`name`・`image`・`color`・`status`） | キャラクターの表示と値の変化 |
| イベント `map.updated`（`map=1` のとき） | `map.background`・`foreground`・`foregroundFit`・`foregroundAnchor` | マップの背景・前景の画像 |
| イベント `state.replaced` | `state` | 状態の全置き換え |
| 画像 `GET /api/rooms/{roomId}/images/{hash}?token=` | `character.image` | 顔画像。`img` タグから取得できます |
| close コード | `4401`・`4404`・`4410`・`4429` | 再接続せず、理由を表示して終了 |

駒・パネル・タブなど、ほかのイベントは `seq` の連番を確かめるだけで読み飛ばします。追加するときは `apply()` に `if` を足します。`seq` が飛んだときは、補修せずに再接続して `snapshot` から読み直します。

### 仕様どおりに作るための要点

- **秘話とシークレットダイスは全接続に届きます。** `to` を持つ発言は表示せず、`secret`（`dice.secret` も）が付いた発言は中身を隠します。共通部の `visibility()` が担当です。表示のマスクを自分で実装しないと、配信画面に中身が映ります（[CLIENT-GUIDE §1](../../docs/CLIENT-GUIDE.md)）。
- **名前・発言・色・画像 ID は外から来る値です。** 文字は `textContent` で入れ、色は `CSS.supports('color', 値)` で確かめてから個別のプロパティに設定し、画像は 64 桁の 16 進だけを通します。`innerHTML` や style 文字列には入れません。
- **観戦でも参加者になります**（[CLIENT-GUIDE の G35](../../docs/CLIENT-GUIDE.md)）。`pid` を `sessionStorage` に保存して、再読み込みで同じ参加者に戻ります。
- **終了予告 `room.expiring` は表示していません。** 配信画面に常時出すかどうかは作る人が決める点です。使うときは `apply()` に `if` を足して読みます。

### AI に改造してもらう

[`llms.txt`](../../llms.txt) と、元にする見本の HTML を渡して頼みます。

> この `llms.txt` と `overlay-status.html` を読んでください。HP が 30% 以下になったキャラクターの行を赤く点滅させるように改造してください。接続部分（「共通部」）と、秘話・シークレットダイスを隠す処理は変えないでください。

## 関連文書

- [`llms.txt`](../../llms.txt): AI に渡す入口
- [`docs/CLIENT-GUIDE.md`](../../docs/CLIENT-GUIDE.md): 認証・ロール・WebSocket の流れ・表示規則・エラー処理
- [`spec/openapi.json`](../../spec/openapi.json)・[`spec/events.json`](../../spec/events.json): REST と WebSocket の仕様
- [`clients/standalone/index.html`](../standalone/index.html): 付属の画面。OBS 用の観戦表示（`?view=obs`）もあります

## 画像の作り直し

`node scripts/capture-overlay-images.mjs` が、ローカルサーバにデモの部屋を作り、3 つの見本に観戦者として接続して `clients/examples/images/` に書き出します。キャラクターのイラストは実行のたびに いらすとや から取得して一時ディレクトリに置き、終了時に消します。リポジトリには含めません。
