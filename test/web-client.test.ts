import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/server/index.ts';
import { createRoom, getRoom, listSystems, ApiError } from '../web/src/lib/api.ts';
import { CommandError, RoomClient } from '../web/src/lib/client.ts';
import type { WebSocketLike } from '../web/src/lib/client.ts';
import { waitFor } from './server-helpers.ts';

class FakeWs implements WebSocketLike {
  static all: FakeWs[] = [];
  readyState = 0;
  sent: any[] = [];
  closedWith: number | undefined;
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeWs.all.push(this);
    this.readyState = 1;
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
  }
  // サーバ側の操作
  push(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const part = { id: 'p1', name: 'PL', role: 'pl' as const, connected: true };
const state = {
  version: 1 as const,
  room: { id: 'r', name: 'n', system: 'DiceBot', createdAt: 1 },
  map: { gridSize: 50, showGrid: true, width: 30, height: 20 },
  characters: [], pieces: [], panels: [], tabs: [{ id: 't', name: 'メイン' }], messages: [], images: [],
};
const snapshot = (seq = 0, self = part) => ({ type: 'snapshot', seq, state, self, participants: [self] });
const fake = () => {
  FakeWs.all = [];
  const c = new RoomClient({
    roomId: 'r', token: 'tok', name: '太郎', wsBase: 'ws://x', webSocket: (u) => new FakeWs(u), reconnect: { minMs: 1, maxMs: 5 }, replyTimeoutMs: 100,
  });
  return c;
};
const last = () => FakeWs.all[FakeWs.all.length - 1]!;

test('接続 URL: token と name、再接続では pid が付く', async () => {
  const c = fake();
  c.connect();
  const u = new URL(last().url);
  assert.equal(u.pathname, '/api/rooms/r/ws');
  assert.equal(u.searchParams.get('token'), 'tok');
  assert.equal(u.searchParams.get('name'), '太郎');
  assert.equal(u.searchParams.get('pid'), null);
  last().push(snapshot());
  assert.equal(c.getView().status, 'open');
  last().serverClose(1006);
  assert.equal(c.getView().status, 'reconnecting');
  await waitFor(() => FakeWs.all.length === 2);
  assert.equal(new URL(last().url).searchParams.get('pid'), 'p1');
  last().push(snapshot(5));
  assert.equal(c.getView().state?.seq, 5);
  c.close();
});

test('reqId で reply を待つ: 成功は result、失敗は CommandError、切断・タイムアウトは reject', async () => {
  const c = fake();
  c.connect();
  last().push(snapshot());
  const ws = last();
  const p = c.send({ type: 'tab.add', name: 'x' });
  const sent = ws.sent[0];
  assert.equal(sent.type, 'tab.add');
  assert.match(sent.reqId, /^c\d+$/);
  ws.push({ type: 'reply', reqId: sent.reqId, ok: true, result: { id: 'new' } });
  assert.deepEqual(await p, { id: 'new' });

  const p2 = c.send({ type: 'tab.add', name: 'y' });
  ws.push({ type: 'reply', reqId: ws.sent[1].reqId, ok: false, error: { code: 'FORBIDDEN', message: 'no' } });
  await assert.rejects(p2, (e: unknown) => e instanceof CommandError && e.code === 'FORBIDDEN');

  await assert.rejects(c.send({ type: 'tab.add', name: 'z' }, 20), /タイムアウト/);

  const p3 = c.send({ type: 'tab.add', name: 'w' }, 1000);
  ws.serverClose(1006);
  await assert.rejects(p3, /接続が切れました/);
  await assert.rejects(c.send({ type: 'tab.add', name: 'v' }), /接続されていません/);
  c.close();
});

test('再接続しない close コード: 4410=部屋の終了 / 4401 / 4404 / 1001', () => {
  for (const [code, kind] of [[4410, 'room-ended'], [4401, 'bad-token'], [4404, 'no-room'], [1001, 'server-stop']] as const) {
    const c = fake();
    c.connect();
    last().push(snapshot());
    const n = FakeWs.all.length;
    last().serverClose(code);
    const v = c.getView();
    assert.equal(v.status, 'closed');
    assert.equal(v.closed?.kind, kind);
    assert.match(v.closed!.message, /。/);
    assert.equal(FakeWs.all.length, n, '再接続しない');
  }
});

test('イベントの欠番・仕様違反は snapshot を取り直す（再接続）', async () => {
  const c = fake();
  c.connect();
  last().push(snapshot(0));
  const first = last();
  const chat = (seq: number) => ({
    type: 'event', seq, event: { type: 'chat.message', message: { id: `m${seq}`, tabId: 't', speaker: { kind: 'player', name: 'x' }, text: 'hi', createdAt: 1, authorId: 'p1' } },
  });
  first.push(chat(1));
  assert.equal(c.getView().state?.state.messages.length, 1);
  first.push(chat(1)); // 重複は無視
  assert.equal(c.getView().state?.state.messages.length, 1);
  first.push(chat(3)); // 欠番
  assert.equal(first.closedWith, 4000);
  assert.match(c.getView().lastError ?? '', /欠番/);
  await waitFor(() => FakeWs.all.length === 2);
  last().push(snapshot(3));
  assert.equal(c.getView().state?.seq, 3);
  assert.equal(c.getView().status, 'open');
  // 仕様に合わないメッセージ
  last().push({ type: 'event', seq: 4, event: { type: 'chat.message' } });
  assert.match(c.getView().lastError ?? '', /仕様/);
  c.close();
});

test('実サーバ: 別クライアントのチャットが状態に入る / 秘話・ダイス / 再接続で pid 継続', async () => {
  const app = createApp({ pingIntervalMs: 0, idleTtlMs: 60_000 });
  const port = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;
  const clients: RoomClient[] = [];
  try {
    const systems = await listSystems({ baseUrl: base });
    assert.ok(systems.some((s) => s.id === 'DiceBot'));
    const room = await createRoom({ baseUrl: base }, { name: 'テスト卓', system: 'DiceBot' });
    const summary = await getRoom({ baseUrl: base }, room.roomId, room.tokens.gm);
    assert.equal(summary.role, 'gm');
    await assert.rejects(getRoom({ baseUrl: base }, room.roomId, 'bad'), (e: unknown) => e instanceof ApiError && e.status === 401);

    const mk = (token: string, name: string) => {
      const c = new RoomClient({ roomId: room.roomId, token, name, wsBase, reconnect: { minMs: 10, maxMs: 50 } });
      clients.push(c);
      c.connect();
      return c;
    };
    const gm = mk(room.tokens.gm, 'GM太郎');
    const pl = mk(room.tokens.pl, 'PL花子');
    await waitFor(() => gm.getView().status === 'open' && pl.getView().status === 'open');
    await waitFor(() => gm.getView().state?.participants.length === 2);

    const tabId = pl.getView().state!.state.tabs[0]!.id;
    const gmId = gm.getView().state!.self.id;
    const seen: string[] = [];
    gm.subscribe((_v, ev) => ev && seen.push(ev.type));

    await pl.send({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'PL花子' }, text: 'こんにちは', color: '#336699' });
    await waitFor(() => gm.getView().state!.state.messages.length === 1);
    const m = gm.getView().state!.state.messages[0]!;
    assert.equal(m.text, 'こんにちは');
    assert.equal(m.color, '#336699');
    assert.equal(m.authorId, pl.getView().state!.self.id);

    await pl.send({ type: 'chat.send', tabId, speaker: { kind: 'player', name: 'PL花子' }, text: '2d6', to: [gmId] });
    await waitFor(() => gm.getView().state!.state.messages.length === 2);
    const d = gm.getView().state!.state.messages[1]!;
    assert.deepEqual(d.to, [gmId]);
    assert.equal(d.dice?.system, 'DiceBot');
    assert.match(d.dice?.result ?? '', /2D6/);

    // PL は GM の操作（tab.add）を拒否される
    await assert.rejects(pl.send({ type: 'tab.add', name: 'x' }), (e: unknown) => e instanceof CommandError && e.code === 'FORBIDDEN');
    const { id } = await gm.send({ type: 'tab.add', name: '雑談' });
    assert.ok(id);
    await waitFor(() => pl.getView().state!.state.tabs.some((t) => t.id === id));
    assert.ok(seen.includes('chat.message') && seen.includes('tab.added'));

    // 再接続: 同じ participant id に戻り、snapshot で状態が揃う
    const plId = pl.getView().state!.self.id;
    pl.reconnectNow();
    await waitFor(() => pl.getView().status === 'open' && pl.getView().state!.state.tabs.length === 2);
    assert.equal(pl.getView().state!.self.id, plId);
    assert.equal(pl.getView().state!.state.messages.length, 2);
  } finally {
    for (const c of clients) c.close();
    await app.close();
  }
});
