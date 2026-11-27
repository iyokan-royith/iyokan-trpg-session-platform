import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PERMISSIONS, Room } from '../src/core/index.ts';
import { RoomStateSchema } from '../src/protocol/index.ts';
import { setup, makeDeps } from './helpers.ts';

const sha = (c: string) => c.repeat(64);

test('画像 metadata 上限は Room constructor/state import をも拒否する', () => {
  const { deps } = makeDeps({ maxRoomImages: 1 });
  const seed = new Room(deps, { id: 'r', system: 'DiceBot' }).exportState();
  seed.images = [
    { hash: sha('a'), mime: 'image/jpeg', size: 5 },
    { hash: sha('b'), mime: 'image/jpeg', size: 5 },
  ];
  assert.throws(() => new Room(deps, { state: seed }), { code: 'STATE_LIMIT' });
});

 test('参加者履歴上限: 新規拒否はseq/履歴を変えず、既存IDの再接続は上限でも許す', () => {
  const { deps } = makeDeps({ maxRoomParticipants: 2 });
  const room = new Room(deps, { id: 'r', system: 'DiceBot' });
  const first = room.join({ role: 'gm', name: 'GM' }).participant;
  room.leave(first.id);
  const second = room.join({ role: 'pl', name: 'PL' }).participant;
  room.leave(second.id);
  const beforeSeq = room.currentSeq;
  assert.throws(() => room.join({ role: 'spectator', name: 'new' }), { code: 'STATE_LIMIT' });
  assert.equal(room.currentSeq, beforeSeq);
  assert.equal(room.participantCount, 2);
  const resumed = room.join({ role: 'gm', name: 'GM再接続', id: first.id });
  assert.equal(resumed.participant.id, first.id);
  assert.equal(room.participantCount, 2);
  assert.equal(resumed.participant.connected, true);
});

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
  const c2 = await room.handle(pl.id, { type: 'character.add', character: { name: '助手' } });
  const p2 = await room.handle(pl.id, { type: 'piece.add', piece: { characterId: c2.reply.result!.id!, x: 0, y: 0 } });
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

async function twoChars(s: ReturnType<typeof setup>) {
  const a = (await s.room.handle(s.pl.id, { type: 'character.add', character: { name: 'A' } })).reply.result!.id!;
  const b = (await s.room.handle(s.pl.id, { type: 'character.add', character: { name: 'B' } })).reply.result!.id!;
  return { a, b };
}

test('駒とキャラの 1 対 1: piece.add の拒否（キャラ無し・存在しない・2 つ目）', async () => {
  const s = setup();
  const { a } = await twoChars(s);
  const code = async (cmd: unknown) => (await s.room.handle(s.pl.id, cmd)).reply.error?.code;
  const seq = s.room.currentSeq;
  assert.equal(await code({ type: 'piece.add', piece: { x: 0, y: 0 } }), 'BAD_REQUEST'); // characterId 必須
  assert.equal(await code({ type: 'piece.add', piece: { characterId: 'ghost', x: 0, y: 0 } }), 'NOT_FOUND');
  assert.equal((await s.room.handle(s.pl.id, { type: 'piece.add', piece: { characterId: a, x: 0, y: 0 } })).reply.ok, true);
  assert.equal(await code({ type: 'piece.add', piece: { characterId: a, x: 3, y: 3 } }), 'CONFLICT'); // 2 個目
  assert.equal(s.room.exportState().pieces.length, 1);
  assert.equal(s.room.currentSeq, seq + 1); // 拒否された分は seq を進めない
});

test('駒とキャラの 1 対 1: piece.update の拒否（他キャラへの付け替え・characterId 削除）と許容（同じキャラ・空いているキャラ）', async () => {
  const s = setup();
  const { a, b } = await twoChars(s);
  const c = (await s.room.handle(s.pl.id, { type: 'character.add', character: { name: 'C' } })).reply.result!.id!;
  const pa = (await s.room.handle(s.pl.id, { type: 'piece.add', piece: { characterId: a, x: 0, y: 0 } })).reply.result!.id!;
  const pb = (await s.room.handle(s.pl.id, { type: 'piece.add', piece: { characterId: b, x: 1, y: 1 } })).reply.result!.id!;
  const up = async (id: string, patch: unknown) => (await s.room.handle(s.pl.id, { type: 'piece.update', id, patch })).reply;
  assert.equal((await up(pa, { characterId: b })).error?.code, 'CONFLICT'); // 駒を持つ他のキャラへ
  assert.equal((await up(pa, { characterId: null })).error?.code, 'BAD_REQUEST'); // 外す
  assert.equal((await up(pa, { characterId: 'ghost' })).error?.code, 'NOT_FOUND');
  assert.equal((await up(pa, { characterId: a, x: 9 })).ok, true); // 自分のキャラのまま
  assert.equal((await up(pa, { characterId: c })).ok, true); // 駒を持たないキャラへの付け替えは 1 対 1 を壊さない
  const st = s.room.exportState();
  assert.deepEqual(st.pieces.map((p) => p.characterId).sort(), [b, c].sort());
  assert.equal(st.pieces.find((p) => p.id === pb)!.characterId, b);
});

test('駒とキャラの 1 対 1: character.remove で駒も消え、そのキャラに駒を置き直せない', async () => {
  const s = setup();
  const { a } = await twoChars(s);
  await s.room.handle(s.pl.id, { type: 'piece.add', piece: { characterId: a, x: 0, y: 0 } });
  const rm = await s.room.handle(s.pl.id, { type: 'character.remove', id: a });
  assert.deepEqual(rm.events.map((e) => e.event.type), ['character.removed', 'piece.removed']);
  assert.equal(s.room.exportState().pieces.length, 0);
  assert.equal((await s.room.handle(s.pl.id, { type: 'piece.add', piece: { characterId: a, x: 0, y: 0 } })).reply.error?.code, 'NOT_FOUND');
  // 駒を下げる（piece.remove）ではキャラは残り、置き直せる
  const { b } = await twoChars(s);
  const pid = (await s.room.handle(s.pl.id, { type: 'piece.add', piece: { characterId: b, x: 0, y: 0 } })).reply.result!.id!;
  await s.room.handle(s.pl.id, { type: 'piece.remove', id: pid });
  assert.equal(s.room.exportState().characters.some((c) => c.id === b), true);
  assert.equal((await s.room.handle(s.pl.id, { type: 'piece.add', piece: { characterId: b, x: 2, y: 2 } })).reply.ok, true);
});

test('チャット容量制限は古い発言を落とし、タブ削除後のsnapshotとseqが状態に一致する', async () => {
  const s = setup({ maxRoomMessages: 2 });
  const { room, gm, tab } = s;
  const second = (await room.handle(gm.id, { type: 'tab.add', name: '予備' })).reply.result!.id!;
  const send = (tabId: string, text: string) => room.handle(gm.id, { type: 'chat.send', tabId, speaker: { kind: 'player', name: 'GM' }, text });
  const a = await send(tab, 'keep');
  const b = await send(second, 'remove');
  const c = await send(tab, 'latest');
  assert.deepEqual(room.exportState().messages.map((m) => m.text), ['remove', 'latest']);
  assert.equal(c.events[0]!.seq, b.events[0]!.seq + 1);
  const removed = await room.handle(gm.id, { type: 'tab.remove', id: second });
  assert.equal(removed.events[0]!.seq, c.events[0]!.seq + 1);
  assert.deepEqual(room.exportState().messages.map((m) => m.text), ['latest']);
  const snapshot = room.snapshotFor(gm.id);
  assert.deepEqual(snapshot.state, room.exportState());
  assert.equal(snapshot.seq, removed.events[0]!.seq);
  assert.equal(a.reply.ok && b.reply.ok, true);
});

test('Room.handle byte ceiling rejects each state-growing command before mutation or seq allocation', async () => {
  const seed = setup();
  const characterId = (await seed.room.handle(seed.gm.id, { type: 'character.add', character: { name: 'seed' } })).reply.result!.id!;
  const pieceId = (await seed.room.handle(seed.gm.id, { type: 'piece.add', piece: { characterId, x: 0, y: 0 } })).reply.result!.id!;
  const panelId = (await seed.room.handle(seed.gm.id, { type: 'panel.add', panel: { x: 0, y: 0, text: 'p' } })).reply.result!.id!;
  const tabId = (await seed.room.handle(seed.gm.id, { type: 'tab.add', name: 'extra' })).reply.result!.id!;
  const state = seed.room.exportState();
  const maxRoomStateBytes = Buffer.byteLength(JSON.stringify(state));
  const { deps } = makeDeps({ maxRoomStateBytes });
  const room = new Room(deps, { state });
  const gm = room.join({ role: 'gm', name: 'GM' });
  const defaultTabId = room.exportState().tabs[0]!.id;
  const commands = [
    { type: 'character.add', character: { name: 'new' } },
    { type: 'character.update', id: characterId, patch: { memo: 'x'.repeat(100) } },
    { type: 'piece.update', id: pieceId, patch: { x: 100000 } },
    { type: 'panel.update', id: panelId, patch: { text: 'x'.repeat(100) } },
    { type: 'tab.add', name: 'new tab' },
    { type: 'tab.update', id: tabId, patch: { name: 'x'.repeat(100) } },
    { type: 'map.update', patch: { width: 30000 } },
    { type: 'room.update', patch: { name: 'x'.repeat(100) } },
    { type: 'chat.send', tabId: defaultTabId, speaker: { kind: 'player', name: 'GM' }, text: 'message' },
  ];
  const before = JSON.stringify(room.exportState());
  const seq = room.currentSeq;
  for (const command of commands) {
    const result = await room.handle(gm.participant.id, command);
    assert.equal(result.reply.error?.code, 'STATE_LIMIT', command.type);
    assert.deepEqual(result.events, [], command.type);
    assert.equal(JSON.stringify(room.exportState()), before, command.type);
    assert.equal(room.currentSeq, seq, command.type);
  }
  const removedPiece = await room.handle(gm.participant.id, { type: 'piece.remove', id: pieceId });
  assert.equal(removedPiece.reply.ok, true);
  const restoredPiece = await room.handle(gm.participant.id, { type: 'piece.add', piece: { characterId, x: 0, y: 0 } });
  assert.equal(restoredPiece.reply.ok, true);
  const removedPanel = await room.handle(gm.participant.id, { type: 'panel.remove', id: panelId });
  assert.equal(removedPanel.reply.ok, true);
  const restoredPanel = await room.handle(gm.participant.id, { type: 'panel.add', panel: { x: 0, y: 0, text: 'p' } });
  assert.equal(restoredPanel.reply.ok, true);
  const removedTab = await room.handle(gm.participant.id, { type: 'tab.remove', id: tabId });
  assert.equal(removedTab.reply.ok, true);
  const restoredTab = await room.handle(gm.participant.id, { type: 'tab.add', name: 'extra' });
  assert.equal(restoredTab.reply.ok, true);
  assert.deepEqual(room.snapshotFor(gm.participant.id).state, room.exportState());
});

test('F2: replaceState rejects over-limit bytes, counts and ext atomically; constructor applies same limits', () => {
  const { deps } = makeDeps({ maxRoomStateBytes: 800 });
  const room = new Room(deps, { id: 'r', name: 'test', system: 'DiceBot' });
  const gm = room.join({ role: 'gm', name: 'GM' });
  const before = JSON.stringify(room.exportState());
  const seq = room.currentSeq;
  const tooLarge = { ...room.exportState(), characters: [{ id: 'c', name: 'C', status: [], params: [], memo: 'x'.repeat(900), commands: '', ext: {} }] };
  const bytes = room.replaceState({ role: 'gm' }, tooLarge);
  assert.equal(bytes.reply.error?.code, 'STATE_LIMIT');
  assert.equal(JSON.stringify(room.exportState()), before);
  assert.equal(room.currentSeq, seq);

  const normalizedInput = room.exportState();
  normalizedInput.room.id = 'i'.repeat(100);
  normalizedInput.room.createdAt = 123456;
  const normalizedOutput = { ...normalizedInput, room: { ...normalizedInput.room, id: room.id, createdAt: room.roomInfo().createdAt } };
  const normalizedBytes = Buffer.byteLength(JSON.stringify(normalizedOutput));
  const normalizedRoom = new Room(makeDeps({ maxRoomStateBytes: normalizedBytes }).deps, { id: 'r', name: 'test', system: 'DiceBot' });
  assert.equal(normalizedRoom.replaceState({ role: 'gm' }, normalizedInput).reply.ok, true);

  const countLimited = new Room(makeDeps({ maxRoomCharacters: 0 }).deps, { id: 'r', name: 'test', system: 'DiceBot' });
  const rejectedCount = countLimited.replaceState({ role: 'gm' }, {
    ...countLimited.exportState(),
    characters: [{ id: 'c', name: 'C', status: [], params: [], memo: '', commands: '', ext: {} }],
  });
  assert.equal(rejectedCount.reply.error?.code, 'STATE_LIMIT');
  assert.throws(
    () => new Room(makeDeps({ maxRoomCharacters: 0 }).deps, { state: { ...room.exportState(), characters: [{ id: 'c', name: 'C', status: [], params: [], memo: '', commands: '', ext: {} }] } }),
    (err: unknown) => err instanceof Error && 'code' in err && err.code === 'STATE_LIMIT',
  );

  const extRoom = new Room(makeDeps({ maxCharacterExtBytes: 8 }).deps, { id: 'r', name: 'test', system: 'DiceBot' });
  const extState = { ...extRoom.exportState(), characters: [{ id: 'c', name: 'C', status: [], params: [], memo: '', commands: '', ext: { note: '長い文字列' } }] };
  assert.equal(extRoom.replaceState({ role: 'gm' }, extState).reply.error?.code, 'STATE_LIMIT');
  assert.equal(extRoom.exportState().characters.length, 0);
  assert.equal(extRoom.currentSeq, 0);
  assert.throws(
    () => new Room(makeDeps({ maxCharacterExtBytes: 8 }).deps, { state: extState }),
    (err: unknown) => err instanceof Error && 'code' in err && err.code === 'STATE_LIMIT',
  );
  assert.throws(
    () => new Room(makeDeps({ maxRoomStateBytes: 800 }).deps, { state: tooLarge }),
    (err: unknown) => err instanceof Error && 'code' in err && err.code === 'STATE_LIMIT',
  );
});

test('PUT /state（replaceState）: キャラ無しの駒・存在しないキャラの駒・同じキャラの駒が複数、は拒否して状態を変えない', async () => {
  const a = setup();
  const { a: ca, b: cb } = await twoChars(a);
  await a.room.handle(a.pl.id, { type: 'piece.add', piece: { characterId: ca, x: 0, y: 0 } });
  await a.room.handle(a.pl.id, { type: 'piece.add', piece: { characterId: cb, x: 1, y: 0 } });
  const good = JSON.parse(JSON.stringify(a.room.exportState()));
  const b = setup();
  assert.equal(b.room.replaceState(b.gm.id, good).reply.ok, true);

  const piece = (over: Record<string, unknown>) => ({ ...good.pieces[0], id: 'extra', ...over });
  const noChar = { ...good, pieces: [{ ...good.pieces[0], characterId: undefined }] };
  const ghost = { ...good, pieces: [piece({ characterId: 'ghost' })] };
  const dup = { ...good, pieces: [good.pieces[0], piece({})] };
  const before = JSON.stringify(b.room.exportState());
  const seq = b.room.currentSeq;
  for (const [label, bad] of [['キャラ無し', noChar], ['存在しないキャラ', ghost], ['同じキャラが複数', dup]] as const) {
    const r = b.room.replaceState(b.gm.id, bad);
    assert.equal(r.reply.ok, false, label);
    assert.equal(r.reply.error?.code, 'BAD_REQUEST', label);
    assert.equal(r.events.length, 0, label);
  }
  assert.equal(JSON.stringify(b.room.exportState()), before);
  assert.equal(b.room.currentSeq, seq);
  // 初期 state から作る Room も同じ検査を通る
  assert.throws(() => new Room(makeDeps().deps, { state: dup }), /more than one piece/);
});

test('MapState: foregroundFit / foregroundAnchor は省略可（省略時の解釈は contain / center）・不正値は拒否・null で既定に戻る', async () => {
  const { room, gm } = setup();
  const m0 = room.exportState().map;
  assert.equal(m0.foregroundFit, undefined); // 省略 = contain
  assert.equal(m0.foregroundAnchor, undefined); // 省略 = center
  const up = async (patch: unknown) => (await room.handle(gm.id, { type: 'map.update', patch })).reply;
  assert.equal((await up({ foreground: sha('f'), foregroundFit: 'cover', foregroundAnchor: 'bottom-right' })).ok, true);
  let m = room.exportState().map;
  assert.deepEqual([m.foreground, m.foregroundFit, m.foregroundAnchor], [sha('f'), 'cover', 'bottom-right']);
  for (const a of ['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right']) {
    assert.equal((await up({ foregroundAnchor: a })).ok, true, a);
  }
  assert.equal((await up({ foregroundFit: 'stretch' })).error?.code, 'BAD_REQUEST');
  assert.equal((await up({ foregroundFit: 'fill' })).error?.code, 'BAD_REQUEST');
  assert.equal((await up({ foregroundAnchor: 'middle' })).error?.code, 'BAD_REQUEST');
  assert.equal((await up({ foregroundAnchor: 'TOP' })).error?.code, 'BAD_REQUEST');
  m = room.exportState().map;
  assert.equal(m.foregroundFit, 'cover'); // 拒否では変わらない
  assert.equal((await up({ foregroundFit: null, foregroundAnchor: null })).ok, true);
  m = room.exportState().map;
  assert.deepEqual([m.foregroundFit, m.foregroundAnchor], [undefined, undefined]);
});

test('foregroundRect は廃止: map.update の patch に含めると BAD_REQUEST、PUT /state・初期 state では無視（出力に残らない）', async () => {
  const { room, gm } = setup();
  const rect = { x: 1, y: 1, width: 2, height: 2 };
  assert.equal((await room.handle(gm.id, { type: 'map.update', patch: { foregroundRect: rect } })).reply.error?.code, 'BAD_REQUEST');
  assert.equal('foregroundRect' in room.exportState().map, false);
  const old = JSON.parse(JSON.stringify(room.exportState()));
  old.map.foregroundRect = rect;
  assert.equal(room.replaceState(gm.id, old).reply.ok, true);
  assert.equal('foregroundRect' in room.exportState().map, false);
  assert.equal('foregroundRect' in new Room(makeDeps().deps, { state: old }).exportState().map, false);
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
