/**
 * REST クライアント（fetch のみ。DOM 非依存）。応答は protocol の zod スキーマで検証する。
 * baseUrl は '' なら同一オリジン（vite dev では /api がプロキシされる）。
 */
import { CreateRoomResponseSchema, ErrorResponseSchema, RoomSummarySchema, RoomStateSchema, SystemsResponseSchema } from '../../../src/protocol/index.ts';
import type { RoomState } from '../../../src/protocol/index.ts';
import type { z } from 'zod';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface ApiOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
}

async function request<S extends z.ZodType>(opts: ApiOptions, schema: S, method: string, path: string, init: { token?: string; json?: unknown } = {}): Promise<z.infer<S>> {
  const f = opts.fetch ?? fetch;
  const headers: Record<string, string> = {};
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.json !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await f(`${opts.baseUrl ?? ''}${path}`, { method, headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
  } catch (e) {
    throw new ApiError(0, 'NETWORK', `サーバに接続できません: ${(e as Error).message}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(res.status, 'BAD_RESPONSE', `サーバの応答が JSON ではありません (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const e = ErrorResponseSchema.safeParse(body);
    throw e.success ? new ApiError(res.status, e.data.error.code, e.data.error.message) : new ApiError(res.status, 'HTTP', `HTTP ${res.status}`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(res.status, 'BAD_RESPONSE', `サーバの応答が仕様と一致しません: ${parsed.error.message}`);
  return parsed.data;
}

export const createRoom = (o: ApiOptions, body: { name?: string; system?: string }) => request(o, CreateRoomResponseSchema, 'POST', '/api/rooms', { json: body });
export const listSystems = async (o: ApiOptions) => (await request(o, SystemsResponseSchema, 'GET', '/api/systems')).systems;
export const getRoom = (o: ApiOptions, roomId: string, token: string) => request(o, RoomSummarySchema, 'GET', `/api/rooms/${encodeURIComponent(roomId)}`, { token });
export const getState = (o: ApiOptions, roomId: string, token: string): Promise<RoomState> => request(o, RoomStateSchema, 'GET', `/api/rooms/${encodeURIComponent(roomId)}/state`, { token });
