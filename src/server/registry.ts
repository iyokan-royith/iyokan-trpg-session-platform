/**
 * 部屋の管理（トークン・接続・画像・寿命）。ネットワーク（ws/http）には依存しない。
 * タイマーと送信は `Scheduler` / `Connection` として外から注入する
 * （別の実行環境へ移すときは、タイマーと WebSocket をこの形に合わせて差し替える）。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Room, RoomError } from '../core/index.ts';
import type { Clock, DiceRoller, HandleResult } from '../core/index.ts';
import { ROOM_STATE_LIMITS } from '../protocol/index.ts';
import type { ImageMeta, Reply, Role, ServerMessage } from '../protocol/index.ts';

// ---- 抽象 ----
export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
/** 1 本の接続（ws の WebSocket など）への出口 */
export interface Connection {
  /**
   * onFlushed を渡されたら、text が送信待ちから出たとき（OS に渡し終えた・送れずに捨てた）に 1 回呼ぶ。
   * 呼ばない実装でも、接続が切れた（disconnect）時点で snapshot の予算は返る
   */
  send(text: string, onFlushed?: () => void): void;
  close(code: number, reason: string): void;
}
export interface DiceService extends DiceRoller {
  hasSystem(id: string): boolean;
}

/** WS の close コード（4000 番台はアプリ用） */
export const CLOSE = {
  /** サーバ停止 */
  GOING_AWAY: 1001,
  /** 1 メッセージが WS_MAX_MESSAGE_BYTES 超（ws ライブラリが自動で使う） */
  TOO_BIG: 1009,
  /**
   * 後でやり直してほしい（Try Again Later）。reason で区別する:
   * "slow consumer" = 送信待ちが溜まりすぎた / "snapshot send budget exhausted" = 初期 snapshot の送信待ち予算が SNAPSHOT_BUDGET_WAIT_MS 空かなかった
   */
  TRY_AGAIN_LATER: 1013,
  /** トークンが無効 */
  UNAUTHORIZED: 4401,
  /** 部屋が存在しない */
  ROOM_NOT_FOUND: 4404,
  /**
   * 部屋が破棄された。reason 文字列で理由を区別する:
   * "room destroyed (idle)" = 空になって ROOM_IDLE_TTL_MS 経過 / "room destroyed (expired)" = 作成から ROOM_MAX_LIFETIME_MS /
   * "room destroyed (admin)" = 運営者の削除 / "room destroyed" = その他（registry.destroy の既定）
   */
  ROOM_DESTROYED: 4410,
  /** 参加者履歴上限 */
  PARTICIPANT_LIMIT: 4429,
} as const;

export interface Limits {
  /** 画像 1 枚の上限（バイト） */
  maxImageBytes: number;
  /** 部屋あたりの画像合計の上限（バイト） */
  maxRoomImageBytes: number;
  /** 全部屋の画像合計の上限（バイト）。Infinity で無制限 */
  maxTotalImageBytes: number;
  /** 同時に存在できる部屋数の上限。Infinity で無制限 */
  maxRooms: number;
  /** 1部屋で保持する画像 metadata 件数 */
  maxRoomImages: number;
  /** 全部屋で保持する画像 metadata 件数 */
  maxTotalImages: number;
}
export const DEFAULT_LIMITS: Limits = {
  maxImageBytes: 20 * 1024 * 1024,
  maxRoomImageBytes: 200 * 1024 * 1024,
  maxTotalImageBytes: Number.POSITIVE_INFINITY,
  maxRooms: Number.POSITIVE_INFINITY,
  maxRoomImages: 1000,
  maxTotalImages: 20_000,
};
export const DEFAULT_SELF_HOST_URL = 'https://github.com/iyokan-royith/iyokan-trpg-session-platform';

const mib = (n: number) => `${Math.round((n / 1024 / 1024) * 10) / 10} MiB`;
export const DEFAULT_IDLE_TTL_MS = 30 * 60 * 1000;
/** 終了予告の既定（終了の 30 分前） */
export const DEFAULT_EXPIRY_WARNING_MS = 30 * 60 * 1000;

export interface RegistryDeps {
  dice: DiceService;
  scheduler: Scheduler;
  clock: Clock;
  idleTtlMs?: number;
  /** 作成からの強制終了までの時間（ms）。0 または省略 = 無期限 */
  maxLifetimeMs?: number;
  /** 強制終了の何 ms 前に room.expiring を配るか（既定 30 分。maxLifetimeMs が 0 なら使わない）。寿命より長ければ作成直後に配る */
  expiryWarningMs?: number;
  limits?: Partial<Limits>;
  /** 満室・容量超過のエラー文に載せる、セルフデプロイの案内先 */
  selfHostUrl?: string;
  maxRoomStateBytes?: number;
  maxRoomCharacters?: number;
  maxRoomPieces?: number;
  maxRoomPanels?: number;
  maxRoomTabs?: number;
  maxRoomMessages?: number;
  maxCharacterExtBytes?: number;
  maxRoomParticipants?: number;
  /** 初期 snapshot の送信待ちバイト予算（プロセス全体）。0 または省略 = 無制限（待たせない） */
  snapshotBufferBudgetBytes?: number;
  /** ID（room id / participant id / message id…）と招待トークンの生成。テストで差し替え可 */
  randomId?: () => string;
  randomToken?: () => string;
  log?: (msg: string, err?: unknown) => void;
}

export const imageTooLargeMessage = (max: number) => `画像が大きすぎます（1 枚 ${mib(max)} まで）。`;

/** 初期 snapshot を送り出す順番を待てる時間の上限（ms）。超えたら close 1013（TRY_AGAIN_LATER） */
export const SNAPSHOT_BUDGET_WAIT_MS = 10_000;

interface BudgetWaiter {
  bytes: number;
  grant: (release: () => void) => void;
  timer: unknown;
}

/**
 * 初期 snapshot の「送信待ちバイト数」のプロセス全体の予算。snapshot は全状態（public で最大 16 MiB）を文字列化して送るため、
 * 読まない受信者が多いと文字列・Buffer・送信待ちがそのまま積み上がる。予約した分は送り終えたとき・接続が切れたときに返す。
 * 収まらない要求は先着順に待たせ、待ちが SNAPSHOT_BUDGET_WAIT_MS を超えたら諦めさせる。
 * ほかに送信待ちが無ければ、予算より大きい 1 件も通す（永久に待たせない）
 */
export class SnapshotSendBudget {
  readonly budgetBytes: number;
  private readonly scheduler: Scheduler;
  private used = 0;
  private holders = 0;
  private readonly queue: BudgetWaiter[] = [];

  constructor(budgetBytes: number, scheduler: Scheduler) {
    this.budgetBytes = budgetBytes;
    this.scheduler = scheduler;
  }

  /** 予約中（送信待ち）のバイト数 */
  get pendingBytes(): number {
    return this.used;
  }
  /** 待っている要求の数 */
  get waiting(): number {
    return this.queue.length;
  }

  /**
   * bytes を予約する。収まれば（その場で、または空いた時に）grant(release) を呼ぶ。release は何度呼んでも 1 回分だけ返す。
   * 待ちが SNAPSHOT_BUDGET_WAIT_MS を超えたら timedOut() を呼ぶ。戻り値は待ちの取り消し（許可・期限切れの後は何もしない）
   */
  acquire(bytes: number, grant: (release: () => void) => void, timedOut: () => void): () => void {
    if (this.queue.length === 0 && this.fits(bytes)) {
      this.grantNow(bytes, grant);
      return () => undefined;
    }
    const w: BudgetWaiter = { bytes, grant, timer: undefined };
    w.timer = this.scheduler.setTimeout(() => {
      if (!this.remove(w)) return;
      timedOut();
      this.pump();
    }, SNAPSHOT_BUDGET_WAIT_MS);
    this.queue.push(w);
    return () => {
      if (!this.remove(w)) return;
      this.scheduler.clearTimeout(w.timer);
      this.pump();
    };
  }

  private fits(bytes: number): boolean {
    return this.holders === 0 || this.used + bytes <= this.budgetBytes;
  }
  private grantNow(bytes: number, grant: (release: () => void) => void): void {
    this.used += bytes;
    this.holders++;
    let released = false;
    grant(() => {
      if (released) return;
      released = true;
      this.used -= bytes;
      this.holders--;
      this.pump();
    });
  }
  private remove(w: BudgetWaiter): boolean {
    const i = this.queue.indexOf(w);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    return true;
  }
  /** 先頭から、収まる限り許可する（先着順。先頭が収まらなければ後ろも待つ） */
  private pump(): void {
    while (this.queue.length > 0 && this.fits(this.queue[0]!.bytes)) {
      const w = this.queue.shift()!;
      this.scheduler.clearTimeout(w.timer);
      this.grantNow(w.bytes, w.grant);
    }
  }
}

const b64 = (n: number) => randomBytes(n).toString('base64url');

export interface Tokens {
  gm: string;
  pl: string;
  spectator: string;
}

const DEFAULT_NAMES: Record<Role, string> = { gm: 'GM', pl: 'PL', spectator: '観戦' };

export interface UploadReservation { bytes: number; released: boolean; slots: number }

export class ServerRoom {
  readonly id: string;
  readonly room: Room;
  readonly tokens: Tokens;
  private readonly conns = new Map<Connection, string>(); // 接続 → participant id
  /** snapshot の予算を待っている（まだ参加者でない）接続 → 待ちの取り消し */
  private readonly admitting = new Map<Connection, () => void>();
  /** snapshot を送り終えていない接続 → 予算の返却 */
  private readonly unflushed = new Map<Connection, () => void>();
  private readonly images = new Map<string, { mime: string; bytes: Buffer }>();
  private imageBytes = 0;
  reservedImageBytes = 0;
  reservedImageSlots = 0;
  private readonly uploadReservations = new Set<UploadReservation>();
  private readonly stateImageReservations = new Set<() => void>();
  private idleTimer: unknown;
  private lifetimeTimer: unknown;
  private warningTimer: unknown;
  /** 強制終了の時刻（epoch ms）。無期限なら undefined */
  readonly expiresAt: number | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  private destroyed = false;

  private readonly reg: RoomRegistry;

  constructor(reg: RoomRegistry, id: string, room: Room, tokens: Tokens) {
    this.reg = reg;
    this.id = id;
    this.room = room;
    this.tokens = tokens;
    this.expiresAt = reg.maxLifetimeMs > 0 ? reg.now() + reg.maxLifetimeMs : undefined;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }
  get connectionCount(): number {
    return this.conns.size;
  }

  /** トークンからロールを引く（定数時間比較）。無効なら undefined */
  authenticate(token: string | undefined | null): Role | undefined {
    if (!token) return undefined;
    const given = Buffer.from(token);
    let found: Role | undefined;
    for (const role of ['gm', 'pl', 'spectator'] as const) {
      const want = Buffer.from(this.tokens[role]);
      if (want.length === given.length && timingSafeEqual(want, given)) found = role;
    }
    return found;
  }

  /** serialize: 同じ部屋への処理を 1 つずつ行い、seq 順に配る */
  private enqueue<T>(fn: () => Promise<T> | T): Promise<T> {
    const r = this.chain.then(fn);
    this.chain = r.catch(() => undefined);
    return r;
  }

  // ---- 接続 ----
  /**
   * 認証済みの接続を登録し、本人に snapshot、他の接続に participant.joined を送る。
   * snapshot の予算（registry.snapshotBudget）があれば、収まるまで参加させずに待たせ、待ちきれなければ close 1013
   */
  connect(conn: Connection, role: Role, opts: { name?: string; participantId?: string } = {}): void {
    if (this.destroyed) {
      conn.close(CLOSE.ROOM_DESTROYED, 'room destroyed');
      return;
    }
    const budget = this.reg.snapshotBudget;
    if (!budget) {
      this.join(conn, role, opts);
      return;
    }
    let settled = false;
    const cancel = budget.acquire(
      this.room.stateByteLength,
      (release) => {
        settled = true;
        this.admitting.delete(conn);
        // 破棄の途中（ほかの待ちの取り消しで順番が来た）なら参加させない。接続は destroy が閉じる
        if (this.destroyed) return void release();
        this.unflushed.set(conn, release);
        this.join(conn, role, opts, () => {
          if (this.unflushed.get(conn) === release) this.unflushed.delete(conn);
          release();
        });
      },
      () => {
        settled = true;
        this.admitting.delete(conn);
        conn.close(CLOSE.TRY_AGAIN_LATER, 'snapshot send budget exhausted');
      },
    );
    if (!settled) this.admitting.set(conn, cancel);
  }

  /** 参加させて snapshot を送る。onFlushed は snapshot が送信待ちから出たとき（送らなかったときはその場で）呼ぶ */
  private join(conn: Connection, role: Role, opts: { name?: string; participantId?: string }, onFlushed?: () => void): void {
    // 再接続: 既存の participant かつロールが同じときだけ id を引き継ぐ（別ロールの id は使わせない）
    const prev = opts.participantId ? this.room.getParticipant(opts.participantId) : undefined;
    const id = prev && prev.role === role ? prev.id : undefined;
    const name = opts.name?.trim() || (prev && prev.role === role ? prev.name : '') || DEFAULT_NAMES[role];
    let joined: ReturnType<Room['join']>;
    try {
      joined = this.room.join({ role, name, ...(id ? { id } : {}) });
    } catch (error) {
      onFlushed?.(); // snapshot は送らない
      if (error instanceof RoomError && error.code === 'STATE_LIMIT') {
        this.sendTo(conn, { type: 'reply', ok: false, error: { code: error.code, message: error.message } });
        conn.close(CLOSE.PARTICIPANT_LIMIT, 'participant history limit reached');
        return;
      }
      throw error;
    }
    this.cancelIdle();
    const { participant, events, snapshot } = joined;
    this.conns.set(conn, participant.id);
    this.sendTo(conn, this.expiresAt !== undefined ? { ...snapshot, expiresAt: this.expiresAt } : snapshot, onFlushed);
    for (const e of events) this.broadcast(e, conn);
  }

  disconnect(conn: Connection): void {
    // snapshot の予算: 待っている接続は待ち列から外し、送り終えていない接続の分は返す（切れた接続の分を持ち続けない）
    const cancel = this.admitting.get(conn);
    if (cancel) {
      this.admitting.delete(conn);
      cancel();
    }
    const release = this.unflushed.get(conn);
    if (release) {
      this.unflushed.delete(conn);
      release();
    }
    const pid = this.conns.get(conn);
    if (pid === undefined) return;
    this.conns.delete(conn);
    if (this.destroyed) return;
    // 同じ participant の接続が他に残っていれば離脱扱いにしない
    for (const other of this.conns.values()) if (other === pid) return;
    void this.enqueue(() => {
      if (this.destroyed || this.reg.get(this.id) !== this) return;
      // キュー待機中に同じ participant が再接続していたら離脱扱いにしない
      for (const other of this.conns.values()) if (other === pid) return;
      for (const e of this.room.leave(pid)) this.broadcast(e);
      if (this.room.connectedCount() === 0) this.startIdle();
    }).catch((e) => this.reg.log('leave failed', e));
  }

  /** WS で受けたテキスト 1 件を処理する */
  receive(conn: Connection, data: string): Promise<void> {
    return this.enqueue(async () => {
      const pid = this.conns.get(conn);
      if (pid === undefined) return;
      let json: unknown;
      try {
        json = JSON.parse(data);
      } catch {
        this.sendTo(conn, { type: 'reply', ok: false, error: { code: 'BAD_REQUEST', message: 'invalid JSON' } });
        return;
      }
      const bad = this.precheck(json);
      if (bad) {
        this.sendTo(conn, bad);
        return;
      }
      const { events, reply } = await this.room.handle(pid, json);
      this.sendTo(conn, reply);
      for (const e of events) this.broadcast(e);
    }).catch((e) => this.reg.log('receive failed', e));
  }

  /** コア前の検査: 存在しないダイスシステムの指定は BAD_REQUEST */
  private precheck(json: unknown): Reply | undefined {
    const m = json as { type?: unknown; reqId?: unknown; patch?: { system?: unknown } } | null;
    if (m && m.type === 'room.update' && typeof m.patch?.system === 'string' && !this.reg.dice.hasSystem(m.patch.system)) {
      return {
        type: 'reply',
        ...(typeof m.reqId === 'string' ? { reqId: m.reqId } : {}),
        ok: false,
        error: { code: 'BAD_REQUEST', message: `unknown dice system: ${m.patch.system}` },
      };
    }
    return undefined;
  }

  // ---- REST から使う操作 ----
  /** PUT /state。events は接続中の全員に配る */
  putState(role: Role, body: unknown): Promise<HandleResult> {
    const images = (body as { images?: unknown } | null)?.images;
    const requested = Array.isArray(images) ? images.length : 0;
    const additional = Math.max(0, requested - this.room.imageMetadataCount);
    const releaseSlots = this.reg.reserveStateImageSlots(this, additional);
    return this.enqueue(() => {
      try {
        if (this.destroyed || this.reg.get(this.id) !== this) {
          throw new RoomError('NOT_FOUND', 'room not found');
        }
        const before = this.room.imageMetadataCount;
        const sys = (body as { room?: { system?: unknown } } | null)?.room?.system;
        if (typeof sys === 'string' && !this.reg.dice.hasSystem(sys)) {
          return {
            events: [],
            reply: { type: 'reply', ok: false, error: { code: 'BAD_REQUEST', message: `unknown dice system: ${sys}` } },
          } satisfies HandleResult;
        }
        const r = this.room.replaceState({ role }, body);
        if (r.reply.ok) {
          const after = this.room.imageMetadataCount;
          releaseSlots();
          this.reg.recordImageMetadata(after - before);
        }
        for (const e of r.events) this.broadcast(e);
        return r;
      } finally {
        releaseSlots();
      }
    });
  }

  participants() {
    return this.room.listParticipants();
  }

  /** 画像を保存して sha256 を返す。上限超過は RoomError(PAYLOAD_TOO_LARGE) */
  putImage(bytes: Buffer, mime: string): ImageMeta {
    if (this.destroyed || this.reg.get(this.id) !== this) throw new RoomError('NOT_FOUND', 'room not found');
    const { maxImageBytes, maxRoomImageBytes } = this.reg.limits;
    if (bytes.length === 0) throw new RoomError('BAD_REQUEST', 'empty image');
    if (bytes.length > maxImageBytes) throw new RoomError('PAYLOAD_TOO_LARGE', imageTooLargeMessage(maxImageBytes));
    const hash = createHash('sha256').update(bytes).digest('hex');
    const meta: ImageMeta = { hash, mime, size: bytes.length };
    const isNew = !this.images.has(hash);
    if (isNew) {
      if (this.imageBytes + bytes.length > maxRoomImageBytes) {
        throw new RoomError('PAYLOAD_TOO_LARGE', `この部屋の画像の合計が上限（${mib(maxRoomImageBytes)}）を超えます。使っていない画像は部屋に残るため、新しい部屋を作り直してください。`);
      }
      this.reg.assertImageBytesAvailable(bytes.length);
    }
    const isNewMetadata = !this.room.hasImageMetadata(hash);
    if (isNewMetadata && (this.room.imageMetadataCount >= this.reg.limits.maxRoomImages || this.reg.totalImageMetadataCountForRegistry >= this.reg.limits.maxTotalImages)) {
      throw new RoomError('STORAGE_FULL', `サーバ全体または部屋の画像メタデータ件数上限に達しました。`);
    }
    this.room.registerImage(meta);
    if (isNewMetadata) this.reg.recordImageMetadata(1);
    if (isNew) {
      this.reg.reserveImageBytes(bytes.length);
      this.images.set(hash, { mime, bytes });
      this.imageBytes += bytes.length;
    }
    return meta;
  }

  getImage(hash: string): { mime: string; bytes: Buffer } | undefined {
    return this.images.get(hash);
  }
  get storedImageBytes(): number {
    return this.imageBytes;
  }

  addUploadReservation(reservation: UploadReservation): void {
    this.uploadReservations.add(reservation);
    this.reservedImageBytes += reservation.bytes;
    this.reservedImageSlots += reservation.slots;
  }
  releaseUploadReservation(reservation: UploadReservation): void {
    if (!this.uploadReservations.delete(reservation)) return;
    this.reservedImageBytes -= reservation.bytes;
    this.reservedImageSlots -= reservation.slots;
  }
  reserveImageMetadataSlots(count: number): () => void {
    this.reservedImageSlots += count;
    const release = () => {
      if (this.stateImageReservations.delete(release)) {
        this.reservedImageSlots -= count;
        this.reg.releaseStateImageSlots(count);
      }
    };
    this.stateImageReservations.add(release);
    return release;
  }
  releaseStateImageReservations(): void {
    for (const release of [...this.stateImageReservations]) release();
  }
  uploadReservationsForRegistry(): readonly UploadReservation[] {
    return [...this.uploadReservations];
  }

  // ---- 寿命 ----
  private startIdle(): void {
    this.cancelIdle();
    this.idleTimer = this.reg.scheduler.setTimeout(() => {
      this.idleTimer = undefined;
      // タイマーが走る時点で接続が無いことだけ確かめる（取り消しの取りこぼし対策）
      if (this.conns.size === 0) this.reg.destroy(this.id, CLOSE.ROOM_DESTROYED, 'room destroyed (idle)');
    }, this.reg.idleTtlMs);
  }
  /** 作成直後（誰も接続していない）の寿命開始 */
  startIdleTimer(): void {
    this.startIdle();
  }
  private cancelIdle(): void {
    if (this.idleTimer !== undefined) this.reg.scheduler.clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  /** 作成直後に呼ぶ: 強制終了と終了予告のタイマーを張る（無期限なら何もしない） */
  startLifetime(): void {
    const max = this.reg.maxLifetimeMs;
    if (this.expiresAt === undefined) return;
    const expiresAt = this.expiresAt;
    this.lifetimeTimer = this.reg.scheduler.setTimeout(() => {
      this.lifetimeTimer = undefined;
      this.reg.destroy(this.id, CLOSE.ROOM_DESTROYED, 'room destroyed (expired)');
    }, max);
    const warnAfter = Math.max(0, max - this.reg.expiryWarningMs);
    this.warningTimer = this.reg.scheduler.setTimeout(() => {
      this.warningTimer = undefined;
      void this.enqueue(() => {
        if (this.destroyed || this.reg.get(this.id) !== this) return;
        for (const e of this.room.announce({ type: 'room.expiring', expiresAt })) this.broadcast(e);
      }).catch((e) => this.reg.log('expiry warning failed', e));
    }, warnAfter);
  }

  /** 破棄: タイマー停止・全接続を close・画像を解放 */
  destroy(code: number, reason: string): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelIdle();
    if (this.lifetimeTimer !== undefined) this.reg.scheduler.clearTimeout(this.lifetimeTimer);
    if (this.warningTimer !== undefined) this.reg.scheduler.clearTimeout(this.warningTimer);
    this.lifetimeTimer = undefined;
    this.warningTimer = undefined;
    // snapshot の予算を待っている接続は待ちを取り消して同じコードで閉じる（送信待ちの分は、送り終えるか切れたときに返す）
    const conns = [...this.conns.keys(), ...this.admitting.keys()];
    for (const cancel of this.admitting.values()) cancel();
    this.admitting.clear();
    this.conns.clear();
    for (const c of conns) {
      try {
        c.close(code, reason);
      } catch (e) {
        this.reg.log('close failed', e);
      }
    }
    this.images.clear();
    this.imageBytes = 0;
    this.reg.releaseRoomUploads(this);
    this.releaseStateImageReservations();
  }

  // ---- 送信 ----
  private sendTo(conn: Connection, msg: ServerMessage, onFlushed?: () => void): void {
    try {
      conn.send(JSON.stringify(msg), onFlushed);
    } catch (e) {
      onFlushed?.();
      this.reg.log('send failed', e);
    }
  }
  private broadcast(msg: ServerMessage, except?: Connection): void {
    const text = JSON.stringify(msg);
    for (const c of this.conns.keys()) {
      if (c === except) continue;
      try {
        c.send(text);
      } catch (e) {
        this.reg.log('send failed', e);
      }
    }
  }
}

export class RoomRegistry {
  readonly dice: DiceService;
  readonly scheduler: Scheduler;
  readonly limits: Limits;
  readonly idleTtlMs: number;
  readonly maxLifetimeMs: number;
  readonly expiryWarningMs: number;
  readonly maxRoomStateBytes: number;
  readonly maxRoomCharacters: number;
  readonly maxRoomPieces: number;
  readonly maxRoomPanels: number;
  readonly maxRoomTabs: number;
  readonly maxRoomMessages: number;
  readonly maxCharacterExtBytes: number;
  readonly maxRoomParticipants: number;
  /** 初期 snapshot の送信待ちバイト予算。無制限なら undefined（従来どおりその場で送る） */
  readonly snapshotBudget: SnapshotSendBudget | undefined;
  private readonly clock: Clock;
  private readonly randomId: () => string;
  private readonly randomToken: () => string;
  private readonly logger: (msg: string, err?: unknown) => void;
  readonly selfHostUrl: string;
  private readonly rooms = new Map<string, ServerRoom>();
  private totalImageBytes = 0;
  private reservedImageBytes = 0;
  private totalImageMetadataCount = 0;
  private reservedImageMetadataSlotCount = 0;
  get reservedImageMetadataSlots(): number { return this.reservedImageMetadataSlotCount; }
  private readonly uploadReservations = new Set<UploadReservation>();

  constructor(deps: RegistryDeps) {
    this.selfHostUrl = deps.selfHostUrl ?? DEFAULT_SELF_HOST_URL;
    this.dice = deps.dice;
    this.scheduler = deps.scheduler;
    this.clock = deps.clock;
    this.idleTtlMs = deps.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.maxLifetimeMs = deps.maxLifetimeMs ?? 0;
    this.expiryWarningMs = deps.expiryWarningMs ?? DEFAULT_EXPIRY_WARNING_MS;
    this.maxRoomStateBytes = deps.maxRoomStateBytes ?? 64 * 1024 * 1024;
    this.maxRoomCharacters = deps.maxRoomCharacters ?? ROOM_STATE_LIMITS.characters;
    this.maxRoomPieces = deps.maxRoomPieces ?? ROOM_STATE_LIMITS.pieces;
    this.maxRoomPanels = deps.maxRoomPanels ?? ROOM_STATE_LIMITS.panels;
    this.maxRoomTabs = deps.maxRoomTabs ?? ROOM_STATE_LIMITS.tabs;
    this.maxRoomMessages = deps.maxRoomMessages ?? ROOM_STATE_LIMITS.messages;
    this.maxCharacterExtBytes = deps.maxCharacterExtBytes ?? ROOM_STATE_LIMITS.extBytes;
    this.maxRoomParticipants = deps.maxRoomParticipants ?? 500;
    this.snapshotBudget = deps.snapshotBufferBudgetBytes ? new SnapshotSendBudget(deps.snapshotBufferBudgetBytes, deps.scheduler) : undefined;
    this.limits = { ...DEFAULT_LIMITS, ...deps.limits };
    this.randomId = deps.randomId ?? (() => b64(9));
    this.randomToken = deps.randomToken ?? (() => b64(24));
    this.logger = deps.log ?? ((m, e) => console.error(`[registry] ${m}`, e));
  }

  now(): number {
    return this.clock.now();
  }

  log(msg: string, err?: unknown): void {
    this.logger(msg, err);
  }

  get size(): number {
    return this.rooms.size;
  }

  /** 全部屋の画像の合計バイト数 */
  get storedImageBytes(): number {
    return this.totalImageBytes;
  }
  get totalImageMetadataCountForRegistry(): number {
    return this.totalImageMetadataCount;
  }
  recordImageMetadata(delta: number): void {
    const next = this.totalImageMetadataCount + delta;
    if (next < 0 || next + this.reservedImageMetadataSlotCount > this.limits.maxTotalImages) {
      throw new RoomError('STORAGE_FULL', `サーバ全体の画像メタデータ数が上限（${this.limits.maxTotalImages}）です。`);
    }
    this.totalImageMetadataCount = next;
  }

  /** PUT /state の画像メタデータ増分を適用前に予約する。 */
  reserveStateImageSlots(room: ServerRoom, count: number): () => void {
    if (room.isDestroyed || this.rooms.get(room.id) !== room) throw new RoomError('NOT_FOUND', 'room not found');
    if (room.room.imageMetadataCount + room.reservedImageSlots + count > this.limits.maxRoomImages) {
      throw new RoomError('STATE_LIMIT', `部屋の画像メタデータ数が上限（${this.limits.maxRoomImages}）です。`);
    }
    if (this.totalImageMetadataCount + this.reservedImageMetadataSlotCount + count > this.limits.maxTotalImages) {
      throw new RoomError('STORAGE_FULL', `サーバ全体の画像メタデータ数が上限（${this.limits.maxTotalImages}）です。`);
    }
    this.reservedImageMetadataSlotCount += count;
    return room.reserveImageMetadataSlots(count);
  }

  releaseStateImageSlots(count: number): void {
    this.reservedImageMetadataSlotCount -= count;
  }

  /** 画像容量を予約する前の検査。同期的な putImage 内で登録を先行させるために使う。 */
  assertImageBytesAvailable(n: number): void {
    const max = this.limits.maxTotalImageBytes;
    if (this.totalImageBytes + this.reservedImageBytes + n > max) {
      throw new RoomError('STORAGE_FULL', `サーバ全体の画像容量に空きがありません（上限 ${mib(max)}）。処理完了後に再試行してください。`);
    }
  }

  /** 部屋・全体の保存済みと読込中の容量を同時に予約する。 */
  reserveUpload(room: ServerRoom, n: number): () => void {
    if (room.isDestroyed || this.rooms.get(room.id) !== room) throw new RoomError('NOT_FOUND', 'room not found');
    if (room.room.imageMetadataCount + room.reservedImageSlots + 1 > this.limits.maxRoomImages) {
      throw new RoomError('STATE_LIMIT', `部屋の画像メタデータ数が上限（${this.limits.maxRoomImages}）です。`);
    }
    if (this.totalImageMetadataCount + this.reservedImageMetadataSlotCount + 1 > this.limits.maxTotalImages) {
      throw new RoomError('STORAGE_FULL', `サーバ全体の画像メタデータ数が上限（${this.limits.maxTotalImages}）です。`);
    }
    const roomMax = this.limits.maxRoomImageBytes;
    if (room.storedImageBytes + room.reservedImageBytes + n > roomMax) {
      throw new RoomError('PAYLOAD_TOO_LARGE', `この部屋の画像容量に空きがありません（上限 ${mib(roomMax)}）。使っていない画像は部屋に残るため、新しい部屋を作り直してください。`);
    }
    this.assertImageBytesAvailable(n);
    const reservation = { bytes: n, released: false, slots: 1 };
    room.addUploadReservation(reservation);
    this.reservedImageBytes += n;
    this.reservedImageMetadataSlotCount++;
    this.uploadReservations.add(reservation);
    return () => {
      if (reservation.released) return;
      reservation.released = true;
      this.uploadReservations.delete(reservation);
      this.reservedImageBytes -= n;
      this.reservedImageMetadataSlotCount -= reservation.slots;
      room.releaseUploadReservation(reservation);
    };
  }

  /** 部屋破棄時に読込中予約も即時解放する。 */
  releaseRoomUploads(room: ServerRoom): void {
    for (const reservation of [...room.uploadReservationsForRegistry()]) {
      if (reservation.released) continue;
      reservation.released = true;
      this.uploadReservations.delete(reservation);
      this.reservedImageBytes -= reservation.bytes;
      this.reservedImageMetadataSlotCount -= reservation.slots;
      room.releaseUploadReservation(reservation);
    }
  }

  /** 画像を足す前にサーバ全体の上限を確かめて加算する。超えるなら STORAGE_FULL（加算しない） */
  reserveImageBytes(n: number): void {
    this.assertImageBytesAvailable(n);
    this.totalImageBytes += n;
  }

  /** 部屋を作り、3 種のトークンを発行する。system の存在確認は呼び出し側（HTTP 層）が済ませる。部屋数が上限なら SERVER_FULL */
  create(opts: { name?: string; system?: string }): ServerRoom {
    if (this.rooms.size >= this.limits.maxRooms) {
      throw new RoomError('SERVER_FULL', `この公開サーバは満室です（同時 ${this.limits.maxRooms} 部屋まで）。しばらくしてからやり直すか、セルフデプロイで自分のサーバを立ててください: ${this.selfHostUrl}`);
    }
    let id = this.randomId();
    while (this.rooms.has(id)) id = this.randomId();
    const room = new Room(
      { clock: this.clock, ids: { next: this.randomId }, dice: this.dice, onInternalError: (e) => this.log('room internal error', e), maxRoomStateBytes: this.maxRoomStateBytes, maxRoomCharacters: this.maxRoomCharacters, maxRoomPieces: this.maxRoomPieces, maxRoomPanels: this.maxRoomPanels, maxRoomTabs: this.maxRoomTabs, maxRoomMessages: this.maxRoomMessages, maxCharacterExtBytes: this.maxCharacterExtBytes, maxRoomImages: this.limits.maxRoomImages, maxRoomParticipants: this.maxRoomParticipants },
      { id, ...(opts.name !== undefined ? { name: opts.name } : {}), ...(opts.system !== undefined ? { system: opts.system } : {}) },
    );
    const tokens: Tokens = { gm: this.randomToken(), pl: this.randomToken(), spectator: this.randomToken() };
    const sr = new ServerRoom(this, id, room, tokens);
    this.rooms.set(id, sr);
    sr.startIdleTimer(); // 作成後に誰も来ない部屋も同じ寿命
    sr.startLifetime();
    return sr;
  }

  get(id: string): ServerRoom | undefined {
    return this.rooms.get(id);
  }

  destroy(id: string, code: number = CLOSE.ROOM_DESTROYED, reason = 'room destroyed'): boolean {
    const sr = this.rooms.get(id);
    if (!sr) return false;
    this.rooms.delete(id);
    this.totalImageBytes -= sr.storedImageBytes; // sr.destroy が 0 に戻す前に引く
    this.recordImageMetadata(-sr.room.imageMetadataCount);
    sr.destroy(code, reason);
    return true;
  }

  /** サーバ停止: 全部屋を破棄（1001 で close） */
  shutdown(): void {
    for (const id of [...this.rooms.keys()]) this.destroy(id, CLOSE.GOING_AWAY, 'server shutting down');
  }
}
