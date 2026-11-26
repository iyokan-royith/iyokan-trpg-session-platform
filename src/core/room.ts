/**
 * 部屋ロジック（純粋）。通信・タイマー・乱数・時刻・ID 生成・ダイスは外から注入する。
 * 別の実行環境 へ移すときはこのディレクトリだけ持っていく想定。
 *
 * ## 使い方（P2 サーバ向け README）
 *
 * ```ts
 * const room = new Room({ clock, ids, dice }, { id: 'abc', name: '卓', system: 'DiceBot' });
 * // WS 接続（トークン検証済み・role はトークンから決まる）:
 * const { participant, events, snapshot } = room.join({ role: 'pl', name: 'Alice' });
 * //   snapshot を接続した本人にだけ送り、events を「他の」全接続に配る
 * // WS メッセージ受信:
 * const { events, reply } = await room.handle(participant.id, JSON.parse(text));
 * //   reply は送信者にだけ返し、events は全接続（送信者含む）へ配る。順序は seq 順。
 * // WS 切断:
 * const events = room.leave(participant.id);   // room.connectedCount() === 0 で寿命タイマー開始
 * // REST:
 * room.exportState()                   // GET /state
 * room.replaceState(actorId, body)     // PUT /state（GM のみ。events は全接続へ。reply.ok を見る）
 * room.registerImage({hash,mime,size}) // POST /images の成功後（実体はサーバが保持）
 * ```
 *
 * - `handle` は非同期（ダイスが非同期のため）。同じ Room への呼び出しは直列でなくてよいが、
 *   イベントの seq は「状態に適用した順」に振られる。
 * - 入力は `unknown` で受け、ここで zod 検証する。失敗は `reply.ok=false` で返し、例外は投げない
 *   （DiceRoller の例外は INTERNAL として返す）。
 * - 秘匿性は無い: `secret` / `to` は印として全員に配る。ここでフィルタしない。
 */
import {
  CharacterSchema,
  ClientMessageSchema,
  PanelSchema,
  PieceSchema,
  RoomStateSchema,
  MapStateSchema,
  ChatTabSchema,
  PROTOCOL_VERSION,
  ROOM_STATE_LIMITS,
} from '../protocol/index.ts';
import type {
  Character,
  ChatMessage,
  ChatTab,
  ClientMessage,
  DiceResult,
  ErrorCode,
  EventMessage,
  ImageMeta,
  MapState,
  Panel,
  Participant,
  Piece,
  Reply,
  Role,
  RoomEvent,
  RoomState,
  SnapshotMessage,
} from '../protocol/index.ts';
import type { z } from 'zod';

// ---- 注入するもの ----
export interface Clock {
  now(): number;
}
export interface IdGenerator {
  next(): string;
}
/** ダイスコマンドでなければ null。非同期可（BCDice の動的ロードは async） */
export type DiceOutcome = Omit<DiceResult, 'system' | 'command'> & { secret?: boolean };
export interface DiceRoller {
  roll(system: string, command: string): DiceOutcome | null | Promise<DiceOutcome | null>;
}
export interface RoomDeps {
  clock: Clock;
  ids: IdGenerator;
  dice: DiceRoller;
  /** チャット保持上限（既定 5000。超えたら古い順に落とす。落としたことは配らない） */
  maxMessages?: number;
  /** PUT /state と constructor state の UTF-8 JSON バイト上限 */
  maxRoomStateBytes?: number;
  maxRoomCharacters?: number;
  maxRoomPieces?: number;
  maxRoomPanels?: number;
  maxRoomTabs?: number;
  maxRoomMessages?: number;
  maxCharacterExtBytes?: number;
}

export const DEFAULT_MAX_MESSAGES = 5000;
export const DEFAULT_SYSTEM = 'DiceBot';

/**
 * 権限表（v0 は内輪前提で緩い）。
 * hello は観戦者にも許す（表示名のため。状態は変えない）。
 * 「PL は他人のキャラも触れる」（owner は表示用で強制しない）。locked も UI の印で強制しない。
 */
export const PERMISSIONS: Record<ClientMessage['type'], readonly Role[]> = {
  hello: ['gm', 'pl', 'spectator'],
  'chat.send': ['gm', 'pl'],
  'dice.roll': ['gm', 'pl'],
  'character.add': ['gm', 'pl'],
  'character.update': ['gm', 'pl'],
  'character.remove': ['gm', 'pl'],
  'piece.add': ['gm', 'pl'],
  'piece.update': ['gm', 'pl'],
  'piece.remove': ['gm', 'pl'],
  'panel.add': ['gm', 'pl'],
  'panel.update': ['gm', 'pl'],
  'panel.remove': ['gm', 'pl'],
  'map.update': ['gm'],
  'tab.add': ['gm'],
  'tab.update': ['gm'],
  'tab.remove': ['gm'],
  'room.update': ['gm'],
};
/** state 流し込み（REST PUT /state、core では replaceState） */
export const REPLACE_STATE_ROLES: readonly Role[] = ['gm'];

export class RoomError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface HandleResult {
  /** 全接続へ配るイベント（seq 付き・seq 昇順）。失敗時は空 */
  events: EventMessage[];
  /** 送信者へ返す reply */
  reply: Reply;
}

export type RoomInit =
  | { id: string; name?: string; system?: string }
  | { state: RoomState };

type Draft = { events: RoomEvent[]; result?: { id?: string } };

const clone = <T>(v: T): T => structuredClone(v);

/** null=削除、それ以外=上書き（浅いマージ） */
function applyPatch<T extends object>(base: T, patch: Record<string, unknown>): Record<string, unknown> {
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown, what: string): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new RoomError('BAD_REQUEST', `${what}: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  return r.data;
}

export class Room {
  private readonly deps: RoomDeps;
  private readonly maxMessages: number;
  private readonly stateLimits: Required<Pick<RoomDeps, 'maxRoomStateBytes' | 'maxRoomCharacters' | 'maxRoomPieces' | 'maxRoomPanels' | 'maxRoomTabs' | 'maxRoomMessages' | 'maxCharacterExtBytes'>>;
  private seq = 0;
  private room: RoomState['room'];
  private map: MapState;
  private characters = new Map<string, Character>();
  private pieces = new Map<string, Piece>();
  private panels = new Map<string, Panel>();
  private tabs: ChatTab[] = [];
  private messages: ChatMessage[] = [];
  private images = new Map<string, ImageMeta>();
  private participants = new Map<string, Participant>();

  constructor(deps: RoomDeps, init: RoomInit) {
    this.deps = deps;
    this.maxMessages = deps.maxMessages ?? DEFAULT_MAX_MESSAGES;
    this.stateLimits = {
      maxRoomStateBytes: deps.maxRoomStateBytes ?? 64 * 1024 * 1024,
      maxRoomCharacters: deps.maxRoomCharacters ?? ROOM_STATE_LIMITS.characters,
      maxRoomPieces: deps.maxRoomPieces ?? ROOM_STATE_LIMITS.pieces,
      maxRoomPanels: deps.maxRoomPanels ?? ROOM_STATE_LIMITS.panels,
      maxRoomTabs: deps.maxRoomTabs ?? ROOM_STATE_LIMITS.tabs,
      maxRoomMessages: deps.maxRoomMessages ?? ROOM_STATE_LIMITS.messages,
      maxCharacterExtBytes: deps.maxCharacterExtBytes ?? ROOM_STATE_LIMITS.extBytes,
    };
    if ('state' in init) {
      this.checkRawStateLimits(init.state);
      const s = parseOrThrow(RoomStateSchema, init.state, 'state');
      this.checkIntegrity(s);
      const normalized = { ...s, room: { ...s.room } };
      this.checkStateBytes(normalized);
      this.room = clone(s.room);
      this.map = clone(s.map);
      this.load(s);
    } else {
      this.room = {
        id: init.id,
        name: init.name ?? '',
        system: init.system ?? DEFAULT_SYSTEM,
        createdAt: deps.clock.now(),
      };
      this.map = { gridSize: 50, showGrid: true, width: 30, height: 20 };
      this.tabs = [{ id: deps.ids.next(), name: 'メイン' }];
    }
  }

  // ---- 参照 ----
  get id(): string {
    return this.room.id;
  }
  get currentSeq(): number {
    return this.seq;
  }
  connectedCount(): number {
    let n = 0;
    for (const p of this.participants.values()) if (p.connected) n++;
    return n;
  }
  /** 部屋の基本情報（GET /rooms/{id}。exportState より軽い） */
  roomInfo(): RoomState['room'] {
    return clone(this.room);
  }
  listParticipants(): Participant[] {
    return [...this.participants.values()].map(clone);
  }
  getParticipant(id: string): Participant | undefined {
    const p = this.participants.get(id);
    return p && clone(p);
  }

  /** 完全状態（GET /state・エクスポート）。images は状態から参照され、かつ registerImage 済みのものだけ */
  exportState(): RoomState {
    return clone({
      version: PROTOCOL_VERSION,
      room: this.room,
      map: this.map,
      characters: [...this.characters.values()],
      pieces: [...this.pieces.values()],
      panels: [...this.panels.values()],
      tabs: this.tabs,
      messages: this.messages,
      images: this.referencedImages(),
    } satisfies RoomState);
  }

  /**
   * サーバ都合の通知イベント（room.expiring など）。状態は変えず、seq を 1 つ使って返す。
   * 呼び出し側が接続中の全員へ配る（seq の連番を保つため、必ず Room を通す）。
   */
  announce(event: RoomEvent): EventMessage[] {
    return this.commit([event]);
  }

  snapshotFor(participantId: string): SnapshotMessage {
    const self = this.participants.get(participantId);
    if (!self) throw new RoomError('NOT_FOUND', `unknown participant: ${participantId}`);
    return {
      type: 'snapshot',
      seq: this.seq,
      state: this.exportState(),
      self: clone(self),
      participants: [...this.participants.values()].map(clone),
    };
  }

  /** サーバが画像を受け取ったら呼ぶ（メタだけ保持。実体は持たない） */
  registerImage(meta: ImageMeta): void {
    this.images.set(meta.hash, clone(meta));
  }

  // ---- 参加 ----
  /**
   * 接続。`id` を渡すと再接続（同じ participant を connected=true に戻す。role/name は新しい値で更新）。
   * 返る events は他接続へ配る（本人へは snapshot を送る）。
   */
  join(opts: { role: Role; name: string; id?: string }): { participant: Participant; events: EventMessage[]; snapshot: SnapshotMessage } {
    const name = opts.name.trim().slice(0, 200) || '名無し';
    const id = opts.id && this.participants.has(opts.id) ? opts.id : this.deps.ids.next();
    const participant: Participant = { id, name, role: opts.role, connected: true };
    this.participants.set(id, participant);
    const events = this.commit([{ type: 'participant.joined', participant: clone(participant) }]);
    return { participant: clone(participant), events, snapshot: this.snapshotFor(id) };
  }

  /** 切断。記録は connected=false で残す（秘話の宛先・発言者の参照が切れないように） */
  leave(participantId: string): EventMessage[] {
    const p = this.participants.get(participantId);
    if (!p || !p.connected) return [];
    p.connected = false;
    return this.commit([{ type: 'participant.left', id: participantId }]);
  }

  // ---- コマンド ----
  async handle(actorId: string, raw: unknown): Promise<HandleResult> {
    const reqId = typeof (raw as { reqId?: unknown } | null)?.reqId === 'string' ? (raw as { reqId: string }).reqId : undefined;
    try {
      const actor = this.participants.get(actorId);
      if (!actor || !actor.connected) throw new RoomError('UNAUTHORIZED', 'not joined');
      const cmd = parseOrThrow(ClientMessageSchema, raw, 'command');
      if (!PERMISSIONS[cmd.type].includes(actor.role)) {
        throw new RoomError('FORBIDDEN', `${actor.role} cannot ${cmd.type}`);
      }
      let rolled: DiceResult | null = null;
      if (cmd.type === 'dice.roll' || cmd.type === 'chat.send') {
        rolled = await this.rollOrNull(cmd.type === 'dice.roll' ? cmd.command : cmd.text);
        if (cmd.type === 'dice.roll' && !rolled) throw new RoomError('NOT_DICE', 'not a dice command');
      }
      const draft = this.apply(actor, cmd, rolled);
      return { events: this.commit(draft.events), reply: this.ok(reqId, draft.result) };
    } catch (e) {
      return { events: [], reply: this.fail(reqId, e) };
    }
  }

  /**
   * 状態の流し込み（置換）。GM のみ（参加者 id か `{ role }` で呼ぶ）。room.id と createdAt はこの部屋のものを保つ（name/system は取り込む）。
   * 参加者は保持。events は `state.replaced` 1 件。
   */
  replaceState(actor: string | { role: Role }, raw: unknown): HandleResult {
    try {
      // REST（PUT /state）は WS 接続前に呼ばれうるので、参加者 id のほかトークン由来の { role } も受ける
      const role = typeof actor === 'string' ? this.participants.get(actor)?.role : actor.role;
      if (!role) throw new RoomError('UNAUTHORIZED', 'not joined');
      if (!REPLACE_STATE_ROLES.includes(role)) throw new RoomError('FORBIDDEN', `${role} cannot replace state`);
      this.checkRawStateLimits(raw);
      const s = parseOrThrow(RoomStateSchema, raw, 'state');
      this.checkIntegrity(s);
      const normalized: RoomState = {
        ...s,
        room: { ...s.room, id: this.room.id, createdAt: this.room.createdAt },
      };
      this.checkStateBytes(normalized);
      this.room = normalized.room;
      this.map = clone(s.map);
      this.load(s);
      return { events: this.commit([{ type: 'state.replaced', state: this.exportState() }]), reply: this.ok(undefined) };
    } catch (e) {
      return { events: [], reply: this.fail(undefined, e) };
    }
  }

  // ---- 内部 ----
  private checkRawStateLimits(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const state = raw as Record<string, unknown>;
    const ceilings: Array<[string, number]> = [
      ['characters', this.stateLimits.maxRoomCharacters],
      ['pieces', this.stateLimits.maxRoomPieces],
      ['panels', this.stateLimits.maxRoomPanels],
      ['tabs', this.stateLimits.maxRoomTabs],
      ['messages', this.stateLimits.maxRoomMessages],
    ];
    for (const [key, max] of ceilings) {
      const value = state[key];
      if (Array.isArray(value) && value.length > max) {
        throw new RoomError('STATE_LIMIT', `部屋の${key}数が上限（${max}）を超えています。`);
      }
    }
    if (Array.isArray(state.characters)) {
      for (const entry of state.characters) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const ext = (entry as Record<string, unknown>).ext;
        if (ext === undefined) continue;
        let bytes: number;
        try { bytes = Buffer.byteLength(JSON.stringify(ext)); }
        catch { throw new RoomError('BAD_REQUEST', 'state: character ext is not JSON serializable'); }
        if (bytes > this.stateLimits.maxCharacterExtBytes) {
          throw new RoomError('STATE_LIMIT', `キャラクター ext は上限（${this.stateLimits.maxCharacterExtBytes} bytes）を超えています。`);
        }
      }
    }
  }

  private checkStateBytes(state: RoomState): void {
    const bytes = Buffer.byteLength(JSON.stringify(state));
    if (bytes > this.stateLimits.maxRoomStateBytes) {
      throw new RoomError('STATE_LIMIT', `部屋状態は上限（${this.stateLimits.maxRoomStateBytes} bytes）を超えています。`);
    }
  }

  private checkIntegrity(s: RoomState): void {
    const dup = (label: string, ids: string[]) => {
      if (new Set(ids).size !== ids.length) throw new RoomError('BAD_REQUEST', `state: duplicate ${label} id`);
    };
    dup('character', s.characters.map((x) => x.id));
    dup('piece', s.pieces.map((x) => x.id));
    dup('panel', s.panels.map((x) => x.id));
    dup('tab', s.tabs.map((x) => x.id));
    dup('message', s.messages.map((x) => x.id));
    // 駒とキャラの 1 対 1: すべての駒は実在する 1 人のキャラに紐づき、同じキャラの駒は 1 個まで（characterId の必須はスキーマが見る）
    const charIds = new Set(s.characters.map((c) => c.id));
    const owners = new Set<string>();
    for (const p of s.pieces) {
      if (!charIds.has(p.characterId)) throw new RoomError('BAD_REQUEST', `state: piece ${p.id} refers to unknown character ${p.characterId}`);
      if (owners.has(p.characterId)) throw new RoomError('BAD_REQUEST', `state: character ${p.characterId} has more than one piece`);
      owners.add(p.characterId);
    }
    const tabIds = new Set(s.tabs.map((t) => t.id));
    for (const m of s.messages) {
      if (!tabIds.has(m.tabId)) throw new RoomError('BAD_REQUEST', `state: message ${m.id} refers to unknown tab ${m.tabId}`);
    }
  }

  private load(s: RoomState): void {
    this.characters = new Map(s.characters.map((c) => [c.id, clone(c)]));
    this.pieces = new Map(s.pieces.map((c) => [c.id, clone(c)]));
    this.panels = new Map(s.panels.map((c) => [c.id, clone(c)]));
    this.tabs = clone(s.tabs);
    this.messages = clone(s.messages).slice(-this.maxMessages);
    this.images = new Map(s.images.map((i) => [i.hash, clone(i)]));
  }

  private referencedImages(): ImageMeta[] {
    const used = new Set<string>();
    const add = (h?: string) => h && used.add(h);
    for (const c of this.characters.values()) add(c.image);
    for (const p of this.pieces.values()) add(p.image);
    for (const p of this.panels.values()) add(p.image);
    add(this.map.background);
    add(this.map.foreground);
    return [...used].flatMap((h) => {
      const m = this.images.get(h);
      return m ? [m] : [];
    });
  }

  private commit(events: RoomEvent[]): EventMessage[] {
    return events.map((event) => ({ type: 'event' as const, seq: ++this.seq, event }));
  }

  private ok(reqId: string | undefined, result?: { id?: string }): Reply {
    return { type: 'reply', ...(reqId !== undefined ? { reqId } : {}), ok: true, ...(result ? { result } : {}) };
  }

  private fail(reqId: string | undefined, e: unknown): Reply {
    const error = e instanceof RoomError ? { code: e.code, message: e.message } : { code: 'INTERNAL' as const, message: e instanceof Error ? e.message : String(e) };
    return { type: 'reply', ...(reqId !== undefined ? { reqId } : {}), ok: false, error };
  }

  private async rollOrNull(command: string): Promise<DiceResult | null> {
    const out = await this.deps.dice.roll(this.room.system, command);
    return out ? { ...out, system: this.room.system, command } : null;
  }

  private needChar(id: string): Character {
    const c = this.characters.get(id);
    if (!c) throw new RoomError('NOT_FOUND', `character not found: ${id}`);
    return c;
  }
  private needPiece(id: string): Piece {
    const c = this.pieces.get(id);
    if (!c) throw new RoomError('NOT_FOUND', `piece not found: ${id}`);
    return c;
  }
  /** そのキャラがすでに（exceptPieceId 以外の）駒を持っていれば CONFLICT */
  private needFreeCharacter(characterId: string, exceptPieceId?: string): void {
    for (const p of this.pieces.values()) {
      if (p.characterId === characterId && p.id !== exceptPieceId) {
        throw new RoomError('CONFLICT', `character ${characterId} already has a piece: ${p.id}`);
      }
    }
  }
  private needPanel(id: string): Panel {
    const c = this.panels.get(id);
    if (!c) throw new RoomError('NOT_FOUND', `panel not found: ${id}`);
    return c;
  }
  private needTab(id: string): ChatTab {
    const c = this.tabs.find((t) => t.id === id);
    if (!c) throw new RoomError('NOT_FOUND', `tab not found: ${id}`);
    return c;
  }
  private nextZ(items: Iterable<{ z: number }>): number {
    let m = 0;
    for (const i of items) m = Math.max(m, i.z);
    return m + 1;
  }

  /** 検証 → 変更 → イベント列。検証で失敗する場合は変更前に throw する */
  private apply(actor: Participant, cmd: ClientMessage, rolled: DiceResult | null): Draft {
    const rejectAt = (count: number, max: number, label: string) => { if (count >= max) throw new RoomError('STATE_LIMIT', `部屋の${label}数が上限（${max}）です。`); };
    if (cmd.type === 'character.add') rejectAt(this.characters.size, 500, 'キャラクター');
    if (cmd.type === 'piece.add') rejectAt(this.pieces.size, 500, '駒');
    if (cmd.type === 'panel.add') rejectAt(this.panels.size, 500, 'パネル');
    if (cmd.type === 'tab.add') rejectAt(this.tabs.length, 32, 'タブ');
    switch (cmd.type) {
      case 'hello': {
        const p = this.participants.get(actor.id)!;
        p.name = cmd.name;
        return { events: [{ type: 'participant.updated', participant: clone(p) }] };
      }
      case 'chat.send':
      case 'dice.roll': {
        this.needTab(cmd.tabId);
        if (cmd.speaker.kind === 'character') {
          if (!cmd.speaker.characterId) throw new RoomError('BAD_REQUEST', 'speaker.characterId is required for kind=character');
          this.needChar(cmd.speaker.characterId);
        }
        const message: ChatMessage = {
          id: this.deps.ids.next(),
          tabId: cmd.tabId,
          speaker: cmd.speaker,
          text: cmd.type === 'dice.roll' ? cmd.command : cmd.text,
          ...(cmd.color !== undefined ? { color: cmd.color } : {}),
          ...(cmd.to !== undefined ? { to: cmd.to } : {}),
          ...(cmd.secret !== undefined ? { secret: cmd.secret } : rolled?.secret ? { secret: true } : {}),
          ...(rolled ? { dice: rolled } : {}),
          createdAt: this.deps.clock.now(),
          authorId: actor.id,
        };
        this.messages.push(message);
        if (this.messages.length > this.maxMessages) this.messages.splice(0, this.messages.length - this.maxMessages);
        return { events: [{ type: 'chat.message', message: clone(message) }], result: { id: message.id } };
      }
      case 'character.add': {
        const c = parseOrThrow(
          CharacterSchema,
          { status: [], params: [], memo: '', commands: '', ext: {}, owner: actor.id, ...cmd.character, id: this.deps.ids.next() },
          'character',
        );
        this.characters.set(c.id, c);
        return { events: [{ type: 'character.added', character: clone(c) }], result: { id: c.id } };
      }
      case 'character.update': {
        const cur = this.needChar(cmd.id);
        const next = parseOrThrow(CharacterSchema, applyPatch(cur, cmd.patch), 'character');
        this.characters.set(cmd.id, next);
        return { events: [{ type: 'character.updated', character: clone(next) }], result: { id: cmd.id } };
      }
      case 'character.remove': {
        this.needChar(cmd.id);
        this.characters.delete(cmd.id);
        // 紐づく駒は一緒に消す（ココフォリアでは駒＝キャラのため）
        const events: RoomEvent[] = [{ type: 'character.removed', id: cmd.id }];
        for (const p of [...this.pieces.values()]) {
          if (p.characterId === cmd.id) {
            this.pieces.delete(p.id);
            events.push({ type: 'piece.removed', id: p.id });
          }
        }
        return { events };
      }
      case 'piece.add': {
        // 1 対 1: キャラが存在し、まだ駒を持っていないときだけ置ける（characterId の必須はスキーマが見る）
        this.needChar(cmd.piece.characterId);
        this.needFreeCharacter(cmd.piece.characterId);
        const p = parseOrThrow(
          PieceSchema,
          { width: 1, height: 1, z: this.nextZ(this.pieces.values()), ...cmd.piece, id: this.deps.ids.next() },
          'piece',
        );
        this.pieces.set(p.id, p);
        return { events: [{ type: 'piece.added', piece: clone(p) }], result: { id: p.id } };
      }
      case 'piece.update': {
        const cur = this.needPiece(cmd.id);
        // characterId の削除（null）はパッチのスキーマが拒否する。付け替えは「存在し、他の駒が持っていない」キャラにだけ
        if (typeof cmd.patch.characterId === 'string' && cmd.patch.characterId !== cur.characterId) {
          this.needChar(cmd.patch.characterId);
          this.needFreeCharacter(cmd.patch.characterId, cur.id);
        }
        const next = parseOrThrow(PieceSchema, applyPatch(cur, cmd.patch), 'piece');
        this.pieces.set(cmd.id, next);
        return { events: [{ type: 'piece.updated', piece: clone(next) }], result: { id: cmd.id } };
      }
      case 'piece.remove': {
        this.needPiece(cmd.id);
        this.pieces.delete(cmd.id);
        return { events: [{ type: 'piece.removed', id: cmd.id }] };
      }
      case 'panel.add': {
        const p = parseOrThrow(
          PanelSchema,
          { width: 1, height: 1, z: this.nextZ(this.panels.values()), ...cmd.panel, id: this.deps.ids.next() },
          'panel',
        );
        this.panels.set(p.id, p);
        return { events: [{ type: 'panel.added', panel: clone(p) }], result: { id: p.id } };
      }
      case 'panel.update': {
        const cur = this.needPanel(cmd.id);
        const next = parseOrThrow(PanelSchema, applyPatch(cur, cmd.patch), 'panel');
        this.panels.set(cmd.id, next);
        return { events: [{ type: 'panel.updated', panel: clone(next) }], result: { id: cmd.id } };
      }
      case 'panel.remove': {
        this.needPanel(cmd.id);
        this.panels.delete(cmd.id);
        return { events: [{ type: 'panel.removed', id: cmd.id }] };
      }
      case 'map.update': {
        const next = parseOrThrow(MapStateSchema, applyPatch(this.map, cmd.patch), 'map');
        this.map = next;
        return { events: [{ type: 'map.updated', map: clone(next) }] };
      }
      case 'tab.add': {
        const tab = { id: this.deps.ids.next(), name: cmd.name };
        this.tabs.push(tab);
        return { events: [{ type: 'tab.added', tab: clone(tab) }], result: { id: tab.id } };
      }
      case 'tab.update': {
        const cur = this.needTab(cmd.id);
        const next = parseOrThrow(ChatTabSchema, applyPatch(cur, cmd.patch), 'tab');
        this.tabs = this.tabs.map((t) => (t.id === cmd.id ? next : t));
        return { events: [{ type: 'tab.updated', tab: clone(next) }], result: { id: cmd.id } };
      }
      case 'tab.remove': {
        this.needTab(cmd.id);
        if (this.tabs.length <= 1) throw new RoomError('CONFLICT', 'cannot remove the last tab');
        this.tabs = this.tabs.filter((t) => t.id !== cmd.id);
        // そのタブの発言も消す（クライアントは tab.removed で自分の分を捨てる）
        this.messages = this.messages.filter((m) => m.tabId !== cmd.id);
        return { events: [{ type: 'tab.removed', id: cmd.id }] };
      }
      case 'room.update': {
        this.room = { ...this.room, ...cmd.patch };
        return { events: [{ type: 'room.updated', room: clone(this.room) }] };
      }
    }
  }
}
