/**
 * エントリ。`npm start`。環境変数:
 * PORT(8787) HOST(0.0.0.0) ROOM_IDLE_TTL_MS(1800000) MAX_IMAGE_BYTES(20MiB) MAX_ROOM_IMAGE_BYTES(200MiB)
 * WS_MAX_MESSAGE_BYTES(1MiB) MAX_JSON_BYTES(16MiB) CLIENT_FILE(clients/standalone/index.html)
 */
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './http.ts';

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer (got "${raw}")`);
  return n;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = intEnv('PORT', 8787);
const host = process.env.HOST || '0.0.0.0';
const clientFile = process.env.CLIENT_FILE || resolve(root, 'clients', 'standalone', 'index.html');

const app = createApp({
  idleTtlMs: intEnv('ROOM_IDLE_TTL_MS', 30 * 60 * 1000),
  limits: {
    maxImageBytes: intEnv('MAX_IMAGE_BYTES', 20 * 1024 * 1024),
    maxRoomImageBytes: intEnv('MAX_ROOM_IMAGE_BYTES', 200 * 1024 * 1024),
  },
  wsMaxMessageBytes: intEnv('WS_MAX_MESSAGE_BYTES', 1024 * 1024),
  maxJsonBytes: intEnv('MAX_JSON_BYTES', 16 * 1024 * 1024),
  clientFile,
});

const actual = await app.listen(port, host);
console.log(`listening on ${host}:${actual} (idle TTL ${app.registry.idleTtlMs} ms, client: ${clientFile})`);
// 0.0.0.0 / :: は「全インターフェースで待ち受ける」意味で、ブラウザの接続先には使えない。開ける URL を列挙する。
for (const url of reachableUrls(host, actual)) console.log(`  open: ${url}`);
console.log('  上の open: の URL をブラウザで開くと単独クライアント（clients/standalone/index.html）が出ます。招待リンクは開いたページのアドレスで作られます。他の PC から入る人がいるなら、localhost ではなく LAN/VPN のアドレスで部屋を作ってください。');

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
