import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventMessage } from '../src/protocol/index.ts';
import { applyEvent, fromSnapshot, MAX_MESSAGES, reduceEvent } from '../web/src/lib/state.ts';
import type { ClientState } from '../web/src/lib/state.ts';
import { diceOutcome, visibilityOf, visibleMessages } from '../web/src/lib/visibility.ts';
import { expandPalette, paletteLines } from '../web/src/lib/palette.ts';
import { forgetRoom, inviteUrls, loadDisplayName, loadPid, loadRooms, saveDisplayName, savePid, saveRoom } from '../web/src/lib/storage.ts';
import type { KV, SavedRoom } from '../web/src/lib/storage.ts';
import { setup } from './helpers.ts';

/** Room のイベントを ClientState に順に適用する（エラーなら落とす） */
function follow(cs: ClientState, events: EventMessage[]): ClientState {
  for (const e of events) {
    const r = applyEvent(cs, e);
    assert.equal(r.kind, 'applied', JSON.stringify(r));
    if (r.kind === 'applied') cs = r.state;
  }
  return cs;
}

test('イベントを順に適用すると、サーバの exportState と一致する（差分テスト）', async () => {
  const { room, gm, pl, tab } = setup();
  let cs = fromSnapshot(room.snapshotFor(gm.id));
  const run = async (actor: string, cmd: Record<string, unknown>) => {
    const { events, reply } = await room.handle(actor, cmd);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    cs = follow(cs, events);
    return reply.result?.id as string;
  };
  const speaker = { kind: 'player', name: 'GM' };
  await run(gm.id, { type: 'chat.send', tabId: tab, speaker, text: 'こんにちは' });
  await run(pl.id, { type: 'chat.send', tabId: tab, speaker, text: '2D6' });
  const t2 = await run(gm.id, { type: 'tab.add', name: '雑談' });
  await run(gm.id, { type: 'chat.send', tabId: t2, speaker, text: 'ざつだん' });
  await run(gm.id, { type: 'tab.update', id: t2, patch: { name: '雑談2' } });
  const c1 = await run(gm.id, { type: 'character.add', character: { name: 'A', status: [{ label: 'HP', value: 10, max: 10 }] } });
  await run(pl.id, { type: 'character.update', id: c1, patch: { memo: 'm', color: '#f00' } });
  await run(pl.id, { type: 'character.update', id: c1, patch: { color: null } });
  await run(gm.id, { type: 'piece.add', piece: { characterId: c1, x: 1, y: 2 } });
  const c2 = await run(gm.id, { type: 'character.add', character: { name: 'B' } });
  await run(gm.id, { type: 'piece.add', piece: { characterId: c2, x: 3, y: 3 } });
  await run(gm.id, { type: 'panel.add', panel: { x: 0, y: 0, width: 2, height: 2, z: 0, text: 'p' } });
  await run(gm.id, { type: 'map.update', patch: { gridSize: 40 } });
  await run(gm.id, { type: 'room.update', patch: { name: '新しい名前' } });
  await run(gm.id, { type: 'character.remove', id: c1 }); // 駒も消える
  await run(gm.id, { type: 'tab.remove', id: t2 }); // そのタブの発言も消える
  assert.deepEqual(cs.state, room.exportState());
  assert.equal(cs.seq, room.currentSeq);
  assert.equal(cs.state.messages.every((m) => m.tabId === tab), true);
  assert.equal(cs.state.pieces.length, 1);
});

test('参加者イベント: joined / left / updated と self の追従', () => {
  const { room, gm } = setup();
  let cs = fromSnapshot(room.snapshotFor(gm.id));
  const j = room.join({ role: 'pl', name: 'Bob' });
  cs = follow(cs, j.events);
  assert.equal(cs.participants.find((p) => p.id === j.participant.id)?.connected, true);
  cs = follow(cs, room.leave(j.participant.id));
  assert.equal(cs.participants.find((p) => p.id === j.participant.id)?.connected, false);
  assert.deepEqual(cs.participants, room.listParticipants());
  // 自分の更新
  const upd = reduceEvent(cs, { type: 'participant.updated', participant: { ...cs.self, name: '改名' } });
  assert.equal(upd.self.name, '改名');
  assert.equal(upd.participants.find((p) => p.id === cs.self.id)?.name, '改名');
});

test('seq: 重複は stale、欠番は gap、状態は変えない', async () => {
  const { room, gm, tab } = setup();
  const cs = fromSnapshot(room.snapshotFor(gm.id));
  const { events } = await room.handle(gm.id, { type: 'chat.send', tabId: tab, speaker: { kind: 'player', name: 'x' }, text: 'a' });
  const e = events[0]!;
  const ok = applyEvent(cs, e);
  assert.equal(ok.kind, 'applied');
  if (ok.kind !== 'applied') return;
  assert.deepEqual(applyEvent(ok.state, e), { kind: 'stale' });
  assert.deepEqual(applyEvent(cs, { ...e, seq: e.seq + 1 }), { kind: 'gap', expected: cs.seq + 1, got: e.seq + 1 });
});

test('state.replaced は状態を置き換え、参加者は保持する', async () => {
  const { room, gm } = setup();
  let cs = fromSnapshot(room.snapshotFor(gm.id));
  const st = room.exportState();
  st.room.name = '流し込み後';
  const r = room.replaceState(gm.id, st);
  assert.equal(r.reply.ok, true);
  cs = follow(cs, r.events);
  assert.equal(cs.state.room.name, '流し込み後');
  assert.equal(cs.participants.length, 3);
});

test('メッセージは上限で古い順に捨てる（サーバと同じ規則）', () => {
  const { room, gm, tab } = setup();
  let cs = fromSnapshot(room.snapshotFor(gm.id));
  const mk = (i: number) => ({
    id: `m${i}`, tabId: tab, speaker: { kind: 'player' as const, name: 'x' }, text: String(i), createdAt: i, authorId: gm.id,
  });
  for (let i = 0; i < MAX_MESSAGES + 3; i++) cs = reduceEvent(cs, { type: 'chat.message', message: mk(i) });
  assert.equal(cs.state.messages.length, MAX_MESSAGES);
  assert.equal(cs.state.messages[0]!.id, 'm3');
});

const msg = (over: Record<string, unknown>) => ({
  id: 'm', tabId: 't', speaker: { kind: 'player' as const, name: 'x' }, text: 't', createdAt: 1, authorId: 'author', ...over,
});

test('秘匿: 秘話は本人と宛先だけ。GM でも宛先外なら出さない', () => {
  const m = msg({ to: ['bob'] });
  assert.equal(visibilityOf(m, { id: 'author', role: 'pl' }), 'full');
  assert.equal(visibilityOf(m, { id: 'bob', role: 'pl' }), 'full');
  assert.equal(visibilityOf(m, { id: 'carol', role: 'pl' }), 'hidden');
  assert.equal(visibilityOf(m, { id: 'gm', role: 'gm' }), 'hidden');
  assert.equal(visibilityOf(m, { id: 's', role: 'spectator' }), 'hidden');
  assert.equal(visibilityOf(msg({ to: [] }), { id: 'carol', role: 'pl' }), 'full');
});

test('秘匿: シークレットダイスは GM と本人以外にはマスクする', () => {
  const m = msg({ secret: true, text: '1d100', dice: { system: 'DiceBot', command: '1d100', result: '(1D100) > 3' } });
  assert.equal(visibilityOf(m, { id: 'author', role: 'pl' }), 'full');
  assert.equal(visibilityOf(m, { id: 'gm', role: 'gm' }), 'full');
  assert.equal(visibilityOf(m, { id: 'bob', role: 'pl' }), 'masked');
  assert.equal(visibilityOf(m, { id: 's', role: 'spectator' }), 'masked');
  // 秘話 + シークレット: 秘話の規則が先
  const both = msg({ secret: true, to: ['bob'] });
  assert.equal(visibilityOf(both, { id: 'gm', role: 'gm' }), 'hidden');
  assert.equal(visibilityOf(both, { id: 'bob', role: 'pl' }), 'masked');
  assert.deepEqual(visibleMessages([m, msg({ id: 'x', to: ['zzz'] })], { id: 'bob', role: 'pl' }).map((v) => [v.message.id, v.visibility]), [['m', 'masked']]);
});

test('ダイス結果の種別: クリティカル/ファンブルが成功/失敗より優先', () => {
  assert.equal(diceOutcome({ success: true, critical: true }), 'critical');
  assert.equal(diceOutcome({ failure: true, fumble: true }), 'fumble');
  assert.equal(diceOutcome({ success: true }), 'success');
  assert.equal(diceOutcome({ failure: true }), 'failure');
  assert.equal(diceOutcome({}), 'neutral');
});

test('チャットパレット: {ラベル} をステータス→パラメータで置換、未知はそのまま', () => {
  const c = { status: [{ label: 'HP', value: 12, max: 15 }, { label: '同名', value: 1 }], params: [{ label: 'STR', value: '60' }, { label: '同名', value: '2' }] };
  assert.equal(expandPalette('CC<={STR} 【筋力】', c), 'CC<=60 【筋力】');
  assert.equal(expandPalette('{HP}/{HP}', c), '12/12');
  assert.equal(expandPalette('{同名}', c), '1');
  assert.equal(expandPalette('{無い} と {STR}', c), '{無い} と 60');
  assert.deepEqual(paletteLines('a\r\n\n  b  \n'), ['a', 'b']);
});

function memKV(): KV & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

test('保存: 部屋一覧・表示名・pid・招待 URL', () => {
  const kv = memKV();
  const r1: SavedRoom = { roomId: 'r1', name: '卓1', system: 'DiceBot', tokens: { gm: 'g', pl: 'p', spectator: 's' }, createdAt: 1 };
  const r2: SavedRoom = { ...r1, roomId: 'r2', name: '卓2' };
  saveRoom(kv, r1);
  saveRoom(kv, r2);
  saveRoom(kv, { ...r1, name: '卓1改' });
  assert.deepEqual(loadRooms(kv).map((r) => r.name), ['卓1改', '卓2']);
  assert.deepEqual(forgetRoom(kv, 'r2').map((r) => r.roomId), ['r1']);
  kv.setItem('trpg.rooms.v1', '{壊れた');
  assert.deepEqual(loadRooms(kv), []);
  kv.setItem('trpg.rooms.v1', JSON.stringify([{ roomId: 1 }, r1]));
  assert.equal(loadRooms(kv).length, 1);
  assert.equal(loadDisplayName(kv), '');
  saveDisplayName(kv, '太郎');
  assert.equal(loadDisplayName(kv), '太郎');
  assert.equal(loadPid(kv, 'r1', 'gm'), undefined);
  savePid(kv, 'r1', 'gm', 'pid1');
  assert.equal(loadPid(kv, 'r1', 'gm'), 'pid1');
  const u = inviteUrls('http://h:1', r1);
  assert.equal(u.gm, 'http://h:1/play.html?room=r1&token=g');
  assert.equal(u.spectator, 'http://h:1/obs.html?room=r1&token=s');
});
