/**
 * HTTP（REST・画像・静的配信）と WebSocket のアダプタ。部屋の中身は registry.ts / core が持つ。
 * ルーティング表は src/protocol の ENDPOINTS から作る（OpenAPI と同じ元）。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { RoomError } from '../core/index.ts';
import { CreateRoomRequestSchema, ENDPOINTS } from '../protocol/index.ts';
import type { Endpoint, ErrorCode, Role } from '../protocol/index.ts';
import { BcdiceRoller } from './bcdice.ts';
import { sniffImageType } from './image-sniff.ts';
import { RateLimiter, clientIp } from './rate-limit.ts';
import type { RateLimitSpec } from './rate-limit.ts';
import { CLOSE, RoomRegistry, imageTooLargeMessage } from './registry.ts';
import type { Connection, DiceService, Limits, Scheduler, ServerRoom } from './registry.ts';

export interface AppOptions {
  dice?: DiceService & { listSystems(): Array<{ id: string; name: string; sortKey?: string }> };
  idleTtlMs?: number;
  /** 作成からの強制終了（ms）。0 または省略 = 無期限 */
  maxLifetimeMs?: number;
  /** 強制終了の何 ms 前に room.expiring を配るか（既定 30 分） */
  expiryWarningMs?: number;
  /** 管理鍵。未設定なら DELETE /api/admin/rooms/{roomId} は存在しない扱い（404）。MIN_ADMIN_KEY_LENGTH 文字以上 */
  adminKey?: string;
  /** 利用者 IP を信じる前段のヘッダ名。未設定 = 接続元アドレスだけ（ヘッダを信じるリスクは rate-limit.ts の clientIp を参照） */
  clientIpHeader?: string;
  /** IP ごとのレート制限。省略した項目は無効 */
  rateLimits?: { roomCreate?: RateLimitSpec; wsConnect?: RateLimitSpec; imageUpload?: RateLimitSpec };
  /** IPごと・プロセス全体の読込中upload上限。 */
  maxConcurrentImageUploads?: number;
  maxConcurrentImageUploadsPerIp?: number;
  /** 時計（レート制限と部屋の終了時刻に使う）。試験で差し替える */
  clock?: { now(): number };
  limits?: Partial<Limits>;
  /** WS の 1 メッセージ上限（バイト）。超えると 1009 で切断 */
  wsMaxMessageBytes?: number;
  /** WS コマンド上限（1 秒当たり平均） */
  wsMessagesPerSecond?: number;
  /** WS コマンドの瞬間バースト上限 */
  wsMessageBurst?: number;
  maxRoomStateBytes?: number;
  maxRoomCharacters?: number;
  maxRoomPieces?: number;
  maxRoomPanels?: number;
  maxRoomTabs?: number;
  maxRoomMessages?: number;
  maxCharacterExtBytes?: number;
  maxRoomParticipants?: number;
  /** JSON リクエストボディの上限（PUT /state 用。バイト） */
  maxJsonBytes?: number;
  /** 単独クライアント（index.html）のパス。GET / と GET /index.html でだけ配る（存在しなければ配信しない） */
  clientFile?: string;
  /** false なら clientFile があっても配らない（API のみ。/ は 404）。既定 true */
  serveClient?: boolean;
  /** 受け付ける画像の MIME。既定は protocol の 5 形式すべて */
  allowedImageTypes?: readonly string[];
  /** true なら宣言ではなく先頭バイトで形式を判定し、許可外・判定不能・宣言との不一致を拒否する。既定 false */
  verifyImageContent?: boolean;
  /** 満室・容量超過のエラー文に載せるセルフデプロイの案内先 */
  selfHostUrl?: string;
  scheduler?: Scheduler;
  /** WS の死活確認間隔（ms）。0 で無効（停滞切断の監視も止まる） */
  pingIntervalMs?: number;
  /**
   * WS の停滞切断の閾値（バイト）。送信待ち（bufferedAmount）がこれを超えたまま、死活確認 wsStallChecks 周期の間
   * 減らない接続は、pong を返していても terminate する。0 または省略 = 無効
   */
  wsStallBufferedBytes?: number;
  /** 停滞とみなす連続周期数（閾値超えを初めて見た周期は数えない）。既定 2 */
  wsStallChecks?: number;
  /** IP ごとの同時 WS 接続数。超過は Upgrade 前に 429 RATE_LIMITED。0 または省略 = 無制限 */
  maxWsConnectionsPerIp?: number;
  /** 部屋ごとの同時 WS 接続数（参加者上限とは別）。超過は Upgrade 前に 429 RATE_LIMITED。0 または省略 = 無制限 */
  maxWsConnectionsPerRoom?: number;
  /**
   * WS の初期 snapshot の送信待ちバイト予算（プロセス全体）。送り終えていない snapshot の合計がこれを超えるなら、
   * 新しい接続の snapshot を待たせる（SNAPSHOT_BUDGET_WAIT_MS 超で close 1013）。0 または省略 = 無制限
   */
  wsSnapshotBufferBudgetBytes?: number;
  /** GET /state（全状態の応答）を同時に送れる数（プロセス全体）。超過は 503 SERVER_FULL。0 または省略 = 無制限 */
  maxConcurrentStateResponses?: number;
  /** GET /state を同時に送れる数（クライアント IP ごと）。超過は 503 SERVER_FULL。0 または省略 = 無制限 */
  maxConcurrentStateResponsesPerIp?: number;
  /** GET /state の送出期限（ms）。書き終わらなければ socket を破棄する（タイマーは scheduler）。0 または省略 = 期限なし */
  stateResponseTimeoutMs?: number;
  log?: (msg: string, err?: unknown) => void;
}

export const DEFAULT_WS_MAX_MESSAGE_BYTES = 1024 * 1024;
export const DEFAULT_MAX_JSON_BYTES = 16 * 1024 * 1024;
/** 接続ごとの送信待ちがこれを超えたら遅すぎる受信者として切る */
const MAX_WS_BUFFERED = 16 * 1024 * 1024;
const SMALL_JSON_BYTES = 64 * 1024;
/** 管理鍵の最短の長さ（文字） */
export const MIN_ADMIN_KEY_LENGTH = 32;

const STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  NOT_DICE: 400,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_IMAGE: 415,
  SERVER_FULL: 503,
  STORAGE_FULL: 503,
  STATE_LIMIT: 413,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

class HttpError extends Error {
  readonly code: ErrorCode;
  readonly headers: Record<string, string>;
  constructor(code: ErrorCode, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.code = code;
    this.headers = headers;
  }
}

const CORS: Record<string, string> = {
  // 全応答に付ける（token 入りの URL を Referer で外へ漏らさない）。CORS の組と一緒に展開されるのでここに置く
  'Referrer-Policy': 'no-referrer',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag, Cache-Control, Retry-After',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...CORS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(text);
}
function sendError(res: ServerResponse, code: ErrorCode, message: string, extra: Record<string, string> = {}): void {
  sendJson(res, STATUS[code], { error: { code, message } }, extra);
}

/** ボディを上限つきで読む。超過は PAYLOAD_TOO_LARGE */
function readBody(req: IncomingMessage, limit: number, tooLarge?: string): Promise<Buffer> {
  const message = tooLarge ?? `body exceeds ${limit} bytes`;
  return new Promise((resolveBody, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      reject(new HttpError('PAYLOAD_TOO_LARGE', message));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        chunks.length = 0;
        req.removeAllListeners('data');
        req.resume();
        reject(new HttpError('PAYLOAD_TOO_LARGE', message));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
    req.on('aborted', () => reject(new HttpError('BAD_REQUEST', 'request body was interrupted')));
  });
}

function parseJson(buf: Buffer, emptyAsObject = false): unknown {
  if (buf.length === 0 && emptyAsObject) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError('BAD_REQUEST', 'invalid JSON body');
  }
}

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  /** auth != none のときの対象部屋・ロール */
  room: ServerRoom;
  role: Role;
  body: Buffer;
}
type Handler = (ctx: Ctx) => Promise<void> | void;

function parseRequestUrl(raw: string): URL {
  try {
    return new URL(raw, 'http://localhost');
  } catch (error) {
    if (error instanceof TypeError) throw new HttpError('BAD_REQUEST', 'malformed request URL');
    throw error;
  }
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    if (error instanceof URIError) throw new HttpError('BAD_REQUEST', 'malformed URL path encoding');
    throw error;
  }
}

function compilePath(path: string): { re: RegExp; names: string[] } {
  const names: string[] = [];
  const src = path
    .split('/')
    .map((seg) => {
      const m = /^\{(\w+)\}$/.exec(seg);
      if (!m) return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(m[1]!);
      return '([^/]+)';
    })
    .join('/');
  return { re: new RegExp(`^${src}$`), names };
}

export interface App {
  server: Server;
  registry: RoomRegistry;
  /** OpenAPI の operationId → ルーティング済みか（テストで ENDPOINTS と突き合わせる） */
  routes: ReadonlyArray<{ operationId: string; method: string; path: string }>;
  listen(port: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest();

const RATE_LABEL: Record<string, string> = {
  createRoom: '部屋の作成',
  connectWebSocket: '部屋への接続',
  uploadImage: '画像のアップロード',
};

/** 接続ごとの WS 送信超過がこの回数に達したら 1008 で切る */
const WS_VIOLATION_LIMIT = 3;
/** 前回の超過からこの時間（ms）超過が無ければ、超過回数を 0 に戻す */
const WS_VIOLATION_DECAY_MS = 10_000;
/** 停滞とみなす連続周期数の既定 */
export const DEFAULT_WS_STALL_CHECKS = 2;
/** 同時 WS 数の上限で断ったときの Retry-After（秒） */
const WS_CONCURRENCY_RETRY_AFTER_S = 5;
/** GET /state の同時数の上限で断ったときの Retry-After（秒） */
const STATE_BUSY_RETRY_AFTER_S = 1;

/** 停滞切断の判定用（接続ごと） */
interface StallState {
  /** 前回の監視で見た bufferedAmount。閾値以下なら undefined */
  last: number | undefined;
  /** 前回の監視から送信待ちに積んだバイト数 */
  queued: number;
  /** 減らなかった連続周期数 */
  count: number;
}

function rateLimitedError(operationId: string, retryAfterMs: number): HttpError {
  const secs = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return new HttpError('RATE_LIMITED', `${RATE_LABEL[operationId] ?? 'リクエスト'}の回数が多すぎます。${secs} 秒ほど待ってからやり直してください。`, { 'Retry-After': String(secs) });
}

export function createApp(opts: AppOptions = {}): App {
  if (opts.adminKey !== undefined && opts.adminKey.length < MIN_ADMIN_KEY_LENGTH) throw new Error(`adminKey must be at least ${MIN_ADMIN_KEY_LENGTH} characters`);
  const clock = opts.clock ?? { now: () => Date.now() };
  const adminHash = opts.adminKey ? sha256(opts.adminKey) : undefined;
  const limiters: Record<string, RateLimiter> = {};
  const maxConcurrentUploads = opts.maxConcurrentImageUploads ?? 8;
  const maxConcurrentUploadsPerIp = opts.maxConcurrentImageUploadsPerIp ?? 2;
  if (!Number.isInteger(maxConcurrentUploads) || maxConcurrentUploads < 1 || !Number.isInteger(maxConcurrentUploadsPerIp) || maxConcurrentUploadsPerIp < 1) {
    throw new Error('concurrent image upload limits must be positive integers');
  }
  let activeUploads = 0;
  const uploadsByIp = new Map<string, number>();
  const bump = (m: Map<string, number>, key: string, d: number) => {
    const n = (m.get(key) ?? 0) + d;
    if (n <= 0) m.delete(key);
    else m.set(key, n);
  };
  const maxStateResponses = opts.maxConcurrentStateResponses || Number.POSITIVE_INFINITY;
  const maxStateResponsesPerIp = opts.maxConcurrentStateResponsesPerIp || Number.POSITIVE_INFINITY;
  const stateTimeoutMs = opts.stateResponseTimeoutMs ?? 0;
  /** 送出中（書き終わっていない）の GET /state */
  let activeStateResponses = 0;
  const stateResponsesByIp = new Map<string, number>();
  for (const [op, spec] of [
    ['createRoom', opts.rateLimits?.roomCreate],
    ['connectWebSocket', opts.rateLimits?.wsConnect],
    ['uploadImage', opts.rateLimits?.imageUpload],
  ] as const) {
    if (spec && spec.max > 0) limiters[op] = new RateLimiter(spec, () => clock.now());
  }
  /** IP ごとの判定。超過なら HttpError(RATE_LIMITED) */
  const rateCheck = (operationId: string, req: IncomingMessage): void => {
    const lim = limiters[operationId];
    if (!lim) return;
    const d = lim.check(clientIp(req, opts.clientIpHeader));
    if (!d.ok) throw rateLimitedError(operationId, d.retryAfterMs);
  };
  const dice = opts.dice ?? new BcdiceRoller();
  const scheduler: Scheduler = opts.scheduler ?? {
    setTimeout: (fn, ms) => {
      const h = setTimeout(fn, ms);
      h.unref(); // 部屋の寿命タイマーだけでプロセスを生かさない（サーバ自体の listen が生かす）
      return h;
    },
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  };
  const registry = new RoomRegistry({
    dice,
    scheduler,
    clock,
    ...(opts.idleTtlMs !== undefined ? { idleTtlMs: opts.idleTtlMs } : {}),
    ...(opts.maxLifetimeMs !== undefined ? { maxLifetimeMs: opts.maxLifetimeMs } : {}),
    ...(opts.expiryWarningMs !== undefined ? { expiryWarningMs: opts.expiryWarningMs } : {}),
    ...(opts.limits ? { limits: opts.limits } : {}),
    ...(opts.selfHostUrl !== undefined ? { selfHostUrl: opts.selfHostUrl } : {}),
    ...(opts.maxRoomStateBytes !== undefined ? { maxRoomStateBytes: opts.maxRoomStateBytes } : {}),
    ...(opts.maxRoomCharacters !== undefined ? { maxRoomCharacters: opts.maxRoomCharacters } : {}),
    ...(opts.maxRoomPieces !== undefined ? { maxRoomPieces: opts.maxRoomPieces } : {}),
    ...(opts.maxRoomPanels !== undefined ? { maxRoomPanels: opts.maxRoomPanels } : {}),
    ...(opts.maxRoomTabs !== undefined ? { maxRoomTabs: opts.maxRoomTabs } : {}),
    ...(opts.maxRoomMessages !== undefined ? { maxRoomMessages: opts.maxRoomMessages } : {}),
    ...(opts.maxCharacterExtBytes !== undefined ? { maxCharacterExtBytes: opts.maxCharacterExtBytes } : {}),
    ...(opts.maxRoomParticipants !== undefined ? { maxRoomParticipants: opts.maxRoomParticipants } : {}),
    ...(opts.wsSnapshotBufferBudgetBytes !== undefined ? { snapshotBufferBudgetBytes: opts.wsSnapshotBufferBudgetBytes } : {}),
    ...(opts.log ? { log: opts.log } : {}),
  });
  const log = opts.log ?? ((m: string, e?: unknown) => console.error(`[server] ${m}`, e));
  const maxJson = opts.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
  const allowedImages = new Set((opts.allowedImageTypes ?? ENDPOINTS.find((e) => e.operationId === 'uploadImage')!.rawBody!.contentTypes).map((t) => t.toLowerCase()));
  const verifyImage = opts.verifyImageContent ?? false;
  const wsMax = opts.wsMaxMessageBytes ?? DEFAULT_WS_MAX_MESSAGE_BYTES;
  const clientFile = opts.serveClient !== false && opts.clientFile && existsSync(opts.clientFile) && statSync(opts.clientFile).isFile() ? resolve(opts.clientFile) : undefined;

  // ---- ハンドラ（キー = operationId。ENDPOINTS と 1 対 1 でなければ起動時に例外） ----
  const handlers: Record<string, Handler> = {
    createRoom: ({ res, body }) => {
      const parsed = CreateRoomRequestSchema.safeParse(parseJson(body, true));
      if (!parsed.success) throw new HttpError('BAD_REQUEST', zodMessage(parsed.error));
      const { name, system } = parsed.data;
      if (system !== undefined && !dice.hasSystem(system)) throw new HttpError('BAD_REQUEST', `unknown dice system: ${system}`);
      const sr = registry.create({ ...(name !== undefined ? { name } : {}), ...(system !== undefined ? { system } : {}) });
      sendJson(res, 200, { roomId: sr.id, tokens: sr.tokens });
    },
    getRoom: ({ res, room, role }) => {
      sendJson(res, 200, { room: room.room.roomInfo(), role, participants: room.participants(), ...(room.expiresAt !== undefined ? { expiresAt: room.expiresAt } : {}) });
    },
    deleteRoom: ({ res, params }) => {
      if (!registry.destroy(params.roomId!, CLOSE.ROOM_DESTROYED, 'room destroyed (admin)')) throw new HttpError('NOT_FOUND', 'room not found');
      sendJson(res, 200, { ok: true });
    },
    getState: ({ req, res, room }) => {
      // 全状態（public で最大 16 MiB）を応答ごとに文字列化するので、作る前に同時数で断る
      const ip = clientIp(req, opts.clientIpHeader);
      if (activeStateResponses >= maxStateResponses || (stateResponsesByIp.get(ip) ?? 0) >= maxStateResponsesPerIp) {
        throw new HttpError('SERVER_FULL', '状態の取得が混み合っています。少し待ってからやり直してください。', { 'Retry-After': String(STATE_BUSY_RETRY_AFTER_S) });
      }
      activeStateResponses++;
      bump(stateResponsesByIp, ip, 1);
      let done = false;
      let deadline: unknown;
      const release = () => {
        if (done) return;
        done = true;
        activeStateResponses--;
        bump(stateResponsesByIp, ip, -1);
        if (deadline !== undefined) scheduler.clearTimeout(deadline);
      };
      // finish = 全部を OS に渡し終えた（Node 側の保持は解ける）。close = 途中で切れた
      res.once('finish', release);
      res.once('close', release);
      if (stateTimeoutMs > 0) {
        deadline = scheduler.setTimeout(() => {
          deadline = undefined;
          if (!done) res.destroy();
        }, stateTimeoutMs);
      }
      sendJson(res, 200, room.room.exportState());
    },
    putState: async ({ res, room, role, body }) => {
      const json = parseJson(body);
      const r = await room.putState(role, json);
      if (!r.reply.ok) throw new HttpError(r.reply.error?.code ?? 'INTERNAL', r.reply.error?.message ?? 'failed');
      sendJson(res, 200, { ok: true });
    },
    uploadImage: ({ req, res, room, body }) => {
      const mime = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      const ep = ENDPOINTS.find((e) => e.operationId === 'uploadImage')!;
      if (!ep.rawBody!.contentTypes.includes(mime)) throw new HttpError('BAD_REQUEST', `unsupported Content-Type: ${mime || '(none)'}`);
      let stored = mime;
      if (verifyImage && body.length > 0) {
        const real = sniffImageType(body);
        if (!real) throw new HttpError('UNSUPPORTED_IMAGE', `画像として読み取れませんでした。${allowedLabel()}の画像を選んでください。`);
        if (!allowedImages.has(real)) throw new HttpError('UNSUPPORTED_IMAGE', `この形式（${IMAGE_LABEL[real] ?? real}）の画像は使えません。${allowedLabel()}の画像を選んでください。`);
        if (real !== mime) throw new HttpError('UNSUPPORTED_IMAGE', `ファイルの種類の申告（${IMAGE_LABEL[mime] ?? mime}）と中身（${IMAGE_LABEL[real] ?? real}）が一致しません。`);
        stored = real;
      } else if (!allowedImages.has(mime)) {
        throw new HttpError('UNSUPPORTED_IMAGE', `この形式（${IMAGE_LABEL[mime] ?? mime}）の画像は使えません。${allowedLabel()}の画像を選んでください。`);
      }
      const meta = room.putImage(body, stored);
      sendJson(res, 200, meta);
    },
    getImage: ({ req, res, params, room }) => {
      const hash = params.hash!;
      const img = /^[0-9a-f]{64}$/.test(hash) ? room.getImage(hash) : undefined;
      if (!img) throw new HttpError('NOT_FOUND', 'image not found');
      const etag = `"${hash}"`;
      const headers = {
        ...CORS,
        ETag: etag,
        // 認可つき応答なので共有キャッシュには載せない（ブラウザ・OBS の private キャッシュは効く）
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        // SVG 内のスクリプトを、直接開かれたときに動かさない
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'Cross-Origin-Resource-Policy': 'cross-origin',
      };
      const inm = req.headers['if-none-match'];
      if (inm && (inm === '*' || inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag))) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      res.writeHead(200, { ...headers, 'Content-Type': img.mime, 'Content-Length': img.bytes.length });
      res.end(req.method === 'HEAD' ? undefined : img.bytes);
    },
    listSystems: ({ res }) => {
      sendJson(res, 200, { systems: dice.listSystems() }, { 'Cache-Control': 'public, max-age=3600' });
    },
    // WebSocket は 'upgrade' イベントで処理する（通常の HTTP では 426）
    connectWebSocket: () => {
      throw new HttpError('BAD_REQUEST', 'WebSocket upgrade required');
    },
  };

  const compiled = ENDPOINTS.map((ep) => {
    const handler = handlers[ep.operationId];
    if (!handler) throw new Error(`no handler for ${ep.operationId}`);
    return { ep, handler, ...compilePath(ep.path) };
  });
  for (const id of Object.keys(handlers)) {
    if (!ENDPOINTS.some((e) => e.operationId === id)) throw new Error(`handler without endpoint: ${id}`);
  }

  const IMAGE_LABEL: Record<string, string> = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/gif': 'GIF', 'image/webp': 'WebP', 'image/svg+xml': 'SVG' };
  const allowedLabel = () => [...allowedImages].map((t) => IMAGE_LABEL[t] ?? t).join('・');

  // ADMIN_KEY が無いサーバでは管理操作を一覧から外す（パスの存在も示さない。他の未知のパスと同じ 404）
  const active = compiled.filter((c) => c.ep.auth !== 'admin' || adminHash !== undefined);

  function bodyLimit(ep: Endpoint): number {
    if (ep.rawBody) return registry.limits.maxImageBytes;
    return ep.operationId === 'createRoom' ? SMALL_JSON_BYTES : maxJson;
  }

  function bearer(req: IncomingMessage, url: URL, allowQuery: boolean): string | undefined {
    const h = req.headers.authorization;
    const m = h ? /^Bearer\s+(.+)$/i.exec(h) : null;
    if (m) return m[1]!.trim();
    return allowQuery ? (url.searchParams.get('token') ?? undefined) : undefined;
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = parseRequestUrl(req.url ?? '/');
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    const path = url.pathname;
    if (!path.startsWith('/api/')) return serveStatic(req, res, path, method);

    let pathMatched = false;
    for (const c of active) {
      const m = c.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      const effective = method === 'HEAD' ? 'GET' : method;
      if (effective.toLowerCase() !== c.ep.method) continue;
      const params: Record<string, string> = {};
      c.names.forEach((n, i) => (params[n] = decodePathSegment(m[i + 1]!)));

      rateCheck(c.ep.operationId, req); // 認証・ボディ読み込みより前（巨大な画像を読む前に断る）
      let room: ServerRoom | undefined;
      let role: Role | undefined;
      if (c.ep.auth === 'admin') {
        // 管理鍵は Authorization ヘッダだけ（クエリは受けない）。長さの違いも安全に比べるため、ハッシュ同士を定数時間で比較する
        const given = bearer(req, url, false);
        if (!given || !adminHash || !timingSafeEqual(sha256(given), adminHash)) throw new HttpError('UNAUTHORIZED', 'missing or invalid admin key');
      } else if (c.ep.auth !== 'none') {
        room = registry.get(params.roomId!);
        if (!room) throw new HttpError('NOT_FOUND', 'room not found');
        role = room.authenticate(bearer(req, url, c.ep.method === 'get'));
        if (!role) throw new HttpError('UNAUTHORIZED', 'missing or invalid token');
        if (!c.ep.auth.includes(role)) throw new HttpError('FORBIDDEN', `${role} cannot ${c.ep.operationId}`);
      }
      const isImageUpload = c.ep.operationId === 'uploadImage';
      let releaseReservation: (() => void) | undefined;
      let uploadIp: string | undefined;
      if (isImageUpload) {
        uploadIp = clientIp(req, opts.clientIpHeader);
        if (activeUploads >= maxConcurrentUploads || (uploadsByIp.get(uploadIp) ?? 0) >= maxConcurrentUploadsPerIp) {
          throw new HttpError('RATE_LIMITED', '画像の同時アップロード数が上限です。処理完了後に再試行してください。', { 'Retry-After': '1', Connection: 'close' });
        }
        activeUploads++;
        uploadsByIp.set(uploadIp, (uploadsByIp.get(uploadIp) ?? 0) + 1);
        try {
          const rawLength = req.headers['content-length'];
          const declared = typeof rawLength === 'string' && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined;
          if (declared !== undefined && (!Number.isSafeInteger(declared) || declared > registry.limits.maxImageBytes)) {
            throw new HttpError('PAYLOAD_TOO_LARGE', imageTooLargeMessage(registry.limits.maxImageBytes));
          }
          try {
            releaseReservation = registry.reserveUpload(room!, declared ?? registry.limits.maxImageBytes);
          } catch (error) {
            if (error instanceof RoomError) throw new HttpError(error.code, error.message, { Connection: 'close' });
            throw error;
          }
          const body = await readBody(req, bodyLimit(c.ep), imageTooLargeMessage(registry.limits.maxImageBytes));
          releaseReservation();
          releaseReservation = undefined;
          if (registry.get(room!.id) !== room || room!.isDestroyed) {
            throw new HttpError('NOT_FOUND', 'room not found');
          }
          await c.handler({ req, res, url, params, room: room as ServerRoom, role: role as Role, body });
        } finally {
          releaseReservation?.();
          activeUploads--;
          const remaining = (uploadsByIp.get(uploadIp) ?? 1) - 1;
          if (remaining === 0) uploadsByIp.delete(uploadIp);
          else uploadsByIp.set(uploadIp, remaining);
        }
        return;
      }
      const body = c.ep.body || c.ep.rawBody ? await readBody(req, bodyLimit(c.ep), c.ep.rawBody ? imageTooLargeMessage(registry.limits.maxImageBytes) : undefined) : Buffer.alloc(0);
      await c.handler({ req, res, url, params, room: room as ServerRoom, role: role as Role, body });
      return;
    }
    if (pathMatched) throw new HttpError('BAD_REQUEST', `method not allowed: ${method} ${path}`);
    throw new HttpError('NOT_FOUND', `no such endpoint: ${path}`);
  }

  /** 単独クライアントだけを配る。それ以外のパスは 404（ファイルは毎回読むので、差し替えても再起動不要） */
  function serveStatic(req: IncomingMessage, res: ServerResponse, path: string, method: string): void {
    if (!clientFile || (method !== 'GET' && method !== 'HEAD') || (path !== '/' && path !== '/index.html')) throw new HttpError('NOT_FOUND', 'not found');
    let size: number;
    try {
      size = statSync(clientFile).size;
    } catch {
      throw new HttpError('NOT_FOUND', 'not found');
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(clientFile).on('error', (e) => {
      log('static read failed', e);
      res.destroy(e);
    }).pipe(res);
  }

  const server = createServer((req, res) => {
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) {
        log('error after headers sent', e);
        res.destroy();
        return;
      }
      if (e instanceof HttpError || e instanceof RoomError) {
        // 大きすぎるボディは読み切らずに返すので接続を閉じる
        sendError(res, e.code, e.message, { ...(e instanceof HttpError ? e.headers : {}), ...(e.code === 'PAYLOAD_TOO_LARGE' ? { Connection: 'close' } : {}) });
        return;
      }
      log('unhandled error', e);
      sendError(res, 'INTERNAL', 'internal error');
    });
  });

  // ---- WebSocket ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: wsMax });
  wss.on('headers', (headers) => headers.push('Referrer-Policy: no-referrer'));
  const wsRe = compilePath('/api/rooms/{roomId}/ws').re;
  const sockets = new Set<WebSocket>();
  const aliveness = new WeakMap<WebSocket, boolean>();
  const stallBytes = opts.wsStallBufferedBytes ?? 0;
  const stallChecks = opts.wsStallChecks ?? DEFAULT_WS_STALL_CHECKS;
  if (stallBytes > 0 && !(Number.isInteger(stallChecks) && stallChecks >= 1)) throw new Error('wsStallChecks must be a positive integer when wsStallBufferedBytes > 0');
  const stalls = new WeakMap<WebSocket, StallState>();
  const maxWsPerIp = opts.maxWsConnectionsPerIp || Number.POSITIVE_INFINITY;
  const maxWsPerRoom = opts.maxWsConnectionsPerRoom || Number.POSITIVE_INFINITY;
  /** 開いている（Upgrade 処理中を含む）WS の数。socket が閉じたら減らす */
  const wsByIp = new Map<string, number>();
  const wsByRoom = new Map<string, number>();

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const url = parseRequestUrl(req.url ?? '/');
      const m = wsRe.exec(url.pathname);
      if (!m) {
        socket.end('HTTP/1.1 404 Not Found\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n');
        return;
      }
      rateCheck('connectWebSocket', req); // upgrade の前に断る（429 を普通の HTTP 応答で返す）
      const roomId = decodePathSegment(m[1]!);
      const ip = clientIp(req, opts.clientIpHeader);
      if ((wsByIp.get(ip) ?? 0) >= maxWsPerIp) {
        throw new HttpError('RATE_LIMITED', `この接続元からの同時接続数が上限（${maxWsPerIp} 本）です。使っていないタブを閉じてからやり直してください。`, { 'Retry-After': String(WS_CONCURRENCY_RETRY_AFTER_S) });
      }
      if ((wsByRoom.get(roomId) ?? 0) >= maxWsPerRoom) {
        throw new HttpError('RATE_LIMITED', `この部屋の同時接続数が上限（${maxWsPerRoom} 本）です。しばらくしてからやり直してください。`, { 'Retry-After': String(WS_CONCURRENCY_RETRY_AFTER_S) });
      }
      bump(wsByIp, ip, 1);
      bump(wsByRoom, roomId, 1);
      socket.once('close', () => {
        bump(wsByIp, ip, -1);
        bump(wsByRoom, roomId, -1);
      });
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, roomId, url));
    } catch (error) {
      if (error instanceof HttpError) {
        const status = STATUS[error.code];
        const reason = status === 400 ? 'Bad Request' : status === 429 ? 'Too Many Requests' : 'Request Rejected';
        const body = JSON.stringify({ error: { code: error.code, message: error.message } });
        const headers = Object.entries(error.headers).map(([key, value]) => `${key}: ${value}\r\n`).join('');
        const expose = error.headers['Retry-After'] ? 'Access-Control-Expose-Headers: Retry-After\r\n' : '';
        socket.end(`HTTP/1.1 ${status} ${reason}\r\n${headers}${expose}Access-Control-Allow-Origin: *\r\nReferrer-Policy: no-referrer\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n${body}`);
        return;
      }
      log('unhandled upgrade error', error);
      socket.destroy();
    }
  });
  function onConnection(ws: WebSocket, roomId: string, url: URL): void {
    const room = registry.get(roomId);
    if (!room) return void ws.close(CLOSE.ROOM_NOT_FOUND, 'room not found');
    const role = room.authenticate(url.searchParams.get('token'));
    if (!role) return void ws.close(CLOSE.UNAUTHORIZED, 'invalid token');

    sockets.add(ws);
    aliveness.set(ws, true);
    ws.on('pong', () => aliveness.set(ws, true));
    const stall: StallState = { last: undefined, queued: 0, count: 0 };
    stalls.set(ws, stall);
    const conn: Connection = {
      send: (text, onFlushed) => {
        if (ws.readyState !== ws.OPEN) return void onFlushed?.();
        if (ws.bufferedAmount > MAX_WS_BUFFERED) {
          ws.close(CLOSE.TRY_AGAIN_LATER, 'slow consumer');
          return void onFlushed?.();
        }
        const before = ws.bufferedAmount;
        // ws の callback は socket への書き込みが終わった（OS に渡した）か、失敗・破棄で捨てられたときに呼ばれる
        ws.send(text, onFlushed ? () => onFlushed() : undefined);
        // OS に渡せず送信待ちに残った分。停滞判定で「積んだ分を差し引いても減っていない」を見るのに使う
        stall.queued += Math.max(0, ws.bufferedAmount - before);
      },
      close: (code, reason) => ws.close(code, reason),
    };
    const wsRate = opts.wsMessagesPerSecond ?? 0;
    const wsBurst = opts.wsMessageBurst ?? 0;
    let tokens = wsBurst;
    let refilledAt = clock.now();
    let violations = 0;
    let lastViolationAt = 0;
    ws.on('message', (data, isBinary) => {
      const now = clock.now();
      tokens = Math.min(wsBurst, tokens + (now - refilledAt) * wsRate / 1000);
      refilledAt = now;
      if (wsRate > 0 && tokens < 1) {
        conn.send(JSON.stringify({ type: 'reply', ok: false, error: { code: 'RATE_LIMITED', message: 'WebSocket送信頻度の上限を超えました。' } }));
        if (violations > 0 && now - lastViolationAt >= WS_VIOLATION_DECAY_MS) violations = 0;
        lastViolationAt = now;
        if (++violations >= WS_VIOLATION_LIMIT) ws.close(1008, 'message rate exceeded');
        return;
      }
      if (wsRate > 0) tokens -= 1;
      if (isBinary) {
        conn.send(JSON.stringify({ type: 'reply', ok: false, error: { code: 'BAD_REQUEST', message: 'binary messages are not supported' } }));
        return;
      }
      void room.receive(conn, data.toString('utf8'));
    });
    ws.on('close', () => {
      sockets.delete(ws);
      room.disconnect(conn);
    });
    ws.on('error', (e) => {
      // 上限超過は ws が 1009 で閉じる通常動作なのでログしない
      if ((e as { code?: string }).code !== 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') log('ws error', e);
    });
    const name = url.searchParams.get('name') ?? undefined;
    const pid = url.searchParams.get('pid') ?? undefined;
    room.connect(conn, role, { ...(name ? { name } : {}), ...(pid ? { participantId: pid } : {}) });
  }

  /**
   * 停滞判定（死活確認の周期ごとに 1 回）。送信待ちが閾値を超えていて、前回から（新しく積んだ分を差し引いても）
   * 減っていなければ 1 周期と数える。読まずに一方的な pong だけ返す受信者を、pong に関係なく切るため
   */
  function stalled(ws: WebSocket): boolean {
    const st = stalls.get(ws);
    if (!st || stallBytes <= 0) return false;
    const now = ws.bufferedAmount;
    const queued = st.queued;
    st.queued = 0;
    if (now <= stallBytes) {
      st.last = undefined;
      st.count = 0;
      return false;
    }
    const drained = st.last === undefined ? 1 : st.last + queued - now;
    st.count = drained > 0 ? 0 : st.count + 1;
    st.last = now;
    return st.count >= stallChecks;
  }

  const pingMs = opts.pingIntervalMs ?? 30_000;
  const pinger =
    pingMs > 0
      ? setInterval(() => {
          for (const ws of sockets) {
            if (stalled(ws)) {
              ws.terminate();
              continue;
            }
            if (aliveness.get(ws) === false) {
              ws.terminate();
              continue;
            }
            aliveness.set(ws, false);
            ws.ping();
          }
        }, pingMs)
      : undefined;
  pinger?.unref();
  // IP ごとの記録の掃除（満タンに戻ったものを捨てる）。無効なら張らない
  const limiterList = Object.values(limiters);
  const sweeper = limiterList.length > 0 ? setInterval(() => limiterList.forEach((l) => l.sweep()), 60_000) : undefined;
  sweeper?.unref();

  return {
    server,
    registry,
    routes: compiled.map((c) => ({ operationId: c.ep.operationId, method: c.ep.method, path: c.ep.path })),
    listen: (port, host = '0.0.0.0') =>
      new Promise((resolveListen, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address();
          resolveListen(typeof addr === 'object' && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise((resolveClose) => {
        if (pinger) clearInterval(pinger);
        if (sweeper) clearInterval(sweeper);
        registry.shutdown(); // 全 WS を 1001 で close
        for (const ws of sockets) ws.terminate();
        wss.close();
        server.close(() => resolveClose());
        server.closeAllConnections();
      }),
  };
}

function zodMessage(e: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  return e.issues.map((i) => `${i.path.join('.')} ${i.message}`.trim()).join('; ');
}
