# 公開ベータ サーバー構築手順（VPS事業者 VPS + CDN）

> **この文書は実行していない手順書です。** 契約、支払い、DNS/CDN変更、GitHub作成・push、サーバ配置は所有者が実施してください。まず「ロックアウト防止ゲート」を満たすまで SSH 設定を変更しないでください。
>
> 対象は Ubuntu LTS の VPS事業者 VPS Ver.3.0、2GB、**Node.js 26 LTS**、systemd、nginx、CDN Proxy を用いる構成です。旧版のNode 22で発生したBCDice named importの起動問題は、default importによる互換修正を統合済みです。修正候補の隔離コピーではNode 22/26双方の起動・API一覧・WS実ダイスを検証しました。本手順の配備例はNode 26に固定し、最終公開用履歴のfresh clone・Docker試験は別途行います。Node は `127.0.0.1:8787` のみで待受けます。コンテナ構成ではありません。

## 0. 先に読む：壊さない・戻れることを確認する

OS更新、SSH認証変更、ファイアウォール変更を誤ると、サーバーから締め出されます。変更前に VPS事業者 コントロールパネルのコンソールへログインできることを確認し、管理画面の復旧手段とスナップショット/再作成手順を確認してください。設定は一つずつ変更し、現SSH接続を開いたままにします。新しいターミナルから別接続して確認してから、次の変更へ進みます。新しい接続に失敗したら現接続を閉じず、変更を戻してください。

```sh
# 1) 現在の接続情報とOSを記録
whoami; id; hostnamectl; cat /etc/os-release
# 2) SSH設定を検査（変更前と各変更後）
sudo sshd -t
# 3) 実効設定を確認（変更後の想定値を必ず目視）
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|pubkeyauthentication) '
# 4) ファイアウォール状態を確認
sudo ufw status verbose
```

**このあと新規VPSの初回ログインを行う場合**、契約画面で2GBプランの通常更新額・税・初回割引後の更新条件を確認し、予算を超えるなら契約を中断してください。金額は本手順で確定していません。提供イメージからサポート中の Ubuntu LTS（64bit）を選び、VPS事業者 セキュリティグループは必要なSSH/HTTP/HTTPSだけにします。既定の `default` を含め、適用ルールを読み違えないでください。SSH公開鍵を登録し、新規サーバ作成時に選びます。初回SSHのユーザーは通常 `root` です。

```sh
# 所有者PC: 秘密鍵を新規作成する場合。秘密鍵は共有/アップロードしない。
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/trpg_public_vps -C trpg-public-vps
# VPS事業者に登録するのは .pub の内容だけ。接続時は下記を使う。
ssh -i ~/.ssh/trpg_public_vps root@<VPS_IPV4>
```

`<VPS_IPV4>` 等の山括弧プレースホルダーは実値に置換し、山括弧自体は入力しません。初回ログイン後、まずOS情報・鍵ログイン・VPS事業者コンソール接続を確認します。OS更新は保守時間に行い、再起動要求が出たら先に以下の管理者ユーザー作成と二重接続確認を済ませます。

```sh
apt update
apt list --upgradable
# 差分と再起動影響を確認してから実行
sudo apt full-upgrade
```

## 1. SSH鍵・一般ユーザー・ロックアウト防止ゲート

初期root接続のターミナルは開いたままにします。一般ユーザー名 `trpgops` は例です。公開鍵をユーザーの `authorized_keys` に設置し、権限を直します。

```sh
adduser trpgops
usermod -aG sudo trpgops
install -d -m 700 -o trpgops -g trpgops /home/trpgops/.ssh
# ここで公開鍵を安全に貼り付ける（秘密鍵ではない）。1行の鍵テキストを入力。
read -r -p 'SSH公開鍵を貼り付けてください: ' PUBKEY
printf '%s\n' "$PUBKEY" > /home/trpgops/.ssh/authorized_keys
unset PUBKEY
chown trpgops:trpgops /home/trpgops/.ssh/authorized_keys
chmod 600 /home/trpgops/.ssh/authorized_keys
```

**別ターミナルで**、今のroot接続を残したまま一般ユーザーの鍵接続を検証します。

```sh
# 所有者PCの別ターミナル
ssh -i ~/.ssh/trpg_public_vps trpgops@<VPS_IPV4>
# 接続後
id; sudo -v; sudo whoami
```

ここで `trpgops`、sudo認証成功、`root` が確認できなければ先へ進みません。VPS事業者コンソールも利用可能なことを再確認します。次にSSH設定をdrop-inで段階的に変更します。OpenSSHは同じ設定項目が複数箇所にあると最初に得た値が使われます。Ubuntuでは`sshd_config`が`/etc/ssh/sshd_config.d/*.conf`を読み、cloud-init由来の`50-cloud-init.conf`が60番のdrop-inより先に値を設定して後続を無視させる場合があります。**書き込んだファイル名ではなく、実効値を合格条件**にします。

```sh
# 変更前に読み込み順と同じ項目の定義箇所を診断する
sudo grep -nE '^[[:space:]]*Include[[:space:]]|^[[:space:]]*(PermitRootLogin|PasswordAuthentication|KbdInteractiveAuthentication|PubkeyAuthentication)[[:space:]]' /etc/ssh/sshd_config
sudo grep -RniE '^[[:space:]]*(PermitRootLogin|PasswordAuthentication|KbdInteractiveAuthentication|PubkeyAuthentication)[[:space:]]' /etc/ssh/sshd_config.d
sudo sshd -t
sudo sshd -T -C user=trpgops,host="$(hostname -f)",addr=<ADMIN_SOURCE_IP> | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication) '
```

`<ADMIN_SOURCE_IP>`は実際に接続している管理PCの送信元IPへ置換します。ssh_config内の`Match`条件に応じて`sshd -T -C`の結果が変わるため、現在の接続元・一般ユーザー条件を合わせます。すでに目的の値なら定義を重ねず、接続テストに進みます。誤った値なら既存接続を保ったまま、`Include`がdrop-inを読む順序と先行設定箇所を特定します。`Include`より前に主設定ファイルで値が設定されていた場合、00ファイルでも覆せません。その行の由来（cloud-init/管理者）を調べ、意図した管理元の設定をバックアップしてから修正するか、変更を中止してください。

通常のUbuntuで`Include /etc/ssh/sshd_config.d/*.conf`が主設定の早い位置にあり、50-cloud-init.confが原因と確認できた場合だけ、00番drop-inを使います。以前の手順で60番を作成済みなら、内容を保全し`*.conf`の読み込み対象から外してから、優先順00の設定を作成します。既存00ファイルがあれば上書きせず原因を診断してください。

```sh
if sudo test -f /etc/ssh/sshd_config.d/60-trpg-public.conf; then
  sudo cp -a /etc/ssh/sshd_config.d/60-trpg-public.conf /root/60-trpg-public.conf.backup
  sudo mv /etc/ssh/sshd_config.d/60-trpg-public.conf /etc/ssh/sshd_config.d/60-trpg-public.conf.disabled
fi
sudo test ! -e /etc/ssh/sshd_config.d/00-trpg-public.conf
sudo tee /etc/ssh/sshd_config.d/00-trpg-public.conf >/dev/null <<'EOF'
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sudo sshd -t
sudo sshd -T -C user=trpgops,host="$(hostname -f)",addr=<ADMIN_SOURCE_IP> | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication) '
```

実効値が`permitrootlogin no`、`passwordauthentication no`、`kbdinteractiveauthentication no`、`pubkeyauthentication yes`の**すべて**と一致する場合だけ反映します。違う場合はreloadせず、`Include`より先に見つかった定義を調査し、00ファイルを盲目的に増やさないでください。既存SSH接続を開いたまま、次を実施します。

```sh
sudo systemctl reload ssh
```

さらに別ターミナルから一般ユーザー鍵で再接続し`sudo -v`を確認してください。失敗時は既存接続/VPS事業者コンソールから、変更前に保存したファイルを戻し、`sshd -t`のあとreloadします。問題がない場合でも復旧コンソールを失わないでください。

## 2. Firewall（VPS事業者セキュリティグループ + UFW）

セキュリティグループとゲストOS両方で絞ります。SSHは作業者の固定IPv4/IPv6がある場合に限り、その送信元だけ許可するのが望ましいです。動的IPやIPv6経路が不明ならルールを決め打ちしないでください。**Webの80/443はCDN公式IPレンジからのみ**許可し、Nodeの8787は外部許可しません。管理者SSHを許可する前に、作業PCの送信元IPと現在のSSH経路を確認します。

CDN IP一覧は公式URLからIPv4/IPv6の両方を取得し、内容を確認してからルールへ反映します。以下はルール追加の例です。UFW有効化前にSSHを明示許可し、別接続で検証します。

```sh
sudo apt install -y nginx ufw curl python3
sudo systemctl stop nginx
# CDN公式配布の範囲を一時ファイルに取得
curl -fsS https://example.com/cdn-docs -o /tmp/cdn-ips-v4
curl -fsS https://example.com/cdn-docs -o /tmp/cdn-ips-v6
# CIDRとして解析できること、行数、内容を確認（出力をレビューしてから適用）
python3 - <<'PY'
import ipaddress
for f in ('/tmp/cdn-ips-v4','/tmp/cdn-ips-v6'):
    rows=[x.strip() for x in open(f) if x.strip()]
    nets=[ipaddress.ip_network(x, strict=True) for x in rows]
    assert all(n.version == (4 if 'v4' in f else 6) for n in nets)
    print(f, len(nets), 'CIDRs; parsed successfully')
PY
cat /tmp/cdn-ips-v4
cat /tmp/cdn-ips-v6
```

次の`<ADMIN_SSH_CIDR>`は作業者の実際の送信元CIDR（例示値ではなく、事前に確認したもの）へ置換します。固定送信元がない場合は、VPS事業者コンソール復旧手段を確保してから個別に安全なSSH制限案を決めます。CDNリストの反映は、リストが空/不正なら中止してください。

```sh
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from <ADMIN_SSH_CIDR> to any port 22 proto tcp
# CDNレンジからのみHTTP/HTTPS。公式一覧を再確認してから適用。
while read -r cidr; do [ -z "$cidr" ] || sudo ufw allow from "$cidr" to any port 80 proto tcp; done < /tmp/cdn-ips-v4
while read -r cidr; do [ -z "$cidr" ] || sudo ufw allow from "$cidr" to any port 443 proto tcp; done < /tmp/cdn-ips-v4
while read -r cidr; do [ -z "$cidr" ] || sudo ufw allow from "$cidr" to any port 80 proto tcp; done < /tmp/cdn-ips-v6
while read -r cidr; do [ -z "$cidr" ] || sudo ufw allow from "$cidr" to any port 443 proto tcp; done < /tmp/cdn-ips-v6
sudo ufw status numbered
```

上のSSHルールも含む一覧を目視し、不要な広域許可がないと確認したあとに限り有効化します。

```sh
sudo ufw --force enable
sudo ufw status verbose
```

SSHの別接続と、VPS事業者セキュリティグループの規則を再確認します。IPv6を有効にしている場合、UFW IPv6対応も確認してください。CDN公式CIDRは更新され得るため、公式URLと照合し定期更新します。WebをCDN IPに絞ると、DNSをDNS-onlyへ切り替えた際に直アクセスできません（意図した防御）。CDN IP取得・照合・反映の運用を失わないでください。

## 3. DNS・CDN Proxy・TLS

CDNに所有ドメインを登録し、ネームサーバー変更はレジストラで所有者自身が実施します。DNSに`A <HOST> <VPS_IPV4>`を作成し、Proxyを有効（オレンジ雲）にします。AAAAレコードを使うのは、VPSのIPv6・FW・nginxのIPv6待受けを確認済みの場合だけです。Origin制限などCDN以外の認証を追加してアプリ独立性を変えないでください。origin側ではFWによりCDNの接続元範囲のみを許可します。

CDN SSL/TLSを**Full (strict)**に設定します。Origin側はドメイン名が一致する有効な証明書を443で提示する必要があります。CDN Origin CAを使う場合、証明書はCDN経由専用で、ブラウザが直接信頼する公開証明書ではありません。DNS-onlyに一時変更して直接閲覧する構成には使えません。証明書・秘密鍵は安全な経路でサーバに配置し、秘密鍵はrootだけが読めるようにします。

```sh
sudo install -d -m 700 /etc/nginx/tls
# <ORIGIN_CERT_FILE> と <ORIGIN_KEY_FILE> は安全に転送した実ファイルへのパス。
sudo install -o root -g root -m 644 <ORIGIN_CERT_FILE> /etc/nginx/tls/origin.crt
sudo install -o root -g root -m 600 <ORIGIN_KEY_FILE> /etc/nginx/tls/origin.key
```

CDNのHTTP/HTTPSポート可否、証明書画面、DNS反映状態は設定時点で確認してください。料金・プラン・画面名は変わる可能性があります。Full (strict)を有効にする前にOrigin TLS検証ができる状態を作ります。公開サーバURLが決まっていない間は、Pages側接続先設定も未完成です。

## 4. クエリを前段ログへ残さない nginx

Ubuntuの既定サイトが有効な場合は無効化し、専用サイトだけを使います。nginxはインストール時に起動します。設定ファイルを書き込み、`nginx -t`が成功してから有効化・reloadしてください。

招待 `?token=` は現仕様で継続します。nginxの通常access logは無効にし、nginx自身がリクエストURIを記録しない構成にします。アプリがURLやトークンをログに出さないこともテストしてください。nginxの error log を `crit` に抑えても、ログにURIが絶対に出ない保証ではありません。journald/nginx/アプリの出力を試験し、token値が記録されないことを確認します。

```sh
sudo tee /etc/nginx/sites-available/trpg-public >/dev/null <<'EOF'
server {
    listen 80;
    server_name <PUBLIC_HOSTNAME>;
    access_log off;
    error_log /var/log/nginx/trpg-error.log crit;
    return 301 https://$host$request_uri;
}
server {
    listen 443 ssl;
    server_name <PUBLIC_HOSTNAME>;
    ssl_certificate     /etc/nginx/tls/origin.crt;
    ssl_certificate_key /etc/nginx/tls/origin.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;
    error_log /var/log/nginx/trpg-error.log crit;
    client_max_body_size 11m;
    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header x-real-ip $http_x_real_ip;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
EOF
sudo rm -f /etc/nginx/sites-enabled/default
sudo ln -sfn /etc/nginx/sites-available/trpg-public /etc/nginx/sites-enabled/trpg-public
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
```

先に`<PUBLIC_HOSTNAME>`を置換し、同名の既存symlink/siteがないか`ls -l /etc/nginx/sites-enabled/`で確認します。`client_max_body_size`はアプリ10MiBにHTTPヘッダー等の余裕を加えたnginx側上限であり、アプリの画像上限を変えるものではありません。`proxy_read_timeout`はnginxの設定値です。CDN側のWebSocketアイドル秒数の保証ではありません。WebSocketは無通信で切断され得るため、アプリのheartbeat/reconnectを前提にし、未確認の秒数をCDN仕様と断定しないでください。

nginx `access_log off`はnginxアクセスログを抑止しますが、CDN側の全内部ログ・Dashboardや他のCDN製品からqueryを消去する保証ではありません。Logpushを使う場合、`ClientRequestURI`（queryを含むURI）を選ばず、必要な場合はqueryを含まない`ClientRequestPath`を選択します。CDN内部の保存・閲覧範囲は公開資料では確定できません。CDN Logpush URIを手順に直接含めたり、CDNが完全に記録しないと約束したりしません。

## 5. Node.js・systemd

公開先リポジトリは所有者が`iyokan-royith/iyokan-trpg-session-platform`に作成し、履歴を監査した公開用コピーをpushします。ここでGitHub作成/pushは行いません。公開用リポジトリができるまで次へ進まないでください。`<REPO_URL>`は所有者が公開したURLに置換します。

### Node.js 26 LTSの導入（公式配布物を固定し、shell scriptをpipe実行しない）

Node公式サイトでNode.js 26 LTS「Lithium」の配布一覧と、Linux x64/arm64の圧縮バイナリが公開されていることを確認しています。確認時点の固定例は26.13.1 LTS（2026-11-11公開）です。Node 22互換修正は統合済みですが、本手順では検証した26系の配備例を使います。次の固定版は導入当日にNode公式のRelease/Archiveと公式SHA-256一覧で確認してください。バージョン、Linuxアーキテクチャ、SHA-256を保守記録へ記録します。[Node.js 26.13.1 LTS release](https://nodejs.org/en/blog/release/v26.13.1)・[公式配布一覧](https://nodejs.org/en/download/archive/v26.13.1)・[公式SHA-256一覧](https://nodejs.org/dist/v26.13.1/SHASUMS256.txt)。

以下は公式Node配布物を個別に取得し、同じ公式リリースディレクトリのSHA-256ファイルで検査してから展開する手順です。`curl | sh`、`curl | bash`は使いません。SSH接続したCPUアーキテクチャがamd64/x64またはarm64か確認し、対応する公式資材がない場合は中断します。

```sh
sudo apt update
sudo apt install -y ca-certificates curl xz-utils
NODE_VERSION=26.13.1
case "$(dpkg --print-architecture)" in
  amd64) NODE_ARCH=x64 ;;
  arm64) NODE_ARCH=arm64 ;;
  *) echo '未対応アーキテクチャ。Node公式一覧を確認してください。' >&2; exit 1 ;;
esac
NODE_FILE="node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
cd /tmp
curl -fSLO "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_FILE}"
curl -fSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
awk -v f="$NODE_FILE" '$2 == f {print $1 "  " $2}' SHASUMS256.txt > node-checksum.txt
test "$(wc -l < node-checksum.txt)" -eq 1
sha256sum --check node-checksum.txt
sudo install -d -m 755 /usr/local/lib/nodejs
sudo tar -xJf "$NODE_FILE" -C /usr/local/lib/nodejs
sudo ln -sfn "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${NODE_ARCH}/bin/node" /usr/local/bin/node
sudo ln -sfn "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${NODE_ARCH}/bin/npm" /usr/local/bin/npm
sudo ln -sfn "/usr/local/lib/nodejs/node-v${NODE_VERSION}-linux-${NODE_ARCH}/bin/npx" /usr/local/bin/npx
node --version
npm --version
```

`sha256sum --check`が失敗、checksum行が0件/複数件、または`node --version`が`v26.13.1`以外なら先へ進まず、ダウンロード物を削除して公式配布一覧を再確認します。公式リリースページとファイル名は確認済みですが、この手順は未実行です。Node 22の互換修正を採用する場合はPR/commit、npm test/typecheck/E2E、Dockerでの named export再現試験、クリーンなNode 22での起動確認を統合証拠として記録してから文書を改定してください。

次にアプリを専用ユーザーで配置します。

```sh
sudo useradd --system --create-home --home-dir /srv/trpg --shell /usr/sbin/nologin trpg
sudo install -d -o trpg -g trpg -m 0750 /srv/trpg/app
sudo -u trpg git clone <REPO_URL> /srv/trpg/app
cd /srv/trpg/app
sudo -u trpg npm ci --omit=dev
```

アプリが`tsx`を本番起動時にも必要とする構成なら`--omit=dev`では不足する可能性があります。`package.json`では`tsx`がdependencies、TypeScriptがdevDependenciesです。fresh cloneで`npm ci --omit=dev`後に`npm start`が成功することをローカル検証済みでない限り、`npm ci`（開発依存も含む）を用いて動かすか、ビルド/本番起動方式を別途確定してください。以下のsystemd例は現在のpackage script `npm start` に従います。

秘密を含むEnvironmentFileを作成し、値を画面へ表示しません。

```sh
sudo install -o root -g root -m 600 /dev/null /etc/trpg-public.env
sudoedit /etc/trpg-public.env
```

次を入力してください。`ADMIN_KEY`は32文字以上のランダム値に置き換え、画面共有・コマンド引数・Git・チケットには貼りません。下の`openssl`コマンドで鍵を生成し、rootだけが読めるファイルへ直接保存できます。ファイルを開いて安全なパスワードマネージャへ登録したあと、値をEnvironmentFileへ貼り付けるのは所有者の手作業です。

```sh
sudo sh -c 'umask 077; openssl rand -base64 48 > /root/trpg-admin-key.txt'
# 値を端末/ログに出さないこと。安全なローカル端末でのみ確認して環境ファイルへ設定。
sudo chmod 600 /root/trpg-admin-key.txt
```

`/etc/trpg-public.env`の例です。秘密値はダミーであり、実値をここに保存しないでください。

```ini
SERVER_PROFILE=public
HOST=127.0.0.1
PORT=8787
CLIENT_IP_HEADER=x-real-ip
ADMIN_KEY=<32文字以上の実鍵>
ROOM_IDLE_TTL_MS=600000
ROOM_MAX_LIFETIME_MS=86400000
ROOM_EXPIRY_WARNING_MS=1800000
SERVE_CLIENT=false
```

### public profileの解決済み設定（公開時の合格値）

この表は固定版`src/server/config.ts`・`src/protocol/schemas.ts`の解決値です。環境変数を個別に設定するとprofileの値を上書きできるため、公開サーバの既定値は下表の通りです。所有者は運用要件に合わせて設定を変更できますが、公開前に解決値を確認し、資源上限を緩める場合は容量・負荷・セキュリティへの影響と戻し条件を評価してください。設定変更そのものを禁止するものではありません。

| 解決設定 | 公開値 | 対応環境変数 |
|---|---:|---|
| `SERVER_PROFILE` | `public` | `SERVER_PROFILE` |
| 最大同時部屋 | 20 | `MAX_ROOMS` |
| 画像1枚上限 | 10 MiB = 10,485,760 bytes | `MAX_IMAGE_BYTES` |
| 1部屋画像合計 | 100 MiB = 104,857,600 bytes | `MAX_ROOM_IMAGE_BYTES` |
| 全体画像合計 | 1 GiB = 1,073,741,824 bytes | `MAX_TOTAL_IMAGE_BYTES` |
| 部屋アイドル寿命 | 10分 = 600,000 ms | `ROOM_IDLE_TTL_MS` |
| 作成からの最大寿命 | 24時間 = 86,400,000 ms | `ROOM_MAX_LIFETIME_MS` |
| 終了予告 | 30分前 = 1,800,000 ms | `ROOM_EXPIRY_WARNING_MS` |
| クライアント配信 | `false`（APIのみ） | `SERVE_CLIENT` |
| 受入画像MIME | `image/webp,image/jpeg` | `ALLOWED_IMAGE_TYPES` |
| 画像実体の先頭バイト検査 | `true` | `VERIFY_IMAGE_CONTENT` |
| 部屋あたり画像metadata件数 | 1,000 | `MAX_ROOM_IMAGES` |
| 全体画像metadata件数 | 20,000 | `MAX_TOTAL_IMAGES` |
| 部屋あたり参加者（接続中+切断履歴） | 500 | `MAX_ROOM_PARTICIPANTS` |
| 部屋状態JSON上限 | 16 MiB = 16,777,216 bytes | `MAX_ROOM_STATE_BYTES` |
| JSON body上限 | 16 MiB = 16,777,216 bytes | `MAX_JSON_BYTES` |
| 部屋キャラクター / 駒 / パネル / タブ / メッセージ数上限 | 500 / 500 / 500 / 32 / 5,000 | `MAX_ROOM_CHARACTERS` / `MAX_ROOM_PIECES` / `MAX_ROOM_PANELS` / `MAX_ROOM_TABS` / `MAX_ROOM_MESSAGES` |
| キャラクター`ext`上限 | 16 KiB = 16,384 bytes | `MAX_CHARACTER_EXT_BYTES` |
| WebSocketメッセージ上限 | 1 MiB = 1,048,576 bytes | `WS_MAX_MESSAGE_BYTES` |
| WebSocket送信頻度 / burst | 30 messages/s / 60 | `RATE_LIMIT_WS_MESSAGES_PER_SECOND` / `RATE_LIMIT_WS_BURST` |
| 読込中画像upload上限（全体 / IPごと） | 8 / 2 | `MAX_CONCURRENT_IMAGE_UPLOADS` / `MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP` |
| IPレート制限（部屋作成 / WS接続 / 画像upload） | 10/時 / 120/10分 / 120/10分 | `RATE_LIMIT_ROOM_CREATE_MAX`+`RATE_LIMIT_ROOM_CREATE_WINDOW_MS` / `RATE_LIMIT_WS_CONNECT_MAX`+`RATE_LIMIT_WS_CONNECT_WINDOW_MS` / `RATE_LIMIT_IMAGE_UPLOAD_MAX`+`RATE_LIMIT_IMAGE_UPLOAD_WINDOW_MS` |

設定確認時に`env`全体、`systemctl show ... Environment`、設定ファイル全文、ADMIN_KEYを含む出力を表示/記録しないでください。次の検査はEnvironmentFileを読み込んで、許可した非秘密の解決値だけを出します。鍵値は出力しません。**環境変数すべてを表示するコマンドは実行しないでください。**

```sh
sudo bash -c 'set -a; . /etc/trpg-public.env; set +a; cd /srv/trpg/app; node --import tsx --input-type=module <<'\''JS'\''
import { resolveConfig } from "./src/server/config.ts";
const c = resolveConfig();
const safe = {
  profile: c.profile,
  maxRooms: c.limits.maxRooms,
  maxImageBytes: c.limits.maxImageBytes,
  maxRoomImageBytes: c.limits.maxRoomImageBytes,
  maxTotalImageBytes: c.limits.maxTotalImageBytes,
  idleTtlMs: c.idleTtlMs,
  maxLifetimeMs: c.maxLifetimeMs,
  expiryWarningMs: c.expiryWarningMs,
  serveClient: c.serveClient,
  allowedImageTypes: c.allowedImageTypes,
  verifyImageContent: c.verifyImageContent,
  maxRoomImages: c.limits.maxRoomImages,
  maxTotalImages: c.limits.maxTotalImages,
  maxRoomParticipants: c.maxRoomParticipants,
  maxRoomStateBytes: c.maxRoomStateBytes,
  maxJsonBytes: c.maxJsonBytes,
  maxRoomCharacters: c.maxRoomCharacters,
  maxRoomPieces: c.maxRoomPieces,
  maxRoomPanels: c.maxRoomPanels,
  maxRoomTabs: c.maxRoomTabs,
  maxRoomMessages: c.maxRoomMessages,
  maxCharacterExtBytes: c.maxCharacterExtBytes,
  wsMaxMessageBytes: c.wsMaxMessageBytes,
  wsMessagesPerSecond: c.wsMessagesPerSecond,
  wsMessageBurst: c.wsMessageBurst,
  maxConcurrentImageUploads: c.maxConcurrentImageUploads,
  maxConcurrentImageUploadsPerIp: c.maxConcurrentImageUploadsPerIp,
  rateLimits: c.rateLimits
};
console.log(JSON.stringify(safe, null, 2));
if (c.profile !== "public" || c.limits.maxRooms !== 20 ||
    c.limits.maxImageBytes !== 10485760 || c.limits.maxRoomImageBytes !== 104857600 ||
    c.limits.maxTotalImageBytes !== 1073741824 || c.idleTtlMs !== 600000 ||
    c.maxLifetimeMs !== 86400000 || c.expiryWarningMs !== 1800000 ||
    c.serveClient !== false || c.allowedImageTypes.join(",") !== "image/webp,image/jpeg" ||
    c.verifyImageContent !== true || c.limits.maxRoomImages !== 1000 ||
    c.limits.maxTotalImages !== 20000 || c.maxRoomParticipants !== 500 ||
    c.maxRoomStateBytes !== 16777216 || c.maxJsonBytes !== 16777216 ||
    c.maxRoomCharacters !== 500 || c.maxRoomPieces !== 500 || c.maxRoomPanels !== 500 ||
    c.maxRoomTabs !== 32 || c.maxRoomMessages !== 5000 || c.maxCharacterExtBytes !== 16384 ||
    c.wsMaxMessageBytes !== 1048576 || c.wsMessagesPerSecond !== 30 || c.wsMessageBurst !== 60 ||
    c.maxConcurrentImageUploads !== 8 || c.maxConcurrentImageUploadsPerIp !== 2 ||
    JSON.stringify(c.rateLimits) !== JSON.stringify({
      roomCreate: { max: 10, windowMs: 3600000 },
      wsConnect: { max: 120, windowMs: 600000 },
      imageUpload: { max: 120, windowMs: 600000 }
    })) process.exit(1);
JS'
```

コマンドが非ゼロ終了、または表示値が検査条件と違う場合は公開を止めて原因を確認します。JSONには意図的に`adminKey`やprocess.envを含めていません。所有者が設定を意図的に変更する場合、この検査の期待値も承認した設定に合わせて明示的に更新し、公開前に解決値と資源影響を確認してください。設定変更自体を禁止するものではありません。

CDNの接続元しかnginxに届かないFW設定を先に完成させてください。`CLIENT_IP_HEADER=x-real-ip`はその境界がある場合にのみ信頼します。nginxはCDN IP範囲からの接続で受けた`x-real-ip`をNodeへ転送します。FWが直接接続を許す状態では送信者が偽装でき、レート制限を迂回できます。

```sh
sudo tee /etc/systemd/system/trpg-public.service >/dev/null <<'EOF'
[Unit]
Description=TRPG public beta API
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=trpg
Group=trpg
WorkingDirectory=/srv/trpg/app
EnvironmentFile=/etc/trpg-public.env
ExecStart=/usr/local/bin/npm start
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/trpg

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now trpg-public
sudo systemctl status trpg-public --no-pager
sudo ss -ltnp | grep -E ':(8787|443|80)\b'
```

Nodeが`127.0.0.1:8787`でのみlistenし、外部インターフェースの8787が開いていないことを確認します。Nodeを`/usr/local/bin`へ導入する手順のため、`ExecStart=/usr/local/bin/npm start`を使用します。別の場所へ導入した場合は`command -v npm`の結果に合わせてunitを変更してください。

## 6. 安全な確認・監視

まずサーバ内でroot秘密を含まない読み取り専用チェックをします。アプリに独立health endpointがあるとは仮定しません。`GET /`はpublic profileでは404が期待値です。`GET /api/systems`の実パスはOpenAPIで確認し、公開URLと証明書検証を確認します。

```sh
# Nodeのloopback listen
sudo ss -ltnp | grep ':8787'
# Nodeが外部アドレスで待受けていないことを目視（127.0.0.1:8787だけを期待）
curl -i http://127.0.0.1:8787/
curl -i https://<PUBLIC_HOSTNAME>/
# TLS証明書検証とHTTPS応答を確認。-k/--insecureは使わない。
curl -fsS https://<PUBLIC_HOSTNAME>/api/systems -o /dev/null -w '%{http_code}\n'
sudo systemctl is-active trpg-public nginx
sudo journalctl -u trpg-public --since '10 minutes ago' --no-pager
sudo tail -n 100 /var/log/nginx/trpg-error.log
```

期待値は`/`が404（クライアント非配信）、`/api/systems`が200、nginx/TLSが稼働。journal/error logにトークン、本文、管理鍵、URL queryがないか確認します。CDN Dashboard/Analytics/Eventsにqueryが一切ないとは保証できません。Logpushを構成するならqueryを含むURIフィールドを選ばないでください。

外部の別ネットワークから確認：`https://<PUBLIC_HOSTNAME>`で証明書検証が成功し、API応答、HTTPSへのHTTP redirect、WebSocket接続、ルーム作成・会話・WebP/JPEG画像アップロードが動くことを確認します。テストルームに本物の個人情報を入れないでください。公開前に20部屋/1 GiB上限の負荷試験と実VPS相当環境でのメモリ余裕確認が必要です（container-only測定はVPS安全性の証明ではありません。`docs/LOAD-TEST.md`参照）。2GBで収まることを推測で断定せず、実測結果と閾値を別途記録してください。

監視対象：`systemctl is-active trpg-public nginx`、CPU/RAM/swap/disk、journalの再起動・OOM、nginx 5xx、CDN TLS状態、Origin証明書期限。週次または変更時にCDN公式IPv4/IPv6一覧とFW許可範囲を照合します。CDN WebSocketの標準アイドル秒数は確認資料に具体値なし。HTTP proxy timeout数値をWebSocket寿命として流用せず、無通信時切断とheartbeat/reconnectは実環境で測ります。

## 7. 更新とロールバック

ベータサーバは無保証・予告なく消える試用サービスです。部屋・状態・画像・トークンはメモリ上だけで、ディスクへ保存されません。**Nodeプロセス再起動、systemd再起動、クラッシュ、ホスト再起動、デプロイで全ルーム状態・画像が消失します。復元できるバックアップはありません。** 更新前に参加者へ告知し、必要な控えを保存してもらいます。

更新前に稼働版と設定の保護されたバックアップを取り、秘密ファイルをリポジトリに含めず、新しいcommitを別ディレクトリへcheckout/installし、テストを実施します。切替は停止/再起動を伴い、全stateが消えます。

```sh
# 変更前の状態を記録（秘密値は出力・保存しない）
sudo systemctl status trpg-public --no-pager
cd /srv/trpg/app && sudo -u trpg git rev-parse --short HEAD
# 配置先をバックアップ（.gitとソース。環境変数ファイルは別管理）
sudo cp -a /srv/trpg/app /srv/trpg/app.rollback
# 新しい公開済みcommitへ更新。<RELEASE_COMMIT>は監査済みcommitに置換。
sudo -u trpg git -C /srv/trpg/app fetch --all --tags
sudo -u trpg git -C /srv/trpg/app checkout <RELEASE_COMMIT>
sudo -u trpg npm --prefix /srv/trpg/app ci
sudo systemctl restart trpg-public
sudo systemctl is-active trpg-public nginx
curl -fsS https://<PUBLIC_HOSTNAME>/api/systems -o /dev/null -w '%{http_code}\n'
```

この手順は短時間でもサービス停止と部屋消失を起こします。検証失敗時、元commitへ戻して再起動しますが、それでもすでに消えたstateは戻りません。

```sh
# <PREVIOUS_COMMIT>を更新前に記録したcommitへ置換
sudo -u trpg git -C /srv/trpg/app checkout <PREVIOUS_COMMIT>
sudo -u trpg npm --prefix /srv/trpg/app ci
sudo systemctl restart trpg-public
sudo systemctl is-active trpg-public nginx
curl -fsS https://<PUBLIC_HOSTNAME>/api/systems -o /dev/null -w '%{http_code}\n'
```

コード更新、`npm ci`の挙動、サービス稼働を確認してから公開再開を判断します。nginx設定を変更した場合は`sudo nginx -t`が成功するまでreloadせず、前の設定へ戻して検査・reloadします。DNS/TLS障害では、CDN Proxyを安易にDNS-onlyへ切り替えないでください（CDN IP限定FW・Origin CA構成では直アクセスできません）。復旧はVPS事業者コンソール、nginx設定、証明書、CDN Full(strict)を一つずつ確認します。

## 8. GitHub公開・Pages・Actions（所有者が実施）

この手順の作成者はGitHub操作を実行しません。所有者は履歴を書き換えた公開用ディレクトリだけを使い、内部IP/ホスト名/ローカルパス/鍵/トークン様文字列/メール等が履歴に残っていないこととテスト完了を確認してください。公開先：`iyokan-royith/iyokan-trpg-session-platform`（MIT）。

```sh
# 公開用ディレクトリに移動してから。<PUBLIC_REPO_DIR>を置換。
cd <PUBLIC_REPO_DIR>
git status --short
git log --all --oneline -5
# 未設定なら remoteを登録（GitHub repoはブラウザまたはghで所有者が作成）
gh repo create iyokan-royith/iyokan-trpg-session-platform --public --source=. --remote=origin --push
```

`gh repo create`はリポジトリ作成とpushを行うため、最終差分・秘密・履歴を確認した後にだけ所有者が実行します。Webで空のrepoを作る場合は次を実行します。

```sh
git remote add origin https://github.com/iyokan-royith/iyokan-trpg-session-platform.git
git push -u origin <PUBLIC_BRANCH>
```

Pagesは静的クライアント配布のみで、Node/WebSocket APIのホストではありません。主としてSaaS提供にPagesを使わず、単一の静的クライアントの配布に限ります。GitHub repo Settings → Pages → Build and deployment → Source で **GitHub Actions** を選び、ActionsタブでCI・Pages workflow実行結果を確認します。Actions権限は必要最小限にします。

**Pages成果物の構成は確定**：`node scripts/build-pages.mjs`が静的配布物を`dist/pages/`へ生成し、利用規約・免責・データ保持説明・連絡先などの静的規約ページも同じ成果物へ同梱する前提です。Actionsのbuild jobでは同じNodeバージョンを使い、CIが実行するこのコマンドの後に**`dist/pages/`だけ**をPages artifactとしてuploadします。Actions workflowのartifact対象、ローカル静的サーバでの確認対象、Pages上の公開対象をすべて`dist/pages/`に揃えます。公開repoの最新CI資材と食い違う旧手順・出力dirを残さないでください。

```sh
# 公開repoのrootから。生成後の成果物名と規約ページを点検
node scripts/build-pages.mjs
test -d dist/pages
find dist/pages -maxdepth 2 -type f -print
```

公開APIの既定URLは `scripts/build-pages.mjs` の `endpoint` 1か所で設定します。未定の間は `.invalid` の仮置きとし、公開前に実URLへ置き換えて再ビルドしてください。Pages生成物では `DEFAULT_SERVER` 宣言全体を置き換え、Pages自身のoriginをAPIとして扱いません。入力欄・`?server=`による接続先指定は引き続き利用できます。

ローカル統合時に同コマンドの成功と、`dist/pages/`への `index.html`・`terms.html`・`privacy.html`・`contact.html` の生成を確認済みです。要検証[最終公開用履歴のfresh cloneでも同じ生成物を確認し、静的配信から公開用設定のAPIへのブラウザ接続を確認する]。GitHub上のActions・Pagesは所有者が公開時に確認します。

## 9. 参考・未検証事項

- アプリ環境変数・public既定値：`src/server/config.ts`、`src/server/main.ts`、`package.json`（Node >=22、`npm start`）。
- CDNのIP range、WebSocket、HTTP接続制限、ログフィールドとLogpushの仕様は[CDN公式IP一覧](https://example.com/cdn-docs)、[IPv6](https://example.com/cdn-docs)、[WebSockets](https://example.com/cdn-docs)、[Connection limits](https://example.com/cdn-docs)、[HTTP Requests dataset](https://example.com/cdn-docs)を設定時に再確認します。
- CDN Logpushで`ClientRequestPath`はqueryなし、`ClientRequestURI`はqueryを含みます。Logpush機能はCDN内部の全ログ・Dashboard・別製品の記録を無効にするものではありません。CDN内部の保存・閲覧範囲は保証できません。
- CDN Free WebSocket無通信切断の具体的秒数/最大接続時間、通常proxyの個別timeoutは未確定です。要検証[公式資料にFreeの適用値が明記されるか、対象構成の実接続で切断時刻が計測されたとき]
- VPS事業者の2GB通常更新価格（税込）・Ubuntu選択可能イメージは契約画面で確認します。要検証[申込直前に通常更新額・税・割引終了後条件と選択イメージを確認したとき]
- 2GBでの満室負荷・BCDice全システム読込が収まるかは実測ゲートです。要検証[20部屋・最大画像負荷を含む測定記録でRSS/メモリが安全域内と確認されたとき]
- CDN Origin CA・Full(strict)、nginxのログ設定、実サービスのnginx error log/journaldにquery値が残らないことは実サーバで確認していません。要検証[テスト用token値を使ったリクエスト後、nginx/journal/CDN設定を確認し、nginx等のquery露出箇所を特定・対処したとき]
- 本文の構築・疎通・負荷試験・更新・ロールバックはすべて未実行です。