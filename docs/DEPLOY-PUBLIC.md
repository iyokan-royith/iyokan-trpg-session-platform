# 公開ベータ サーバー構築手順（VPS + Caddy）

> 契約、支払い、DNS変更、GitHub作成・push、サーバ配置は所有者が実施してください。まず「ロックアウト防止ゲート」を満たすまで SSH 設定を変更しないでください。
>
> 対象は Ubuntu LTS（64bit）、メモリ 2GB 以上を目安とする VPS、**Node.js 26 LTS**、systemd、Caddyを用いる構成です。公開前に実VPS相当の負荷試験で必要な資源を確かめてください。Nodeは`127.0.0.1:8787`のみで待ち受けます。コンテナ構成ではありません。

## 0. 先に読む：壊さない・戻れることを確認する

OS更新、SSH認証変更、ファイアウォール変更を誤ると、サーバーから締め出されます。変更前に、SSHが使えなくなったときの戻り方を確保してください。VPS事業者がコンソール（SSHを使わずに操作できる画面）を提供していれば接続できることを確かめ、あわせてスナップショットや再作成の手順を確認します。コンソールが無い事業者では、スナップショットから戻せること、または作り直してもよい状態であることを確かめてから進め、どちらも無ければSSH設定とファイアウォールの変更を始めないでください。設定は一つずつ変更し、現SSH接続を開いたままにします。新しいターミナルから別接続して確認してから、次の変更へ進みます。新しい接続に失敗したら現接続を閉じず、変更を戻してください。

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

**新規VPSを用意する場合**、VPS事業者の管理画面で料金・更新条件を確認し、予算に合うことを確かめてください。サポート中の Ubuntu LTS（64bit）を選び、メモリは2GB以上を目安に、公開前の負荷試験で適切な規模を確かめます。事業者側のファイアウォールがある場合は、必要なSSH/HTTP/HTTPSだけを許可します。既定で適用されるルールや複数のルールの組み合わせで、意図しない受信が許可されていないか、実際に効いているルール全体を確認してください。SSH公開鍵を登録し、新規サーバ作成時に選びます。初回SSHのユーザーは通常 `root` です。

```sh
# 所有者PC: 秘密鍵を新規作成する場合。秘密鍵は共有/アップロードしない。
ssh-keygen -t ed25519 -a 64 -f ~/.ssh/trpg_public_vps -C trpg-public-vps
# VPS事業者の管理画面に登録するのは .pub の内容だけ。接続時は下記を使う。
ssh -i ~/.ssh/trpg_public_vps root@<VPS_IPV4>
```

`<VPS_IPV4>` 等の山括弧プレースホルダーは実値に置換し、山括弧自体は入力しません。初回ログイン後、まずOS情報・鍵ログインと、§0で確保した戻り方（コンソール、スナップショット、または作り直し）が使えることを確認します。OS更新は保守時間に行い、再起動要求が出たら先に以下の管理者ユーザー作成と二重接続確認を済ませます。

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

ここで `trpgops`、sudo認証成功、`root` が確認できなければ先へ進みません。§0で確保した戻り方が使えることを再確認します。次にSSH設定をdrop-inで段階的に変更します。OpenSSHは同じ設定項目が複数箇所にあると最初に得た値が使われます。Ubuntuでは`sshd_config`が`/etc/ssh/sshd_config.d/*.conf`を読み、cloud-init由来の`50-cloud-init.conf`が60番のdrop-inより先に値を設定して後続を無視させる場合があります。**書き込んだファイル名ではなく、実効値を合格条件**にします。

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

さらに別ターミナルから一般ユーザー鍵で再接続し`sudo -v`を確認してください。失敗時は既存接続（コンソールがあればコンソール）から、変更前に保存したファイルを戻し、`sshd -t`のあとreloadします。どちらも使えなくなった場合は、§0で確認したスナップショットからの復元か作り直しで戻します。

## 2. ファイアウォール（事業者側のファイアウォール + UFW）

事業者側のファイアウォール（セキュリティグループ等。無ければUFWだけ）とUFWで受信を制限します。SSH (22/tcp) は確認済み管理元のみに許可し、80/tcpと443/tcpはインターネット全体から到達できるようにします（ACME検証とHTTPSアクセスに必要）。8787/tcpは外部へ開けません。Nodeは127.0.0.1だけで待ち受けます。SSHを変更する前に、別接続と§0の戻り方を確保してください。

```sh
sudo apt install -y ufw curl ca-certificates
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from <ADMIN_SSH_CIDR> to any port 22 proto tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw status numbered
```

`<ADMIN_SSH_CIDR>`は実際の管理元CIDRに置換します。固定送信元を特定できない場合、接続中のSSHを失う危険を評価し、§0の戻り方を確保するまでSSH制限を適用しません。規則を目視してから有効化し、別ターミナルでSSH接続を再確認します。

```sh
sudo ufw --force enable
sudo ufw status verbose
```

事業者側のファイアウォールも同じ方針にし、IPv6を有効にする場合はIPv6のSSH制限と80/443到達性を確認してください。VPSの固定IPがDNSに直接対応するため、そのIPは公開されます。CDNなどの前段による攻撃吸収はありません。アプリには部屋数・回数・画像容量等の上限がありますが、これらはネットワークDDoS防御の代わりにはなりません。

## 3. DNSとHTTPS（Caddy）

公開用ホスト名（例 `api.example.com`）のA/AAAAレコードをVPSのIPに向けます。独自ドメインでも無料サブドメインのサービスでも選べます。共有ドメインの下の名前を使う場合は、その共有ドメインがPublic Suffix Listに載っているか確認してください。載っていない場合、Let’s Encryptの発行上限を他の利用者と分け合います。また、無活動で名前が失効する条件がないか確認してください。DNSサービスのログイン情報やAPIキーは秘密として扱い、文書・シェル履歴・公開リポジトリ・通常ログに残しません。VPSの固定IPに対する動的更新の仕組みは不要です。AAAAを設定するのはVPSでIPv6が有効で、事業者側のファイアウォール・UFW双方でIPv6の80/443到達性を確認した場合だけです。



Caddy公式APT手順で導入します。パッケージはsystemdサービスとして起動されます。

```sh
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install caddy
```

DNSが公開用ホスト名をVPSのIPに解決すること、外部から80/443へ到達できることを先に確かめます。`/etc/caddy/Caddyfile`を次のように設定し、ホスト名を実際の公開名に置換します。

```caddyfile
<PUBLIC_HOSTNAME> {
    log {
        output discard
    }

    reverse_proxy 127.0.0.1:8787 {
        header_up X-Real-IP {remote_host}
    }
}
```

Caddyはホスト名を使ったサイトで自動HTTPSと証明書の取得・更新を行います。Caddyのreverse_proxyはWebSocket Upgradeを中継します。`header_up`でクライアントが送ったX-Real-IPを接続相手のremote_hostで上書きします。Nodeはloopbackのみで待ち受けるので、外部からNodeへ直接つないでこのヘッダを偽装できません。`CLIENT_IP_HEADER=x-real-ip`を設定してください。先頭値を採用するカンマ区切りヘッダを信頼せず、Caddyの上書きとloopback境界を維持します。

Caddyのアクセスログは`log`ディレクティブを設定したときに有効になるため、上記は明示的にdiscardします。Caddyの診断ログやsystemd journalは別経路です。アプリ側・OS・ホスティング事業者のログまで非記録とは約束できません。HTTPSへの自動リダイレクトもCaddyが処理します。

```sh
sudoedit /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo systemctl is-active caddy
```

秘密token入りの試験URLは記録・貼り付けしない専用端末から一度だけリクエストし、Caddy journal、`trpg-public` journal、OSのログに固有の試験tokenとqueryが残らないか確認します。Caddyのアクセスログをdiscardしても、エラー/診断ログやアプリ例外ログにURLが現れないことまでは設定だけで保証できません。検査後は試験用tokenを無効化し、発見したログを削除・保護してください。

Let's Encryptの証明書発行には共有のレート制限があります。上限は登録ドメインごとに数えられます（判定はPublic Suffix Listによる）。設定を誤ったまま発行を繰り返すと上限に達するので、失敗したらCaddyログの発行エラーを確認し、原因を直してから再試行してください。

無料のサブドメインが使えなくなった場合や独自ドメインへ移る場合は別の名前へ移し、Caddyのサイト名・DNSを更新したうえで、リポジトリ変数 `PAGES_API_URL` を新しいHTTPS URLへ変更してPagesを再生成・再配布します。

## 4. Node・Caddyの接続境界

Nodeは`127.0.0.1:8787`だけで待ち受けます。Caddyのみが外部HTTP(S)を受け、Caddyfileで`X-Real-IP`を上書きします。Caddy設定変更時は必ずvalidateに成功してからreloadしてください。Caddy、systemd、アプリのログには秘密鍵・管理鍵・招待tokenを含めないよう点検します。

## 5. Node.js・systemd

公開先リポジトリは所有者が`iyokan-royith/iyokan-trpg-session-platform`に作成し、履歴を監査した公開用コピーをpushします。ここでGitHub作成/pushは行いません。公開用リポジトリができるまで次へ進まないでください。`<REPO_URL>`は所有者が公開したURLに置換します。

### Node.js 26 LTSの導入（公式配布物を固定し、shell scriptをpipe実行しない）

Node.js 26 LTS「Lithium」のLinux x64/arm64の圧縮バイナリを使います。以下は例示です。実際に使う版は導入当日にNode公式のRelease/Archiveと公式SHA-256一覧で確認してください。26系は26.15.1以降を使います（26.15.0以前は `JSON.parse()` の脆弱性 CVE-2026-143945 の対象です）。例では26.15.1 LTSを使います。バージョン、Linuxアーキテクチャ、SHA-256を保守記録へ記録します。[Node.js 26.15.1 LTS release](https://nodejs.org/en/blog/release/v26.15.1)・[公式配布一覧](https://nodejs.org/en/download/archive/v26.15.1)・[公式SHA-256一覧](https://nodejs.org/dist/v26.15.1/SHASUMS256.txt)・[脆弱性の告知](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)。

以下は公式Node配布物を個別に取得し、同じ公式リリースディレクトリのSHA-256ファイルで検査してから展開する手順です。`curl | sh`、`curl | bash`は使いません。SSH接続したCPUアーキテクチャがamd64/x64またはarm64か確認し、対応する公式資材がない場合は中断します。

```sh
sudo apt update
sudo apt install -y ca-certificates curl xz-utils
NODE_VERSION=26.15.1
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

`sha256sum --check`が失敗、checksum行が0件/複数件、または`node --version`が`v26.15.1`以外なら先へ進まず、ダウンロード物を削除して公式配布一覧を再確認します。導入時に公式Node.jsのRelease/ArchiveとSHA-256一覧でバージョン・アーキテクチャ・チェックサムを確認してください。

次にアプリを専用ユーザーで配置します。

```sh
sudo useradd --system --create-home --home-dir /srv/trpg --shell /usr/sbin/nologin trpg
sudo install -d -o trpg -g trpg -m 0750 /srv/trpg/app
sudo -u trpg git clone <REPO_URL> /srv/trpg/app
cd /srv/trpg/app
sudo -u trpg npm ci --omit=dev
```

アプリが`tsx`を本番起動時にも必要とする構成なら`--omit=dev`では不足する可能性があります。`package.json`では`tsx`がdependencies、TypeScriptがdevDependenciesです。`npm ci --omit=dev`を使う場合は、本番起動方式に必要な依存関係が含まれることを確認してください。必要に応じて`npm ci`（開発依存も含む）を用いるか、ビルド/本番起動方式を確定してください。以下のsystemd例は現在のpackage script `npm start` に従います。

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
| WebSocket同時接続数（IPごと / 部屋ごと） | 10 / 200 | `MAX_WS_CONNECTIONS_PER_IP` / `MAX_WS_CONNECTIONS_PER_ROOM` |
| GET /state同時送出数（全体 / IPごと） | 4 / 2 | `MAX_CONCURRENT_STATE_RESPONSES` / `MAX_CONCURRENT_STATE_RESPONSES_PER_IP` |
| GET /state送出期限 | 30秒 = 30,000 ms | `STATE_RESPONSE_TIMEOUT_MS` |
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
  maxWsConnectionsPerIp: c.maxWsConnectionsPerIp,
  maxWsConnectionsPerRoom: c.maxWsConnectionsPerRoom,
  maxConcurrentStateResponses: c.maxConcurrentStateResponses,
  maxConcurrentStateResponsesPerIp: c.maxConcurrentStateResponsesPerIp,
  stateResponseTimeoutMs: c.stateResponseTimeoutMs,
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
    c.maxWsConnectionsPerIp !== 10 || c.maxWsConnectionsPerRoom !== 200 ||
    c.maxConcurrentStateResponses !== 4 || c.maxConcurrentStateResponsesPerIp !== 2 ||
    c.stateResponseTimeoutMs !== 30000 ||
    JSON.stringify(c.rateLimits) !== JSON.stringify({
      roomCreate: { max: 10, windowMs: 3600000 },
      wsConnect: { max: 120, windowMs: 600000 },
      imageUpload: { max: 120, windowMs: 600000 }
    })) process.exit(1);
JS'
```

コマンドが非ゼロ終了、または表示値が検査条件と違う場合は公開を止めて原因を確認します。JSONには意図的に`adminKey`やprocess.envを含めていません。所有者が設定を意図的に変更する場合、この検査の期待値も承認した設定に合わせて明示的に更新し、公開前に解決値と資源影響を確認してください。設定変更自体を禁止するものではありません。

Caddyfileの`header_up X-Real-IP {remote_host}`とNodeのloopback待受けが信頼境界です。`CLIENT_IP_HEADER=x-real-ip`はこの構成を維持する場合だけ設定してください。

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
MemoryMax=1G

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now trpg-public
sudo systemctl status trpg-public --no-pager
sudo ss -ltnp | grep -E ':(8787|443|80)\b'
```

`MemoryMax=1G`は目安です。VPSのメモリと負荷試験の結果に合わせて調整してください。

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
sudo systemctl is-active trpg-public caddy
sudo journalctl -u trpg-public --since '10 minutes ago' --no-pager
sudo journalctl -u caddy --since '10 minutes ago' --no-pager
```

期待値は`/`が404（クライアント非配信）、`/api/systems`が200、Caddy/TLSが稼働。Caddyおよびアプリのjournalにトークン、本文、管理鍵、URL queryがないか確認します。

外部の別ネットワークから確認：`https://<PUBLIC_HOSTNAME>`で証明書検証が成功し、API応答、HTTPSへのHTTP redirect、WebSocket接続、ルーム作成・会話・WebP/JPEG画像アップロードが動くことを確認します。テストルームに本物の個人情報を入れないでください。公開前に、20部屋・画像合計1 GiBまで使ったときにVPS全体のメモリに余裕があることを確かめてください（負荷試験の手順は [`tools/load-public/README.md`](../tools/load-public/README.md)）。2GBで収まることを推測で断定せず、実測結果と閾値を記録してください。

監視対象：`systemctl is-active trpg-public caddy`、CPU/RAM/swap/disk、journalの再起動・OOM、Caddy経由の5xx、Caddyの証明書取得・更新状態。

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
sudo systemctl is-active trpg-public caddy
curl -fsS https://<PUBLIC_HOSTNAME>/api/systems -o /dev/null -w '%{http_code}\n'
```

この手順は短時間でもサービス停止と部屋消失を起こします。検証失敗時、元commitへ戻して再起動しますが、それでもすでに消えたstateは戻りません。

```sh
# <PREVIOUS_COMMIT>を更新前に記録したcommitへ置換
sudo -u trpg git -C /srv/trpg/app checkout <PREVIOUS_COMMIT>
sudo -u trpg npm --prefix /srv/trpg/app ci
sudo systemctl restart trpg-public
sudo systemctl is-active trpg-public caddy
curl -fsS https://<PUBLIC_HOSTNAME>/api/systems -o /dev/null -w '%{http_code}\n'
```

コード更新、`npm ci`の挙動、サービス稼働を確認してから公開再開を判断します。Caddy設定を変更した場合は`sudo caddy validate --config /etc/caddy/Caddyfile`が成功するまでreloadせず、前の設定へ戻して検査・reloadします。DNS/TLS障害ではサーバの状態（SSHまたはコンソール）、DNS Aレコード、80/443のFW、Caddy journalを確認します。

## 8. GitHub公開・Pages・Actions（所有者が実施）

公開する前に、リポジトリの履歴全体に秘密情報や個人の環境の情報（鍵・トークン・メールアドレス・内部のIPやホスト名・ローカルのパス等）が含まれていないことと、テストが通ることを確認してください。公開先：`iyokan-royith/iyokan-trpg-session-platform`（MIT）。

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

Pagesは静的な紹介ページと静的クライアントの配布のみで、Node/WebSocket APIのホストではありません。主としてSaaS提供にPagesを使わず、静的ファイルの配布に限ります。GitHub repo Settings → Pages → Build and deployment → Source で **GitHub Actions** を選び、ActionsタブでCI・Pages workflow実行結果を確認します。Actions権限は必要最小限にします。

**Pages成果物の構成は確定**：`node scripts/build-pages.mjs`が静的配布物を`dist/pages/`へ生成します。トップ（`index.html`）は`site/`の紹介ページ、クライアントは`app/index.html`に置かれ、利用規約・免責・データ保持説明・連絡先の静的規約ページはトップと同じ階層に同梱します。Actionsのbuild jobでは同じNodeバージョンを使い、CIが実行するこのコマンドの後に**`dist/pages/`だけ**をPages artifactとしてuploadします。Actions workflowのartifact対象、ローカル静的サーバでの確認対象、Pages上の公開対象をすべて`dist/pages/`に揃えます。公開repoの最新CI資材と食い違う旧手順・出力dirを残さないでください。

```sh
# 公開repoのrootから。生成後の成果物名と規約ページを点検
node scripts/build-pages.mjs
test -d dist/pages
find dist/pages -maxdepth 2 -type f -print
```

公開APIの既定URLは環境変数 `PAGES_API_URL` で渡します。値は `https://` で始まるオリジンだけ（パスなし）です。GitHub Actions では、リポジトリの Settings → Secrets and variables → Actions → Variables に `PAGES_API_URL` を登録します。未登録のときワークフローは失敗します。手元で `PAGES_API_URL` を付けずに生成すると、接続できない仮のURLが入ります。Pages生成物では `DEFAULT_SERVER` 宣言全体を置き換え、Pages自身のoriginをAPIとして扱いません。入力欄・`?server=`による接続先指定は引き続き利用できます。

```sh
PAGES_API_URL=https://api.example.com node scripts/build-pages.mjs
```

このコマンドは `dist/pages/` に、紹介ページ `index.html`、クライアント `app/index.html`、`assets/`（紹介ページの画像と SNS 用カード画像）、`terms.html`・`privacy.html`・`contact.html` を生成します。クライアントの規約リンクは `../terms.html` のような相対 URL になります。

紹介ページの SNS 用カード（OGP）の画像 URL は、Pages の公開 URL を環境変数 `PAGES_URL`（`https://` の URL。パスを含んでよい）で渡すと絶対 URL になります。GitHub Actions では `actions/configure-pages` の `base_url` 出力を渡しているため、設定は不要です。手元で `PAGES_URL` を付けずに生成すると警告が出て、`og:url` は省かれ、画像 URL は相対のままです。

```sh
PAGES_API_URL=https://api.example.com PAGES_URL=https://example.github.io/repo node scripts/build-pages.mjs
```

紹介ページの画像（`site/assets/screenshot.png`・`site/assets/og.png`）は、付属クライアントでデモの部屋を作って撮ったものです。画面を変えたときは `node scripts/capture-site-images.mjs` で作り直し、生成した PNG をコミットします。

トップを以前の公開 URL（画面がトップにあった頃）で開く招待リンクは、`?server=`・`room=`・`token=`・`restore=`・`view=` のいずれかを含む query または hash があると `app/` へ引き継がれます。

GitHub Actions と Pages では、公開用リポジトリの成果物を確認してください。

## 9. 参考

- [Caddy install (Debian/Ubuntu)](https://caddyserver.com/docs/install)：公式APTリポジトリと導入後のsystemdサービス。
- [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)：ホスト名からの自動HTTPS、証明書取得・更新。
- [Caddy reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)：`{remote_host}`等のプレースホルダー、`header_up`による上書き、WebSocketトンネル。
- [Caddy log directive](https://caddyserver.com/docs/caddyfile/directives/log)：アクセスログは設定時に有効化、`output discard`による破棄。
- [Let's Encrypt rate limits](https://letsencrypt.org/docs/rate-limits/)、[Public Suffix List](https://publicsuffix.org/list/public_suffix_list.dat)：証明書発行制限と共有ドメインの確認。
- アプリ環境変数・public既定値：`src/server/config.ts`、`src/server/main.ts`、`package.json`。
- VPSの料金・更新条件と選択可能なUbuntu LTSを事業者の管理画面で確認してください。
- 公開前に実VPSで20部屋・最大画像負荷を測定し、VPS全体のメモリに安全域があることを確認してください。container-only測定はVPS全体の安全性の証拠になりません。
