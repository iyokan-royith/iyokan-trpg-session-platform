# TRPG セッション基盤

TRPGのオンライン卓を開き、配信画面を自分で作れるオープンソースの基盤です。公開仕様とHTMLの画面見本をもとに、配信で見せる情報や見た目を自分の卓に合わせて組み立てられます。

**配信画面を試す:** [紹介ページ](https://iyokan-royith.github.io/iyokan-trpg-session-platform/)から部屋を作ると、作った直後に字幕風・ステータス風・ノベル風の配信画面を観戦者として開けます。GM の画面で発言すると、配信画面に反映されます。

**配信画面を作る:** [紹介ページ](https://iyokan-royith.github.io/iyokan-trpg-session-platform/#examples)で3つの見本を見て、[クライアント実装ガイド](docs/CLIENT-GUIDE.md)と[見本ソース](clients/examples/)を使ってください。[llms.txt](llms.txt)と見本をAIに渡して改造案を頼むこともできます。生成されたコードは仕様と実機で確認してください。

**すぐ遊ぶ:** [紹介ページ](https://iyokan-royith.github.io/iyokan-trpg-session-platform/)の「すぐに部屋を作る」から公開サーバを試せます。GMが部屋を作り、PL・観戦者へ別々の招待リンクを配ります。公開サーバは試用ベータです。

## 使い方を選ぶ

- **GM:** 部屋を作り、招待リンクを管理します。部屋の設定変更や、控えから部屋全体を置き換える操作ができます。
- **PL:** 招待リンクで参加し、チャットやダイス、キャラクターを使って遊びます。
- **観戦者・配信者:** 観戦リンクで卓を表示します。標準画面のOBS表示に加え、独自の配信画面を作れます。詳しい操作は[利用ガイド](docs/USER-GUIDE.md)を参照してください。

観戦リンクは発言・ダイス・キャラクターなどの書き換え操作を受け付けません。一方、接続時に表示名が参加者一覧へ出て参加枠を使います。切断した参加者の履歴も部屋の参加者上限に数えられます。

## 試す

### 公開サーバで遊ぶ

[紹介ページ](https://iyokan-royith.github.io/iyokan-trpg-session-platform/)を開き、「部屋を作る」を押します。画面は `/app/` にあり、接続先の公開サーバはあらかじめ入力されています。作った部屋の GM・PL・観戦の招待リンクを、卓の参加者に配ってください。

部屋が消える条件と上限は、下の「使う前に知っておくこと」を参照してください。

### 自分で立てる

Node.js 22 以上（26 系は 26.15.1 以上）が必要です。

```sh
npm install
npm start
```

起動すると、端末にこのマシンで開ける URL が `open: http://…` と表示されます。ブラウザで開くと付属の画面が出ます。ポートは既定で 8787 です（環境変数 `PORT`）。

他の PC から参加する人がいる場合は、`localhost` ではなく、その人も接続できるネットワークアドレスで開いて部屋を作ってください。招待リンクは部屋を作ったときに開いていたアドレスを使います。VPN を使う場合は、そのアドレスも表示されることがあります。

`npm start` は開発時にも Docker Compose や systemd での運用時にも使う起動コマンドです。手元で試す手順と常駐させる手順、設定、インターネット公開時の注意は [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md) を参照してください。公開サーバをインターネットで運営する手順は [`docs/DEPLOY-PUBLIC.md`](docs/DEPLOY-PUBLIC.md) を参照してください。

## 卓の流れ

1. GM が部屋名と BCDice のシステムを選んで部屋を作ります。GM・PL・観戦の 3 種類の招待リンクができます。
2. GM は画面に表示された GM のリンクを開いて入室します。PL と観戦者には、それぞれの招待リンクを配ります。
3. GM と PL は、チャットで発言したりダイスを振ったりして卓を進めます。必要に応じてキャラクターやマップも使えます。
4. 観戦者は読み取り専用で卓を見ます。配信で使う場合は観戦用の URL を OBS のブラウザソースに設定します。
5. 終わったら「控え・OBS」から JSON を保存します。後日、その JSON から新しい部屋を作って再開できます。

チャット・キャラクター・マップ・控えの操作は [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md) を参照してください。

## 使う前に知っておくこと

- 部屋と画像はサーバのメモリ上だけにあります。サーバの再起動や、最後の参加者が抜けてから一定時間（`selfhost` の既定は 30 分）で部屋は消えます。残したい記録は、控えの JSON を保存してください。
- 秘話とシークレットダイスの内容は、観戦者を含む全接続へ届きます。観戦者に見せる使い方と、機密情報の扱いは [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md#秘話とシークレットダイス) を参照してください。
- 招待リンクには、その人の権限（GM・PL・観戦）を表すトークンが含まれます。公開の場所・ログ・スクリーンショットに出さず、渡したい相手にだけ配ってください。
- 公開サーバの部屋は、空室になって 10 分、または作成から 24 時間で消えます（終了の 30 分前に画面に表示されます）。同時に作れる部屋は 20 です。

## 自分の画面を作る

独自の画面を作る開発者向けの接続仕様と手順は [`docs/CLIENT-GUIDE.md`](docs/CLIENT-GUIDE.md) を参照してください。付属の画面はクライアント実装例として利用できます。

配信画面の見本として、OBS のブラウザソースに重ねる 3 種類のオーバーレイ（字幕風・ステータス風・ノベルゲーム風）を [`clients/examples/`](clients/examples/README.md) に置いています。公開仕様だけで書いた HTML 1 ファイルずつで、観戦用の招待リンクの `?` 以降を付け替えるだけで使えます。

## 文書

- [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md): 付属の画面の使い方（GM・PL 向け）
- [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md): セルフデプロイ、`SERVER_PROFILE`、環境変数
- [`docs/CLIENT-GUIDE.md`](docs/CLIENT-GUIDE.md): 画面を作る人向けの実装ガイド
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md): 開発とテストの手順
- [`docs/DEPLOY-PUBLIC.md`](docs/DEPLOY-PUBLIC.md): 公開サーバを運営する人向けの手順書
- [`CONTRIBUTING.md`](CONTRIBUTING.md) / [`SECURITY.md`](SECURITY.md): 開発に参加する方法、脆弱性の報告方法
- [`CHANGELOG.md`](CHANGELOG.md): 変更履歴

## ライセンス

MIT

`clients/examples/images/` のスクリーンショットに写っているキャラクターのイラストは いらすとや（https://www.irasutoya.com/）のもので、MIT ライセンスの対象外です。

> 注: spec 1.0.0-beta.20261202（公開ベータ）。互換性が壊れる変更ではメジャーバージョンを上げます。
> 試用の公開サーバは無保証で、予告なく停止・変更・削除されます。利用条件は [`docs/terms.html`](docs/terms.html)、サーバに残るデータは [`docs/privacy.html`](docs/privacy.html)、連絡先は [`docs/contact.html`](docs/contact.html) を参照してください。
