import type { Backup } from './backup.ts';

export type RestoreFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Re-create a room, re-upload its saved images, then replace room state. */
export async function restoreBackupToNewRoom(
  backup: Backup,
  options: { baseUrl?: string; fetcher?: RestoreFetch; name?: string } = {},
): Promise<{ roomId: string; tokens: { gm: string; pl: string; spectator: string } }> {
  const fetcher = options.fetcher ?? fetch;
  const base = options.baseUrl ?? '';
  const created = await fetcher(`${base}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: options.name ?? backup.state.room.name, system: backup.state.room.system }),
  });
  const createdBody = await created.json() as { roomId?: string; tokens?: { gm?: string; pl?: string; spectator?: string }; error?: { message?: string } };
  if (!created.ok || !createdBody.roomId || !createdBody.tokens?.gm) {
    throw new Error(createdBody.error?.message ?? `部屋を作成できません (HTTP ${created.status})`);
  }
  const { roomId, tokens } = createdBody as { roomId: string; tokens: { gm: string; pl: string; spectator: string } };
  for (const meta of backup.state.images) {
    const image = backup.images[meta.hash];
    if (!image) throw new Error(`画像 ${meta.hash} の実体がありません`);
    const bytes = Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0));
    const response = await fetcher(`${base}/api/rooms/${encodeURIComponent(roomId)}/images`, {
      method: 'POST', headers: { Authorization: `Bearer ${tokens.gm}`, 'Content-Type': image.mime }, body: bytes,
    });
    if (!response.ok) throw new Error(`画像再登録に失敗しました (HTTP ${response.status})`);
  }
  const response = await fetcher(`${base}/api/rooms/${encodeURIComponent(roomId)}/state`, {
    method: 'PUT', headers: { Authorization: `Bearer ${tokens.gm}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(backup.state),
  });
  if (!response.ok) throw new Error(`状態復元に失敗しました (HTTP ${response.status})`);
  return { roomId, tokens };
}
