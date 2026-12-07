import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pjoin } from 'node:path';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import { BcdiceRoller } from '../src/server/index.ts';
import { Client, PNG_1X1, call, createRoom, start } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

const bcdice = new BcdiceRoller();
const servers: Started[] = [];
const clients: Client[] = [];
async function boot(opts: Parameters<typeof start>[0] = {}): Promise<Started> {
  const s = await start({ dice: bcdice, ...opts });
  servers.push(s);
  return s;
}
after(async () => {
  for (const c of clients) c.close();
  for (const s of servers) await s.stop();
});

test('想定外の例外の文言は WS reply に出さず、詳細はログへ。RoomError の文言は変えない', async () => {
  const logs: string[] = [];
  const dice = {
    roll: () => Promise.reject(new Error('SECRET-internal-detail')),
    hasSystem: () => true,
    listSystems: () => [{ id: 'DiceBot', name: 'DiceBot' }],
  };
  const s = await boot({ dice, log: (m, e) => logs.push(`${m} ${String(e)}`) });
  const { roomId, tokens } = await createRoom(s);
  const c = await Client.connect(s, roomId, tokens.gm);
  clients.push(c);
  const snap = await c.snapshot();
  const tab = snap.state.tabs[0].id;
  const r = await c.request({ type: 'chat.send', tabId: tab, speaker: { kind: 'player', name: 'x' }, text: '1D6' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'INTERNAL');
  assert.equal(r.error.message, 'internal error');
  assert.ok(!JSON.stringify(r).includes('SECRET'), 'detail must not reach the client');
  assert.ok(logs.some((l) => l.includes('SECRET-internal-detail')), `detail must be logged: ${JSON.stringify(logs)}`);
  // RoomError の利用者向けメッセージは従来どおり
  const bad = await c.request({ type: 'character.update', id: 'nope', patch: { name: 'y' } });
  assert.equal(bad.ok, false);
  assert.notEqual(bad.error.message, 'internal error');
});

test('画像: 認可つき応答は private（max-age・immutable は維持）、304 も同じ', async () => {
  const s = await boot();
  const { roomId, tokens } = await createRoom(s);
  const up = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: { body: PNG_1X1, contentType: 'image/png' } });
  const hash = up.json.hash as string;
  const g = await call(s, 'getImage', { params: { roomId, hash }, token: tokens.spectator, via: 'query' });
  assert.equal(g.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
  assert.match(g.headers.get('content-security-policy') ?? '', /sandbox/);
  const nm = await fetch(`${s.base}/api/rooms/${roomId}/images/${hash}?token=${tokens.pl}`, { headers: { 'If-None-Match': `"${hash}"` } });
  assert.equal(nm.status, 304);
  assert.equal(nm.headers.get('cache-control'), 'private, max-age=31536000, immutable');
});

test('Referrer-Policy: no-referrer が REST・画像・静的HTML・エラー・OPTIONS・WS に付く', async () => {
  const dir = mkdtempSync(pjoin(tmpdir(), 'trpg-ref-'));
  try {
    const file = pjoin(dir, 'index.html');
    writeFileSync(file, '<h1>hi</h1>');
    const s = await boot({ clientFile: file });
    const { roomId, tokens } = await createRoom(s);
    const up = await call(s, 'uploadImage', { params: { roomId }, token: tokens.gm, raw: { body: PNG_1X1, contentType: 'image/png' } });
    const want = 'no-referrer';
    const rp = (r: { headers: Headers }) => r.headers.get('referrer-policy');
    assert.equal(rp(await call(s, 'listSystems')), want);
    assert.equal(rp(await call(s, 'getRoom', { params: { roomId }, token: tokens.gm })), want);
    assert.equal(rp(await call(s, 'getRoom', { params: { roomId: 'nope' }, token: 'bad' })), want); // 404 エラー
    assert.equal(rp(await call(s, 'getImage', { params: { roomId, hash: up.json.hash }, token: tokens.gm })), want);
    assert.equal(rp(await fetch(`${s.base}/`)), want);
    assert.equal(rp(await fetch(`${s.base}/`, { method: 'HEAD' })), want);
    assert.equal(rp(await fetch(`${s.base}/nope`)), want);
    assert.equal(rp(await fetch(`${s.base}/api/systems`, { method: 'OPTIONS' })), want);

    const upgraded = await new Promise<string | undefined>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${tokens.gm}`);
      ws.once('upgrade', (res) => {
        resolve(res.headers['referrer-policy'] as string | undefined);
        ws.close();
      });
      ws.once('error', reject);
    });
    assert.equal(upgraded, want);
    const rejected = await new Promise<string | undefined>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${s.port}/not-a-ws-path`);
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.headers['referrer-policy'] as string | undefined);
        res.resume();
      });
      ws.once('error', () => undefined);
      setTimeout(() => reject(new Error('timeout')), 3000).unref();
    });
    assert.equal(rejected, want);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
