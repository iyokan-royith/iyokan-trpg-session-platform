import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pjoin } from 'node:path';
import { after, test } from 'node:test';
import { ENDPOINTS } from '../src/protocol/index.ts';
import { BcdiceRoller } from '../src/server/index.ts';
import { Client, PNG_1X1, call, coverage, createRoom, opOf, start, violations, waitFor } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

const dice = new BcdiceRoller(); // 全テストで共有（システムのロードはキャッシュされる）
const servers: Started[] = [];
const clients: Client[] = [];
async function boot(opts: Parameters<typeof start>[0] = {}): Promise<Started> {
  const s = await start({ dice, ...opts });
  servers.push(s);
  return s;
}
async function connect(s: Started, roomId: string, token: string, query: Record<string, string> = {}) {
  const c = await Client.connect(s, roomId, token, query);
  clients.push(c);
  const snap = await c.snapshot();
  return { c, snap };
}
after(async () => {
  for (const c of clients) c.close();
  for (const s of servers) await s.stop();
});

const noViolations = () => {
  const v = violations.splice(0);
  assert.deepEqual(v, [], 'spec violations');
};

test('GET /api/systems: BCDice のシステム一覧（Cthulhu7th と DiceBot を含む）', async () => {
  const s = await boot();
  const r = await call(s, 'listSystems');
  assert.equal(r.status, 200);
  const ids = r.json.systems.map((x: { id: string }) => x.id);
  assert.ok(r.json.systems.length > 100);
  assert.ok(ids.includes('Cthulhu7th') && ids.includes('DiceBot'));
  noViolations();
});

test('部屋作成: 3 種のトークン（互いに異なる）、system 検証、CORS preflight', async () => {
  const s = await boot();
  const a = await createRoom(s, { name: '卓A', system: 'Cthulhu7th' });
  const b = await createRoom(s);
  assert.notEqual(a.roomId, b.roomId);
  const toks = [a.tokens.gm, a.tokens.pl, a.tokens.spectator, b.tokens.gm];
  assert.equal(new Set(toks).size, 4);
  for (const t of toks) assert.match(t, /^[A-Za-z0-9_-]{32}$/);
  const info = await call(s, 'getRoom', { params: { roomId: a.roomId }, token: a.tokens.spectator });
  assert.equal(info.json.room.name, '卓A');
  assert.equal(info.json.room.system, 'Cthulhu7th');
  assert.equal(info.json.role, 'spectator');
  assert.equal((await call(s, 'getRoom', { params: { roomId: b.roomId }, token: b.tokens.gm })).json.room.system, 'DiceBot');

  const bad = await call(s, 'createRoom', { json: { system: 'NoSuchSystem' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, 'BAD_REQUEST');
  assert.equal((await call(s, 'createRoom', { json: { name: 5 } })).status, 400);
  const res = await fetch(`${s.base}/api/rooms`, { method: 'POST', body: '{not json', headers: { 'Content-Type': 'application/json' } });
  assert.equal(res.status, 400);

  const pre = await fetch(`${s.base}/api/rooms`, { method: 'OPTIONS', headers: { Origin: 'http://example.com', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /Authorization/);
  noViolations();
});

test('認可: トークン無し/不正=401、部屋なし=404、ロール不足=403、?token= は GET だけ', async () => {
  const s = await boot();
  const { roomId, tokens } = await createRoom(s);
  const p = { roomId };
  assert.equal((await call(s, 'getState', { params: p })).status, 401);
  assert.equal((await call(s, 'getState', { params: p, token: 'wrong' })).status, 401);
  assert.equal((await call(s, 'getState', { params: { roomId: 'nope' }, token: tokens.gm })).status, 404);
  assert.equal((await call(s, 'getState', { params: p, token: tokens.pl })).status, 200);
  assert.equal((await call(s, 'getState', { params: p, token: tokens.spectator, via: 'query' })).status, 200);
  const state = (await call(s, 'getState', { params: p, token: tokens.gm })).json;
  for (const t of [tokens.pl, tokens.spectator]) {
    assert.equal((await call(s, 'putState', { params: p, token: t, json: state })).status, 403);
  }
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.spectator, raw: { body: PNG_1X1, contentType: 'image/png' } })).status, 403);
  // ?token= は GET のみ。PUT は Bearer 必須
  assert.equal((await call(s, 'putState', { params: p, token: tokens.gm, via: 'query', json: state })).status, 401);
  assert.equal((await call(s, 'putState', { params: p, token: tokens.gm, json: state })).status, 200);
  noViolations();
});

test('WS: 3 トークンで接続し snapshot → チャット・実 BCDice ダイス・駒移動が同期、観戦は拒否', async () => {
  const s = await boot();
  const { roomId, tokens } = await createRoom(s, { system: 'Cthulhu7th' });
  const gm = await connect(s, roomId, tokens.gm, { name: 'ゲームマスター' });
  assert.equal(gm.snap.self.role, 'gm');
  assert.equal(gm.snap.self.name, 'ゲームマスター');
  assert.equal(gm.snap.state.room.system, 'Cthulhu7th');
  const tabId = gm.snap.state.tabs[0].id;
  const pl = await connect(s, roomId, tokens.pl, { name: 'アリス' });
  const sp = await connect(s, roomId, tokens.spectator);
  assert.equal(pl.snap.self.role, 'pl');
  assert.equal(sp.snap.self.name, '観戦');
  assert.equal(sp.snap.participants.length, 3);
  // 既存接続には participant.joined が届く（seq は snapshot.seq から連番）
  const j1 = await gm.c.event('participant.joined', (e) => e.participant.role === 'pl');
  const j2 = await gm.c.event('participant.joined', (e) => e.participant.role === 'spectator');
  assert.equal(j2.seq, j1.seq + 1);
  assert.equal(sp.snap.seq, j2.seq);

  const speaker = { kind: 'player', name: 'アリス' };
  // 通常発言（ダイスではない）
  const r1 = await pl.c.request({ type: 'chat.send', tabId, speaker, text: 'こんにちは' });
  assert.equal(r1.ok, true);
  for (const c of [gm.c, pl.c, sp.c]) {
    const e = await c.event('chat.message');
    assert.equal(e.event.message.text, 'こんにちは');
    assert.equal(e.event.message.dice, undefined);
  }
  // chat.send に入れたダイスコマンドは実 BCDice で振られる（Cthulhu7th の CC）
  const r2 = await pl.c.request({ type: 'chat.send', tabId, speaker, text: 'CC<=50' });
  assert.equal(r2.ok, true);
  const e2 = (await sp.c.event('chat.message', (e) => e.message.text === 'CC<=50')).event.message;
  assert.equal(e2.dice.system, 'Cthulhu7th');
  assert.match(e2.dice.result, /1D100<=50/);
  assert.ok(e2.dice.rands.length >= 1);
  assert.ok(['success', 'failure'].some((k) => k in e2.dice) || e2.dice.fumble || e2.dice.critical || e2.dice.result.length > 0);
  // dice.roll（secret フラグは付いて全員に配られる）
  const r3 = await gm.c.request({ type: 'dice.roll', tabId, speaker: { kind: 'player', name: 'GM' }, command: '2D6', secret: true });
  assert.equal(r3.ok, true);
  const e3 = (await pl.c.event('chat.message', (e) => e.message.text === '2D6')).event.message;
  assert.equal(e3.secret, true);
  assert.equal(e3.dice.rands.length, 2);
  assert.equal(e3.dice.rands[0].sides, 6);
  // ダイスでない dice.roll
  const r4 = await pl.c.request({ type: 'dice.roll', tabId, speaker, command: 'ただの文章' });
  assert.equal(r4.ok, false);
  assert.equal(r4.error.code, 'NOT_DICE');

  // キャラ・駒の追加と移動が全員に同期される
  const rc = await pl.c.request({ type: 'character.add', character: { name: '探索者' } });
  const rp = await pl.c.request({ type: 'piece.add', piece: { characterId: rc.result.id, x: 1, y: 1 } });
  assert.equal(rp.ok, true, JSON.stringify(rp));
  const pieceId = rp.result.id;
  const rm = await pl.c.request({ type: 'piece.update', id: pieceId, patch: { x: 5, y: 7 } });
  assert.equal(rm.ok, true);
  for (const c of [gm.c, sp.c]) {
    await c.event('piece.added');
    const u = await c.event('piece.updated');
    assert.deepEqual([u.event.piece.x, u.event.piece.y], [5, 7]);
  }
  // GM だけの map.update / room.update、PL は拒否
  assert.equal((await pl.c.request({ type: 'map.update', patch: { gridSize: 40 } })).error.code, 'FORBIDDEN');
  assert.equal((await gm.c.request({ type: 'map.update', patch: { gridSize: 40 } })).ok, true);
  await sp.c.event('map.updated', (e) => e.map.gridSize === 40);
  assert.equal((await gm.c.request({ type: 'room.update', patch: { system: 'NoSuchSystem' } })).error.code, 'BAD_REQUEST');
  assert.equal((await gm.c.request({ type: 'room.update', patch: { name: '改名', system: 'DiceBot' } })).ok, true);
  await pl.c.event('room.updated', (e) => e.room.name === '改名' && e.room.system === 'DiceBot');

  // 観戦のコマンドは reply で拒否され、イベントは出ない
  const before = gm.c.received.length;
  for (const cmd of [
    { type: 'chat.send', tabId, speaker: { kind: 'player', name: 'x' }, text: 'hi' },
    { type: 'piece.update', id: pieceId, patch: { x: 0 } },
  ]) {
    const r = await sp.c.request(cmd);
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'FORBIDDEN');
  }
  await gm.c.expectNone((m) => m.type === 'event' && ['chat.message', 'piece.updated'].includes(m.event.type), 200, before);
  assert.equal(gm.c.received.length, before);
  // hello は観戦でも可（表示名の変更）
  assert.equal((await sp.c.request({ type: 'hello', name: 'OBS' })).ok, true);
  await gm.c.event('participant.updated', (e) => e.participant.name === 'OBS');

  // 不正入力
  sp.c.sendRaw('{broken');
  assert.equal((await sp.c.next((m) => m.type === 'reply' && !m.reqId)).error.code, 'BAD_REQUEST');
  assert.equal((await pl.c.request({ type: 'piece.add', piece: { x: 'a' } }, { invalid: true })).error.code, 'BAD_REQUEST');
  assert.equal((await pl.c.request({ type: 'nope' }, { invalid: true })).error.code, 'BAD_REQUEST');
  noViolations();
});

test('WS: 無効トークン=4401、部屋なし=4404、再接続で participant id を引き継ぐ（ロール違いは引き継がない）', async () => {
  const s = await boot();
  const { roomId, tokens } = await createRoom(s);
  const bad = await Client.connect(s, roomId, 'wrong');
  assert.equal((await bad.waitClosed()).code, 4401);
  const nr = await Client.connect(s, 'nonexistent', tokens.gm);
  assert.equal((await nr.waitClosed()).code, 4404);

  const gm = await connect(s, roomId, tokens.gm);
  const a = await connect(s, roomId, tokens.pl, { name: 'アリス' });
  const pid = a.snap.self.id;
  a.c.close();
  await gm.c.event('participant.left', (e) => e.id === pid);
  const a2 = await connect(s, roomId, tokens.pl, { pid });
  assert.equal(a2.snap.self.id, pid);
  assert.equal(a2.snap.self.name, 'アリス'); // 名前は前回を引き継ぐ
  assert.equal(a2.snap.self.connected, true);
  assert.equal(a2.snap.participants.length, 2);
  // PL の id を観戦トークンで名乗っても引き継げない
  const s2 = await connect(s, roomId, tokens.spectator, { pid });
  assert.notEqual(s2.snap.self.id, pid);
  // 同じ participant の 2 本目の接続: 片方が閉じても離脱扱いにならない
  const a3 = await connect(s, roomId, tokens.pl, { pid });
  a3.c.close();
  await a3.c.waitClosed();
  await gm.c.expectNone((m) => m.type === 'event' && m.event.type === 'participant.left' && m.event.id === pid, 300);
  noViolations();
});

test('WS: メッセージ上限を超えると 1009 で切断（サーバは落ちない）', async () => {
  const s = await boot({ wsMaxMessageBytes: 2000 });
  const { roomId, tokens } = await createRoom(s);
  const gm = await connect(s, roomId, tokens.gm);
  const tabId = gm.snap.state.tabs[0].id;
  assert.equal((await gm.c.request({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'x' }, text: 'a'.repeat(500) })).ok, true);
  gm.c.sendRaw(JSON.stringify({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'x' }, text: 'a'.repeat(3000) }));
  assert.equal((await gm.c.waitClosed()).code, 1009);
  assert.equal((await call(s, 'getState', { params: { roomId }, token: tokens.gm })).status, 200);
  noViolations();
});

test('画像: GM がアップロード → sha256、全ロールが Bearer/?token= で取得、immutable・ETag・304', async () => {
  const s = await boot();
  const { roomId, tokens } = await createRoom(s);
  const p = { roomId };
  const up = await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: { body: PNG_1X1, contentType: 'image/png' } });
  assert.equal(up.status, 200);
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(PNG_1X1).digest('hex');
  assert.deepEqual(up.json, { hash, mime: 'image/png', size: PNG_1X1.length });
  // 同じ内容の再アップロードは同じハッシュ（重複保存しない）
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: { body: PNG_1X1, contentType: 'image/png' } })).json.hash, hash);

  for (const [token, via] of [
    [tokens.gm, 'bearer'],
    [tokens.spectator, 'query'],
    [tokens.pl, 'query'],
  ] as const) {
    const g = await call(s, 'getImage', { params: { roomId, hash }, token, via });
    assert.equal(g.status, 200);
    assert.deepEqual(g.bytes, PNG_1X1);
    assert.equal(g.headers.get('content-type'), 'image/png');
    assert.equal(g.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(g.headers.get('etag'), `"${hash}"`);
  }
  const nm = await fetch(`${s.base}/api/rooms/${roomId}/images/${hash}?token=${tokens.pl}`, { headers: { 'If-None-Match': `"${hash}"` } });
  assert.equal(nm.status, 304);
  assert.equal((await call(s, 'getImage', { params: { roomId, hash: 'a'.repeat(64) }, token: tokens.gm })).status, 404);
  assert.equal((await call(s, 'getImage', { params: { roomId, hash: 'zz' }, token: tokens.gm })).status, 404);
  assert.equal((await call(s, 'getImage', { params: { roomId, hash }, token: 'bad', via: 'query' })).status, 401);
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: { body: PNG_1X1, contentType: 'text/html' } })).status, 400);
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: { body: Buffer.alloc(0), contentType: 'image/png' } })).status, 400);

  // 状態から参照されると export の images に載る
  const gm = await connect(s, roomId, tokens.gm);
  assert.deepEqual(gm.snap.state.images, []);
  assert.equal((await gm.c.request({ type: 'character.add', character: { name: 'x', image: hash } })).ok, true);
  const st = (await call(s, 'getState', { params: p, token: tokens.spectator })).json;
  assert.deepEqual(st.images, [{ hash, mime: 'image/png', size: PNG_1X1.length }]);
  noViolations();
});

test('画像: PL もアップロードでき、全ロールが取得できる。観戦は 403', async () => {
  const s = await boot();
  const { roomId, tokens } = await createRoom(s);
  const p = { roomId };
  const up = await call(s, 'uploadImage', { params: p, token: tokens.pl, raw: { body: PNG_1X1, contentType: 'image/png' } });
  assert.equal(up.status, 200);
  const hash = up.json.hash as string;
  for (const [token, via] of [[tokens.gm, 'bearer'], [tokens.pl, 'bearer'], [tokens.spectator, 'query']] as const) {
    const g = await call(s, 'getImage', { params: { roomId, hash }, token, via });
    assert.equal(g.status, 200);
    assert.deepEqual(g.bytes, PNG_1X1);
  }
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.spectator, raw: { body: PNG_1X1, contentType: 'image/png' } })).status, 403);
  noViolations();
});

test('画像: 1 枚の上限・部屋合計の上限は 413（ボディを読み切る前に拒否）', async () => {
  const s = await boot({ limits: { maxImageBytes: 1000, maxRoomImageBytes: 1500 } });
  const { roomId, tokens } = await createRoom(s);
  const p = { roomId };
  const png = (n: number, fill: number) => ({ body: Buffer.alloc(n, fill), contentType: 'image/png' });
  const big = await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: png(1001, 1) });
  assert.equal(big.status, 413);
  assert.equal(big.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: png(900, 2) })).status, 200);
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: png(900, 3) })).status, 413); // 合計 1800 > 1500
  assert.equal((await call(s, 'uploadImage', { params: p, token: tokens.gm, raw: png(900, 2) })).status, 413); // 同hashでも容量満杯なら保守予約で読前拒否
  assert.equal(s.app.registry.get(roomId)!.storedImageBytes, 900);
  noViolations();
});

test('state: エクスポート → 別の部屋へ流し込み（WS 接続前でも可）→ state.replaced が配られる', async () => {
  const s = await boot();
  const a = await createRoom(s, { name: '元の卓', system: 'Cthulhu7th' });
  const gm = await connect(s, a.roomId, a.tokens.gm);
  const tabId = gm.snap.state.tabs[0].id;
  const rc = await gm.c.request({ type: 'character.add', character: { name: 'ホスト', status: [{ label: 'HP', value: 10, max: 12 }] } });
  await gm.c.request({ type: 'piece.add', piece: { characterId: rc.result.id, x: 3, y: 4 } });
  await gm.c.request({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'GM' }, text: '開始' });
  const exported = (await call(s, 'getState', { params: { roomId: a.roomId }, token: a.tokens.gm })).json;
  assert.equal(exported.characters.length, 1);
  assert.equal(exported.pieces.length, 1);
  assert.equal(exported.messages.length, 1);

  // 別の部屋（誰も接続していない）へ GM が流し込む
  const b = await createRoom(s, { name: '新しい卓' });
  const r = await call(s, 'putState', { params: { roomId: b.roomId }, token: b.tokens.gm, json: exported });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  const got = (await call(s, 'getState', { params: { roomId: b.roomId }, token: b.tokens.pl })).json;
  assert.equal(got.room.id, b.roomId); // id は保たれる
  assert.equal(got.room.name, '元の卓');
  assert.equal(got.room.system, 'Cthulhu7th');
  assert.deepEqual({ ...got, room: null }, { ...exported, room: null });

  // 接続中の全員（観戦含む）に state.replaced が届く
  const gm2 = await connect(s, b.roomId, b.tokens.gm);
  const sp2 = await connect(s, b.roomId, b.tokens.spectator);
  const mod = { ...exported, characters: [], pieces: [] };
  assert.equal((await call(s, 'putState', { params: { roomId: b.roomId }, token: b.tokens.gm, json: mod })).status, 200);
  for (const c of [gm2.c, sp2.c]) {
    const e = await c.event('state.replaced');
    assert.equal(e.event.state.characters.length, 0);
    assert.equal(e.event.state.messages.length, 1);
  }
  // 駒とキャラの 1 対 1 を破る state は 400（キャラ無し・存在しないキャラ・同じキャラの駒が複数）。部屋の状態は変わらない
  const put = (json: unknown) => call(s, 'putState', { params: { roomId: b.roomId }, token: b.tokens.gm, json });
  const p0 = exported.pieces[0];
  const { characterId: _cid, ...noChar } = p0;
  for (const bad of [{ ...mod, characters: exported.characters, pieces: [noChar] }, { ...mod, characters: exported.characters, pieces: [{ ...p0, characterId: 'ghost' }] }, { ...mod, characters: exported.characters, pieces: [p0, { ...p0, id: 'p-dup' }] }]) {
    const rb = await put(bad);
    assert.equal(rb.status, 400, JSON.stringify(rb.json));
    assert.equal(rb.json.error.code, 'BAD_REQUEST');
  }
  assert.equal((await call(s, 'getState', { params: { roomId: b.roomId }, token: b.tokens.gm })).json.characters.length, 0);
  // 廃止した foregroundRect を含む古い state は受理され、値は捨てられる
  const withRect = { ...exported, map: { ...exported.map, foregroundRect: { x: 0, y: 0, width: 1, height: 1 } } };
  assert.equal((await put(withRect)).status, 200);
  assert.equal('foregroundRect' in (await call(s, 'getState', { params: { roomId: b.roomId }, token: b.tokens.gm })).json.map, false);
  // 不正な state・存在しないシステム
  assert.equal((await call(s, 'putState', { params: { roomId: b.roomId }, token: b.tokens.gm, json: { version: 2 } })).status, 400);
  const sys = { ...exported, room: { ...exported.room, system: 'NoSuchSystem' } };
  assert.equal((await call(s, 'putState', { params: { roomId: b.roomId }, token: b.tokens.gm, json: sys })).status, 400);
  const res = await fetch(`${s.base}/api/rooms/${b.roomId}/state`, { method: 'PUT', headers: { Authorization: `Bearer ${b.tokens.gm}` }, body: 'not json' });
  assert.equal(res.status, 400);
  noViolations();
});

test('state: 大きすぎる JSON は 413', async () => {
  const s = await boot({ maxJsonBytes: 1000 });
  const { roomId, tokens } = await createRoom(s);
  const r = await call(s, 'putState', { params: { roomId }, token: tokens.gm, json: { pad: 'x'.repeat(2000) } });
  assert.equal(r.status, 413);
  noViolations();
});

test('寿命: 強制終了時刻は概要とsnapshotに載り、予告イベント後に4410で終了する', async () => {
  const s = await boot({ maxLifetimeMs: 400, expiryWarningMs: 250, idleTtlMs: 5_000 });
  const { roomId, tokens } = await createRoom(s);
  const before = await call(s, 'getRoom', { params: { roomId }, token: tokens.gm });
  assert.equal(typeof before.json.expiresAt, 'number');
  const gm = await connect(s, roomId, tokens.gm);
  assert.equal(gm.snap.expiresAt, before.json.expiresAt);
  const expiring = await gm.c.event('room.expiring');
  assert.equal(expiring.event.expiresAt, before.json.expiresAt);
  const close = await gm.c.waitClosed();
  assert.equal(close.code, 4410);
  assert.match(close.reason, /expired/);
  assert.equal(s.app.registry.get(roomId), undefined);
  noViolations();
});

test('寿命: 作成後に誰も接続しない部屋は TTL で消える', async () => {
  const s = await boot({ idleTtlMs: 150 });
  const { roomId, tokens } = await createRoom(s);
  assert.equal((await call(s, 'getRoom', { params: { roomId }, token: tokens.gm })).status, 200);
  await waitFor(() => s.app.registry.get(roomId) === undefined);
  assert.equal((await call(s, 'getRoom', { params: { roomId }, token: tokens.gm })).status, 404);
  assert.equal(s.app.registry.size, 0);
  noViolations();
});

test('寿命: 接続中は消えず、最後の 1 人が抜けて TTL 後に消える。再接続でタイマーは取り消される', async () => {
  const s = await boot({ idleTtlMs: 400 });
  const { roomId, tokens } = await createRoom(s);
  const a = await connect(s, roomId, tokens.gm);
  const b = await connect(s, roomId, tokens.pl);
  await new Promise((r) => setTimeout(r, 600)); // TTL より長く接続し続ける
  assert.ok(s.app.registry.get(roomId), '接続中は破棄されない');
  a.c.close();
  await b.c.event('participant.left');
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(s.app.registry.get(roomId), '1 人残っている間は破棄されない');
  b.c.close();
  await b.c.waitClosed();
  // 切断の直後（TTL 内）に戻ると破棄されない
  await new Promise((r) => setTimeout(r, 150));
  const c = await connect(s, roomId, tokens.gm);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(s.app.registry.get(roomId), '再接続でタイマーが取り消される');
  c.c.close();
  await c.c.waitClosed();
  await waitFor(() => s.app.registry.get(roomId) === undefined, 3000);
  noViolations();
});

test('寿命: 破棄時に接続中の WS は 4410 で閉じる（registry.destroy）／サーバ停止は 1001', async () => {
  const s = await boot();
  const { roomId, tokens } = await createRoom(s);
  const gm = await connect(s, roomId, tokens.gm);
  const pl = await connect(s, roomId, tokens.pl);
  s.app.registry.destroy(roomId);
  assert.equal((await gm.c.waitClosed()).code, 4410);
  assert.equal((await pl.c.waitClosed()).code, 4410);
  assert.equal((await call(s, 'getRoom', { params: { roomId }, token: tokens.gm })).status, 404);

  const s2 = await start({ dice });
  const r2 = await createRoom(s2);
  const c = await Client.connect(s2, r2.roomId, r2.tokens.gm);
  await c.snapshot();
  await s2.stop();
  assert.equal((await c.waitClosed()).code, 1001);
});

test('単独クライアントの配信: / と /index.html だけ（no-cache）。他のパスは 404、ファイルが無ければ全部 404', async () => {
  const dir = mkdtempSync(pjoin(tmpdir(), 'trpg-static-'));
  try {
    const file = pjoin(dir, 'index.html');
    writeFileSync(file, '<h1>hi</h1>');
    writeFileSync(pjoin(dir, 'other.html'), 'other');
    const s = await boot({ clientFile: file });
    for (const p of ['/', '/index.html']) {
      const r = await fetch(`${s.base}${p}`);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type') ?? '', /text\/html/);
      assert.equal(r.headers.get('cache-control'), 'no-cache');
      assert.equal(await r.text(), '<h1>hi</h1>');
    }
    assert.equal((await fetch(`${s.base}/`, { method: 'HEAD' })).status, 200);
    assert.equal((await fetch(`${s.base}/`, { method: 'POST' })).status, 404);
    for (const p of ['/other.html', '/play.html', '/obs.html', '/assets/a.js', '/..%2fother.html', '/%2e%2e/other.html', '/api/nope']) {
      assert.equal((await fetch(`${s.base}${p}`)).status, 404, p);
    }
    const s2 = await boot({ clientFile: pjoin(dir, 'missing.html') });
    assert.equal((await fetch(`${s2.base}/`)).status, 404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 仕様一致 ----
test('管理削除: 未設定鍵は404、設定時は誤鍵401・正鍵200でWSを切断し部屋を消す', async () => {
  const disabled = await boot();
  const room = await createRoom(disabled);
  assert.equal((await call(disabled, 'deleteRoom', { params: { roomId: room.roomId }, token: 'x'.repeat(32) })).status, 404);

  const key = 'a'.repeat(32);
  const enabled = await boot({ adminKey: key });
  const target = await createRoom(enabled);
  assert.equal((await call(enabled, 'uploadImage', { params: { roomId: target.roomId }, token: target.tokens.gm, raw: { body: PNG_1X1, contentType: 'image/png' } })).status, 200);
  assert.equal(enabled.app.registry.totalImageMetadataCountForRegistry, 1);
  const gm = await connect(enabled, target.roomId, target.tokens.gm);
  assert.equal((await call(enabled, 'deleteRoom', { params: { roomId: target.roomId }, token: 'b'.repeat(32) })).status, 401);
  const deleted = await call(enabled, 'deleteRoom', { params: { roomId: target.roomId }, token: key });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json, { ok: true });
  assert.equal(enabled.app.registry.totalImageMetadataCountForRegistry, 0);
  assert.equal((await gm.c.waitClosed()).code, 4410);
  assert.equal((await call(enabled, 'getRoom', { params: { roomId: target.roomId }, token: target.tokens.gm })).status, 404);
  assert.equal((await call(enabled, 'deleteRoom', { params: { roomId: target.roomId }, token: key })).status, 404);
  noViolations();
});

test('ルーティング表 == ENDPOINTS == OpenAPI の paths（operationId・method・path が 1 対 1）', async () => {
  const s = await boot();
  const key = (x: { operationId: string; method: string; path: string }) => `${x.method} ${x.path} ${x.operationId}`;
  const routes = s.app.routes.map(key).sort();
  const eps = ENDPOINTS.map(key).sort();
  assert.deepEqual(routes, eps);
  const api = (await import('node:fs')).readFileSync(new URL('../spec/openapi.json', import.meta.url), 'utf8');
  const paths = JSON.parse(api).paths as Record<string, Record<string, { operationId: string }>>;
  const fromSpec = Object.entries(paths).flatMap(([path, item]) => Object.entries(item).map(([method, op]) => key({ operationId: op.operationId, method, path })));
  assert.deepEqual(fromSpec.sort(), eps);
});

test('仕様一致: 全エンドポイントの 200 応答と主要イベントを spec に照らして 1 回ずつ通した', () => {
  noViolations();
  for (const ep of ENDPOINTS) {
    const { op } = opOf(ep.operationId);
    if (ep.upgrade) {
      assert.ok(op.responses['101']);
      continue; // WS は snapshot/event/reply の受信で検証
    }
    assert.ok(coverage.rest.has(`${ep.operationId} 200`), `${ep.operationId} 200 が一度も検証されていない`);
  }
  for (const t of ['snapshot', 'event', 'reply']) assert.ok(coverage.serverTypes.has(t), t);
  for (const t of [
    'chat.message', 'character.added', 'piece.added', 'piece.updated', 'map.updated', 'room.updated',
    'participant.joined', 'participant.left', 'participant.updated', 'state.replaced',
  ]) {
    assert.ok(coverage.eventTypes.has(t), `event ${t} が一度も検証されていない`);
  }
  for (const t of ['hello', 'chat.send', 'dice.roll', 'character.add', 'piece.add', 'piece.update', 'map.update', 'room.update']) {
    assert.ok(coverage.clientTypes.has(t), `command ${t}`);
  }
});
