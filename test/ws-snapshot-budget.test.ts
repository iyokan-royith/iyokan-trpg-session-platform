/**
 * A2 S-02 (c): WS の初期 snapshot の送信待ちバイト予算（プロセス全体）。
 * - 送信待ち（OS に渡し終えていない）の snapshot の合計が予算を超えるなら、新しい接続の snapshot を待たせる。待つ間は参加者にしない
 * - 待ちが SNAPSHOT_BUDGET_WAIT_MS を超えたら close 1013（try again later）
 * - 送信待ちの snapshot の分は、送り終えたとき・接続が切れたときに返す（切れた接続の分を持ち続けない）
 *
 * 実サイズ（16 MiB）は使わない。registry 単体では、送信完了を試験から起こすフェイク接続と、試験から発火させる
 * scheduler で決定的に確かめる。実サーバでは、101 応答の後にサーバ側 socket を cork して「snapshot が OS に渡らず
 * Node 側に残る」状態を作る（ws-memory-dos.test.ts と同じ再現方法）。
 */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import { BcdiceRoller } from '../src/server/index.ts';
import { appOptionsFromConfig, resolveConfig } from '../src/server/config.ts';
import { CLOSE, RoomRegistry, SNAPSHOT_BUDGET_WAIT_MS } from '../src/server/registry.ts';
import type { Connection, ServerRoom } from '../src/server/registry.ts';
import { Client, createRoom, start, waitFor } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

/** 送ったものを溜め、送信完了（OS に渡し終えた）は試験から起こす接続 */
class FakeConn implements Connection {
  readonly sent: any[] = [];
  closed: { code: number; reason: string } | undefined;
  private readonly unflushed: Array<() => void> = [];
  send(text: string, onFlushed?: () => void): void {
    this.sent.push(JSON.parse(text));
    if (onFlushed) this.unflushed.push(onFlushed);
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
  /** ここまでに送ったものを送り終えたことにする */
  flush(): void {
    for (const f of this.unflushed.splice(0)) f();
  }
  get snapshot(): any {
    return this.sent.find((m) => m.type === 'snapshot');
  }
}

/** 試験から発火させるタイマー（部屋の寿命タイマーも載るが、発火させない） */
function manualScheduler() {
  const timers = new Set<{ fn: () => void; ms: number }>();
  return {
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

const stateBytes = (sr: ServerRoom) => Buffer.byteLength(JSON.stringify(sr.room.exportState()));

/** 予算つきの registry と、発言で状態を約 10 KB にした部屋。GM の接続は送り終えた状態にしておく */
async function makeRoom(budgetBytes: number) {
  const sched = manualScheduler();
  const reg = new RoomRegistry({
    dice: { hasSystem: () => true, roll: async () => null },
    scheduler: sched,
    clock: { now: () => 1_000 },
    snapshotBufferBudgetBytes: budgetBytes,
    log: (m, e) => assert.fail(`unexpected log: ${m} ${String(e)}`),
  });
  const sr = reg.create({});
  const gm = new FakeConn();
  sr.connect(gm, 'gm', { name: 'GM' });
  gm.flush();
  const tabId = sr.room.exportState().tabs[0]!.id;
  await sr.receive(gm, JSON.stringify({ type: 'chat.send', reqId: 'grow', tabId, speaker: { kind: 'player', name: 'GM' }, text: 'あ'.repeat(3400) }));
  assert.equal(gm.sent.find((m) => m.reqId === 'grow')?.ok, true);
  gm.flush();
  return { sched, reg, sr, gm, state: stateBytes(sr) };
}

/** 予算は状態の大きさから決める。時計が固定・ID が固定長なので、同じ手順で作った部屋の状態は同じ大きさになる */
async function setup(budget: (state: number) => number) {
  const probe = await makeRoom(0);
  assert.ok(probe.state > 10_000 && probe.state < 12_000, `state ~10 KB (got ${probe.state})`);
  const r = await makeRoom(budget(probe.state));
  assert.equal(r.state, probe.state);
  return r;
}

test('S-02(c): 予算を超える snapshot は、先の snapshot を送り終えるまで待つ。待つ間は参加者にしない', async () => {
  const { sched, reg, sr, gm, state } = await setup((s) => 2 * s + Math.floor(s / 2));
  const a = new FakeConn();
  const b = new FakeConn();
  const c = new FakeConn();
  sr.connect(a, 'spectator', { name: 'a' });
  sr.connect(b, 'spectator', { name: 'b' });
  assert.ok(a.snapshot && b.snapshot, 'two snapshots fit in the budget');
  assert.equal(reg.snapshotBudget?.pendingBytes, 2 * state);
  const joinedBefore = gm.sent.filter((m) => m.event?.type === 'participant.joined').length;

  sr.connect(c, 'spectator', { name: 'c' });
  assert.equal(c.snapshot, undefined, 'the third snapshot waits');
  assert.equal(c.closed, undefined);
  assert.equal(sr.participants().length, 3, 'a waiting connection is not a participant yet');
  assert.equal(gm.sent.filter((m) => m.event?.type === 'participant.joined').length, joinedBefore, 'no participant.joined while waiting');
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 1, 'a wait deadline is armed');
  assert.equal(reg.snapshotBudget?.waiting, 1);

  a.flush(); // a の snapshot を OS に渡し終えた
  assert.ok(c.snapshot, 'the waiting snapshot is sent once there is room');
  assert.equal(sr.participants().length, 4);
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 0, 'the wait deadline is cleared');
  assert.equal(reg.snapshotBudget?.pendingBytes, 2 * state);
  b.flush();
  c.flush();
  assert.equal(reg.snapshotBudget?.pendingBytes, 0);
});

test('S-02(c): 待ちが上限（10 秒）を超えたら close 1013。参加者にならず、予算も持たない', async () => {
  const { sched, reg, sr, state } = await setup((s) => 2 * s + Math.floor(s / 2));
  assert.equal(SNAPSHOT_BUDGET_WAIT_MS, 10_000);
  assert.equal(CLOSE.TRY_AGAIN_LATER, 1013);
  const a = new FakeConn();
  const b = new FakeConn();
  const c = new FakeConn();
  sr.connect(a, 'spectator');
  sr.connect(b, 'spectator');
  sr.connect(c, 'spectator');
  assert.equal(sched.fire(SNAPSHOT_BUDGET_WAIT_MS), 1);
  assert.deepEqual(c.closed, { code: 1013, reason: 'snapshot send budget exhausted' });
  assert.deepEqual(c.sent, []);
  assert.equal(sr.participants().length, 3);
  assert.equal(reg.snapshotBudget?.waiting, 0);
  assert.equal(reg.snapshotBudget?.pendingBytes, 2 * state);
  // 切られた接続の close イベント（ws の 'close' → disconnect）が来ても何も起きない
  sr.disconnect(c);
  a.flush();
  b.flush();
  assert.equal(reg.snapshotBudget?.pendingBytes, 0);
});

test('S-02(c): 送り終える前に切れた接続の分は切断で返る。待ち中に切れた接続は待ち列とタイマーから外れる', async () => {
  const { sched, reg, sr, state } = await setup((s) => 2 * s + Math.floor(s / 2));
  const [a, b, c, d] = [new FakeConn(), new FakeConn(), new FakeConn(), new FakeConn()];
  sr.connect(a, 'spectator');
  sr.connect(b, 'spectator');
  sr.connect(c, 'spectator');
  sr.connect(d, 'spectator');
  assert.equal(reg.snapshotBudget?.waiting, 2);
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 2);

  sr.disconnect(c); // 待っている間に切れた
  assert.equal(reg.snapshotBudget?.waiting, 1);
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 1, "the disconnected waiter's timer is cleared");
  assert.equal(d.snapshot, undefined);

  sr.disconnect(a); // snapshot を送り終える前に切れた（terminate など）
  assert.ok(d.snapshot, 'the budget held by the dropped connection is returned');
  assert.equal(c.snapshot, undefined, 'a disconnected waiter never joins');
  assert.equal(reg.snapshotBudget?.pendingBytes, 2 * state);
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 0);
  a.flush(); // 切断後に送信完了が来ても二重に返さない
  assert.equal(reg.snapshotBudget?.pendingBytes, 2 * state);
  b.flush();
  d.flush();
  assert.equal(reg.snapshotBudget?.pendingBytes, 0);
});

test('S-02(c): 部屋が破棄されたら、待っている接続も破棄の close コードで閉じ、待ちのタイマーを残さない', async () => {
  const { sched, reg, sr } = await setup((s) => 2 * s + Math.floor(s / 2));
  const [a, b, c] = [new FakeConn(), new FakeConn(), new FakeConn()];
  sr.connect(a, 'spectator');
  sr.connect(b, 'spectator');
  sr.connect(c, 'spectator');
  assert.equal(reg.snapshotBudget?.waiting, 1);
  reg.destroy(sr.id, CLOSE.ROOM_DESTROYED, 'room destroyed (admin)');
  assert.deepEqual(c.closed, { code: 4410, reason: 'room destroyed (admin)' });
  assert.equal(reg.snapshotBudget?.waiting, 0);
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 0);
  assert.equal(c.snapshot, undefined);
  // 送信待ちの分は、送り終えるか切れるまで持つ（破棄では close フレームが snapshot の後ろに並ぶだけで、バッファは残る）
  sr.disconnect(a);
  sr.disconnect(b);
  assert.equal(reg.snapshotBudget?.pendingBytes, 0);
});

test('S-02(c): 予算より大きい snapshot も、ほかに送信待ちが無ければ通す（永久に待たせない）', async () => {
  const { reg, sr, state } = await setup((s) => Math.floor(s / 2));
  const [a, b] = [new FakeConn(), new FakeConn()];
  sr.connect(a, 'spectator');
  assert.ok(a.snapshot);
  assert.equal(reg.snapshotBudget?.pendingBytes, state);
  sr.connect(b, 'spectator');
  assert.equal(b.snapshot, undefined);
  a.flush();
  assert.ok(b.snapshot);
});

test('S-02(c): 状態が小さい通常の卓（約 10 KB）は、public 既定の予算で 200 接続が即座に通る（待ちも拒否もない）', async () => {
  const budget = resolveConfig({ SERVER_PROFILE: 'public' }).wsSnapshotBufferBudgetBytes;
  assert.equal(budget, 128 * 1024 * 1024);
  const { sched, reg, sr, state } = await setup(() => budget);
  const conns: FakeConn[] = [];
  for (let i = 0; i < 200; i++) {
    const c = new FakeConn();
    sr.connect(c, 'spectator', { name: `viewer${i}` });
    conns.push(c);
  }
  // 誰もまだ送り終えていない（最悪の場合）でも、全員がその場で snapshot を受ける
  for (const [i, c] of conns.entries()) {
    assert.ok(c.snapshot, `viewer ${i} gets the snapshot immediately`);
    assert.equal(c.closed, undefined);
  }
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 0, 'nobody waits');
  assert.equal(reg.snapshotBudget?.waiting, 0);
  assert.equal(reg.snapshotBudget?.pendingBytes, 200 * state);
  for (const c of conns) c.flush();
  assert.equal(reg.snapshotBudget?.pendingBytes, 0);
});

test('S-02(c): 設定値。public は 128 MiB、selfhost は 0（無制限・従来どおり即時）。不正値は起動時エラー', () => {
  const pub = resolveConfig({ SERVER_PROFILE: 'public' });
  assert.equal(pub.wsSnapshotBufferBudgetBytes, 134_217_728);
  assert.equal(appOptionsFromConfig(pub).wsSnapshotBufferBudgetBytes, 134_217_728);
  const self = resolveConfig({});
  assert.equal(self.wsSnapshotBufferBudgetBytes, 0);
  assert.equal(appOptionsFromConfig(self).wsSnapshotBufferBudgetBytes, 0);
  assert.equal(resolveConfig({ WS_SNAPSHOT_BUFFER_BUDGET_BYTES: '4096' }).wsSnapshotBufferBudgetBytes, 4096);
  assert.equal(resolveConfig({ SERVER_PROFILE: 'public', WS_SNAPSHOT_BUFFER_BUDGET_BYTES: '0' }).wsSnapshotBufferBudgetBytes, 0);
  assert.throws(() => resolveConfig({ WS_SNAPSHOT_BUFFER_BUDGET_BYTES: '128MiB' }), /WS_SNAPSHOT_BUFFER_BUDGET_BYTES/);
  assert.throws(() => resolveConfig({ WS_SNAPSHOT_BUFFER_BUDGET_BYTES: '-1' }), /WS_SNAPSHOT_BUFFER_BUDGET_BYTES/);
  // 0 なら予算を持たない（待ちの仕組み自体が無い）
  const reg = new RoomRegistry({ dice: { hasSystem: () => true, roll: async () => null }, scheduler: manualScheduler(), clock: { now: () => 0 }, snapshotBufferBudgetBytes: 0 });
  assert.equal(reg.snapshotBudget, undefined);
});

// ---- 実サーバ（ws） ----
const dice = new BcdiceRoller();
const servers: Started[] = [];
after(async () => {
  for (const s of servers) await s.stop();
});

/** name=stalled の接続だけ、101 応答を書いた直後からサーバ側 socket を cork する（以後の snapshot は Node 側に残る） */
function corkAfterHandshake(s: Started): { socket: () => Duplex | undefined } {
  let captured: Duplex | undefined;
  s.app.server.prependListener('upgrade', (req: IncomingMessage, socket: Duplex) => {
    if (new URL(req.url ?? '/', 'http://x').searchParams.get('name') !== 'stalled') return;
    captured = socket;
    const write = socket.write;
    socket.write = function (this: Duplex, ...args: unknown[]) {
      socket.write = write; // 101 応答だけ通す
      const r = (write as (...a: unknown[]) => boolean).apply(this, args);
      this.cork();
      return r;
    } as Duplex['write'];
  });
  return { socket: () => captured };
}

test('S-02(c): 実サーバ: OS に渡せない snapshot が予算を持ち続ける間、次の接続は待つ。期限で 1013、送信待ちの接続が切れれば予算が返る', async () => {
  const sched = manualScheduler();
  // 1 バイト = どの snapshot も予算より大きい → 同時に送信待ちにできる snapshot は 1 件
  const s = await start({ dice, scheduler: sched, wsSnapshotBufferBudgetBytes: 1 });
  servers.push(s);
  const corked = corkAfterHandshake(s);
  const { roomId, tokens } = await createRoom(s);

  const stalled = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${tokens.spectator}&name=stalled`);
  stalled.on('error', () => undefined);
  await new Promise<void>((res, rej) => {
    stalled.once('open', () => res());
    stalled.once('error', rej);
  });
  const sr = s.app.registry.get(roomId)!;
  assert.equal(sr.connectionCount, 1);
  assert.ok((s.app.registry.snapshotBudget?.pendingBytes ?? 0) > 0, 'the corked snapshot holds the budget');

  // 2 本目: 101 は返るが snapshot は待つ。期限で 1013
  const late = await Client.connect(s, roomId, tokens.pl, { name: 'late' });
  assert.equal(sr.connectionCount, 1, 'the second connection is not joined while waiting');
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 1);
  assert.equal(sched.fire(SNAPSHOT_BUDGET_WAIT_MS), 1);
  assert.deepEqual(await late.waitClosed(), { code: 1013, reason: 'snapshot send budget exhausted' });
  assert.equal(late.received.length, 0);

  // 3 本目が待っている間に、送信待ちの接続を切る（停滞切断の terminate と同じ socket の破棄）→ 予算が返って snapshot が届く
  const next = await Client.connect(s, roomId, tokens.pl, { name: 'next' });
  assert.equal(s.app.registry.snapshotBudget?.waiting, 1);
  corked.socket()!.destroy();
  const snap = await next.snapshot();
  assert.equal(snap.type, 'snapshot');
  assert.equal(sched.pending(SNAPSHOT_BUDGET_WAIT_MS), 0);
  // 予算は破棄で捨てられた書き込みの callback で先に返ることがある。接続の登録は ws の 'close' で外れる
  await waitFor(() => sr.connectionCount === 1);
  assert.equal(s.app.registry.snapshotBudget?.waiting, 0);
  next.close();
});
