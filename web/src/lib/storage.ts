/**
 * ブラウザ保存（localStorage / sessionStorage）の薄い層。Storage を注入できるのでテストできる。
 * 部屋の一覧にはトークン（= 部屋の鍵）が入る。同じブラウザの外には出さない。
 */
export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SavedRoom {
  roomId: string;
  name: string;
  system: string;
  tokens: { gm: string; pl: string; spectator: string };
  createdAt: number;
}

const ROOMS_KEY = 'trpg.rooms.v1';
const NAME_KEY = 'trpg.displayName.v1';
const pidKey = (roomId: string, role: string) => `trpg.pid.v1.${roomId}.${role}`;

function isSavedRoom(v: unknown): v is SavedRoom {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  const t = r.tokens as Record<string, unknown> | undefined;
  return (
    typeof r.roomId === 'string' &&
    typeof r.name === 'string' &&
    typeof r.system === 'string' &&
    typeof r.createdAt === 'number' &&
    typeof t === 'object' && t !== null &&
    typeof t.gm === 'string' && typeof t.pl === 'string' && typeof t.spectator === 'string'
  );
}

export function loadRooms(kv: KV): SavedRoom[] {
  const raw = kv.getItem(ROOMS_KEY);
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(isSavedRoom) : [];
  } catch {
    // 壊れた保存データは捨てる（部屋の鍵なので推測で直さない）
    return [];
  }
}

export function saveRoom(kv: KV, room: SavedRoom): SavedRoom[] {
  const rooms = [room, ...loadRooms(kv).filter((r) => r.roomId !== room.roomId)];
  kv.setItem(ROOMS_KEY, JSON.stringify(rooms));
  return rooms;
}

export function forgetRoom(kv: KV, roomId: string): SavedRoom[] {
  const rooms = loadRooms(kv).filter((r) => r.roomId !== roomId);
  kv.setItem(ROOMS_KEY, JSON.stringify(rooms));
  return rooms;
}

export const loadDisplayName = (kv: KV): string => kv.getItem(NAME_KEY) ?? '';
export const saveDisplayName = (kv: KV, name: string): void => kv.setItem(NAME_KEY, name);

/** 再接続用の participant id（タブごと = sessionStorage に入れる想定） */
export const loadPid = (kv: KV, roomId: string, role: string): string | undefined => kv.getItem(pidKey(roomId, role)) ?? undefined;
export const savePid = (kv: KV, roomId: string, role: string, pid: string): void => kv.setItem(pidKey(roomId, role), pid);

/** 共有 URL（ベースはブラウザの origin を渡す） */
export function inviteUrls(origin: string, r: Pick<SavedRoom, 'roomId' | 'tokens'>): { gm: string; pl: string; spectator: string } {
  const q = (token: string) => `room=${encodeURIComponent(r.roomId)}&token=${encodeURIComponent(token)}`;
  return {
    gm: `${origin}/play.html?${q(r.tokens.gm)}`,
    pl: `${origin}/play.html?${q(r.tokens.pl)}`,
    spectator: `${origin}/obs.html?${q(r.tokens.spectator)}`,
  };
}
