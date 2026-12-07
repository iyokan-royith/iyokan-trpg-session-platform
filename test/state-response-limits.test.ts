/**
 * A2 S-02 (b): 応答を読まない GET /state によるメモリ消費への防御。
 * - 同時実行数: プロセス全体と IP ごとの上限。超過は 503 SERVER_FULL（Retry-After つき）
 * - 送出期限: 期限までに書き終わらない応答の socket を破棄する
 *
 * 実サイズ（16 MiB）は使わない。小さな応答は OS の送信バッファに吸収されて「書き終わらない」状態にならないため、
 * 読まない受信者は、サーバ側 socket の書き込みを完了させないことで再現する（書き込みが OS に渡らず Node 側に溜まる）。
 * 期限は sleep で待たず、注入した scheduler のタイマーを試験から発火させる。
 */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { connect as netConnect } from 'node:net';
import type { Socket } from 'node:net';
import { after, test } from 'node:test';
import { BcdiceRoller } from '../src/server/index.ts';
import { appOptionsFromConfig, resolveConfig } from '../src/server/config.ts';
import { call, createRoom, start } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

const dice = new BcdiceRoller();
const servers: Started[] = [];
const clients: Socket[] = [];
after(async () => {
  for (const c of clients) c.destroy();
  for (const s of servers) await s.stop();
});

/** 試験から発火させるタイマー（部屋の寿命タイマーも載るが、発火させない） */
function manualScheduler() {
  const timers = new Set<{ fn: () => void; ms: number }>();
  return {
    timers,
    setTimeout: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      timers.add(t);
      return t;
    },
    clearTimeout: (h: unknown) => void timers.delete(h as { fn: () => void; ms: number }),
    /** 指定 ms のタイマーを全部発火させ、発火した数を返す */
    fire(ms: number): number {
      const due = [...timers].filter((t) => t.ms === ms);
      for (const t of due) {
        timers.delete(t);
        t.fn();
      }
      return due.length;
    },
    pending: (ms: number) => [...timers].filter((t) => t.ms === ms).length,
  };
}

async function boot(opts: Parameters<typeof start>[0]): Promise<Started> {
  const s = await start({ dice, ...opts });
  servers.push(s);
  // X-Test-Stall 付きの要求は、応答を書く前にサーバ側 socket の書き込みを「OS が受け取らないまま終わらない」状態にする
  // （= 受信者が読まず OS 側も満杯）。http の res.end() は cork を強制的に外すので cork では再現できない
  s.app.server.prependListener('request', (req: IncomingMessage) => {
    if (!req.headers['x-test-stall']) return;
    const sock = req.socket as unknown as { _write: unknown; _writev: unknown };
    sock._write = () => undefined;
    sock._writev = () => undefined;
  });
  return s;
}

/** 応答を読まない GET /state。サーバ側で handler が走り終わってから返す */
async function stalledGet(s: Started, roomId: string, token: string, ip?: string): Promise<{ serverSocket: () => Socket | undefined }> {
  let serverSocket: Socket | undefined;
  const id = String(clients.length);
  const seen = new Promise<void>((resolve) => {
    const onReq = (req: IncomingMessage) => {
      if (req.headers['x-test-stall'] && req.headers['x-test-id'] === id) {
        serverSocket = req.socket as Socket;
        s.app.server.off('request', onReq);
        setImmediate(resolve); // app の handler（同期で応答を書く）の後
      }
    };
    s.app.server.on('request', onReq);
  });
  const c = netConnect(s.port, '127.0.0.1');
  clients.push(c);
  c.on('error', () => undefined);
  c.pause(); // 読まない
  c.write(
    `GET /api/rooms/${roomId}/state HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nX-Test-Stall: 1\r\nX-Test-Id: ${id}\r\n` +
      (ip ? `X-Real-IP: ${ip}\r\n` : '') +
      '\r\n',
  );
  await seen;
  return { serverSocket: () => serverSocket };
}

/**
 * 'close' イベントを待つ。閉じる操作の前に呼ぶ（destroyed・closed は先に true になるが、枠の解放は 'close' イベントで起きる）
 */
function closeEvent(socket: Socket): Promise<void> {
  return new Promise((res) => socket.once('close', () => res()));
}

test('S-02(b): 期限までに書き終わらない GET /state の socket は破棄される', async () => {
  const sched = manualScheduler();
  const s = await boot({ scheduler: sched, stateResponseTimeoutMs: 30_000 });
  const { roomId, tokens } = await createRoom(s);
  const g = await stalledGet(s, roomId, tokens.spectator);
  const sock = g.serverSocket()!;
  assert.ok(sock, 'server-side socket captured');
  assert.equal(sock.destroyed, false);
  assert.equal(sched.pending(30_000), 1, 'a send deadline is armed for the unfinished response');
  const gone = closeEvent(sock);
  assert.equal(sched.fire(30_000), 1);
  await gone;
  assert.equal(sock.destroyed, true);
  // 書き終わった通常の応答は期限タイマーを残さない
  const ok = await call(s, 'getState', { params: { roomId }, token: tokens.spectator });
  assert.equal(ok.status, 200);
  assert.equal(sched.pending(30_000), 0, 'finished responses clear their deadline');
});

test('S-02(b): 期限 0（selfhost 既定）なら送出期限は付かない（従来どおり）', async () => {
  const sched = manualScheduler();
  const s = await boot({ scheduler: sched });
  const { roomId, tokens } = await createRoom(s);
  const before = sched.timers.size;
  const g = await stalledGet(s, roomId, tokens.spectator);
  assert.equal(sched.timers.size, before, 'no deadline timer');
  assert.equal(g.serverSocket()!.destroyed, false);
});

test('S-02(b): GET /state の同時実行数は IP ごと・全体で上限があり、超過は 503 SERVER_FULL。終われば空く', async () => {
  const sched = manualScheduler();
  const s = await boot({ scheduler: sched, clientIpHeader: 'x-real-ip', maxConcurrentStateResponses: 3, maxConcurrentStateResponsesPerIp: 2, stateResponseTimeoutMs: 30_000 });
  const { roomId, tokens } = await createRoom(s);
  const a1 = await stalledGet(s, roomId, tokens.spectator, '198.51.100.1');
  await stalledGet(s, roomId, tokens.spectator, '198.51.100.1');
  // 同じ IP の 3 本目は IP ごとの上限
  const overIp = await call(s, 'getState', { params: { roomId }, token: tokens.spectator, headers: { 'X-Real-IP': '198.51.100.1' } });
  assert.equal(overIp.status, 503);
  assert.equal(overIp.json.error.code, 'SERVER_FULL');
  assert.ok(Number(overIp.headers.get('retry-after')) >= 1, 'Retry-After present');
  // 別 IP はまだ通る（全体 3 本目）。読まないので枠を持ち続ける
  await stalledGet(s, roomId, tokens.spectator, '198.51.100.2');
  // 全体の上限
  const overAll = await call(s, 'getState', { params: { roomId }, token: tokens.spectator, headers: { 'X-Real-IP': '198.51.100.3' } });
  assert.equal(overAll.status, 503);
  assert.equal(overAll.json.error.code, 'SERVER_FULL');
  // 小さい応答（部屋の概要）は数えない
  assert.equal((await call(s, 'getRoom', { params: { roomId }, token: tokens.spectator, headers: { 'X-Real-IP': '198.51.100.1' } })).status, 200);
  // 期限で 1 本破棄されると枠が空く
  const gone = closeEvent(a1.serverSocket()!);
  assert.equal(sched.fire(30_000), 3);
  await gone;
  const after = await call(s, 'getState', { params: { roomId }, token: tokens.spectator, headers: { 'X-Real-IP': '198.51.100.3' } });
  assert.equal(after.status, 200);
});

test('S-02(b): 上限内の通常利用（別 IP の観戦者多数が順に・同じ IP から 2 本同時に GET /state）は影響を受けない', async () => {
  const s = await boot({ clientIpHeader: 'x-real-ip', maxConcurrentStateResponses: 4, maxConcurrentStateResponsesPerIp: 2, stateResponseTimeoutMs: 30_000 });
  const { roomId, tokens } = await createRoom(s);
  for (let i = 0; i < 40; i++) {
    const r = await call(s, 'getState', { params: { roomId }, token: tokens.spectator, headers: { 'X-Real-IP': `203.0.113.${i + 1}` } });
    assert.equal(r.status, 200, `viewer ${i}`);
  }
  const pair = await Promise.all([0, 1].map(() => call(s, 'getState', { params: { roomId }, token: tokens.gm, headers: { 'X-Real-IP': '203.0.113.200' } })));
  assert.deepEqual(pair.map((r) => r.status), [200, 200]);
  // 終わった応答は枠を返している（同じ IP からまた 2 本通る）
  const again = await Promise.all([0, 1].map(() => call(s, 'getState', { params: { roomId }, token: tokens.gm, headers: { 'X-Real-IP': '203.0.113.200' } })));
  assert.deepEqual(again.map((r) => r.status), [200, 200]);
});

test('S-02(b): 設定値。public は GET /state 同時 4・IP あたり 2・送出期限 30 秒、selfhost は無制限・期限なし。不正値は起動時エラー', () => {
  const pub = resolveConfig({ SERVER_PROFILE: 'public' });
  assert.equal(pub.maxConcurrentStateResponses, 4);
  assert.equal(pub.maxConcurrentStateResponsesPerIp, 2);
  assert.equal(pub.stateResponseTimeoutMs, 30_000);
  const o = appOptionsFromConfig(pub);
  assert.equal(o.maxConcurrentStateResponses, 4);
  assert.equal(o.maxConcurrentStateResponsesPerIp, 2);
  assert.equal(o.stateResponseTimeoutMs, 30_000);

  const self = resolveConfig({});
  assert.equal(self.maxConcurrentStateResponses, 0);
  assert.equal(self.maxConcurrentStateResponsesPerIp, 0);
  assert.equal(self.stateResponseTimeoutMs, 0);

  const custom = resolveConfig({ MAX_CONCURRENT_STATE_RESPONSES: '8', MAX_CONCURRENT_STATE_RESPONSES_PER_IP: '3', STATE_RESPONSE_TIMEOUT_MS: '60000' });
  assert.equal(custom.maxConcurrentStateResponses, 8);
  assert.equal(custom.maxConcurrentStateResponsesPerIp, 3);
  assert.equal(custom.stateResponseTimeoutMs, 60_000);

  assert.throws(() => resolveConfig({ MAX_CONCURRENT_STATE_RESPONSES: 'x' }), /MAX_CONCURRENT_STATE_RESPONSES/);
  assert.throws(() => resolveConfig({ STATE_RESPONSE_TIMEOUT_MS: String(2 ** 31) }), /STATE_RESPONSE_TIMEOUT_MS/);
});
