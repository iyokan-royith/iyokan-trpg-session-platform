/**
 * エントリ。`npm start`。環境変数:
 * PORT(8787) HOST(0.0.0.0) ROOM_IDLE_TTL_MS(1800000) MAX_IMAGE_BYTES(20MiB) MAX_ROOM_IMAGE_BYTES(200MiB)
 * WS_MAX_MESSAGE_BYTES(1MiB) MAX_JSON_BYTES(16MiB) STATIC_DIR(web/dist)
 */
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
const staticDir = process.env.STATIC_DIR || resolve(root, 'web', 'dist');

const app = createApp({
  idleTtlMs: intEnv('ROOM_IDLE_TTL_MS', 30 * 60 * 1000),
  limits: {
    maxImageBytes: intEnv('MAX_IMAGE_BYTES', 20 * 1024 * 1024),
    maxRoomImageBytes: intEnv('MAX_ROOM_IMAGE_BYTES', 200 * 1024 * 1024),
  },
  wsMaxMessageBytes: intEnv('WS_MAX_MESSAGE_BYTES', 1024 * 1024),
  maxJsonBytes: intEnv('MAX_JSON_BYTES', 16 * 1024 * 1024),
  staticDir,
});

const actual = await app.listen(port, host);
console.log(`listening on http://${host}:${actual} (idle TTL ${app.registry.idleTtlMs} ms, static: ${process.env.STATIC_DIR || 'web/dist if present'})`);

let closing = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    console.log(`${sig}: shutting down`);
    void app.close().then(() => process.exit(0));
  });
}
