import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RoomRegistry } from '../src/server/registry.ts';
import type { Connection } from '../src/server/registry.ts';
import type { DiceOutcome } from '../src/core/index.ts';

/** 送られたメッセージを溜めるだけの接続 */
class FakeConn implements Connection {
  readonly sent: any[] = [];
  send(text: string): void {
    this.sent.push(JSON.parse(text));
  }
  close(): void {}
}

/** 最初の roll だけ gate が開くまで待たせるダイス（キューを決定的に塞ぐ） */
function gatedDice() {
  let open!: () => void;
  const gate = new Promise<void>((res) => (open = res));
  let first = true;
  return {
    open,
    dice: {
      hasSystem: () => true,
      roll: async (): Promise<DiceOutcome | null> => {
        if (first) {
          first = false;
          await gate;
        }
        return { result: '(1D6) > 3', success: true, rands: [{ kind: 'normal', sides: 6, value: 3 }] };
      },
    },
  };
}

test('キュー待機中の leave と同 pid の再接続が入れ替わっても、再接続した参加者は connected のまま操作できる', async () => {
  const { dice, open } = gatedDice();
  let n = 0;
  const reg = new RoomRegistry({
    dice,
    scheduler: { setTimeout: () => ({}), clearTimeout: () => {} },
    clock: { now: () => 1_000 + ++n },
    log: (m, e) => assert.fail(`unexpected log: ${m} ${String(e)}`),
  });
  const sr = reg.create({ system: 'DiceBot' });
  const tabId = sr.room.exportState().tabs[0]!.id;
  const roll = (reqId: string) => JSON.stringify({ type: 'dice.roll', reqId, tabId, speaker: { kind: 'player', name: 'PL' }, command: '1D6' });

  const oldConn = new FakeConn();
  sr.connect(oldConn, 'pl', { name: 'PL' });
  const pid = sr.participants()[0]!.id;

  // 1. 旧接続の処理がキューを塞ぐ（gate が開くまで進まない）
  const blocking = sr.receive(oldConn, roll('blocker'));
  // 2. 旧接続が閉じる → leave がキューの後ろに積まれる
  sr.disconnect(oldConn);
  // 3. leave が走る前に同じ pid で再接続（connect は同期）
  const newConn = new FakeConn();
  sr.connect(newConn, 'pl', { participantId: pid });
  // 4. キューを解放。blocker → leave の順に流れる
  open();
  await blocking;
  // leave より後に積まれる操作で、キューの消化を待つ
  await sr.receive(newConn, roll('after'));

  const reply = newConn.sent.find((m) => m.type === 'reply' && m.reqId === 'after');
  assert.ok(reply, `reply not received: ${JSON.stringify(newConn.sent)}`);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(sr.participants().find((p) => p.id === pid)?.connected, true);
  assert.equal(
    newConn.sent.some((m) => m.type === 'event' && m.event.type === 'participant.left'),
    false,
    'participant.left must not be broadcast while the participant has a live connection',
  );
});

test('再接続なしの通常の切断は従来どおり leave される', async () => {
  const { dice, open } = gatedDice();
  open(); // このテストではキューを塞がない
  const reg = new RoomRegistry({
    dice,
    scheduler: { setTimeout: () => ({}), clearTimeout: () => {} },
    clock: { now: () => 1_000 },
  });
  const sr = reg.create({ system: 'DiceBot' });
  const a = new FakeConn();
  const b = new FakeConn();
  sr.connect(a, 'gm', { name: 'GM' });
  sr.connect(b, 'pl', { name: 'PL' });
  const pidA = sr.participants().find((p) => p.role === 'gm')!.id;
  sr.disconnect(a);
  await sr.receive(b, JSON.stringify({ type: 'dice.roll', reqId: 'x', tabId: sr.room.exportState().tabs[0]!.id, speaker: { kind: 'player', name: 'PL' }, command: '1D6' }));
  assert.equal(sr.participants().find((p) => p.id === pidA)?.connected, false);
  assert.ok(b.sent.some((m) => m.type === 'event' && m.event.type === 'participant.left' && m.event.id === pidA));
});
