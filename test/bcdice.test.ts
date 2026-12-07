import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BcdiceRoller, MAX_EVAL_LENGTH, UnknownSystemError } from '../src/server/index.ts';
import { setup } from './helpers.ts';

test('BcdiceRoller: システム一覧・DiceBot・Cthulhu7th・存在しない ID はエラー', async () => {
  const d = new BcdiceRoller();
  assert.ok(d.listSystems().length > 300);
  assert.ok(d.hasSystem('Cthulhu7th'));
  assert.equal(d.hasSystem('Nope'), false);
  const r = await d.roll('DiceBot', '2d6');
  assert.ok(r && /2D6/.test(r.result) && r.rands?.length === 2);
  const c = await d.roll('Cthulhu7th', 'CC<=50');
  assert.ok(c && c.rands!.length >= 1);
  const secret = await d.roll('DiceBot', 's2d6');
  assert.ok(secret && secret.secret === true, 'BCDice secret=true must reach core');
  assert.throws(() => d.roll('Nope', '2d6'), UnknownSystemError);
  assert.equal(d.loadedCount(), 2); // 読み込みはキャッシュされる
});

test('BcdiceRoller: ダイスでない発言は eval を呼ばず null（日本語・空白・数字始まりの文）', async () => {
  const d = new BcdiceRoller();
  await d.preload('Cthulhu7th');
  for (const t of ['こんにちは', '', '   ', 'hello world', '3人で行こう', '1 2 3', 'a'.repeat(5000)]) {
    assert.equal(await d.roll('Cthulhu7th', t), null, JSON.stringify(t.slice(0, 20)));
  }
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) d.roll('Cthulhu7th', '今日はいい天気ですね');
  assert.ok(performance.now() - t0 < 200, '非ダイス判定 1000 回が 200ms 未満');
});

const sum = (n: number) => Array(n).fill('1D6').join('+');
// eval 呼び出しをスパイできるよう、読み込み済みシステムの eval を差し替える（COMMAND_PATTERN は実物のまま）
async function spiedRoller(systemId: string) {
  const d = new BcdiceRoller();
  await d.preload(systemId);
  const loaded = (d as any).loaded as Map<string, any>;
  const real = loaded.get(systemId);
  const evals: string[] = [];
  loaded.set(systemId, {
    COMMAND_PATTERN: real.COMMAND_PATTERN,
    eval: (c: string) => {
      evals.push(c);
      return real.eval(c);
    },
  });
  return { d, evals };
}

test('BcdiceRoller: 上限を超える式（長さ・繰り返し×長さ）は eval されず null（イベントループを占有させない）', async () => {
  const { d, evals } = await spiedRoller('DiceBot');
  const heavy = [
    sum(2500), // chat.send 上限付近（9999 字）
    sum(500), // dice.roll 上限付近（1999 字）
    'x100 ' + sum(490), // 実測 約3 秒（1964 字）
    'x100 ' + sum(2490), // chat.send 上限付近（約 10000 字）
    'x100 ' + sum(50), // 短くても 繰り返し × 長さ が大きい（実測 約 1.7 秒）
    'repeat100 ' + sum(50),
    'sx100 ' + sum(50),
    'X100 ' + sum(50),
    'x100\n' + sum(50),
    'x99999999999999999999 1D6',
    '1D6+'.repeat(MAX_EVAL_LENGTH) + '1D6', // 長さだけ超過
  ];
  for (const c of heavy) assert.equal(await d.roll('DiceBot', c), null, c.slice(0, 30));
  assert.deepEqual(evals, [], '上限超過の式は eval に渡さない');
});

test('BcdiceRoller: 通常のダイス式は上限に引っかからず eval される', async () => {
  const { d, evals } = await spiedRoller('DiceBot');
  const normal = ['2d6+3', 'x3 1D100', 'x10 10D6+5', 'x100 1D6', 'repeat5 2D6', 's2d6', 'choice[a,b,c]', sum(50), '100D6', 'x100 choice[a,b,c]'];
  for (const c of normal) {
    const r = await d.roll('DiceBot', c);
    assert.ok(r && r.rands && r.rands.length >= 1, c);
  }
  assert.deepEqual(evals, normal);
  // 上限ちょうどの長さは通る
  const edge = (sum(200) + '+1D6').slice(0, MAX_EVAL_LENGTH).replace(/\+$/, '');
  assert.ok(edge.length <= MAX_EVAL_LENGTH);
  assert.ok(await d.roll('DiceBot', edge));
  // CoC の判定も壊れない
  const c = await spiedRoller('Cthulhu7th');
  assert.ok(await c.d.roll('Cthulhu7th', 'CC<=50'));
  assert.deepEqual(c.evals, ['CC<=50']);
});

test('BcdiceRoller: 上限付近の最悪ケースでも数秒かからない（時間の補助確認。評価されなければ 100ms 未満、修正前は 5 秒超。負荷の高い環境で揺れないよう緩めてある）', async () => {
  const d = new BcdiceRoller();
  await d.preload('DiceBot');
  const t0 = performance.now();
  for (const c of [sum(2500), 'x100 ' + sum(490), 'x100 ' + sum(50)]) await d.roll('DiceBot', c);
  assert.ok(performance.now() - t0 < 2500, `elapsed ${performance.now() - t0}ms`);
  const t1 = performance.now();
  for (const c of ['x100 1D6', 'x100 choice[a,b,c]', sum(MAX_EVAL_LENGTH / 4)]) await d.roll('DiceBot', c);
  assert.ok(performance.now() - t1 < 2500, `normal worst ${performance.now() - t1}ms`);
});

test('Room: 上限超過の chat.send は普通に発言されダイス評価だけされない / dice.roll は NOT_DICE', async () => {
  const { room, tab, gm } = setup({ dice: new BcdiceRoller() });
  const speaker = { kind: 'player' as const, name: 'GM' };
  const long = 'x100 ' + sum(2490); // 約 10000 字（chat.send の上限）
  assert.ok(long.length <= 10_000);
  const t0 = performance.now();
  const sent = await room.handle(gm.id, { type: 'chat.send', tabId: tab, speaker, text: long } as any);
  assert.equal(sent.reply.ok, true, JSON.stringify(sent.reply));
  assert.ok(performance.now() - t0 < 500);
  const msg = room.exportState().messages.at(-1)!;
  assert.equal(msg.text, long);
  assert.equal(msg.dice, undefined);
  const rolled = await room.handle(gm.id, { type: 'dice.roll', tabId: tab, speaker, command: 'x100 ' + sum(490) } as any);
  assert.equal(rolled.reply.ok, false);
  assert.equal(rolled.reply.error?.code, 'NOT_DICE');
});

test('Room.replaceState は { role } でも呼べる（WS 接続前の PUT /state 用）', () => {
  const { room, gm } = setup();
  const exported = room.exportState();
  assert.equal(room.replaceState({ role: 'pl' }, exported).reply.error?.code, 'FORBIDDEN');
  assert.equal(room.replaceState({ role: 'gm' }, exported).reply.ok, true);
  assert.equal(room.replaceState(gm.id, exported).reply.ok, true);
});
