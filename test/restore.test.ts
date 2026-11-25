import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { collectBackup } from '../web/src/lib/backup.ts';
import { restoreBackupToNewRoom } from '../web/src/lib/restore.ts';
import { setup } from './helpers.ts';
const bytes = new TextEncoder().encode('new room image');
const hash = createHash('sha256').update(bytes).digest('hex');
async function sampleBackup() { const state = setup().room.exportState(); state.images = [{ hash, mime: 'image/png', size: bytes.length }]; return collectBackup(state, new Map([[hash, { mime: 'image/png', bytes }]])); }
const tokens = { gm: 'gm-token', pl: 'pl-token', spectator: 'spectator-token' };
function response(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); }
test('new-room restore uploads image then PUTs state with GM token', async () => {
  const backup = await sampleBackup(); const calls: Array<{ url: string; init?: RequestInit }> = [];
  const result = await restoreBackupToNewRoom(backup, { name: 'restored', fetcher: async (input, init) => {
    const url = String(input); calls.push({ url, init });
    if (calls.length === 1) return response({ roomId: 'new-room', tokens });
    if (calls.length === 2) { assert.equal(url, '/api/rooms/new-room/images'); assert.equal((init?.headers as Record<string,string>).Authorization, 'Bearer gm-token'); assert.equal((init?.body as Uint8Array).byteLength, bytes.length); return response({ hash, mime: 'image/png', size: bytes.length }); }
    assert.equal(url, '/api/rooms/new-room/state'); assert.equal(init?.method, 'PUT'); assert.deepEqual(JSON.parse(String(init?.body)), backup.state); assert.equal((init?.headers as Record<string,string>).Authorization, 'Bearer gm-token'); return response({});
  } });
  assert.deepEqual(result, { roomId: 'new-room', tokens }); assert.equal(calls.length, 3);
});
test('new-room restore stops on image upload failure and never PUTs state', async () => {
  const backup = await sampleBackup(); let calls = 0;
  await assert.rejects(restoreBackupToNewRoom(backup, { fetcher: async () => { calls++; if (calls === 1) return response({ roomId: 'new-room', tokens }); return response({ error: { message: 'denied' } }, 500); } }), /画像再登録に失敗しました \(HTTP 500\)/);
  assert.equal(calls, 2);
});
test('new-room restore surfaces state PUT failure after image upload', async () => {
  const backup = await sampleBackup(); let calls = 0;
  await assert.rejects(restoreBackupToNewRoom(backup, { fetcher: async () => { calls++; if (calls === 1) return response({ roomId: 'new-room', tokens }); if (calls === 2) return response({}); return response({}, 403); } }), /状態復元に失敗しました \(HTTP 403\)/);
  assert.equal(calls, 3);
});
