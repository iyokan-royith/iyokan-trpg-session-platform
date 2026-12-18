/**
 * 実サーバの入口の回帰試験: 公開プロファイルの既定の上限のまま、大きな部屋（約 16 MiB）に
 * 正常な参加者 5 人が同時に接続して、全員が snapshot を受け取り、接続が切られないこと。
 * 接続数・GET /state の上限が、普通の卓の入室を妨げないことの確認。
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';
import { BcdiceRoller } from '../src/server/index.ts';
import { appOptionsFromConfig, resolveConfig } from '../src/server/config.ts';
import { createRoom, start } from './server-helpers.ts';
import type { Started } from './server-helpers.ts';

const MiB = 1024 * 1024;
const servers: Started[] = [];
after(async () => {
  for (const s of servers) await s.stop();
});

test('public 既定のまま、約 16 MiB の部屋に 5 人が同時に接続すると、全員が snapshot を受け取り、切られない', async () => {
  const s = await start({ dice: new BcdiceRoller(), ...appOptionsFromConfig(resolveConfig({ SERVER_PROFILE: 'public' })) });
  servers.push(s);
  const { roomId, tokens } = await createRoom(s);
  const sr = s.app.registry.get(roomId)!;
  const st = sr.room.exportState();
  const tabId = st.tabs[0]!.id;
  st.messages = Array.from({ length: 1620 }, (_, i) => ({ id: `m${i}`, tabId, speaker: { kind: 'player' as const, name: 'GM' }, text: 'a'.repeat(10_000), createdAt: 1, authorId: 'gm' }));
  const put = await sr.putState('gm', st);
  assert.equal(put.reply.ok, true, JSON.stringify(put.reply));

  const results = await Promise.all(
    [tokens.gm, tokens.spectator, tokens.spectator, tokens.spectator, tokens.spectator].map(
      (token, i) =>
        new Promise<{ snapshotBytes: number; closed?: number }>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?token=${token}&name=p${i}`);
          const timer = setTimeout(() => reject(new Error(`player ${i}: no snapshot in 30 s`)), 30_000);
          ws.once('error', reject);
          ws.once('close', (code) => {
            clearTimeout(timer);
            reject(new Error(`player ${i} closed with ${code} before the snapshot`));
          });
          ws.on('message', (data: Buffer) => {
            if (JSON.parse(data.toString('utf8')).type !== 'snapshot') return;
            clearTimeout(timer);
            ws.removeAllListeners('close');
            // snapshot の後も、少し開いたままであること
            const bytes = data.length;
            ws.once('close', (code) => resolve({ snapshotBytes: bytes, closed: code }));
            setTimeout(() => {
              ws.removeAllListeners('close');
              ws.close();
              resolve({ snapshotBytes: bytes });
            }, 1500);
          });
        }),
    ),
  );
  for (const [i, r] of results.entries()) {
    assert.equal(r.closed, undefined, `player ${i} was closed with ${r.closed}`);
    assert.ok(r.snapshotBytes > 15.5 * MiB, `player ${i} snapshot ${r.snapshotBytes}`);
  }
});
