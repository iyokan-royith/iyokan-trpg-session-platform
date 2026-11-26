/**
 * 環境変数 → サーバ設定の解決。`SERVER_PROFILE`（selfhost 既定 | public）で既定値の組を選び、
 * 個別の環境変数で上書きする。不正値は Error を投げる（起動時に落とす）。
 * 環境変数の一覧と既定値は main.ts の冒頭コメントを参照。
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENDPOINTS } from '../protocol/index.ts';
import type { AppOptions } from './http.ts';
import { DEFAULT_SELF_HOST_URL } from './registry.ts';

export type ServerProfile = 'selfhost' | 'public';

export interface ServerConfig {
  profile: ServerProfile;
  port: number;
  host: string;
  idleTtlMs: number;
  limits: {
    maxImageBytes: number;
    maxRoomImageBytes: number;
    /** Infinity = 無制限 */
    maxTotalImageBytes: number;
    /** Infinity = 無制限 */
    maxRooms: number;
  };
  allowedImageTypes: string[];
  verifyImageContent: boolean;
  serveClient: boolean;
  clientFile: string;
  selfHostUrl: string;
  wsMaxMessageBytes: number;
  maxJsonBytes: number;
}

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** アップロードを受けられる形式（protocol の定義と同じ） */
export const KNOWN_IMAGE_TYPES: readonly string[] = ENDPOINTS.find((e) => e.operationId === 'uploadImage')!.rawBody!.contentTypes;

interface ProfileDefaults {
  maxImageBytes: number;
  maxRoomImageBytes: number;
  /** 0 = 無制限 */
  maxTotalImageBytes: number;
  /** 0 = 無制限 */
  maxRooms: number;
  allowedImageTypes: string[];
  verifyImageContent: boolean;
  serveClient: boolean;
}

export const PROFILE_DEFAULTS: Record<ServerProfile, ProfileDefaults> = {
  // 従来の挙動（制限なし・今の形式・/ でクライアントを配る）
  selfhost: {
    maxImageBytes: 20 * MiB,
    maxRoomImageBytes: 200 * MiB,
    maxTotalImageBytes: 0,
    maxRooms: 0,
    allowedImageTypes: [...KNOWN_IMAGE_TYPES],
    verifyImageContent: false,
    serveClient: true,
  },
  // 試用の公開サーバ（VPS 2GB 1 台）
  public: {
    maxImageBytes: 10 * MiB,
    maxRoomImageBytes: 100 * MiB,
    maxTotalImageBytes: Math.floor(1.2 * GiB),
    maxRooms: 20,
    allowedImageTypes: ['image/webp', 'image/jpeg'],
    verifyImageContent: true,
    serveClient: false,
  },
};

type Env = Record<string, string | undefined>;

function raw(env: Env, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v === '' ? undefined : v;
}

function intEnv(env: Env, name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const v = raw(env, name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!/^\d+$/.test(v.trim()) || !Number.isSafeInteger(n) || n > max) {
    throw new Error(`${name} must be a non-negative integer${max < Number.MAX_SAFE_INTEGER ? ` <= ${max}` : ''} (got "${v}")`);
  }
  return n;
}

function boolEnv(env: Env, name: string, fallback: boolean): boolean {
  const v = raw(env, name);
  if (v === undefined) return fallback;
  const t = v.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(t)) return true;
  if (['0', 'false', 'no', 'off'].includes(t)) return false;
  throw new Error(`${name} must be true/false (got "${v}")`);
}

function imageTypesEnv(env: Env, name: string, fallback: string[]): string[] {
  const v = raw(env, name);
  if (v === undefined) return fallback;
  const list = v
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t !== '');
  if (list.length === 0) throw new Error(`${name} must list at least one MIME type`);
  for (const t of list) {
    if (!KNOWN_IMAGE_TYPES.includes(t)) throw new Error(`${name}: unsupported type "${t}" (allowed values: ${KNOWN_IMAGE_TYPES.join(', ')})`);
  }
  return [...new Set(list)];
}

function urlEnv(env: Env, name: string, fallback: string): string {
  const v = raw(env, name);
  if (v === undefined) return fallback;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`${name} must be an http(s) URL (got "${v}")`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`${name} must be an http(s) URL (got "${v}")`);
  return v;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function resolveConfig(env: Env = process.env): ServerConfig {
  const profileRaw = raw(env, 'SERVER_PROFILE') ?? 'selfhost';
  if (profileRaw !== 'selfhost' && profileRaw !== 'public') throw new Error(`SERVER_PROFILE must be "selfhost" or "public" (got "${profileRaw}")`);
  const profile: ServerProfile = profileRaw;
  const d = PROFILE_DEFAULTS[profile];

  const allowedImageTypes = imageTypesEnv(env, 'ALLOWED_IMAGE_TYPES', d.allowedImageTypes);
  if (profile === 'public' && allowedImageTypes.includes('image/svg+xml')) {
    throw new Error('ALLOWED_IMAGE_TYPES: image/svg+xml is not allowed when SERVER_PROFILE=public');
  }
  const verifyImageContent = boolEnv(env, 'VERIFY_IMAGE_CONTENT', d.verifyImageContent);
  if (profile === 'public' && !verifyImageContent) throw new Error('VERIFY_IMAGE_CONTENT must stay true when SERVER_PROFILE=public');

  const maxImageBytes = intEnv(env, 'MAX_IMAGE_BYTES', d.maxImageBytes);
  const maxRoomImageBytes = intEnv(env, 'MAX_ROOM_IMAGE_BYTES', d.maxRoomImageBytes);
  const unlimited = (n: number) => (n === 0 ? Number.POSITIVE_INFINITY : n);

  return {
    profile,
    port: intEnv(env, 'PORT', 8787, 65535),
    host: raw(env, 'HOST') ?? '0.0.0.0',
    idleTtlMs: intEnv(env, 'ROOM_IDLE_TTL_MS', 30 * 60 * 1000),
    limits: {
      maxImageBytes,
      maxRoomImageBytes,
      maxTotalImageBytes: unlimited(intEnv(env, 'MAX_TOTAL_IMAGE_BYTES', d.maxTotalImageBytes)),
      maxRooms: unlimited(intEnv(env, 'MAX_ROOMS', d.maxRooms)),
    },
    allowedImageTypes,
    verifyImageContent,
    serveClient: boolEnv(env, 'SERVE_CLIENT', d.serveClient),
    clientFile: raw(env, 'CLIENT_FILE') ?? resolve(ROOT, 'clients', 'standalone', 'index.html'),
    selfHostUrl: urlEnv(env, 'SELF_HOST_URL', DEFAULT_SELF_HOST_URL),
    wsMaxMessageBytes: intEnv(env, 'WS_MAX_MESSAGE_BYTES', 1 * MiB),
    maxJsonBytes: intEnv(env, 'MAX_JSON_BYTES', 16 * MiB),
  };
}

/** 設定を createApp の引数にする（main.ts と試験が同じ変換を使う） */
export function appOptionsFromConfig(cfg: ServerConfig): AppOptions {
  return {
    idleTtlMs: cfg.idleTtlMs,
    limits: cfg.limits,
    wsMaxMessageBytes: cfg.wsMaxMessageBytes,
    maxJsonBytes: cfg.maxJsonBytes,
    clientFile: cfg.clientFile,
    serveClient: cfg.serveClient,
    allowedImageTypes: cfg.allowedImageTypes,
    verifyImageContent: cfg.verifyImageContent,
    selfHostUrl: cfg.selfHostUrl,
  };
}
