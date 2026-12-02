# 公開前後の所有者チェックリスト

この表は**所有者が実施する未完了作業**です。チェックを付ける前に、該当する手順書で実操作と読み戻し確認を行ってください。外部サービスや本番環境の操作が完了したことをこの文書だけで示すものではありません。


詳細な手順は [DEPLOY-PUBLIC.md](./DEPLOY-PUBLIC.md) の節番号を参照してください。

## 公開リポジトリと連絡先

- [ ] **連絡先メールの確認**：記入済み（`docs/contact.html`の`CONTACT_EMAIL`の1箇所のみ）。メールを他の箇所へ重複記載しない。規約・問い合わせ案内で実際に参照できることをプレビューで確認。
- [ ] **公開用履歴の最終監査**：内部IP・端末名・ローカルパス・鍵・token様文字列・メール等を全履歴で検索し、秘密がないことを確認。公開用ディレクトリ以外からpushしない。
- [ ] **GitHubリポジトリを作成しpush**：公開先`iyokan-royith/iyokan-trpg-session-platform`。Web作成または[DEPLOY-PUBLIC.md §8](./DEPLOY-PUBLIC.md#8-github公開pagesactions所有者が実施)の`gh repo create`手順を所有者が実行。push後に公開URL、既定ブランチ、MITライセンス、履歴を確認。
- [ ] **GitHub Pages有効化**：Settings → Pages → Build and deployment → Source を`GitHub Actions`に設定。Build jobはNode 26 LTSを使用し、`node scripts/build-pages.mjs`で静的規約ページを含む`dist/pages/`を作り、同ディレクトリだけをartifactとしてdeploy。[DEPLOY-PUBLIC.md §8](./DEPLOY-PUBLIC.md#8-github公開pagesactions所有者が実施)
- [ ] **Pages接続先の設定**：公開サーバURLが確定したら、`scripts/build-pages.mjs`の`endpoint`を実URLに差し替えてcommitし、Pages成果物を再ビルドする。URL未確定の間は`.invalid`の仮置きを維持し、公開しない。[DEPLOY-PUBLIC.md §8](./DEPLOY-PUBLIC.md#8-github公開pagesactions所有者が実施)
- [ ] **Actions確認**：CIとPages workflowが成功し、公開された静的クライアントと利用規約・免責・データ保持説明・連絡先をブラウザで確認。Actionsのartifact対象、ローカル静的配信、Pages上の公開物が`dist/pages/`で一致すること。Pagesは静的クライアント配布だけに使う。
- [ ] **公開前の文書確認**：利用規約、免責、データ保持説明、連絡先、CLIENT-GUIDE、llms.txt、SELF-HOSTING、CHANGELOGが公開物に含まれることを確認。

## VPS・ネットワーク・DNS

- [ ] VPS事業者 VPS 2GBの料金・Ubuntu LTSを確認し、所有者が契約・作成する。[§0](./DEPLOY-PUBLIC.md#0-先に読む壊さない戻れることを確認する)
- [ ] SSH公開鍵のみ登録し、VPS事業者コンソールの復旧経路を確認する。[§0](./DEPLOY-PUBLIC.md#0-先に読む壊さない戻れることを確認する)
- [ ] 一般ユーザー鍵接続とsudoを別接続で確認し、既存接続を保ったままsshd実効値を確認する。条件が合わない場合はreloadしない。[§1](./DEPLOY-PUBLIC.md#1-ssh鍵一般ユーザーロックアウト防止ゲート)
- [ ] VPS事業者 Security GroupとUFWでSSHを管理元に限定し、80/443を全体に許可、8787は閉じる。SSHの別接続を再確認する。[§2](./DEPLOY-PUBLIC.md#2-ファイアウォールvps-providerセキュリティグループ-ufw)
- [ ] 公開用ホスト名（例 `api.example.com`、または `<名前>.example.net`）のA/AAAAをVPS IPへ設定する。IPv6を有効にする場合はFWと到達性も確認する。[§3](./DEPLOY-PUBLIC.md#3-dnsとhttpscaddy)
- [ ] Caddyを公式APT手順で導入し、Caddyfileのホスト名・自動HTTPS・reverse_proxyを設定してvalidate後reloadする。証明書取得を確認する。[§3](./DEPLOY-PUBLIC.md#3-dnsとhttpscaddy)
- [ ] `X-Real-IP`をCaddyで`{remote_host}`に上書きし、Nodeをloopbackだけでlistenさせ、`CLIENT_IP_HEADER=x-real-ip`を設定する。[§4](./DEPLOY-PUBLIC.md#4-nodecaddyの接続境界)
- [ ] Caddy access logをdiscardし、試験用token付きリクエスト後にCaddy journal・アプリjournal・OSログを点検する。記録しない保証は設定を確認したログ経路に限る。[§3](./DEPLOY-PUBLIC.md#3-dnsとhttpscaddy)

## サービス配置・管理鍵・検証

- [ ] **公開用コードを配置**：監査済み公開リポジトリから所有者がclone。Node.js 26 LTS（本手順の固定例26.13.1）と依存関係を確認する。最終公開用履歴の検証結果に基づくNode.jsの版を採用する。[DEPLOY-PUBLIC.md §5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **設定と管理鍵を安全に作成**：EnvironmentFileをroot所有・0600にし、`SERVER_PROFILE=public`、`HOST=127.0.0.1`、`CLIENT_IP_HEADER=x-real-ip`、必要な`ADMIN_KEY`、寿命値等を設定。鍵は生成コマンドで作り、出力・CLI引数・Git・ログへ露出させず、安全なパスワードマネージャに保管。**`env`全体やEnvironmentFile全文を出力せず**、[DEPLOY-PUBLIC.md §5の安全な解決値検査](./DEPLOY-PUBLIC.md#public-profileの解決済み設定公開時の合格値)で20部屋/10MiB/100MiB/1GiB/10分/24時間/30分/APIのみ/WebP・JPEG/sniffを確認。個別env上書き時は理由・変更前後の値・負荷/セキュリティ試験根拠・戻し条件を運用記録へ残す。[§5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **追加資源上限の確認**：public profileの実解決値を秘密値を出さず確認する。RoomState 16 MiB、各collection 500/500/500/32/5000、character ext 16384 bytes、participants 500、WS message 1 MiB・30/秒・burst 60、JSON `PUT /state` 16 MiB、upload同時読み込み8/process・2/IP、image metadata 1000/room・20000 total。selfhostはRoomState 64 MiB・WS頻度/burst無効、他のprotocol ceilings/件数既定は同じ。既定から変更する場合、理由・検証根拠・戻し条件を記録する。[§5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **resource limit応答**：state/room metadata上限は `STATE_LIMIT` HTTP 413、全体画像byte/metadata上限は `STORAGE_FULL` HTTP 503、room count上限は `SERVER_FULL` HTTP 503。同時upload上限は `RATE_LIMITED` HTTP 429/`Retry-After: 1`。WS close 4429の前に`STATE_LIMIT` reply、4410は部屋破棄。容量不足では同一hash uploadもbody読込前に拒否され得る旨を案内。
- [ ] **systemd/Caddy起動**：Caddyのvalidate後にreload。systemd serviceを有効化し、Nodeがloopbackの8787のみで待ち受けることを確認。[§5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **API/HTTPS疎通**：`/`が404、`/api/systems`が200、TLS検証成功、HTTP→HTTPS redirect、WebSocket接続・再接続、部屋/会話/画像アップロードを確認。[§6](./DEPLOY-PUBLIC.md#6-安全な確認監視)
- [ ] **容量・負荷ゲート**：20部屋・1 GiB画像総量・BCDice全システム等のcontainer-only負荷証拠と、実VPS相当のメモリ余裕確認が記録されるまで一般公開しない。[§6](./DEPLOY-PUBLIC.md#6-安全な確認監視)
- [ ] **運用監視・ロールバック**：プロセス、OOM、CPU/RAM/swap/disk、5xx、証明書更新状態を監視し、更新・戻し手順を運用担当が試す。再起動・デプロイで部屋/画像が復元不能に消えることを利用者へ明示。[§6](./DEPLOY-PUBLIC.md#6-安全な確認監視)、[§7](./DEPLOY-PUBLIC.md#7-更新とロールバック)
- [ ] **公開告知**：ベータ・予告なく消失・無保証、メモリ上のみの保持と再起動時消失、部屋上限/寿命、問い合わせ先、セルフホスティング手段を明記して告知。

## 要検証（閉じる条件つき）

- VPS事業者価格/Ubuntuイメージ：要検証[申込直前に通常更新額・税・割引終了後条件および選択可能Ubuntu LTSを注文画面で確認したとき]
- Caddy・アプリ・OSログ：試験用tokenとqueryが設定済みログ経路に残らないことを確認し、例外ログ等の限界を告知へ反映する。
- DNSサービスを使う場合：パスワードとAPIキーを秘密に保管し、DNS反映と証明書発行を確認する。
- 2GB負荷：要検証[20部屋と画像上限を含む測定結果でRSS/システムメモリ余裕が確認され、推奨上限が決まったとき]
- Pages成果物：確認済み — `scripts/build-pages.mjs`と`.github/workflows/pages.yml`はいずれも`dist/pages/`を使用。公開後のartifact取得確認はActions確認項目で行う。

## 公開可否の最終判定

- [ ] 上記必須項目をすべて実施し、実測・画面・設定の証拠を所有者が記録した。
- [ ] 未完了の要検証項目が公開可否へ影響しないか判断し、閉じる条件を満たすか、利用者への制限説明を確定した。
- [ ] VPS、DNS、Pages、Actions、管理鍵に関する変更は所有者本人が確認した。
- [ ] 再起動・更新前に、全stateが消え復旧できないことを参加者へ周知した。
