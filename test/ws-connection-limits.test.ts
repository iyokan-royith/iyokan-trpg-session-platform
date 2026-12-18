/**
 * WS の同時接続数の上限（IP ごと・部屋ごと）。
 * - 超過は Upgrade 前の HTTP 429 RATE_LIMITED（Retry-After つき）。閉じれば空く
 * - 数えるのは認証できた接続だけ。無効なトークン・存在しない部屋の接続は枠を使わず、従来どおり close コードで断られる
 * - 上限内の通常利用は影響を受けない
 */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import { BcdiceRoller } from '../src/server/index.ts';
import { appOptionsFromConfig, configWarnings, resolveConfig } from '../src/server/config.ts';
import { Client, call, createRoom, start } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

const dice = new BcdiceRoller();
const servers: Started[] = [];
after(async () => {
  for (const s of servers) await s.stop();
});

async function boot(opts: Parameters<typeof start>[0]): Promise<Started> {
  const s = await start({ dice, ...opts });
  servers.push(s);
  return s;
}

/** サーバ側の生 socket を、接続 URL の name で引けるようにする */
function captureServerSockets(s: Started): Map<string, Duplex> {
  const byName = new Map<string, Duplex>();
  s.app.server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    const name = new URL(req.url ?? '/', 'http://x').searchParams.get('name');
    if (name) byName.set(name, socket);
  });
  return byName;
}

type Attempt = { ok: true; ws: WebSocket } | { ok: false; status: number; json: any; retryAfter: string | undefined };

/** WS 接続を試み、Upgrade 前に断られたら HTTP 状態と本文を返す */
function tryConnect(s: Started, roomId: string, token: string, o: { name?: string; ip?: string } = {}): Promise<Attempt> {
  const qs = new URLSearchParams({ token, ...(o.name ? { name: o.name } : {}) });
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?${qs}`, { headers: o.ip ? { 'x-real-ip': o.ip } : {} });
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve({ ok: true, ws }));
    ws.once('unexpected-response', (_req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const retry = res.headers['retry-after'];
        resolve({ ok: false, status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')), retryAfter: Array.isArray(retry) ? retry[0] : retry });
      });
    });
    ws.once('error', reject);
  });
}

/** 'close' イベントを待つ。閉じる操作の前に呼ぶ（destroyed・closed は先に true になるが、枠の解放は 'close' イベントで起きる） */
function closeEvent(socket: Duplex): Promise<void> {
  return new Promise((res) => socket.once('close', () => res()));
}

test('IP ごとの同時 WS 数の上限を超えると 429 RATE_LIMITED。閉じれば空く', async () => {
  const s = await boot({ maxWsConnectionsPerIp: 2 });
  const sockets = captureServerSockets(s);
  const { roomId, tokens } = await createRoom(s);
  const a = await tryConnect(s, roomId, tokens.spectator, { name: 'a' });
  const b = await tryConnect(s, roomId, tokens.spectator, { name: 'b' });
  assert.ok(a.ok && b.ok);
  const c = await tryConnect(s, roomId, tokens.spectator, { name: 'c' });
  assert.equal(c.ok, false);
  if (!c.ok) {
    assert.equal(c.status, 429);
    assert.equal(c.json.error.code, 'RATE_LIMITED');
    assert.ok(Number(c.retryAfter) >= 1, 'Retry-After present');
  }
  // 別の部屋でも同じ IP なら数える
  const other = await createRoom(s);
  const d = await tryConnect(s, other.roomId, other.tokens.spectator, { name: 'd' });
  assert.equal(d.ok, false);
  // 1 本閉じれば、もう 1 本つなげる
  const gone = closeEvent(sockets.get('a')!);
  a.ws.close();
  await gone;
  const e = await tryConnect(s, roomId, tokens.spectator, { name: 'e' });
  assert.ok(e.ok);
  b.ws.close();
  if (e.ok) e.ws.close();
});

test('部屋ごとの同時 WS 数の上限を超えると 429 RATE_LIMITED。ほかの部屋は影響を受けない。閉じれば空く', async () => {
  const s = await boot({ clientIpHeader: 'x-real-ip', maxWsConnectionsPerRoom: 3 });
  const sockets = captureServerSockets(s);
  const { roomId, tokens } = await createRoom(s);
  const open: WebSocket[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await tryConnect(s, roomId, tokens.spectator, { ip: `198.51.100.${i + 1}`, name: `r${i}` });
    assert.ok(r.ok);
    open.push(r.ws);
  }
  const over = await tryConnect(s, roomId, tokens.spectator, { ip: '198.51.100.99' });
  assert.equal(over.ok, false);
  if (!over.ok) {
    assert.equal(over.status, 429);
    assert.equal(over.json.error.code, 'RATE_LIMITED');
    assert.ok(Number(over.retryAfter) >= 1, 'Retry-After present');
  }
  const other = await createRoom(s);
  const fine = await tryConnect(s, other.roomId, other.tokens.spectator, { ip: '198.51.100.99' });
  assert.ok(fine.ok);
  // 1 本閉じれば同じ部屋にまた入れる
  const gone = closeEvent(sockets.get('r0')!);
  open[0]!.close();
  await gone;
  const again = await tryConnect(s, roomId, tokens.spectator, { ip: '198.51.100.99' });
  assert.ok(again.ok);
  for (const ws of open) ws.close();
  if (fine.ok) fine.ws.close();
  if (again.ok) again.ws.close();
});

test('無効なトークン・存在しない部屋の接続は枠を使わない（従来どおり close コードで断られ、上限で 429 にもならない）', async () => {
  const s = await boot({ clientIpHeader: 'x-real-ip', maxWsConnectionsPerIp: 1, maxWsConnectionsPerRoom: 1 });
  const { roomId, tokens } = await createRoom(s);
  const closeCode = (url: string) =>
    new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { 'x-real-ip': '10.1.1.1' } });
      ws.once('close', (code) => resolve(code));
      ws.once('unexpected-response', (_req, res) => reject(new Error(`unexpected HTTP ${res.statusCode}`)));
      ws.once('error', reject);
    });
  // 枠を埋めた状態でも、無効 token は 429 ではなく 4401、存在しない部屋は 4404
  const gm = await tryConnect(s, roomId, tokens.gm, { ip: '10.1.1.1' });
  assert.ok(gm.ok);
  assert.equal(await closeCode(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=bogus`), 4401);
  assert.equal(await closeCode(`ws://127.0.0.1:${s.port}/api/rooms/no-such-room/ws?token=${tokens.gm}`), 4404);
  // 認証できた 2 本目は上限どおり 429
  const second = await tryConnect(s, roomId, tokens.spectator, { ip: '10.1.1.1' });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.status, 429);
  if (gm.ok) gm.ws.close();
});

test('無効トークンで開いて close に応じない接続を、部屋の上限と同じ数だけ溜めても、正規の参加者は入れる', async () => {
  const s = await boot({ clientIpHeader: 'x-real-ip', maxWsConnectionsPerRoom: 3, maxWsConnectionsPerIp: 10 });
  const { roomId, tokens } = await createRoom(s);
  const raws = [];
  for (let i = 0; i < 3; i++) {
    const sock = connect(s.port, '127.0.0.1');
    await new Promise<void>((r) => sock.once('connect', () => r()));
    sock.write(`GET /api/rooms/${roomId}/ws?token=bogus HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nX-Real-IP: 10.0.0.${i + 1}\r\n\r\n`);
    sock.pause(); // 読まない（close フレームに応じない）
    raws.push(sock);
  }
  await new Promise((r) => setTimeout(r, 300));
  let gm: Client | undefined;
  try {
    gm = await Client.connect(s, roomId, tokens.gm, {});
    await gm.snapshot();
  } finally {
    gm?.close();
    for (const r of raws) r.destroy();
  }
  assert.ok(gm, 'the legitimate GM connected while unauthenticated sockets were still open');
});

test('上限内の通常利用（別 IP の観戦者多数・通常の GET /state）は同時数上限の影響を受けず、全員が snapshot と配信を受ける', async () => {
  const s = await boot({ clientIpHeader: 'x-real-ip', maxWsConnectionsPerIp: 2, maxWsConnectionsPerRoom: 50, maxConcurrentStateResponses: 4, maxConcurrentStateResponsesPerIp: 2 });
  const { roomId, tokens } = await createRoom(s);
  const gm = await Client.connect(s, roomId, tokens.gm);
  const tabId = (await gm.snapshot()).state.tabs[0].id;
  const viewers: WebSocket[] = [];
  const got = new Map<WebSocket, number>();
  for (let i = 0; i < 40; i++) {
    const r = await tryConnect(s, roomId, tokens.spectator, { ip: `203.0.113.${i + 1}` });
    assert.ok(r.ok, `viewer ${i} connects`);
    got.set(r.ws, 0);
    r.ws.on('message', (data) => {
      if (JSON.parse(data.toString('utf8')).event?.type === 'chat.message') got.set(r.ws, got.get(r.ws)! + 1);
    });
    viewers.push(r.ws);
  }
  for (let i = 0; i < 3; i++) {
    const r = await gm.request({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'GM' }, text: 'い'.repeat(3000) });
    assert.equal(r.ok, true);
  }
  const deadline = Date.now() + 5000;
  while ([...got.values()].some((n) => n < 3) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  for (const ws of viewers) {
    assert.equal(ws.readyState, WebSocket.OPEN);
    assert.equal(got.get(ws), 3);
  }
  assert.equal(s.app.registry.get(roomId)!.connectionCount, 41);
  const st = await call(s, 'getState', { params: { roomId }, token: tokens.spectator });
  assert.equal(st.status, 200);
  for (const ws of viewers) ws.close();
  gm.close();
});

test('設定値。public は WS 同時 10/IP・200/部屋、selfhost は無制限。不正値は起動時エラー。IP 上限は CLIENT_IP_HEADER 未設定で警告', () => {
  const pub = resolveConfig({ SERVER_PROFILE: 'public' });
  assert.equal(pub.maxWsConnectionsPerIp, 10);
  assert.equal(pub.maxWsConnectionsPerRoom, 200);
  const o = appOptionsFromConfig(pub);
  assert.equal(o.maxWsConnectionsPerIp, 10);
  assert.equal(o.maxWsConnectionsPerRoom, 200);

  const self = resolveConfig({});
  assert.equal(self.maxWsConnectionsPerIp, 0);
  assert.equal(self.maxWsConnectionsPerRoom, 0);

  const custom = resolveConfig({ MAX_WS_CONNECTIONS_PER_IP: '4', MAX_WS_CONNECTIONS_PER_ROOM: '0' });
  assert.equal(custom.maxWsConnectionsPerIp, 4);
  assert.equal(custom.maxWsConnectionsPerRoom, 0);
  assert.throws(() => resolveConfig({ MAX_WS_CONNECTIONS_PER_IP: '-1' }), /MAX_WS_CONNECTIONS_PER_IP/);

  const noRate = resolveConfig({ SERVER_PROFILE: 'public', RATE_LIMIT_ROOM_CREATE_MAX: '0', RATE_LIMIT_WS_CONNECT_MAX: '0', RATE_LIMIT_IMAGE_UPLOAD_MAX: '0' });
  assert.ok(configWarnings(noRate).some((w) => w.includes('CLIENT_IP_HEADER')));
});
