/**
 * 環境変数 → サーバ設定の解決。`SERVER_PROFILE`（selfhost 既定 | public）で既定値の組を選び、
 * 個別の環境変数で上書きする。不正値は Error を投げる（起動時に落とす）。
 * 環境変数の一覧と既定値の正本はこのファイル（main.ts の冒頭コメントは主な変数の抜粋）。
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENDPOINTS, ROOM_STATE_LIMITS } from '../protocol/index.ts';
import { DEFAULT_WS_STALL_CHECKS, MIN_ADMIN_KEY_LENGTH } from './http.ts';
import type { AppOptions } from './http.ts';
import type { RateLimitSpec } from './rate-limit.ts';
import { DEFAULT_SELF_HOST_URL } from './registry.ts';

export type ServerProfile = 'selfhost' | 'public';

export interface ServerConfig {
  profile: ServerProfile;
  port: number;
  host: string;
  idleTtlMs: number;
  /** 作成からの強制終了（ms）。0 = 無期限 */
  maxLifetimeMs: number;
  /** 強制終了の何 ms 前に room.expiring を配るか */
  expiryWarningMs: number;
  /** 管理鍵（DELETE /api/admin/rooms/{roomId}）。未設定なら管理操作は無効（404）。ログに出さない */
  adminKey?: string;
  /** 利用者 IP を信じる前段のヘッダ名（小文字）。未設定 = 接続元アドレスだけを使う */
  clientIpHeader?: string;
  /** IP ごとのレート制限（max = 0 で無効） */
  rateLimits: { roomCreate: RateLimitSpec; wsConnect: RateLimitSpec; imageUpload: RateLimitSpec };
  limits: {
    maxImageBytes: number;
    maxRoomImageBytes: number;
    /** Infinity = 無制限 */
    maxTotalImageBytes: number;
    /** Infinity = 無制限 */
    maxRooms: number;
    maxRoomImages: number;
    maxTotalImages: number;
  };
  allowedImageTypes: string[];
  verifyImageContent: boolean;
  serveClient: boolean;
  clientFile: string;
  selfHostUrl: string;
  wsMaxMessageBytes: number;
  wsMessagesPerSecond: number;
  wsMessageBurst: number;
  maxRoomStateBytes: number;
  maxRoomCharacters: number;
  maxRoomPieces: number;
  maxRoomPanels: number;
  maxRoomTabs: number;
  maxRoomMessages: number;
  maxCharacterExtBytes: number;
  maxRoomParticipants: number;
  maxJsonBytes: number;
  maxConcurrentImageUploads: number;
  maxConcurrentImageUploadsPerIp: number;
  /** WS の停滞切断の閾値（バイト）。0 = 無効 */
  wsStallBufferedBytes: number;
  /** 停滞とみなす連続周期数（死活確認の周期） */
  wsStallChecks: number;
  /** IP ごとの同時 WS 数。0 = 無制限 */
  maxWsConnectionsPerIp: number;
  /** 部屋ごとの同時 WS 数。0 = 無制限 */
  maxWsConnectionsPerRoom: number;
  /** WS の初期 snapshot の送信待ちバイト予算（全体）。0 = 無制限 */
  wsSnapshotBufferBudgetBytes: number;
  /** GET /state の同時送出数（全体）。0 = 無制限 */
  maxConcurrentStateResponses: number;
  /** GET /state の同時送出数（IP ごと）。0 = 無制限 */
  maxConcurrentStateResponsesPerIp: number;
  /** GET /state の送出期限（ms）。0 = 期限なし */
  stateResponseTimeoutMs: number;
}

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** アップロードを受けられる形式（protocol の定義と同じ） */
export const KNOWN_IMAGE_TYPES: readonly string[] = ENDPOINTS.find((e) => e.operationId === 'uploadImage')!.rawBody!.contentTypes;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** setTimeout が扱える最大（約 24.8 日） */
const MAX_TIMER_MS = 2 ** 31 - 1;

interface ProfileDefaults {
  idleTtlMs: number;
  /** 0 = 無期限 */
  maxLifetimeMs: number;
  rateLimits: { roomCreate: RateLimitSpec; wsConnect: RateLimitSpec; imageUpload: RateLimitSpec };
  maxImageBytes: number;
  maxRoomImageBytes: number;
  /** 0 = 無制限 */
  maxTotalImageBytes: number;
  /** 0 = 無制限 */
  maxRooms: number;
  allowedImageTypes: string[];
  verifyImageContent: boolean;
  serveClient: boolean;
  /** 0 = 無効 */
  wsStallBufferedBytes: number;
  /** 0 = 無制限 */
  maxWsConnectionsPerIp: number;
  /** 0 = 無制限 */
  maxWsConnectionsPerRoom: number;
  /** 0 = 無制限 */
  wsSnapshotBufferBudgetBytes: number;
  /** 0 = 無制限 */
  maxConcurrentStateResponses: number;
  /** 0 = 無制限 */
  maxConcurrentStateResponsesPerIp: number;
  /** 0 = 期限なし */
  stateResponseTimeoutMs: number;
}

export const PROFILE_DEFAULTS: Record<ServerProfile, ProfileDefaults> = {
  // 従来の挙動（制限なし・今の形式・/ でクライアントを配る）
  selfhost: {
    idleTtlMs: 30 * MINUTE,
    maxLifetimeMs: 0,
    // レート制限は無効（max 0）。窓の値は有効化したときの目安
    rateLimits: {
      roomCreate: { max: 0, windowMs: HOUR },
      wsConnect: { max: 0, windowMs: 10 * MINUTE },
      imageUpload: { max: 0, windowMs: 10 * MINUTE },
    },
    maxImageBytes: 20 * MiB,
    maxRoomImageBytes: 200 * MiB,
    maxTotalImageBytes: 0,
    maxRooms: 0,
    allowedImageTypes: [...KNOWN_IMAGE_TYPES],
    verifyImageContent: false,
    serveClient: true,
    // WS の停滞切断・同時接続数の上限は無効（従来どおり）
    wsStallBufferedBytes: 0,
    maxWsConnectionsPerIp: 0,
    maxWsConnectionsPerRoom: 0,
    // 初期 snapshot は待たせずに送る（従来どおり）
    wsSnapshotBufferBudgetBytes: 0,
    // GET /state の同時数・送出期限も無制限（従来どおり）
    maxConcurrentStateResponses: 0,
    maxConcurrentStateResponsesPerIp: 0,
    stateResponseTimeoutMs: 0,
  },
  // 試用の公開サーバ（VPS 2GB 1 台）
  public: {
    idleTtlMs: 10 * MINUTE,
    maxLifetimeMs: 24 * HOUR,
    // 1 卓（同じ回線に数人）の普通の遊び方では当たらない水準
    rateLimits: {
      roomCreate: { max: 10, windowMs: HOUR },
      wsConnect: { max: 120, windowMs: 10 * MINUTE },
      imageUpload: { max: 120, windowMs: 10 * MINUTE },
    },
    maxImageBytes: 10 * MiB,
    maxRoomImageBytes: 100 * MiB,
    maxTotalImageBytes: GiB,
    maxRooms: 20,
    allowedImageTypes: ['image/webp', 'image/jpeg'],
    verifyImageContent: true,
    serveClient: false,
    // 読まない WS 1 本は、16 MiB の部屋で RSS 約 +48 MiB を保持した（A2 S-02 実測）。
    // 送信待ち 1 MiB 超が 2 周期（既定 30 秒 × 2）減らなければ切る。同時数は 1 IP 10 本・1 部屋 200 本まで
    wsStallBufferedBytes: MiB,
    maxWsConnectionsPerIp: 10,
    maxWsConnectionsPerRoom: 200,
    // 送り終えていない初期 snapshot の合計。IP を分けた読まない WS 20 本で RSS +1.4 GiB（A2 S-02 実測、1 本約 50 MiB）だったため、
    // 状態上限 16 MiB の snapshot 8 本分（RSS で約 400 MiB）までにする。約 10 KB の普通の卓なら 1 万本分以上
    wsSnapshotBufferBudgetBytes: 128 * MiB,
    // 読まない GET /state 1 本は、16 MiB の部屋で RSS 約 +47 MiB（同時 50 本で約 +1.9 GiB）を保持した（A2 S-02 実測）。
    // 同時送出は全体 4・1 IP 2 まで、30 秒で書き終わらない応答は socket を破棄する
    maxConcurrentStateResponses: 4,
    maxConcurrentStateResponsesPerIp: 2,
    stateResponseTimeoutMs: 30 * 1000,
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

function rateEnv(env: Env, prefix: string, d: RateLimitSpec): RateLimitSpec {
  const max = intEnv(env, `${prefix}_MAX`, d.max);
  const windowMs = intEnv(env, `${prefix}_WINDOW_MS`, d.windowMs, MAX_TIMER_MS);
  if (max > 0 && windowMs === 0) throw new Error(`${prefix}_WINDOW_MS must be > 0 when ${prefix}_MAX > 0`);
  return { max, windowMs };
}

function headerNameEnv(env: Env, name: string): string | undefined {
  const v = raw(env, name)?.trim();
  if (v === undefined) return undefined;
  if (!/^[A-Za-z0-9-]+$/.test(v)) throw new Error(`${name} must be an HTTP header name such as x-real-ip (got "${v}")`);
  return v.toLowerCase();
}

/** 管理鍵。値そのものはエラー文に入れない */
function adminKeyEnv(env: Env): string | undefined {
  const v = raw(env, 'ADMIN_KEY');
  if (v === undefined) return undefined;
  if (v.length < MIN_ADMIN_KEY_LENGTH) throw new Error(`ADMIN_KEY must be at least ${MIN_ADMIN_KEY_LENGTH} characters (got ${v.length}). 例: openssl rand -base64 48`);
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

  const maxRoomTabs = intEnv(env, 'MAX_ROOM_TABS', ROOM_STATE_LIMITS.tabs, ROOM_STATE_LIMITS.tabs);
  if (maxRoomTabs < 1) throw new Error('MAX_ROOM_TABS must be at least 1');
  const maxImageBytes = intEnv(env, 'MAX_IMAGE_BYTES', d.maxImageBytes);
  const maxRoomImageBytes = intEnv(env, 'MAX_ROOM_IMAGE_BYTES', d.maxRoomImageBytes);
  const maxConcurrentImageUploads = intEnv(env, 'MAX_CONCURRENT_IMAGE_UPLOADS', 8);
  const maxConcurrentImageUploadsPerIp = intEnv(env, 'MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP', 2);
  const maxRoomImages = intEnv(env, 'MAX_ROOM_IMAGES', 1000);
  const maxTotalImages = intEnv(env, 'MAX_TOTAL_IMAGES', 20_000);
  const maxRoomParticipants = intEnv(env, 'MAX_ROOM_PARTICIPANTS', 500);
  if (maxConcurrentImageUploads < 1) throw new Error('MAX_CONCURRENT_IMAGE_UPLOADS must be at least 1');
  if (maxConcurrentImageUploadsPerIp < 1) throw new Error('MAX_CONCURRENT_IMAGE_UPLOADS_PER_IP must be at least 1');
  const adminKey = adminKeyEnv(env);
  const clientIpHeader = headerNameEnv(env, 'CLIENT_IP_HEADER');
  const unlimited = (n: number) => (n === 0 ? Number.POSITIVE_INFINITY : n);

  const wsMessagesPerSecond = intEnv(env, 'RATE_LIMIT_WS_MESSAGES_PER_SECOND', profile === 'public' ? 30 : 0);
  const wsMessageBurst = intEnv(env, 'RATE_LIMIT_WS_BURST', profile === 'public' ? 60 : 0);
  if (wsMessagesPerSecond > 0 && wsMessageBurst < 1) throw new Error('RATE_LIMIT_WS_BURST must be >= 1 when RATE_LIMIT_WS_MESSAGES_PER_SECOND > 0');
  const wsStallBufferedBytes = intEnv(env, 'WS_STALL_BUFFERED_BYTES', d.wsStallBufferedBytes);
  const wsStallChecks = intEnv(env, 'WS_STALL_CHECKS', DEFAULT_WS_STALL_CHECKS);
  if (wsStallBufferedBytes > 0 && wsStallChecks < 1) throw new Error('WS_STALL_CHECKS must be >= 1 when WS_STALL_BUFFERED_BYTES > 0');

  return {
    profile,
    port: intEnv(env, 'PORT', 8787, 65535),
    host: raw(env, 'HOST') ?? '0.0.0.0',
    idleTtlMs: intEnv(env, 'ROOM_IDLE_TTL_MS', d.idleTtlMs, MAX_TIMER_MS),
    maxLifetimeMs: intEnv(env, 'ROOM_MAX_LIFETIME_MS', d.maxLifetimeMs, MAX_TIMER_MS),
    expiryWarningMs: intEnv(env, 'ROOM_EXPIRY_WARNING_MS', 30 * MINUTE, MAX_TIMER_MS),
    ...(adminKey !== undefined ? { adminKey } : {}),
    ...(clientIpHeader !== undefined ? { clientIpHeader } : {}),
    rateLimits: {
      roomCreate: rateEnv(env, 'RATE_LIMIT_ROOM_CREATE', d.rateLimits.roomCreate),
      wsConnect: rateEnv(env, 'RATE_LIMIT_WS_CONNECT', d.rateLimits.wsConnect),
      imageUpload: rateEnv(env, 'RATE_LIMIT_IMAGE_UPLOAD', d.rateLimits.imageUpload),
    },
    limits: {
      maxImageBytes,
      maxRoomImageBytes,
      maxTotalImageBytes: unlimited(intEnv(env, 'MAX_TOTAL_IMAGE_BYTES', d.maxTotalImageBytes)),
      maxRooms: unlimited(intEnv(env, 'MAX_ROOMS', d.maxRooms)),
      maxRoomImages,
      maxTotalImages,
    },
    allowedImageTypes,
    verifyImageContent,
    serveClient: boolEnv(env, 'SERVE_CLIENT', d.serveClient),
    clientFile: raw(env, 'CLIENT_FILE') ?? resolve(ROOT, 'clients', 'standalone', 'index.html'),
    selfHostUrl: urlEnv(env, 'SELF_HOST_URL', DEFAULT_SELF_HOST_URL),
    wsMaxMessageBytes: intEnv(env, 'WS_MAX_MESSAGE_BYTES', 1 * MiB),
    wsMessagesPerSecond,
    wsMessageBurst,
    maxRoomStateBytes: intEnv(env, 'MAX_ROOM_STATE_BYTES', profile === 'public' ? 16 * MiB : 64 * MiB),
    maxRoomCharacters: intEnv(env, 'MAX_ROOM_CHARACTERS', ROOM_STATE_LIMITS.characters, ROOM_STATE_LIMITS.characters),
    maxRoomPieces: intEnv(env, 'MAX_ROOM_PIECES', ROOM_STATE_LIMITS.pieces, ROOM_STATE_LIMITS.pieces),
    maxRoomPanels: intEnv(env, 'MAX_ROOM_PANELS', ROOM_STATE_LIMITS.panels, ROOM_STATE_LIMITS.panels),
    maxRoomTabs,
    maxRoomMessages: intEnv(env, 'MAX_ROOM_MESSAGES', ROOM_STATE_LIMITS.messages, ROOM_STATE_LIMITS.messages),
    maxCharacterExtBytes: intEnv(env, 'MAX_CHARACTER_EXT_BYTES', ROOM_STATE_LIMITS.extBytes, ROOM_STATE_LIMITS.extBytes),
    maxRoomParticipants,
    maxJsonBytes: intEnv(env, 'MAX_JSON_BYTES', 16 * MiB),
    maxConcurrentImageUploads,
    maxConcurrentImageUploadsPerIp,
    wsStallBufferedBytes,
    wsStallChecks,
    maxWsConnectionsPerIp: intEnv(env, 'MAX_WS_CONNECTIONS_PER_IP', d.maxWsConnectionsPerIp),
    maxWsConnectionsPerRoom: intEnv(env, 'MAX_WS_CONNECTIONS_PER_ROOM', d.maxWsConnectionsPerRoom),
    wsSnapshotBufferBudgetBytes: intEnv(env, 'WS_SNAPSHOT_BUFFER_BUDGET_BYTES', d.wsSnapshotBufferBudgetBytes),
    maxConcurrentStateResponses: intEnv(env, 'MAX_CONCURRENT_STATE_RESPONSES', d.maxConcurrentStateResponses),
    maxConcurrentStateResponsesPerIp: intEnv(env, 'MAX_CONCURRENT_STATE_RESPONSES_PER_IP', d.maxConcurrentStateResponsesPerIp),
    stateResponseTimeoutMs: intEnv(env, 'STATE_RESPONSE_TIMEOUT_MS', d.stateResponseTimeoutMs, MAX_TIMER_MS),
  };
}

/** 設定を createApp の引数にする（main.ts と試験が同じ変換を使う） */
export function appOptionsFromConfig(cfg: ServerConfig): AppOptions {
  return {
    idleTtlMs: cfg.idleTtlMs,
    maxLifetimeMs: cfg.maxLifetimeMs,
    expiryWarningMs: cfg.expiryWarningMs,
    ...(cfg.adminKey !== undefined ? { adminKey: cfg.adminKey } : {}),
    ...(cfg.clientIpHeader !== undefined ? { clientIpHeader: cfg.clientIpHeader } : {}),
    rateLimits: cfg.rateLimits,
    limits: cfg.limits,
    wsMaxMessageBytes: cfg.wsMaxMessageBytes,
    wsMessagesPerSecond: cfg.wsMessagesPerSecond,
    wsMessageBurst: cfg.wsMessageBurst,
    maxRoomStateBytes: cfg.maxRoomStateBytes,
    maxRoomCharacters: cfg.maxRoomCharacters,
    maxRoomPieces: cfg.maxRoomPieces,
    maxRoomPanels: cfg.maxRoomPanels,
    maxRoomTabs: cfg.maxRoomTabs,
    maxRoomMessages: cfg.maxRoomMessages,
    maxCharacterExtBytes: cfg.maxCharacterExtBytes,
    maxRoomParticipants: cfg.maxRoomParticipants,
    maxJsonBytes: cfg.maxJsonBytes,
    maxConcurrentImageUploads: cfg.maxConcurrentImageUploads,
    maxConcurrentImageUploadsPerIp: cfg.maxConcurrentImageUploadsPerIp,
    wsStallBufferedBytes: cfg.wsStallBufferedBytes,
    wsStallChecks: cfg.wsStallChecks,
    maxWsConnectionsPerIp: cfg.maxWsConnectionsPerIp,
    maxWsConnectionsPerRoom: cfg.maxWsConnectionsPerRoom,
    wsSnapshotBufferBudgetBytes: cfg.wsSnapshotBufferBudgetBytes,
    maxConcurrentStateResponses: cfg.maxConcurrentStateResponses,
    maxConcurrentStateResponsesPerIp: cfg.maxConcurrentStateResponsesPerIp,
    stateResponseTimeoutMs: cfg.stateResponseTimeoutMs,
    clientFile: cfg.clientFile,
    serveClient: cfg.serveClient,
    allowedImageTypes: cfg.allowedImageTypes,
    verifyImageContent: cfg.verifyImageContent,
    selfHostUrl: cfg.selfHostUrl,
  };
}

/** 起動時に 1 行ずつ出す警告（エラーではないが運用上の注意）。鍵の値は含めない */
export function configWarnings(cfg: ServerConfig): string[] {
  const w: string[] = [];
  if (cfg.profile === 'public' && cfg.adminKey === undefined) w.push('警告: ADMIN_KEY が未設定です。管理削除（DELETE /api/admin/rooms/{roomId}）は無効です。');
  const limited = cfg.rateLimits.roomCreate.max > 0 || cfg.rateLimits.wsConnect.max > 0 || cfg.rateLimits.imageUpload.max > 0 || cfg.maxWsConnectionsPerIp > 0 || cfg.maxConcurrentStateResponsesPerIp > 0;
  if (cfg.profile === 'public' && limited && cfg.clientIpHeader === undefined) {
    w.push('警告: CLIENT_IP_HEADER が未設定です。リバースプロキシや CDN の後ろでは全員が同じ IP として数えられます（例: CLIENT_IP_HEADER=x-real-ip）。');
  }
  return w;
}
