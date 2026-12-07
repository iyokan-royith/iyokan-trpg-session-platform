import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import { BcdiceRoller } from '../src/server/index.ts';
import { appOptionsFromConfig, resolveConfig } from '../src/server/config.ts';
import { createRoom, start } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

const dice = new BcdiceRoller();
const servers: Started[] = [];
after(async () => {
  for (const s of servers) await s.stop();
});

/** 注入時計（sleep に頼らず時間経過を作る） */
function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

async function openWs(rate: number, burst: number, clock: ReturnType<typeof fakeClock>) {
  const s = await start({ dice, clock, wsMessagesPerSecond: rate, wsMessageBurst: burst });
  servers.push(s);
  const { roomId, tokens } = await createRoom(s);
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${tokens.gm}`);
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const replies: any[] = [];
  const waiters: Array<() => void> = [];
  let closeCode: number | undefined;
  ws.on('message', (data) => {
    const m = JSON.parse(data.toString());
    if (m.type === 'reply') { replies.push(m); waiters.shift()?.(); }
  });
  ws.on('close', (code) => { closeCode = code; });
  /** 1通送り、その reply を待つ。ok なら true、RATE_LIMITED なら false */
  async function send(i: number): Promise<boolean> {
    const next = new Promise<void>((resolve) => waiters.push(resolve));
    ws.send(JSON.stringify({ type: 'hello', name: 'x', reqId: `r${i}` }));
    await next;
    return replies.at(-1).error?.code !== 'RATE_LIMITED';
  }
  return { ws, send, closeCode: () => closeCode };
}

test('S-07(a): WS message tokens refill using the injected clock', async () => {
  const clock = fakeClock();
  const c = await openWs(1, 2, clock);
  assert.equal(await c.send(0), true);
  assert.equal(await c.send(1), true);
  assert.equal(await c.send(2), false, 'burst exhausted');
  clock.advance(5_000);
  assert.equal(await c.send(3), true, 'tokens refilled after injected time passed');
  c.ws.close();
});

test('S-07(b): violation count recovers after a quiet period', async () => {
  const clock = fakeClock();
  const c = await openWs(1, 1, clock);
  let i = 0;
  for (let round = 0; round < 4; round++) {
    clock.advance(60_000); // 十分な回復時間（トークン満タン・違反は窓外）
    assert.equal(await c.send(i++), true, `round ${round}: first message passes`);
    assert.equal(await c.send(i++), false);
    assert.equal(await c.send(i++), false);
  }
  assert.equal(c.closeCode(), undefined, 'ordinary use must not accumulate toward a 1008 close');
  assert.equal(c.ws.readyState, WebSocket.OPEN);
  c.ws.close();
});

test('S-07(b): sustained violations without a quiet period still close with 1008', async () => {
  const clock = fakeClock();
  const c = await openWs(1, 1, clock);
  assert.equal(await c.send(0), true);
  assert.equal(await c.send(1), false);
  assert.equal(await c.send(2), false);
  assert.equal(await c.send(3), false);
  await new Promise<void>((resolve) => (c.ws.readyState === WebSocket.CLOSED ? resolve() : c.ws.once('close', () => resolve())));
  assert.equal(c.closeCode(), 1008);
});

test('S-07(c): RATE_LIMIT_WS_MESSAGES_PER_SECOND > 0 with RATE_LIMIT_WS_BURST=0 is a startup error', () => {
  assert.throws(
    () => resolveConfig({ RATE_LIMIT_WS_MESSAGES_PER_SECOND: '5', RATE_LIMIT_WS_BURST: '0' }),
    /RATE_LIMIT_WS_BURST/,
  );
  assert.throws(() => resolveConfig({ RATE_LIMIT_WS_MESSAGES_PER_SECOND: '5' }), /RATE_LIMIT_WS_BURST/);
  // 無効（rate=0）や、両方指定は従来どおり通る
  assert.equal(resolveConfig({}).wsMessagesPerSecond, 0);
  assert.equal(resolveConfig({ RATE_LIMIT_WS_BURST: '10' }).wsMessagesPerSecond, 0);
  const ok = resolveConfig({ RATE_LIMIT_WS_MESSAGES_PER_SECOND: '5', RATE_LIMIT_WS_BURST: '5' });
  assert.equal(appOptionsFromConfig(ok).wsMessageBurst, 5);
  // public 既定値は変わらない
  const pub = resolveConfig({ SERVER_PROFILE: 'public' });
  assert.equal(pub.wsMessagesPerSecond, 30);
  assert.equal(pub.wsMessageBurst, 60);
});
