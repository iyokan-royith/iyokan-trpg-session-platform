/**
 * エントリ。`npm start`。設定の解決は config.ts（SERVER_PROFILE で既定値を選び、個別の環境変数で上書き。不正値は起動時にエラー）。
 *
 * 環境変数の正本（全変数・既定値・検証）は config.ts。以下は主な変数の抜粋で、全部は載せていない。
 *
 * 環境変数                    意味                                         selfhost 既定                    public 既定
 * SERVER_PROFILE             既定値の組（selfhost | public）               selfhost                         -
 * PORT                       待ち受けポート                                8787                             8787
 * HOST                       待ち受けアドレス                              0.0.0.0                          0.0.0.0
 * ROOM_IDLE_TTL_MS           誰も居ない部屋を消すまで（ms）                1800000（30 分）                 600000（10 分）
 * MAX_IMAGE_BYTES            画像 1 枚の上限（バイト）                     20 MiB                           10 MiB
 * MAX_ROOM_IMAGE_BYTES       1 部屋の画像合計の上限（バイト）              200 MiB                          100 MiB
 * MAX_TOTAL_IMAGE_BYTES      全部屋の画像合計の上限（バイト。0=無制限）    0（無制限）                      1073741824（1 GiB）
 * MAX_ROOMS                  同時に存在できる部屋数（0=無制限）            0（無制限）                      20
 * ALLOWED_IMAGE_TYPES        受け付ける画像の MIME（カンマ区切り）         image/png,image/jpeg,image/gif,  image/webp,image/jpeg
 *                                                                          image/webp,image/svg+xml        （image/svg+xml は public では指定不可）
 * VERIFY_IMAGE_CONTENT       先頭バイトで形式を判定し、許可外・判定不能・  false（宣言の Content-Type を信じる） true（false にできない）
 *                            宣言との不一致を拒否する
 * SERVE_CLIENT               / と /index.html でクライアントを配るか       true                             false（API のみ。/ は 404）
 * CLIENT_FILE                配るクライアントのパス                        clients/standalone/index.html    同左（SERVE_CLIENT=true のときだけ使う）
 * SELF_HOST_URL              満室・容量超過のエラー文に載せる案内先 URL    https://github.com/iyokan-royith/iyokan-trpg-session-platform（両方同じ）
 * WS_MAX_MESSAGE_BYTES       WS の 1 メッセージ上限                        1 MiB                            1 MiB
 * MAX_JSON_BYTES             JSON ボディの上限（PUT /state）               16 MiB                           16 MiB
 * MAX_CONCURRENT_IMAGE_UPLOADS     プロセス全体の読込中upload上限          8                                8
 * MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP IPごとの読込中upload上限            2                                2
 * MAX_ROOM_IMAGES             部屋あたり画像 metadata 件数上限             1000                             1000
 * MAX_TOTAL_IMAGES            全部屋の画像 metadata 件数上限               20000                            20000
 * MAX_ROOM_PARTICIPANTS       部屋の接続中+切断履歴参加者上限              500                              500
 *
 * 満室は 503 SERVER_FULL、全体の画像容量超過は 503 STORAGE_FULL、形式の拒否は 415 UNSUPPORTED_IMAGE（いずれも日本語の message つき）。
 */
import { networkInterfaces } from 'node:os';
import { createApp } from './http.ts';
import { appOptionsFromConfig, configWarnings, resolveConfig } from './config.ts';

const cfg = resolveConfig();
for (const warning of configWarnings(cfg)) console.warn(warning);
const port = cfg.port;
const host = cfg.host;
const clientFile = cfg.clientFile;

const app = createApp(appOptionsFromConfig(cfg));

const actual = await app.listen(port, host);
console.log(`listening on ${host}:${actual} (profile ${cfg.profile}, idle TTL ${app.registry.idleTtlMs} ms, client: ${cfg.serveClient ? clientFile : '(API only)'})`);
if (cfg.serveClient) {
  // 0.0.0.0 / :: は「全インターフェースで待ち受ける」意味で、ブラウザの接続先には使えない。開ける URL を列挙する。
  for (const url of reachableUrls(host, actual)) console.log(`  open: ${url}`);
  console.log('  上の open: の URL のうち、このマシンで開く場合は localhost、他の PC から参加する場合は相手も接続できるアドレスをブラウザで開いてください。付属の画面が表示されます。');
} else {
  console.log('  API のみ（クライアントは配りません）。');
}

function reachableUrls(bindHost: string, p: number): string[] {
  const wildcard = bindHost === '0.0.0.0' || bindHost === '::';
  if (!wildcard) return [`http://${bindHost.includes(':') ? `[${bindHost}]` : bindHost}:${p}`];
  const urls = [`http://localhost:${p}`];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.internal || a.family !== 'IPv4') continue;
      if (a.address.startsWith('169.254.')) continue; // リンクローカル（未接続アダプタ）は除く
      urls.push(`http://${a.address}:${p}`);
    }
  }
  return urls;
}

let closing = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    console.log(`${sig}: shutting down`);
    void app.close().then(() => process.exit(0));
  });
}
