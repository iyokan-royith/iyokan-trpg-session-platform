# 公開前後の所有者チェックリスト

この表は**所有者が実施する未完了作業**です。チェックを付ける前に、該当する手順書で実操作と読み戻し確認を行ってください。外部サービスや本番環境の操作が完了したことをこの文書だけで示すものではありません。


詳細な手順は [DEPLOY-PUBLIC.md](./DEPLOY-PUBLIC.md) の節番号を参照してください。

## 公開リポジトリと連絡先

- [ ] **連絡先メールを埋める**：公開用リポジトリの`CONTACT_EMAIL`という空欄1箇所へ、所有者が公開に使う連絡先を記入する。メールを他の箇所へ重複記載しない。規約・問い合わせ案内で実際に参照できることをプレビューで確認。
- [ ] **公開用履歴の最終監査**：内部IP・端末名・ローカルパス・鍵・token様文字列・メール等を全履歴で検索し、秘密がないことを確認。公開用ディレクトリ以外からpushしない。
- [ ] **GitHubリポジトリを作成しpush**：公開先`iyokan-royith/iyokan-trpg-session-platform`。Web作成または[DEPLOY-PUBLIC.md §8](./DEPLOY-PUBLIC.md#8-github公開pagesactions所有者が実施)の`gh repo create`手順を所有者が実行。push後に公開URL、既定ブランチ、MITライセンス、履歴を確認。
- [ ] **GitHub Pages有効化**：Settings → Pages → Build and deployment → Source を`GitHub Actions`に設定。Build jobはNode 26 LTSを使用し、`node scripts/build-pages.mjs`で静的規約ページを含む`dist/pages/`を作り、同ディレクトリだけをartifactとしてdeploy。[DEPLOY-PUBLIC.md §8](./DEPLOY-PUBLIC.md#8-github公開pagesactions所有者が実施)
- [ ] **Pages接続先の設定**：公開サーバURLが確定したら、`scripts/build-pages.mjs`の`endpoint`を実URLに差し替えてcommitし、Pages成果物を再ビルドする。URL未確定の間は`.invalid`の仮置きを維持し、公開しない。[DEPLOY-PUBLIC.md §8](./DEPLOY-PUBLIC.md#8-github公開pagesactions所有者が実施)
- [ ] **Actions確認**：CIとPages workflowが成功し、公開された静的クライアントと利用規約・免責・データ保持説明・連絡先をブラウザで確認。Actionsのartifact対象、ローカル静的配信、Pages上の公開物が`dist/pages/`で一致すること。Pagesは静的クライアント配布だけに使う。
- [ ] **公開前の文書確認**：利用規約、免責、データ保持説明、連絡先、CLIENT-GUIDE、llms.txt、SELF-HOSTING、CHANGELOGが公開物に含まれることを確認。

## VPS・ネットワーク・CDN

- [ ] **契約条件の確認**：VPS事業者 VPS 2GBの通常更新額・税・割引終了後の条件を注文画面で確認。予算上限を超える場合は契約せず、比較し直す。Ubuntu LTSの選択可能イメージも確認。[DEPLOY-PUBLIC.md §0](./DEPLOY-PUBLIC.md#0-先に読む壊さない戻れることを確認する)
- [ ] **VPS契約・SSH鍵登録・作成**：支払いとインスタンス作成は所有者が行い、SSH公開鍵のみ登録。秘密鍵をサーバや文書に置かない。[§0](./DEPLOY-PUBLIC.md#0-先に読む壊さない戻れることを確認する)
- [ ] **復旧可能性を先に確認**：VPS事業者コンソールでログイン可能、復旧手段・スナップショット/再作成方法が確認できること。[§0](./DEPLOY-PUBLIC.md#0-先に読む壊さない戻れることを確認する)
- [ ] **OS初期設定・一般ユーザー**：更新計画を確認し、一般ユーザー・sudo・SSH鍵を設定。root接続を残したまま別ターミナルから新規接続・sudo成功を確認する。[§1](./DEPLOY-PUBLIC.md#1-ssh鍵一般ユーザーロックアウト防止ゲート)
- [ ] **SSHロックアウト防止条件の確認**：既存接続を維持し、`sshd -t`と接続条件付き`sshd -T -C`で実効値を確認。cloud-initの50 drop-inが先に値を決めている場合は読み込み順と先行定義を調べ、適用条件を満たす場合に00番drop-inを使う。値が一致しない場合はreloadせず、別SSH接続とVPS事業者コンソールを確認してからroot/password SSHを制限。[§1](./DEPLOY-PUBLIC.md#1-ssh鍵一般ユーザーロックアウト防止ゲート)
- [ ] **VPS事業者 Security GroupとUFW**：SSHを確認済み管理元のみに許可し、80/443は公式CDN IPv4/IPv6一覧からの接続だけ許可。Node 8787は外部許可しない。ルール一覧を読み、UFWを有効化後に別SSH接続を再確認。[§2](./DEPLOY-PUBLIC.md#2-firewallvps-providerセキュリティグループ--ufw)
- [ ] **CDN DNS/Proxy**：ドメイン保有者がDNSを設定、対象名をVPSへ向けProxyを有効化。IPv6レコードは実経路・FW確認後のみ。[§3](./DEPLOY-PUBLIC.md#3-dnscdn-proxytls)
- [ ] **CDN TLS**：SSL/TLSモードを`Full (strict)`にし、証明書・ホスト名・期限が一致することを確認。Origin CAならCDN proxy専用、ブラウザ直接信頼なし、期限監視を理解する。[§3](./DEPLOY-PUBLIC.md#3-dnscdn-proxytls)
- [ ] **前段ログ**：nginx `access_log off`、queryを含まない運用を設定し、nginx error log・systemd journal・アプリログを試験用tokenで点検。CDN内部ログやDashboardからqueryが消える保証はない。Logpush利用時は`ClientRequestURI`を含めず、必要なら`ClientRequestPath`を選ぶ。[§4](./DEPLOY-PUBLIC.md#4-クエリを前段ログへ残さない-nginx)
- [ ] **CDN IP信頼境界**：公式IPv4/IPv6 CIDRを取得・妥当性確認し、Web ingressをCDN範囲のみに制限している。`x-real-ip`をこの境界の内側でのみ信頼する。IPレンジを定期照合する。[§2](./DEPLOY-PUBLIC.md#2-firewallvps-providerセキュリティグループ--ufw)、[§5](./DEPLOY-PUBLIC.md#5-nodejssystemd)

## サービス配置・管理鍵・検証

- [ ] **公開用コードを配置**：監査済み公開リポジトリから所有者がclone。Node.js 26 LTS（本手順の固定例26.13.1）と依存関係を確認する。Node 22のBCDice互換修正は統合済み。本手順の配備例はNode 26を使い、最終公開用履歴の検証結果と一致する版を採用する。[DEPLOY-PUBLIC.md §5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **設定と管理鍵を安全に作成**：EnvironmentFileをroot所有・0600にし、`SERVER_PROFILE=public`、`HOST=127.0.0.1`、`CLIENT_IP_HEADER=x-real-ip`、必要な`ADMIN_KEY`、寿命値等を設定。鍵は生成コマンドで作り、出力・CLI引数・Git・ログへ露出させず、安全なパスワードマネージャに保管。**`env`全体やEnvironmentFile全文を出力せず**、[DEPLOY-PUBLIC.md §5の安全な解決値検査](./DEPLOY-PUBLIC.md#public-profileの解決済み設定公開時の合格値)で20部屋/10MiB/100MiB/1GiB/10分/24時間/30分/APIのみ/WebP・JPEG/sniffを確認。個別env上書き時は理由・変更前後の値・負荷/セキュリティ試験根拠・戻し条件を運用記録へ残す。[§5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **追加資源上限の確認**：public profileの実解決値を秘密値を出さず確認する。RoomState 16 MiB、各collection 500/500/500/32/5000、character ext 16384 bytes、participants 500、WS message 1 MiB・30/秒・burst 60、JSON `PUT /state` 16 MiB、upload同時読み込み8/process・2/IP、image metadata 1000/room・20000 total。selfhostはRoomState 64 MiB・WS頻度/burst無効、他のprotocol ceilings/件数既定は同じ。既定から変更する場合、理由・検証根拠・戻し条件を記録する。[§5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **resource limit応答**：state/room metadata上限は `STATE_LIMIT` HTTP 413、全体画像byte/metadata上限は `STORAGE_FULL` HTTP 503、room count上限は `SERVER_FULL` HTTP 503。同時upload上限は `RATE_LIMITED` HTTP 429/`Retry-After: 1`。WS close 4429の前に`STATE_LIMIT` reply、4410は部屋破棄。容量不足では同一hash uploadもbody読込前に拒否され得る旨を案内。
- [ ] **systemd/nginx起動**：nginx構文検査後にreload。systemd serviceを有効化し、Nodeがloopbackの8787のみで待ち受けることを確認。[§5](./DEPLOY-PUBLIC.md#5-nodejssystemd)
- [ ] **API/HTTPS疎通**：`/`が404、`/api/systems`が200、TLS検証成功、HTTP→HTTPS redirect、WebSocket接続・再接続、部屋/会話/画像アップロードを確認。[§6](./DEPLOY-PUBLIC.md#6-安全な確認監視)
- [ ] **容量・負荷ゲート**：20部屋・1 GiB画像総量・BCDice全システム等のcontainer-only負荷証拠と、実VPS相当のメモリ余裕確認が記録されるまで一般公開しない。[§6](./DEPLOY-PUBLIC.md#6-安全な確認監視)
- [ ] **運用監視・ロールバック**：プロセス、OOM、CPU/RAM/swap/disk、5xx、証明書期限、CDN IP範囲を監視し、更新・戻し手順を運用担当が試す。再起動・デプロイで部屋/画像が復元不能に消えることを利用者へ明示。[§6](./DEPLOY-PUBLIC.md#6-安全な確認監視)、[§7](./DEPLOY-PUBLIC.md#7-更新とロールバック)
- [ ] **公開告知**：ベータ・予告なく消失・無保証、メモリ上のみの保持と再起動時消失、部屋上限/寿命、問い合わせ先、セルフホスティング手段を明記して告知。

## 要検証（閉じる条件つき）

- VPS事業者価格/Ubuntuイメージ：要検証[申込直前に通常更新額・税・割引終了後条件および選択可能Ubuntu LTSを注文画面で確認したとき]
- CDNログ/query露出：要検証[試験zoneでqueryを含むリクエストを行い、nginx/journal/Dashboard等の観測面と設定可能なフィールドを確認し、CDN内部は非記録と保証できない旨を告知へ反映したとき]
- CDN WebSocket idle/最大時間：要検証[公式資料でFreeの適用値が明記されるか、対象実環境で無通信接続の切断時刻を計測したとき]
- 2GB負荷：要検証[20部屋と画像上限を含む測定結果でRSS/システムメモリ余裕が確認され、推奨上限が決まったとき]
- Pages成果物：確認済み — `scripts/build-pages.mjs`と`.github/workflows/pages.yml`はいずれも`dist/pages/`を使用。公開後のartifact取得確認はActions確認項目で行う。

## 公開可否の最終判定

- [ ] 上記必須項目をすべて実施し、実測・画面・設定の証拠を所有者が記録した。
- [ ] 未完了の要検証項目が公開可否へ影響しないか判断し、閉じる条件を満たすか、利用者への制限説明を確定した。
- [ ] VPS、DNS、CDN、Pages、Actions、管理鍵に関する変更は所有者本人が確認した。
- [ ] 再起動・更新前に、全stateが消え復旧できないことを参加者へ周知した。
