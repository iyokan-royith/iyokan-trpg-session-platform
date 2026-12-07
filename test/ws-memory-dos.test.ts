/**
 * A2 S-02 (a): WS の低速読みによるメモリ消費への防御。
 * - 停滞切断: 送信バッファ（bufferedAmount）が閾値を超えたまま減らない接続は、一方的な pong を送っていても terminate する
 * - 同時接続数: IP ごと・部屋ごとの上限。超過は Upgrade 前の HTTP 429 RATE_LIMITED
 *
 * 実サイズ（16 MiB）は使わない。小さな状態と小さな閾値で確かめる。小さなデータは OS の送信バッファに吸収されて
 * bufferedAmount に残らないため、「読まない受信者で OS 側が満杯」の状態は、サーバ側 socket を cork して再現する
 * （書き込みが OS に渡らず Node 側に溜まる。実測で 16 MiB が bufferedAmount に残ったのと同じ状態）。
 * 時間は sleep で測らず、正常な接続が受けた ping の回数（= 監視の周期）で数える。
 */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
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

/** 正常な接続が受けた ping の回数（監視の周期を数える） */
function countPings(ws: WebSocket): { count: () => number; waitFor: (n: number, timeoutMs?: number) => Promise<void> } {
  let n = 0;
  const waiters: Array<() => void> = [];
  ws.on('ping', () => {
    n++;
    for (const w of waiters.splice(0)) w();
  });
  return {
    count: () => n,
    waitFor: async (target, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (n < target) {
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`timeout waiting for ${target} pings (got ${n})`);
        await new Promise<void>((res) => {
          const t = setTimeout(res, left);
          waiters.push(() => {
            clearTimeout(t);
            res();
          });
        });
      }
    },
  };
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

/**
 * 'close' イベントを待つ。閉じる操作の前に呼ぶ（destroyed・closed は先に true になるが、同時数の解放は 'close' イベントで起きる）
 */
function closeEvent(socket: Duplex): Promise<void> {
  return new Promise((res) => socket.once('close', () => res()));
}

test('S-02(a): 読まずに一方的な pong だけ送る WS は、送信バッファが減らないまま規定周期を過ぎると切られる', async () => {
  const s = await boot({ pingIntervalMs: 40, wsStallBufferedBytes: 1024, wsStallChecks: 2 });
  const sockets = captureServerSockets(s);
  const { roomId, tokens } = await createRoom(s);
  const healthy = await Client.connect(s, roomId, tokens.gm, { name: 'healthy' });
  const tabId = (await healthy.snapshot()).state.tabs[0].id;
  const pings = countPings(healthy.ws);

  const attacker = await tryConnect(s, roomId, tokens.spectator, { name: 'attacker' });
  assert.ok(attacker.ok);
  const aws = attacker.ws;
  (aws as unknown as { _socket: Duplex })._socket.pause(); // 受信を読まない
  // 監視の周期ごと（正常な接続に ping が届くたび）に、頼まれていない pong を送る
  healthy.ws.on('ping', () => {
    if (aws.readyState === WebSocket.OPEN) aws.pong();
  });
  const server = sockets.get('attacker')!;
  assert.ok(server, 'server-side socket captured');
  server.cork(); // OS 側の送信バッファが満杯の状態（以後の送信は bufferedAmount に溜まる）

  // 部屋の配信で、攻撃側の送信バッファを閾値（1 KiB）超えにする
  const r = await healthy.request({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'GM' }, text: 'あ'.repeat(3000) });
  assert.equal(r.ok, true);

  // 閾値超えを初めて見た周期 + 減らない周期 2 回で切られる。余裕を見て 6 周期待つ
  await pings.waitFor(pings.count() + 6);
  assert.equal(server.destroyed, true, 'stalled connection must be terminated even though it keeps sending pongs');
  assert.equal(healthy.ws.readyState, WebSocket.OPEN, 'the healthy reader stays connected');
  assert.equal(s.app.registry.get(roomId)!.connectionCount, 1);
  healthy.close();
});

test('S-02(a): 閾値が 0（selfhost 既定）なら停滞切断はしない（従来どおり）', async () => {
  const s = await boot({ pingIntervalMs: 40 });
  const sockets = captureServerSockets(s);
  const { roomId, tokens } = await createRoom(s);
  const healthy = await Client.connect(s, roomId, tokens.gm, { name: 'healthy' });
  const tabId = (await healthy.snapshot()).state.tabs[0].id;
  const pings = countPings(healthy.ws);
  const attacker = await tryConnect(s, roomId, tokens.spectator, { name: 'attacker' });
  assert.ok(attacker.ok);
  (attacker.ws as unknown as { _socket: Duplex })._socket.pause();
  healthy.ws.on('ping', () => {
    if (attacker.ws.readyState === WebSocket.OPEN) attacker.ws.pong();
  });
  const server = sockets.get('attacker')!;
  server.cork();
  await healthy.request({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'GM' }, text: 'あ'.repeat(3000) });
  await pings.waitFor(pings.count() + 6);
  assert.equal(server.destroyed, false);
  server.uncork();
  attacker.ws.terminate();
  healthy.close();
});

test('S-02(a): IP ごとの同時 WS 数の上限を超えると 429 RATE_LIMITED。閉じれば空く', async () => {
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

test('S-02(a): 部屋ごとの同時 WS 数の上限を超えると 429 RATE_LIMITED。ほかの部屋は影響を受けない', async () => {
  const s = await boot({ clientIpHeader: 'x-real-ip', maxWsConnectionsPerRoom: 3 });
  const { roomId, tokens } = await createRoom(s);
  const open: WebSocket[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await tryConnect(s, roomId, tokens.spectator, { ip: `198.51.100.${i + 1}` });
    assert.ok(r.ok);
    open.push(r.ws);
  }
  const over = await tryConnect(s, roomId, tokens.spectator, { ip: '198.51.100.99' });
  assert.equal(over.ok, false);
  if (!over.ok) {
    assert.equal(over.status, 429);
    assert.equal(over.json.error.code, 'RATE_LIMITED');
  }
  const other = await createRoom(s);
  const fine = await tryConnect(s, other.roomId, other.tokens.spectator, { ip: '198.51.100.99' });
  assert.ok(fine.ok);
  for (const ws of open) ws.close();
  if (fine.ok) fine.ws.close();
});

test('S-02(a): 上限内の通常利用（別 IP の観戦者多数・通常の GET /state）は、停滞監視と同時数上限の影響を受けない', async () => {
  const s = await boot({ clientIpHeader: 'x-real-ip', pingIntervalMs: 40, wsStallBufferedBytes: 1024, wsStallChecks: 2, maxWsConnectionsPerIp: 2, maxWsConnectionsPerRoom: 50 });
  const { roomId, tokens } = await createRoom(s);
  const gm = await Client.connect(s, roomId, tokens.gm);
  const tabId = (await gm.snapshot()).state.tabs[0].id;
  const pings = countPings(gm.ws);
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
  // 閾値を超える大きさの発言を配っても、読んでいる受信者は切られない
  for (let i = 0; i < 3; i++) {
    const r = await gm.request({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'GM' }, text: 'い'.repeat(3000) });
    assert.equal(r.ok, true);
  }
  await pings.waitFor(pings.count() + 6);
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

test('S-02(a): 設定値。public は停滞 1 MiB×2 周期・WS 同時 10/IP・200/部屋、selfhost は無制限（無効）。不正値は起動時エラー', () => {
  const pub = resolveConfig({ SERVER_PROFILE: 'public' });
  assert.equal(pub.wsStallBufferedBytes, 1024 * 1024);
  assert.equal(pub.wsStallChecks, 2);
  assert.equal(pub.maxWsConnectionsPerIp, 10);
  assert.equal(pub.maxWsConnectionsPerRoom, 200);
  const o = appOptionsFromConfig(pub);
  assert.equal(o.wsStallBufferedBytes, 1024 * 1024);
  assert.equal(o.wsStallChecks, 2);
  assert.equal(o.maxWsConnectionsPerIp, 10);
  assert.equal(o.maxWsConnectionsPerRoom, 200);

  const self = resolveConfig({});
  assert.equal(self.wsStallBufferedBytes, 0);
  assert.equal(self.maxWsConnectionsPerIp, 0);
  assert.equal(self.maxWsConnectionsPerRoom, 0);

  const custom = resolveConfig({ WS_STALL_BUFFERED_BYTES: '4096', WS_STALL_CHECKS: '3', MAX_WS_CONNECTIONS_PER_IP: '4', MAX_WS_CONNECTIONS_PER_ROOM: '0' });
  assert.equal(custom.wsStallBufferedBytes, 4096);
  assert.equal(custom.wsStallChecks, 3);
  assert.equal(custom.maxWsConnectionsPerIp, 4);
  assert.equal(custom.maxWsConnectionsPerRoom, 0);

  assert.throws(() => resolveConfig({ SERVER_PROFILE: 'public', WS_STALL_CHECKS: '0' }), /WS_STALL_CHECKS/);
  assert.throws(() => resolveConfig({ MAX_WS_CONNECTIONS_PER_IP: '-1' }), /MAX_WS_CONNECTIONS_PER_IP/);
  // 停滞切断が無効なら周期数 0 も通る
  assert.equal(resolveConfig({ WS_STALL_CHECKS: '0' }).wsStallChecks, 0);

  // IP ごとの同時数上限も、CLIENT_IP_HEADER が無いと全員が同じ IP に見える
  const noRate = resolveConfig({ SERVER_PROFILE: 'public', RATE_LIMIT_ROOM_CREATE_MAX: '0', RATE_LIMIT_WS_CONNECT_MAX: '0', RATE_LIMIT_IMAGE_UPLOAD_MAX: '0' });
  assert.ok(configWarnings(noRate).some((w) => w.includes('CLIENT_IP_HEADER')));
});
