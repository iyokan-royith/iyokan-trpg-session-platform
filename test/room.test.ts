import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PERMISSIONS, Room } from '../src/core/index.ts';
import { RoomStateSchema } from '../src/protocol/index.ts';
import { setup, makeDeps } from './helpers.ts';

const sha = (c: string) => c.repeat(64);

test('join: snapshot と participant.joined、seq は連番', () => {
  const { deps } = makeDeps();
  const room = new Room(deps, { id: 'r', system: 'DiceBot' });
  const a = room.join({ role: 'gm', name: 'A' });
  assert.equal(a.snapshot.seq, 1);
  assert.equal(a.snapshot.self.id, a.participant.id);
  assert.equal(a.events[0]!.seq, 1);
  const b = room.join({ role: 'pl', name: 'B' });
  assert.equal(b.events[0]!.seq, 2);
  assert.equal(b.snapshot.participants.length, 2);
  assert.equal(RoomStateSchema.safeParse(b.snapshot.state).success, true);
  const left = room.leave(b.participant.id);
  assert.equal(left[0]!.event.type, 'participant.left');
  assert.equal(room.connectedCount(), 1);
  assert.deepEqual(room.leave(b.participant.id), []);
});

test('権限: spectator は書き込み不可（hello は可）', async () => {
  const { room, sp, tab } = setup();
  const r = await room.handle(sp.id, { type: 'chat.send', reqId: 'q', tabId: tab, speaker: { kind: 'player', name: 'x' }, text: 'hi' });
  assert.equal(r.reply.ok, false);
  assert.equal(r.reply.error?.code, 'FORBIDDEN');
  assert.equal(r.reply.reqId, 'q');
  assert.equal(r.events.length, 0);
  const h = await room.handle(sp.id, { type: 'hello', name: 'Renamed' });
  assert.equal(h.reply.ok, true);
  assert.equal(h.events[0]!.event.type, 'participant.updated');
});

test('権限: PL は map/tab/room を変えられない、GM はできる', async () => {
  const { room, pl, gm, tab } = setup();
  for (const cmd of [
    { type: 'map.update', patch: { showGrid: false } },
    { type: 'tab.add', name: 'x' },
    { type: 'tab.update', id: tab, patch: { name: 'y' } },
    { type: 'tab.remove', id: tab },
    { type: 'room.update', patch: { name: 'n' } },
  ]) {
    const r = await room.handle(pl.id, cmd);
    assert.equal(r.reply.error?.code, 'FORBIDDEN', cmd.type);
  }
  assert.equal((await room.handle(gm.id, { type: 'map.update', patch: { showGrid: false } })).reply.ok, true);
  assert.equal((await room.handle(gm.id, { type: 'room.update', patch: { system: 'DiceBot' } })).reply.ok, true);
  assert.equal(room.exportState().room.system, 'DiceBot');
});

test('権限表は全コマンドを網羅し、spectator に書き込みを許さない', () => {
  for (const [type, roles] of Object.entries(PERMISSIONS)) {
    if (type !== 'hello') assert.ok(!roles.includes('spectator'), type);
    assert.ok(roles.includes('gm'), type);
  }
});

test('未参加・切断済みは UNAUTHORIZED、不正入力は BAD_REQUEST', async () => {
  const { room, pl } = setup();
  assert.equal((await room.handle('nobody', { type: 'hello', name: 'x' })).reply.error?.code, 'UNAUTHORIZED');
  assert.equal((await room.handle(pl.id, { type: 'nope' })).reply.error?.code, 'BAD_REQUEST');
  assert.equal((await room.handle(pl.id, { type: 'piece.add', piece: { x: 'a' } })).reply.error?.code, 'BAD_REQUEST');
  room.leave(pl.id);
  assert.equal((await room.handle(pl.id, { type: 'hello', name: 'x' })).reply.error?.code, 'UNAUTHORIZED');
});

test('キャラ・駒: add/update/remove、駒の既定値と移動、null で項目削除', async () => {
  const { room, pl } = setup();
  const c = await room.handle(pl.id, {
    type: 'character.add',
    character: { name: '探索者', status: [{ label: 'HP', value: 10, max: 12 }], image: sha('a') },
  });
  const cid = c.reply.result!.id!;
  const ch = room.exportState().characters[0]!;
  assert.equal(ch.owner, pl.id);
  assert.deepEqual(ch.ext, {});
  assert.equal(ch.memo, '');

  const p = await room.handle(pl.id, { type: 'piece.add', piece: { characterId: cid, x: 1, y: 2 } });
  const pid = p.reply.result!.id!;
  let piece = room.exportState().pieces[0]!;
  assert.deepEqual([piece.width, piece.height, piece.z], [1, 1, 1]);
  const p2 = await room.handle(pl.id, { type: 'piece.add', piece: { x: 0, y: 0 } });
  assert.equal(room.exportState().pieces[1]!.z, 2);
  assert.equal(p2.events[0]!.event.type, 'piece.added');

  const mv = await room.handle(pl.id, { type: 'piece.update', id: pid, patch: { x: 5, y: 6 } });
  assert.equal(mv.events[0]!.event.type, 'piece.updated');
  piece = room.exportState().pieces[0]!;
  assert.deepEqual([piece.x, piece.y, piece.characterId], [5, 6, cid]);

  await room.handle(pl.id, { type: 'character.update', id: cid, patch: { image: null, name: '改名' } });
  assert.equal(room.exportState().characters[0]!.image, undefined);
  assert.equal(room.exportState().characters[0]!.name, '改名');

  assert.equal((await room.handle(pl.id, { type: 'piece.update', id: 'zzz', patch: { x: 1 } })).reply.error?.code, 'NOT_FOUND');
  assert.equal((await room.handle(pl.id, { type: 'piece.add', piece: { characterId: 'zzz', x: 0, y: 0 } })).reply.error?.code, 'NOT_FOUND');
  assert.equal((await room.handle(pl.id, { type: 'piece.update', id: pid, patch: { width: -1 } })).reply.error?.code, 'BAD_REQUEST');

  // キャラ削除で紐づく駒も消える
  const rm = await room.handle(pl.id, { type: 'character.remove', id: cid });
  assert.deepEqual(rm.events.map((e) => e.event.type), ['character.removed', 'piece.removed']);
  assert.equal(room.exportState().pieces.length, 1);
});

test('パネル・マップ・タブ', async () => {
  const { room, gm, tab } = setup();
  const pa = await room.handle(gm.id, { type: 'panel.add', panel: { x: 1, y: 1, text: 'M', color: '#f00' } });
  await room.handle(gm.id, { type: 'panel.update', id: pa.reply.result!.id!, patch: { locked: true } });
  assert.equal(room.exportState().panels[0]!.locked, true);
  await room.handle(gm.id, { type: 'panel.remove', id: pa.reply.result!.id! });
  assert.equal(room.exportState().panels.length, 0);

  await room.handle(gm.id, { type: 'map.update', patch: { background: sha('b'), gridSize: 70 } });
  assert.equal(room.exportState().map.background, sha('b'));
  await room.handle(gm.id, { type: 'map.update', patch: { background: null } });
  assert.equal(room.exportState().map.background, undefined);
  assert.equal((await room.handle(gm.id, { type: 'map.update', patch: { gridSize: 0 } })).reply.error?.code, 'BAD_REQUEST');

  assert.equal((await room.handle(gm.id, { type: 'tab.remove', id: tab })).reply.error?.code, 'CONFLICT');
  const t2 = (await room.handle(gm.id, { type: 'tab.add', name: '雑談' })).reply.result!.id!;
  await room.handle(gm.id, { type: 'chat.send', tabId: tab, speaker: { kind: 'player', name: 'GM' }, text: 'a' });
  await room.handle(gm.id, { type: 'chat.send', tabId: t2, speaker: { kind: 'player', name: 'GM' }, text: 'b' });
  await room.handle(gm.id, { type: 'tab.remove', id: tab });
  assert.deepEqual(room.exportState().messages.map((m) => m.text), ['b']);
});

test('チャット: 通常発言・キャラ発言の検証・秘話/シークレットはフラグのまま全員に配る', async () => {
  const { room, pl, gm, tab } = setup();
  const r = await room.handle(pl.id, {
    type: 'chat.send',
    tabId: tab,
    speaker: { kind: 'player', name: 'PL' },
    text: 'こんにちは',
    color: '#00f',
    to: [gm.id],
  });
  const msg = room.exportState().messages[0]!;
  assert.deepEqual(msg.to, [gm.id]);
  assert.equal(msg.authorId, pl.id);
  assert.equal(msg.dice, undefined);
  assert.equal(r.events[0]!.event.type, 'chat.message');
  // 観戦者のスナップショットにも秘話が含まれる（秘匿性は無い）
  const spec = room.join({ role: 'spectator', name: 'S2' });
  assert.deepEqual(spec.snapshot.state.messages[0]!.to, [gm.id]);

  assert.equal((await room.handle(pl.id, { type: 'chat.send', tabId: 'nope', speaker: { kind: 'player', name: 'x' }, text: 'a' })).reply.error?.code, 'NOT_FOUND');
  assert.equal((await room.handle(pl.id, { type: 'chat.send', tabId: tab, speaker: { kind: 'character', name: 'x' }, text: 'a' })).reply.error?.code, 'BAD_REQUEST');
  assert.equal((await room.handle(pl.id, { type: 'chat.send', tabId: tab, speaker: { kind: 'character', characterId: 'zz', name: 'x' }, text: 'a' })).reply.error?.code, 'NOT_FOUND');
});

test('ダイス: dice.roll と chat.send のダイス解釈、secret フラグ、部屋の system を使う', async () => {
  const { room, pl, dice, tab } = setup();
  const sp = { kind: 'player' as const, name: 'PL' };
  const r = await room.handle(pl.id, { type: 'dice.roll', tabId: tab, speaker: sp, command: '2D6', secret: true });
  assert.equal(r.reply.ok, true);
  const m = room.exportState().messages[0]!;
  assert.equal(m.secret, true);
  assert.equal(m.dice?.system, 'Cthulhu7th');
  assert.equal(m.dice?.command, '2D6');
  assert.equal(m.dice?.success, true);
  assert.deepEqual(dice.calls[0], ['Cthulhu7th', '2D6']);

  await room.handle(pl.id, { type: 'chat.send', tabId: tab, speaker: sp, text: '1D100' });
  assert.ok(room.exportState().messages[1]!.dice);
  await room.handle(pl.id, { type: 'chat.send', tabId: tab, speaker: sp, text: 'ただの文章' });
  assert.equal(room.exportState().messages[2]!.dice, undefined);

  const bad = await room.handle(pl.id, { type: 'dice.roll', tabId: tab, speaker: sp, command: 'ただの文章' });
  assert.equal(bad.reply.error?.code, 'NOT_DICE');
  assert.equal(room.exportState().messages.length, 3);
});

test('ダイスの例外は INTERNAL で返り、状態は変わらない', async () => {
  const { room, pl, tab } = setup({
    dice: { roll: () => Promise.reject(new Error('boom')) },
  });
  const r = await room.handle(pl.id, { type: 'chat.send', tabId: tab, speaker: { kind: 'player', name: 'x' }, text: '1D6' });
  assert.equal(r.reply.error?.code, 'INTERNAL');
  assert.equal(room.exportState().messages.length, 0);
});

test('メッセージ保持上限: 古いものから落とす', async () => {
  const { room, pl, tab } = setup({ maxMessages: 3 });
  for (let i = 0; i < 5; i++) {
    await room.handle(pl.id, { type: 'chat.send', tabId: tab, speaker: { kind: 'player', name: 'x' }, text: `m${i}` });
  }
  assert.deepEqual(room.exportState().messages.map((m) => m.text), ['m2', 'm3', 'm4']);
});

test('state 置換: GM のみ・state.replaced・id と createdAt は維持・参加者は保持', async () => {
  const a = setup();
  await a.room.handle(a.gm.id, { type: 'character.add', character: { name: 'A', image: sha('c') } });
  a.room.registerImage({ hash: sha('c'), mime: 'image/png', size: 3 });
  a.room.registerImage({ hash: sha('d'), mime: 'image/png', size: 3 }); // 参照されていない
  const exported = a.room.exportState();
  assert.deepEqual(exported.images.map((i) => i.hash), [sha('c')]);

  const b = setup();
  assert.equal(b.room.replaceState(b.pl.id, exported).reply.error?.code, 'FORBIDDEN');
  assert.equal(b.room.replaceState(b.sp.id, exported).reply.error?.code, 'FORBIDDEN');
  assert.equal(b.room.replaceState(b.gm.id, { version: 2 }).reply.error?.code, 'BAD_REQUEST');
  const before = b.room.currentSeq;
  const r = b.room.replaceState(b.gm.id, { ...exported, room: { ...exported.room, id: 'other', name: '復元' } });
  assert.equal(r.reply.ok, true);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0]!.seq, before + 1);
  assert.equal(r.events[0]!.event.type, 'state.replaced');
  const s = b.room.exportState();
  assert.equal(s.room.id, 'r1');
  assert.equal(s.room.name, '復元');
  assert.equal(s.characters[0]!.name, 'A');
  assert.equal(s.images.length, 1);
  assert.equal(b.room.connectedCount(), 3);
  // 整合性: 存在しないタブを指すメッセージは拒否
  const broken = { ...exported, messages: [{ id: 'm', tabId: 'ghost', speaker: { kind: 'player', name: 'x' }, text: 't', createdAt: 1, authorId: 'x' }] };
  assert.equal(b.room.replaceState(b.gm.id, broken).reply.error?.code, 'BAD_REQUEST');
});

test('エクスポート → 新しい Room に state で初期化 → 同じ状態', async () => {
  const a = setup();
  await a.room.handle(a.gm.id, { type: 'character.add', character: { name: 'A' } });
  await a.room.handle(a.gm.id, { type: 'chat.send', tabId: a.tab, speaker: { kind: 'player', name: 'GM' }, text: 'x' });
  const s = JSON.parse(JSON.stringify(a.room.exportState()));
  const r2 = new Room(makeDeps().deps, { state: s });
  assert.deepEqual(r2.exportState(), a.room.exportState());
});

test('export/snapshot はコピーを返す（外から壊せない）', () => {
  const { room } = setup();
  const s = room.exportState();
  s.room.name = 'hacked';
  assert.equal(room.exportState().room.name, 'test');
});

test('再接続: 同じ id で connected に戻る', () => {
  const { room, pl } = setup();
  room.leave(pl.id);
  const j = room.join({ role: 'pl', name: 'PL again', id: pl.id });
  assert.equal(j.participant.id, pl.id);
  assert.equal(j.participant.connected, true);
  assert.equal(j.snapshot.participants.filter((p) => p.id === pl.id).length, 1);
});
