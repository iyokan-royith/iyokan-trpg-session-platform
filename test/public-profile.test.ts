import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { after, test } from 'node:test';
import { BcdiceRoller } from '../src/server/index.ts';
import { appOptionsFromConfig, resolveConfig } from '../src/server/config.ts';
import { sniffImageType } from '../src/server/image-sniff.ts';
import { PNG_1X1, call, createRoom, start, violations } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

const dice = new BcdiceRoller();
const servers: Started[] = [];
after(async () => {
  for (const s of servers) await s.stop();
});
/** 環境変数（の部分集合）から設定を解決してサーバを起動する */
async function bootEnv(env: Record<string, string>, clientFile?: string): Promise<Started> {
  const cfg = resolveConfig(env);
  const s = await start({ dice, ...appOptionsFromConfig(cfg), ...(clientFile ? { clientFile } : {}) });
  servers.push(s);
  return s;
}
const noViolations = () => assert.deepEqual(violations.splice(0), [], 'spec violations');

// ---- 形式ごとの最小バイト列（中身は本物の画像でなくてよい。先頭だけを見る） ----
const pad = (head: Buffer, n = 64) => Buffer.concat([head, Buffer.alloc(Math.max(0, n - head.length), 0x20)]);
const JPEG = pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]));
const WEBP = pad(Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]));
const GIF = pad(Buffer.from('GIF89a'));
const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
const HTML = Buffer.from('<html><body><script>alert(1)</script></body></html>');
const raw = (body: Buffer, contentType: string) => ({ body, contentType });

// ============ 設定モジュール ============
test('config: selfhost 既定は従来の値（無制限・5 形式・クライアントを配る）', () => {
  const c = resolveConfig({});
  assert.equal(c.profile, 'selfhost');
  assert.equal(c.port, 8787);
  assert.equal(c.idleTtlMs, 30 * 60 * 1000);
  assert.equal(c.limits.maxImageBytes, 20 * 1024 * 1024);
  assert.equal(c.limits.maxRoomImageBytes, 200 * 1024 * 1024);
  assert.equal(c.limits.maxRooms, Infinity);
  assert.equal(c.limits.maxTotalImageBytes, Infinity);
  assert.deepEqual(c.allowedImageTypes, ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']);
  assert.equal(c.verifyImageContent, false);
  assert.equal(c.serveClient, true);
  assert.equal(c.selfHostUrl, 'https://github.com/iyokan-royith/iyokan-trpg-session-platform');
});

test('config: public 既定（20 部屋・1.2GiB 切り捨て・10MiB/100MiB・WebP+JPEG・API のみ）', () => {
  const c = resolveConfig({ SERVER_PROFILE: 'public' });
  assert.equal(c.profile, 'public');
  assert.equal(c.limits.maxRooms, 20);
  assert.equal(c.limits.maxTotalImageBytes, 1288490188);
  assert.equal(c.limits.maxTotalImageBytes, Math.floor(1.2 * 1024 ** 3));
  assert.equal(c.limits.maxImageBytes, 10 * 1024 * 1024);
  assert.equal(c.limits.maxRoomImageBytes, 100 * 1024 * 1024);
  assert.deepEqual(c.allowedImageTypes, ['image/webp', 'image/jpeg']);
  assert.equal(c.verifyImageContent, true);
  assert.equal(c.serveClient, false);
  assert.equal(c.idleTtlMs, 30 * 60 * 1000); // 寿命は B1b で変える
});

test('config: 個別の環境変数がプロファイルの既定を上書きする。空文字は未指定扱い、0 は無制限', () => {
  const c = resolveConfig({ SERVER_PROFILE: 'public', MAX_ROOMS: '3', MAX_TOTAL_IMAGE_BYTES: '0', SERVE_CLIENT: 'true', ALLOWED_IMAGE_TYPES: 'image/webp', PORT: '' });
  assert.equal(c.limits.maxRooms, 3);
  assert.equal(c.limits.maxTotalImageBytes, Infinity);
  assert.equal(c.serveClient, true);
  assert.deepEqual(c.allowedImageTypes, ['image/webp']);
  assert.equal(c.port, 8787);
  const s = resolveConfig({ MAX_ROOMS: '5', ALLOWED_IMAGE_TYPES: ' IMAGE/PNG , image/png,image/svg+xml ', VERIFY_IMAGE_CONTENT: '1', SELF_HOST_URL: 'https://example.com/x' });
  assert.equal(s.limits.maxRooms, 5);
  assert.deepEqual(s.allowedImageTypes, ['image/png', 'image/svg+xml']);
  assert.equal(s.verifyImageContent, true);
  assert.equal(s.selfHostUrl, 'https://example.com/x');
});

test('config: 不正値は起動時エラー（変数名つき）', () => {
  const bad: Array<[Record<string, string>, RegExp]> = [
    [{ SERVER_PROFILE: 'prod' }, /SERVER_PROFILE/],
    [{ PORT: 'abc' }, /PORT/],
    [{ PORT: '70000' }, /PORT/],
    [{ MAX_ROOMS: '-1' }, /MAX_ROOMS/],
    [{ MAX_ROOMS: '1.5' }, /MAX_ROOMS/],
    [{ MAX_IMAGE_BYTES: '10MB' }, /MAX_IMAGE_BYTES/],
    [{ SERVE_CLIENT: 'maybe' }, /SERVE_CLIENT/],
    [{ ALLOWED_IMAGE_TYPES: 'image/bmp' }, /ALLOWED_IMAGE_TYPES/],
    [{ ALLOWED_IMAGE_TYPES: ' , ' }, /ALLOWED_IMAGE_TYPES/],
    [{ SELF_HOST_URL: 'not a url' }, /SELF_HOST_URL/],
    [{ SELF_HOST_URL: 'javascript:alert(1)' }, /SELF_HOST_URL/],
    [{ SERVER_PROFILE: 'public', ALLOWED_IMAGE_TYPES: 'image/webp,image/svg+xml' }, /svg/],
    [{ SERVER_PROFILE: 'public', VERIFY_IMAGE_CONTENT: 'false' }, /VERIFY_IMAGE_CONTENT/],
  ];
  for (const [env, re] of bad) assert.throws(() => resolveConfig(env), re, JSON.stringify(env));
});

// ============ 先頭バイト判定 ============
test('sniffImageType: 先頭バイトで 5 形式を判定、HTML・空・短すぎは判定不能', () => {
  assert.equal(sniffImageType(PNG_1X1), 'image/png');
  assert.equal(sniffImageType(JPEG), 'image/jpeg');
  assert.equal(sniffImageType(WEBP), 'image/webp');
  assert.equal(sniffImageType(GIF), 'image/gif');
  assert.equal(sniffImageType(SVG), 'image/svg+xml');
  assert.equal(sniffImageType(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('  <svg xmlns="x"/>')])), 'image/svg+xml');
  assert.equal(sniffImageType(HTML), undefined);
  assert.equal(sniffImageType(Buffer.from('RIFF....WAVEfmt ')), undefined); // RIFF だが WebP ではない
  assert.equal(sniffImageType(Buffer.alloc(0)), undefined);
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8])), undefined);
});

// ============ 画像: 形式 ============
test('public: WebP と JPEG だけ通る。宣言の偽装・SVG・PNG・GIF・判定不能は 415 UNSUPPORTED_IMAGE（日本語の理由つき）', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public' });
  const { roomId, tokens } = await createRoom(s);
  const up = (r: ReturnType<typeof raw>) => call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: r });

  const ok1 = await up(raw(WEBP, 'image/webp'));
  assert.equal(ok1.status, 200);
  assert.equal(ok1.json.mime, 'image/webp');
  assert.equal((await up(raw(JPEG, 'image/jpeg'))).status, 200);

  const cases: Array<[string, Buffer, string]> = [
    ['PNG（宣言も PNG）', PNG_1X1, 'image/png'],
    ['GIF', GIF, 'image/gif'],
    ['SVG（宣言も SVG）', SVG, 'image/svg+xml'],
    ['SVG を WebP と偽装', SVG, 'image/webp'],
    ['HTML を JPEG と偽装', HTML, 'image/jpeg'],
    ['PNG を JPEG と偽装', PNG_1X1, 'image/jpeg'],
    ['WebP を JPEG と宣言（不一致）', WEBP, 'image/jpeg'],
    ['乱数バイト', Buffer.alloc(100, 7), 'image/webp'],
  ];
  for (const [label, body, ct] of cases) {
    const r = await up(raw(body, ct));
    assert.equal(r.status, 415, label);
    assert.equal(r.json.error.code, 'UNSUPPORTED_IMAGE', label);
    assert.match(r.json.error.message, /[\u3040-\u30ff\u4e00-\u9fff]/, `${label}: 日本語の理由`);
  }
  // 拒否した画像は保存されない
  assert.equal(s.app.registry.get(roomId)!.storedImageBytes, WEBP.length + JPEG.length);
  // プロトコル外の Content-Type は従来どおり 400
  assert.equal((await up(raw(WEBP, 'text/html'))).status, 400);
  noViolations();
});

test('selfhost 既定: 従来どおり宣言の Content-Type で 5 形式（SVG 含む）を受ける。先頭バイト検査は VERIFY_IMAGE_CONTENT=true で有効', async () => {
  const s = await bootEnv({});
  const { roomId, tokens } = await createRoom(s);
  const up = (r: ReturnType<typeof raw>) => call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: r });
  for (const [b, ct] of [[PNG_1X1, 'image/png'], [JPEG, 'image/jpeg'], [GIF, 'image/gif'], [WEBP, 'image/webp'], [SVG, 'image/svg+xml']] as const) {
    assert.equal((await up(raw(b, ct))).status, 200, ct);
  }
  assert.equal((await up(raw(Buffer.alloc(50, 9), 'image/png'))).status, 200); // 従来: 中身は見ない

  const v = await bootEnv({ VERIFY_IMAGE_CONTENT: 'true' });
  const r2 = await createRoom(v);
  const up2 = (x: ReturnType<typeof raw>) => call(v, 'uploadImage', { params: { roomId: r2.roomId }, token: r2.tokens.gm, raw: x });
  assert.equal((await up2(raw(SVG, 'image/svg+xml'))).status, 200); // selfhost は SVG を許可できる
  assert.equal((await up2(raw(PNG_1X1, 'image/png'))).status, 200);
  assert.equal((await up2(raw(SVG, 'image/png'))).status, 415);
  assert.equal((await up2(raw(HTML, 'image/svg+xml'))).status, 415);
  noViolations();
});

test('selfhost: ALLOWED_IMAGE_TYPES で SVG を外すと 415', async () => {
  const s = await bootEnv({ ALLOWED_IMAGE_TYPES: 'image/png,image/jpeg' });
  const { roomId, tokens } = await createRoom(s);
  const up = (r: ReturnType<typeof raw>) => call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: r });
  assert.equal((await up(raw(PNG_1X1, 'image/png'))).status, 200);
  const r = await up(raw(SVG, 'image/svg+xml'));
  assert.equal(r.status, 415);
  assert.equal(r.json.error.code, 'UNSUPPORTED_IMAGE');
  noViolations();
});

// ============ 画像: サイズ ============
test('public: 1 枚・1 部屋の上限は 413（上限値は縮小）。1 枚超過は Content-Length だけで拒否し日本語の理由を返す', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_IMAGE_BYTES: '1000', MAX_ROOM_IMAGE_BYTES: '1500' });
  const { roomId, tokens } = await createRoom(s);
  const up = (n: number, fill: number) => call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(Buffer.concat([JPEG, Buffer.alloc(n - JPEG.length, fill)]), 'image/jpeg') });
  const big = await up(1001, 1);
  assert.equal(big.status, 413);
  assert.equal(big.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.match(big.json.error.message, /画像が大きすぎます/);
  assert.equal((await up(900, 2)).status, 200);
  const room = await up(900, 3);
  assert.equal(room.status, 413); // 合計 1800 > 1500
  assert.equal(room.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal((await up(900, 2)).status, 200); // 同一内容は加算されない
  assert.equal(s.app.registry.get(roomId)!.storedImageBytes, 900);

  // 宣言サイズが上限超なら本文を 1 バイトも送らないうちに 413 が返る（読まずに拒否）
  const status = await new Promise<number>((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: s.port, path: `/api/rooms/${roomId}/images`, method: 'POST', headers: { Authorization: `Bearer ${tokens.gm}`, 'Content-Type': 'image/jpeg', 'Content-Length': '999999999' } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
        req.destroy();
      },
    );
    req.on('error', (e) => (e as { code?: string }).code === 'ECONNRESET' ? undefined : reject(e));
    req.flushHeaders(); // 本文は送らない
  });
  assert.equal(status, 413);
  noViolations();
});

// ============ 全体上限 ============
test('MAX_ROOMS: 上限の部屋まで作れて、次は 503 SERVER_FULL（セルフデプロイ案内つき）。部屋が消えると空く', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_ROOMS: '20', SELF_HOST_URL: 'https://example.com/self-host' });
  const rooms = [];
  for (let i = 0; i < 20; i++) rooms.push(await createRoom(s));
  assert.equal(s.app.registry.size, 20);
  const full = await call(s, 'createRoom', { json: {} });
  assert.equal(full.status, 503);
  assert.equal(full.json.error.code, 'SERVER_FULL');
  assert.match(full.json.error.message, /満室/);
  assert.match(full.json.error.message, /セルフデプロイ/);
  assert.ok(full.json.error.message.includes('https://example.com/self-host'));
  assert.equal(s.app.registry.size, 20);
  s.app.registry.destroy(rooms[0]!.roomId);
  assert.equal((await call(s, 'createRoom', { json: {} })).status, 200);
  assert.equal((await call(s, 'createRoom', { json: {} })).status, 503);
  noViolations();
});

test('MAX_ROOMS の既定の案内先 URL と、selfhost の無制限', async () => {
  const s = await bootEnv({ MAX_ROOMS: '1' });
  await createRoom(s);
  const full = await call(s, 'createRoom', { json: {} });
  assert.equal(full.status, 503);
  assert.ok(full.json.error.message.includes('https://github.com/iyokan-royith/iyokan-trpg-session-platform'));
  const u = await bootEnv({});
  for (let i = 0; i < 25; i++) await createRoom(u);
  assert.equal(u.app.registry.size, 25);
  noViolations();
});

test('MAX_TOTAL_IMAGE_BYTES: 全部屋の合計を超えるアップロードは 503 STORAGE_FULL。部屋の破棄で総量が戻る。同一内容の再送は加算しない', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_IMAGE_BYTES: '1000', MAX_ROOM_IMAGE_BYTES: '1000', MAX_TOTAL_IMAGE_BYTES: '1500' });
  const reg = s.app.registry;
  const a = await createRoom(s);
  const b = await createRoom(s);
  const img = (n: number, fill: number) => raw(Buffer.concat([JPEG, Buffer.alloc(n - JPEG.length, fill)]), 'image/jpeg');
  const upA = (r: ReturnType<typeof raw>) => call(s, 'uploadImage', { params: { roomId: a.roomId }, token: a.tokens.gm, raw: r });
  const upB = (r: ReturnType<typeof raw>) => call(s, 'uploadImage', { params: { roomId: b.roomId }, token: b.tokens.gm, raw: r });

  assert.equal((await upA(img(900, 1))).status, 200);
  assert.equal(reg.storedImageBytes, 900);
  assert.equal((await upA(img(900, 1))).status, 200); // 同一内容
  assert.equal(reg.storedImageBytes, 900);
  const full = await upB(img(900, 2)); // 1800 > 1500
  assert.equal(full.status, 503);
  assert.equal(full.json.error.code, 'STORAGE_FULL');
  assert.match(full.json.error.message, /容量/);
  assert.equal(reg.storedImageBytes, 900);
  assert.equal(reg.get(b.roomId)!.storedImageBytes, 0);
  assert.equal((await upB(img(500, 3))).status, 200); // 1400 <= 1500
  assert.equal(reg.storedImageBytes, 1400);

  assert.equal(reg.destroy(a.roomId), true); // 部屋が消えたら総量から引く
  assert.equal(reg.storedImageBytes, 500);
  assert.equal((await upB(img(500, 4))).status, 200);
  assert.equal(reg.storedImageBytes, 1000);
  reg.shutdown();
  assert.equal(reg.storedImageBytes, 0);
  noViolations();
});

test('selfhost 既定は部屋数も画像総量も無制限（総量は数えるが拒否しない）', async () => {
  const s = await bootEnv({});
  const { roomId, tokens } = await createRoom(s);
  const r = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(PNG_1X1, 'image/png') });
  assert.equal(r.status, 200);
  assert.equal(s.app.registry.storedImageBytes, PNG_1X1.length);
  noViolations();
});

// ============ API のみ ============
test('public は / と /index.html が 404（API は動く）、selfhost は配る。SERVE_CLIENT で切り替え可', async () => {
  const pub = await bootEnv({ SERVER_PROFILE: 'public' });
  for (const path of ['/', '/index.html']) {
    const r = await fetch(`${pub.base}${path}`);
    assert.equal(r.status, 404, path);
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, 'NOT_FOUND');
  }
  assert.equal((await fetch(`${pub.base}/`, { method: 'HEAD' })).status, 404);
  assert.equal((await call(pub, 'listSystems')).status, 200);

  const self = await bootEnv({});
  for (const path of ['/', '/index.html']) {
    const r = await fetch(`${self.base}${path}`);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await r.text(), /<html/i);
  }
  assert.equal((await fetch(`${self.base}/other.html`)).status, 404);

  const off = await bootEnv({ SERVE_CLIENT: 'false' });
  assert.equal((await fetch(`${off.base}/`)).status, 404);
  const on = await bootEnv({ SERVER_PROFILE: 'public', SERVE_CLIENT: 'true' });
  assert.equal((await fetch(`${on.base}/`)).status, 200);
  noViolations();
});
