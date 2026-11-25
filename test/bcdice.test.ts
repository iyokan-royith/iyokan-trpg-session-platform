import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BcdiceRoller, UnknownSystemError } from '../src/server/index.ts';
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

test('Room.replaceState は { role } でも呼べる（WS 接続前の PUT /state 用）', () => {
  const { room, gm } = setup();
  const exported = room.exportState();
  assert.equal(room.replaceState({ role: 'pl' }, exported).reply.error?.code, 'FORBIDDEN');
  assert.equal(room.replaceState({ role: 'gm' }, exported).reply.ok, true);
  assert.equal(room.replaceState(gm.id, exported).reply.ok, true);
});
