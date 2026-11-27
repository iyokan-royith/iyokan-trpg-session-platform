import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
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
test('WebSocket participant limit rejects new history with a reply and permits reconnection at capacity', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', RATE_LIMIT_WS_CONNECT_MAX: '0', MAX_ROOM_PARTICIPANTS: '2' });
  const { roomId, tokens } = await createRoom(s);
  const connect = (pid?: string) => new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${tokens.spectator}${pid ? `&pid=${pid}` : ''}`);
  const first = connect();
  const firstMessage = await new Promise<any>((resolve, reject) => { first.once('message', (m) => resolve(JSON.parse(m.toString()))); first.once('error', reject); });
  assert.equal(firstMessage.type, 'snapshot');
  const firstPid = firstMessage.self.id as string;
  first.close();
  await new Promise<void>((resolve) => first.once('close', () => resolve()));
  const second = connect();
  const secondMessage = await new Promise<any>((resolve, reject) => { second.once('message', (m) => resolve(JSON.parse(m.toString()))); second.once('error', reject); });
  assert.equal(secondMessage.type, 'snapshot');
  second.close();
  await new Promise<void>((resolve) => second.once('close', () => resolve()));
  const sr = s.app.registry.get(roomId)!;
  await new Promise((resolve) => setTimeout(resolve, 30));
  const seqAtCapacity = sr.room.currentSeq;
  const rejected = connect();
  const rejection = await new Promise<any>((resolve, reject) => { rejected.once('message', (m) => resolve(JSON.parse(m.toString()))); rejected.once('error', reject); });
  assert.equal(rejection.type, 'reply');
  assert.equal(rejection.ok, false);
  assert.equal(rejection.error.code, 'STATE_LIMIT');
  const closeCode = await new Promise<number>((resolve) => rejected.once('close', (code) => resolve(code)));
  assert.equal(closeCode, 4429);
  assert.equal(sr.room.currentSeq, seqAtCapacity);
  assert.equal(sr.room.participantCount, 2);
  const resumed = connect(firstPid);
  const resumedSnapshot = await new Promise<any>((resolve, reject) => { resumed.once('message', (m) => resolve(JSON.parse(m.toString()))); resumed.once('error', reject); });
  assert.equal(resumedSnapshot.type, 'snapshot');
  assert.equal(resumedSnapshot.self.id, firstPid);
  assert.equal(sr.room.participantCount, 2);
  resumed.close();
  await new Promise<void>((resolve) => resumed.once('close', () => resolve()));
  noViolations();
});

test('destroyed room rejects a queued state PUT and releases metadata reservation without poisoning the next room', async () => {
  let entered!: () => void;
  let unblock!: () => void;
  const enteredRoll = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { unblock = resolve; });
  const s = await start({
    adminKey: 'test-admin-key-for-race-check-32-chars',
    dice: { hasSystem: () => true, listSystems: () => [], roll: async () => { entered(); await gate; return null; } },
    limits: { maxRooms: 20, maxRoomImages: 1, maxTotalImages: 1, maxImageBytes: 64, maxRoomImageBytes: 64, maxTotalImageBytes: 64 },
  });
  servers.push(s);
  const created = await createRoom(s);
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${created.roomId}/ws?token=${created.tokens.gm}`);
  const snapshot = await new Promise<any>((resolve, reject) => { ws.once('message', (d) => resolve(JSON.parse(d.toString()))); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'dice.roll', reqId: 'blocking-roll', tabId: snapshot.state.tabs[0].id, speaker: { kind: 'player', name: 'GM' }, command: '2D6' }));
  await enteredRoll;
  const initial = (await call(s, 'getState', { params: { roomId: created.roomId }, token: created.tokens.gm })).json;
  initial.images = [{ hash: 'a'.repeat(64), mime: 'image/jpeg', size: 5 }];
  const putPromise = call(s, 'putState', { params: { roomId: created.roomId }, token: created.tokens.gm, json: initial });
  for (let i = 0; i < 100 && s.app.registry.reservedImageMetadataSlots !== 1; i++) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.equal(s.app.registry.reservedImageMetadataSlots, 1);
  const oldRoom = s.app.registry.get(created.roomId)!;
  const deletion = await fetch(`${s.base}/api/admin/rooms/${created.roomId}`, { method: 'DELETE', headers: { authorization: 'Bearer test-admin-key-for-race-check-32-chars' } });
  assert.equal(deletion.status, 200);
  assert.equal(s.app.registry.size, 0);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 0);
  assert.equal(s.app.registry.reservedImageMetadataSlots, 0);
  unblock();
  const result = await putPromise;
  assert.equal(result.status, 404);
  assert.equal(result.json.error.code, 'NOT_FOUND');
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 0);
  assert.equal(s.app.registry.reservedImageMetadataSlots, 0);
  assert.equal(oldRoom.room.imageMetadataCount, 0);
  const next = await createRoom(s);
  const nextState = (await call(s, 'getState', { params: { roomId: next.roomId }, token: next.tokens.gm })).json;
  nextState.images = [{ hash: 'b'.repeat(64), mime: 'image/jpeg', size: 5 }];
  assert.equal((await call(s, 'putState', { params: { roomId: next.roomId }, token: next.tokens.gm, json: nextState })).status, 200);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 1);
  ws.close();
  noViolations();
});

test('画像 metadata の PUT state は部屋/全体上限を適用し、置換・部屋破棄で集計を戻す', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', RATE_LIMIT_ROOM_CREATE_MAX: '0', MAX_ROOM_IMAGES: '2', MAX_TOTAL_IMAGES: '2' });
  const a = await createRoom(s);
  const b = await createRoom(s);
  const one = (n: number) => ({ hash: String(n).repeat(64), mime: 'image/jpeg', size: 5 });
  const aState = (await call(s, 'getState', { params: { roomId: a.roomId }, token: a.tokens.gm })).json;
  aState.images = [one(1), one(2)];
  assert.equal((await call(s, 'putState', { params: { roomId: a.roomId }, token: a.tokens.gm, json: aState })).status, 200);
  const bState = (await call(s, 'getState', { params: { roomId: b.roomId }, token: b.tokens.gm })).json;
  bState.images = [one(3)];
  const globalRefused = await call(s, 'putState', { params: { roomId: b.roomId }, token: b.tokens.gm, json: bState });
  assert.equal(globalRefused.status, 503);
  assert.equal(globalRefused.json.error.code, 'STORAGE_FULL');
  aState.images = [];
  assert.equal((await call(s, 'putState', { params: { roomId: a.roomId }, token: a.tokens.gm, json: aState })).status, 200);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 0);
  assert.equal((await call(s, 'putState', { params: { roomId: b.roomId }, token: b.tokens.gm, json: bState })).status, 200);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 1);
  noViolations();
});

test('画像 metadata 件数上限は保存バイトが小さくても upload 前に予約し、同hashは二重計上しない', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', RATE_LIMIT_IMAGE_UPLOAD_MAX: '0', MAX_IMAGE_BYTES: '64', MAX_ROOM_IMAGE_BYTES: '64', MAX_TOTAL_IMAGE_BYTES: '64', MAX_ROOM_IMAGES: '3', MAX_TOTAL_IMAGES: '3' });
  const { roomId, tokens } = await createRoom(s);
  const jpeg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, n, 0]);
  const first = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(jpeg(1), 'image/jpeg') });
  assert.equal(first.status, 200);
  const same = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(jpeg(1), 'image/jpeg') });
  assert.equal(same.status, 200);
  let sr = s.app.registry.get(roomId)!;
  assert.equal((await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(jpeg(2), 'image/jpeg') })).status, 200);
  assert.equal((await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(jpeg(3), 'image/jpeg') })).status, 200);
  const roomFull = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(jpeg(4), 'image/jpeg') });
  assert.equal(roomFull.status, 413);
  assert.equal(roomFull.json.error.code, 'STATE_LIMIT');
  assert.equal(sr.room.imageMetadataCount, 3);
  assert.equal(sr.storedImageBytes, 15);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 3);
  assert.equal((await call(s, 'getState', { params: { roomId }, token: tokens.gm })).json.images.length, 0);
  const state = (await call(s, 'getState', { params: { roomId }, token: tokens.gm })).json;
  state.images = Array.from({ length: 4 }, (_, i) => ({ hash: String(i).repeat(64), mime: 'image/jpeg', size: 5 }));
  const overState = await call(s, 'putState', { params: { roomId }, token: tokens.gm, json: state });
  assert.equal(overState.status, 413);
  assert.equal(s.app.registry.get(roomId)!.room.imageMetadataCount, 3);
  const other = await createRoom(s);
  const globalFull = await call(s, 'uploadImage', { params: { roomId: other.roomId }, token: other.tokens.gm, raw: raw(jpeg(9), 'image/jpeg') });
  assert.equal(globalFull.status, 503);
  assert.equal(globalFull.json.error.code, 'STORAGE_FULL');
  noViolations();
});

test('画像 metadata 件数枠は本文読込前に予約し、abort/room destroyで解放される', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', RATE_LIMIT_IMAGE_UPLOAD_MAX: '0', MAX_IMAGE_BYTES: '64', MAX_ROOM_IMAGE_BYTES: '64', MAX_TOTAL_IMAGE_BYTES: '64', MAX_ROOM_IMAGES: '1', MAX_TOTAL_IMAGES: '1' });
  const { roomId, tokens } = await createRoom(s);
  const other = await createRoom(s);
  const pending = httpRequest({ host: '127.0.0.1', port: s.port, path: `/api/rooms/${roomId}/images`, method: 'POST', headers: { Authorization: `Bearer ${tokens.gm}`, 'Content-Type': 'image/jpeg', 'Content-Length': '5' } });
  pending.on('error', () => {});
  pending.flushHeaders();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const sr = s.app.registry.get(roomId)!;
  const refused = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(Buffer.from([0xff, 0xd8, 0xff, 2, 0]), 'image/jpeg') });
  assert.equal(refused.status, 413);
  assert.equal(refused.json.error.code, 'STATE_LIMIT');
  const globalRefused = await call(s, 'uploadImage', { params: { roomId: other.roomId }, token: other.tokens.gm, raw: raw(Buffer.from([0xff, 0xd8, 0xff, 2, 0]), 'image/jpeg') });
  assert.equal(globalRefused.status, 503);
  assert.equal(globalRefused.json.error.code, 'STORAGE_FULL');
  assert.equal(sr.reservedImageSlots, 1);
  assert.equal(sr.reservedImageBytes, 5);
  pending.destroy();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(sr.reservedImageSlots, 0);
  assert.equal(sr.reservedImageBytes, 0);
  assert.equal((await call(s, 'uploadImage', { params: { roomId: other.roomId }, token: other.tokens.gm, raw: raw(Buffer.from([0xff, 0xd8, 0xff, 1, 0]), 'image/jpeg') })).status, 200);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 1);
  s.app.registry.destroy(other.roomId);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 0);
  s.app.registry.destroy(roomId);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 0);
  noViolations();
});

test('config: selfhost 既定は部屋数・画像byte総量が無制限、metadata/参加者件数は有限（5形式・client配信）', () => {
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
  assert.equal(c.maxRoomStateBytes, 64 * 1024 * 1024);
  assert.equal(c.maxRoomCharacters, 500);
  assert.equal(c.maxRoomPieces, 500);
  assert.equal(c.maxRoomPanels, 500);
  assert.equal(c.maxRoomTabs, 32);
  assert.equal(c.maxRoomMessages, 5000);
  assert.equal(c.maxCharacterExtBytes, 16 * 1024);
  assert.equal(c.maxConcurrentImageUploads, 8);
  assert.equal(c.maxConcurrentImageUploadsPerIp, 2);
  assert.equal(c.limits.maxRoomImages, 1000);
  assert.equal(c.limits.maxTotalImages, 20_000);
  assert.equal(c.maxRoomParticipants, 500);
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
  assert.equal(c.maxRoomStateBytes, 16 * 1024 * 1024);
  assert.equal(c.maxConcurrentImageUploads, 8);
  assert.equal(c.maxConcurrentImageUploadsPerIp, 2);
  assert.equal(c.limits.maxRoomImages, 1000);
  assert.equal(c.limits.maxTotalImages, 20_000);
  assert.equal(c.maxRoomParticipants, 500);
  assert.equal(c.maxRoomCharacters, 500);
  assert.equal(c.maxRoomPieces, 500);
  assert.equal(c.maxRoomPanels, 500);
  assert.equal(c.maxRoomTabs, 32);
  assert.equal(c.maxRoomMessages, 5000);
  assert.equal(c.maxCharacterExtBytes, 16 * 1024);
  assert.equal(c.idleTtlMs, 10 * 60 * 1000);
  assert.equal(c.maxLifetimeMs, 24 * 60 * 60 * 1000);
});

test('config: 個別の環境変数がプロファイルの既定を上書きする。空文字は未指定扱い、0 は無制限', () => {
  const c = resolveConfig({ SERVER_PROFILE: 'public', MAX_ROOMS: '3', MAX_TOTAL_IMAGE_BYTES: '0', SERVE_CLIENT: 'true', ALLOWED_IMAGE_TYPES: 'image/webp', PORT: '', MAX_ROOM_CHARACTERS: '7', MAX_ROOM_PIECES: '8', MAX_ROOM_PANELS: '9', MAX_ROOM_TABS: '4', MAX_ROOM_MESSAGES: '12', MAX_CHARACTER_EXT_BYTES: '64', MAX_ROOM_STATE_BYTES: '4096', MAX_ROOM_IMAGES: '3', MAX_TOTAL_IMAGES: '30', MAX_ROOM_PARTICIPANTS: '4' });
  assert.equal(c.limits.maxRooms, 3);
  assert.equal(c.limits.maxTotalImageBytes, Infinity);
  assert.equal(c.maxRoomCharacters, 7);
  assert.equal(c.maxRoomPieces, 8);
  assert.equal(c.maxRoomPanels, 9);
  assert.equal(c.maxRoomTabs, 4);
  assert.equal(c.maxRoomMessages, 12);
  assert.equal(c.maxCharacterExtBytes, 64);
  assert.equal(c.maxRoomStateBytes, 4096);
  assert.equal(c.limits.maxRoomImages, 3);
  assert.equal(c.limits.maxTotalImages, 30);
  assert.equal(c.maxRoomParticipants, 4);
  const options = appOptionsFromConfig(c);
  assert.equal(options.maxRoomCharacters, 7);
  assert.equal(options.maxRoomPieces, 8);
  assert.equal(options.maxRoomPanels, 9);
  assert.equal(options.maxRoomTabs, 4);
  assert.equal(options.maxRoomMessages, 12);
  assert.equal(options.maxCharacterExtBytes, 64);
  assert.equal(options.maxRoomParticipants, 4);
  assert.equal(options.limits?.maxRoomImages, 3);
  assert.equal(options.limits?.maxTotalImages, 30);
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
    [{ MAX_CONCURRENT_IMAGE_UPLOADS: '0' }, /MAX_CONCURRENT_IMAGE_UPLOADS/],
    [{ MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP: '0' }, /MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP/],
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
  assert.equal((await up(900, 2)).status, 413); // 同hashでも満杯時は読前の保守予約で拒否（重複加算はしない）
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

test('F3 regression: upload capacity is reserved before body read and released after success or disconnect', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', ADMIN_KEY: 'test-admin-key-for-f3-race-repair-0001', MAX_IMAGE_BYTES: '80', MAX_ROOM_IMAGE_BYTES: '100', MAX_TOTAL_IMAGE_BYTES: '200', MAX_CONCURRENT_IMAGE_UPLOADS: '2', MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP: '2' });
  const { roomId, tokens } = await createRoom(s);
  const openUpload = (targetRoomId: string, token: string, length: number) => {
    const req = httpRequest({ host: '127.0.0.1', port: s.port, path: `/api/rooms/${targetRoomId}/images`, method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg', 'Content-Length': String(length) } });
    req.on('error', () => {}); // 切断試験では ECONNRESET が期待結果
    const response = new Promise<number>((resolve) => req.once('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); }));
    req.flushHeaders();
    return { req, response };
  };
  const pending = openUpload(roomId, tokens.gm, 80);
  await delay(30);
  assert.equal(s.app.registry.get(roomId)!.reservedImageBytes, 80);
  const tooMuch = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(Buffer.alloc(30, 1), 'image/jpeg') });
  assert.equal(tooMuch.status, 413); // 既存予約込みで拒否
  assert.equal(s.app.registry.get(roomId)!.reservedImageBytes, 80);
  const complete = Buffer.concat([JPEG, Buffer.alloc(80 - JPEG.length, 7)]);
  pending.req.end(complete);
  assert.equal(await pending.response, 200);
  assert.equal(s.app.registry.get(roomId)!.reservedImageBytes, 0);
  assert.equal(s.app.registry.get(roomId)!.storedImageBytes, 80);

  // 切断時に部屋・全体予約と同時slotが解放される
  s.app.registry.destroy(roomId);
  const other = await createRoom(s);
  const abandoned = openUpload(other.roomId, other.tokens.gm, 80);
  await delay(30);
  assert.equal(s.app.registry.get(other.roomId)!.reservedImageBytes, 80);
  const destroyedRoom = s.app.registry.get(other.roomId)!;
  s.app.registry.destroy(other.roomId); // 管理削除と同じ破棄経路
  abandoned.req.end(Buffer.concat([JPEG, Buffer.alloc(80 - JPEG.length, 8)]));
  assert.equal(await abandoned.response, 404);
  assert.equal(s.app.registry.storedImageBytes, 0);
  assert.throws(() => destroyedRoom.putImage(JPEG, 'image/jpeg'), { code: 'NOT_FOUND' });
  const retryRoom = await createRoom(s);
  const retry = await call(s, 'uploadImage', { params: { roomId: retryRoom.roomId }, token: retryRoom.tokens.gm, raw: raw(JPEG, 'image/jpeg') });
  assert.equal(retry.status, 200);

  const adminRoom = await createRoom(s);
  const adminPending = openUpload(adminRoom.roomId, adminRoom.tokens.gm, 80);
  await delay(30);
  const deleted = await fetch(`http://127.0.0.1:${s.port}/api/admin/rooms/${adminRoom.roomId}`, { method: 'DELETE', headers: { Authorization: 'Bearer test-admin-key-for-f3-race-repair-0001' } });
  assert.equal(deleted.status, 200);
  adminPending.req.end(Buffer.concat([JPEG, Buffer.alloc(80 - JPEG.length, 5)]));
  assert.equal(await adminPending.response, 404);
  assert.equal(s.app.registry.storedImageBytes, JPEG.length); // 先のretryRoomの画像だけ

  const chunkRoom = await createRoom(s);
  const chunked = await new Promise<number>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: s.port, path: `/api/rooms/${chunkRoom.roomId}/images`, method: 'POST', headers: { Authorization: `Bearer ${chunkRoom.tokens.gm}`, 'Content-Type': 'image/jpeg', 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('error', reject);
    req.end(JPEG);
  });
  assert.equal(chunked, 200); // Content-Length欠落でも最大画像サイズを先行予約
  assert.equal(s.app.registry.get(chunkRoom.roomId)!.reservedImageBytes, 0);
  noViolations();
});

test('F3 regression: equal-size uploads reserve capacity before reading body, without size-based dedupe', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_IMAGE_BYTES: '80', MAX_ROOM_IMAGE_BYTES: '80', MAX_TOTAL_IMAGE_BYTES: '80' });
  const { roomId, tokens } = await createRoom(s);
  const first = Buffer.concat([JPEG, Buffer.alloc(80 - JPEG.length, 1)]);
  const different = Buffer.concat([JPEG, Buffer.alloc(80 - JPEG.length, 2)]);
  assert.equal((await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(first, 'image/jpeg') })).status, 200);
  const req = httpRequest({ host: '127.0.0.1', port: s.port, path: `/api/rooms/${roomId}/images`, method: 'POST', headers: { Authorization: `Bearer ${tokens.gm}`, 'Content-Type': 'image/jpeg', 'Content-Length': '80' } });
  req.on('error', () => {});
  const status = new Promise<number>((resolve) => req.once('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); }));
  req.flushHeaders();
  assert.equal(await status, 413); // body未送信の時点で拒否
  assert.equal(s.app.registry.get(roomId)!.reservedImageBytes, 0);
  assert.equal(s.app.registry.storedImageBytes, 80);
  req.end(different); // 別hash本文は拒否後にだけ送る
  noViolations();
});

test('F3 regression: idle destruction rejects a pending upload without poisoning image accounting', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', ROOM_IDLE_TTL_MS: '50', MAX_IMAGE_BYTES: '80', MAX_ROOM_IMAGE_BYTES: '100', MAX_TOTAL_IMAGE_BYTES: '100', MAX_ROOM_IMAGES: '1', MAX_TOTAL_IMAGES: '1' });
  const { roomId, tokens } = await createRoom(s);
  const pendingRoom = s.app.registry.get(roomId)!;
  const req = httpRequest({ host: '127.0.0.1', port: s.port, path: `/api/rooms/${roomId}/images`, method: 'POST', headers: { Authorization: `Bearer ${tokens.gm}`, 'Content-Type': 'image/jpeg', 'Content-Length': '80' } });
  req.on('error', () => {});
  const status = new Promise<number>((resolve) => req.once('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); }));
  req.flushHeaders();
  await delay(120);
  assert.equal(s.app.registry.get(roomId), undefined);
  assert.equal(s.app.registry.storedImageBytes, 0);
  assert.equal(pendingRoom.reservedImageSlots, 0);
  assert.equal(pendingRoom.reservedImageBytes, 0);
  req.end(Buffer.concat([JPEG, Buffer.alloc(80 - JPEG.length, 9)]));
  assert.equal(await status, 404);
  assert.equal(s.app.registry.size, 0);
  assert.equal(s.app.registry.storedImageBytes, 0);
  const retryRoom = await createRoom(s);
  const retry = await call(s, 'uploadImage', { params: { roomId: retryRoom.roomId }, token: retryRoom.tokens.gm, raw: raw(Buffer.concat([JPEG, Buffer.alloc(80 - JPEG.length, 3)]), 'image/jpeg') });
  assert.equal(retry.status, 200);
  assert.equal(s.app.registry.storedImageBytes, 80);
  assert.equal(s.app.registry.totalImageMetadataCountForRegistry, 1);
  noViolations();
});


test('F3 concurrent upload slots return 429 with a reason and are released after disconnect', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_IMAGE_BYTES: '80', MAX_ROOM_IMAGE_BYTES: '100', MAX_TOTAL_IMAGE_BYTES: '100', MAX_CONCURRENT_IMAGE_UPLOADS: '1', MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP: '1' });
  const room = await createRoom(s);
  const pendingReq = httpRequest({ host: '127.0.0.1', port: s.port, path: `/api/rooms/${room.roomId}/images`, method: 'POST', headers: { Authorization: `Bearer ${room.tokens.gm}`, 'Content-Type': 'image/jpeg', 'Content-Length': '80' } });
  pendingReq.on('error', () => {});
  pendingReq.flushHeaders();
  await delay(30);
  const blocked = await call(s, 'uploadImage', { params: { roomId: room.roomId }, token: room.tokens.gm, raw: raw(JPEG, 'image/jpeg') });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.error.code, 'RATE_LIMITED');
  assert.match(blocked.json.error.message, /同時アップロード数/);
  pendingReq.destroy();
  await delay(40);
  const retry = await call(s, 'uploadImage', { params: { roomId: room.roomId }, token: room.tokens.gm, raw: raw(JPEG, 'image/jpeg') });
  assert.equal(retry.status, 200);
  noViolations();
});

// ============ 全体上限 ============
test('MAX_ROOMS: 上限の部屋まで作れて、次は 503 SERVER_FULL（セルフデプロイ案内つき）。部屋が消えると空く', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_ROOMS: '20', SELF_HOST_URL: 'https://example.com/self-host', RATE_LIMIT_ROOM_CREATE_MAX: '0' });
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
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_IMAGE_BYTES: '2000', MAX_ROOM_IMAGE_BYTES: '2000', MAX_TOTAL_IMAGE_BYTES: '2000' });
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
  const full = await upB(img(1200, 2)); // 2100 > 2000
  assert.equal(full.status, 503);
  assert.equal(full.json.error.code, 'STORAGE_FULL');
  assert.match(full.json.error.message, /容量/);
  assert.equal(reg.storedImageBytes, 900);
  assert.equal(reg.get(b.roomId)!.storedImageBytes, 0);
  assert.equal((await upB(img(200, 3))).status, 200); // 1100 <= 2000
  assert.equal(reg.storedImageBytes, 1100);

  assert.equal(reg.destroy(a.roomId), true); // 部屋が消えたら総量から引く
  assert.equal(reg.storedImageBytes, 200);
  assert.equal((await upB(img(500, 4))).status, 200);
  assert.equal(reg.storedImageBytes, 700);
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
  noViolations();
});

// ============ レート制限（実 HTTP / WS） ============
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('rate limit: 部屋作成は429とRetry-Afterを返し、時間窓後に回復する', async () => {
  const s = await bootEnv({ RATE_LIMIT_ROOM_CREATE_MAX: '1', RATE_LIMIT_ROOM_CREATE_WINDOW_MS: '150' });
  assert.equal((await call(s, 'createRoom', { json: {} })).status, 200);
  const limited = await call(s, 'createRoom', { json: {} });
  assert.equal(limited.status, 429);
  assert.equal(limited.json.error.code, 'RATE_LIMITED');
  assert.equal(limited.headers.get('retry-after'), '1');
  await delay(180);
  assert.equal((await call(s, 'createRoom', { json: {} })).status, 200);
  noViolations();
});

test('rate limit: WebSocket はupgrade前に429とRetry-Afterを返す', async () => {
  const s = await bootEnv({ RATE_LIMIT_WS_CONNECT_MAX: '1', RATE_LIMIT_WS_CONNECT_WINDOW_MS: '60000' });
  const { roomId, tokens } = await createRoom(s);
  const connect = () => new Promise<{ status: number; retryAfter?: string }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${tokens.gm}`);
    ws.once('unexpected-response', (_req, res) => {
      const retryAfter = res.headers['retry-after'];
      res.resume();
      resolve({ status: res.statusCode ?? 0, ...(retryAfter ? { retryAfter: Array.isArray(retryAfter) ? retryAfter[0] : retryAfter } : {}) });
    });
    ws.once('open', () => { ws.close(); resolve({ status: 101 }); });
    ws.once('error', (error) => { if (ws.readyState !== WebSocket.CLOSED) reject(error); });
  });
  assert.equal((await connect()).status, 101);
  const limited = await connect();
  assert.equal(limited.status, 429);
  assert.equal(limited.retryAfter, '60');
  noViolations();
});

test('rate limit: 画像アップロードは429とRetry-Afterを返す', async () => {
  const s = await bootEnv({ RATE_LIMIT_IMAGE_UPLOAD_MAX: '1', RATE_LIMIT_IMAGE_UPLOAD_WINDOW_MS: '60000', RATE_LIMIT_ROOM_CREATE_MAX: '0' });
  const { roomId, tokens } = await createRoom(s);
  const upload = () => call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: raw(JPEG, 'image/jpeg') });
  assert.equal((await upload()).status, 200);
  const limited = await upload();
  assert.equal(limited.status, 429);
  assert.equal(limited.json.error.code, 'RATE_LIMITED');
  assert.equal(limited.headers.get('retry-after'), '60');
  noViolations();
});

test('rate limit: CLIENT_IP_HEADER指定時はIPごとに独立し、未設定時は偽装ヘッダを信じない', async () => {
  const trusted = await bootEnv({ RATE_LIMIT_ROOM_CREATE_MAX: '1', RATE_LIMIT_ROOM_CREATE_WINDOW_MS: '60000', CLIENT_IP_HEADER: 'x-client-ip' });
  const request = (ip: string) => call(trusted, 'createRoom', { json: {}, headers: { 'x-client-ip': ip } });
  assert.equal((await request('198.51.100.1')).status, 200);
  assert.equal((await request('198.51.100.2')).status, 200);
  const sameIp = await request('198.51.100.1');
  assert.equal(sameIp.status, 429);
  assert.equal(sameIp.headers.get('retry-after'), '60');

  const untrusted = await bootEnv({ RATE_LIMIT_ROOM_CREATE_MAX: '1', RATE_LIMIT_ROOM_CREATE_WINDOW_MS: '60000' });
  assert.equal((await call(untrusted, 'createRoom', { json: {}, headers: { 'x-forwarded-for': '198.51.100.1' } })).status, 200);
  const spoofed = await call(untrusted, 'createRoom', { json: {}, headers: { 'x-forwarded-for': '198.51.100.2' } });
  assert.equal(spoofed.status, 429);
  assert.equal(spoofed.headers.get('retry-after'), '60');
  noViolations();
});

test('F2 regression: state limits reject WS additions without changing state or seq', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', MAX_ROOM_CHARACTERS: '1', MAX_ROOM_PIECES: '0', MAX_ROOM_PANELS: '0', MAX_ROOM_TABS: '1', MAX_ROOM_MESSAGES: '2', MAX_CHARACTER_EXT_BYTES: '64', MAX_ROOM_STATE_BYTES: '1024' });
  const { roomId, tokens } = await createRoom(s);
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${tokens.gm}`);
  const pending = new Map<string, (message: any) => void>();
  const events: any[] = [];
  let snapshotSeq = 0;
  ws.on('message', (data) => {
    const m = JSON.parse(data.toString());
    if (m.type === 'reply') {
      pending.get(m.reqId)?.(m);
      pending.delete(m.reqId);
    } else if (m.type === 'snapshot') {
      snapshotSeq = m.seq;
    } else if (m.type === 'event') {
      events.push(m);
    }
  });
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const request = (message: Record<string, unknown>) => new Promise<any>((resolve) => {
    pending.set(String(message.reqId), resolve);
    ws.send(JSON.stringify(message));
  });
  const initialState = await call(s, 'getState', { params: { roomId }, token: tokens.gm });
  const initialSeq = snapshotSeq;
  const oversizeExt = await request({ type: 'character.add', reqId: 'ext', character: { name: 'x', ext: { pad: 'x'.repeat(100) } } });
  assert.equal(oversizeExt.error?.code, 'STATE_LIMIT');
  assert.equal(events.length, 0);
  const add = await request({ type: 'character.add', reqId: 'one', character: { name: 'x' } });
  assert.equal(add.ok, true);
  assert.equal(events.at(-1)?.seq, initialSeq + 1);
  const before = await call(s, 'getState', { params: { roomId }, token: tokens.gm });
  const seqBeforeReject = events.at(-1)?.seq;
  const tooLargeUpdate = await request({ type: 'character.update', reqId: 'bytes', id: add.result.id, patch: { memo: 'x'.repeat(900) } });
  assert.equal(tooLargeUpdate.error?.code, 'STATE_LIMIT');
  assert.equal(events.at(-1)?.seq, seqBeforeReject);
  const afterBytesReject = await call(s, 'getState', { params: { roomId }, token: tokens.gm });
  assert.deepEqual(afterBytesReject.json, before.json);
  for (const operation of [
    { type: 'piece.add', piece: { characterId: add.result.id, x: 0, y: 0 } },
    { type: 'panel.add', panel: { x: 0, y: 0, text: 'x' } },
    { type: 'tab.add', name: 'extra' },
  ]) {
    const reply = await request({ ...operation, reqId: `limit-${operation.type}` });
    assert.equal(reply.error?.code, 'STATE_LIMIT', operation.type);
    assert.equal(events.at(-1)?.seq, seqBeforeReject, operation.type);
  }
  const tooMany = await request({ type: 'character.add', reqId: 'two', character: { name: 'y' } });
  assert.equal(tooMany.error?.code, 'STATE_LIMIT');
  assert.equal(events.at(-1)?.seq, seqBeforeReject);
  const afterState = await call(s, 'getState', { params: { roomId }, token: tokens.gm });
  assert.deepEqual(afterState.json, before.json);
  assert.deepEqual(initialState.json.characters, []);
  for (const [i, text] of ['old', 'kept-1', 'kept-2'].entries()) {
    const reply = await request({ type: 'chat.send', reqId: `chat-${i}`, tabId: initialState.json.tabs[0].id, speaker: { kind: 'player', name: 'GM' }, text });
    assert.equal(reply.ok, true);
  }
  const afterChat = await call(s, 'getState', { params: { roomId }, token: tokens.gm });
  assert.deepEqual(afterChat.json.messages.map((m: any) => m.text), ['kept-1', 'kept-2']);
  assert.equal(events.at(-1)?.seq, seqBeforeReject + 3);
  ws.close();
  noViolations();
});

test('F2 regression: public WS message flood is rate limited and service remains responsive', async () => {
  const s = await bootEnv({ SERVER_PROFILE: 'public', RATE_LIMIT_WS_MESSAGES_PER_SECOND: '1', RATE_LIMIT_WS_BURST: '2' });
  const { roomId, tokens } = await createRoom(s);
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${tokens.gm}`);
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const replies: any[] = [];
  ws.on('message', (data) => { const m = JSON.parse(data.toString()); if (m.type === 'reply') replies.push(m); });
  for (let i = 0; i < 10; i++) ws.send(JSON.stringify({ type: 'hello', name: 'x', reqId: `f${i}` }));
  await delay(80);
  assert.ok(replies.some((m) => m.error?.code === 'RATE_LIMITED'));
  assert.equal((await call(s, 'listSystems')).status, 200);
  ws.close();
  noViolations();
});
