/**
 * 部屋への WebSocket クライアント（遊ぶ用 UI も OBS 用 UI〔P4〕も再利用する）。
 * DOM 非依存: WebSocket・タイマーは注入できる（既定はグローバル）。
 *
 * ```ts
 * const client = new RoomClient({ roomId, token, name: '太郎', wsBase: 'ws://localhost:8787' });
 * client.subscribe((view, ev) => render(view));   // view.status / view.state / view.closed
 * client.connect();
 * await client.send({ type: 'chat.send', tabId, speaker: { kind: 'player', name: '太郎' }, text: '2d6' });
 * ```
 *
 * 仕様（PROGRESS.md P2 の判断メモ）:
 * - 最初のメッセージは snapshot。以降の event は seq 連番。欠番・不正メッセージは再接続して取り直す。
 * - 状態変更は自分の分も event で届く。send() の Promise は reply（採番 id を含む）で解決する。画面は event で更新する。
 * - 再接続は `?pid=<前回の self.id>&name=...`。同じロールの既存参加者なら id が引き継がれる。
 * - close 4401=トークン無効 / 4404=部屋なし / 4410=部屋が寿命で破棄 / 1001=サーバ停止 は再接続せず `closed` にする。
 */
import { ServerMessageSchema } from '../../../src/protocol/index.ts';
import type { ClientMessage, Reply, RoomEvent } from '../../../src/protocol/index.ts';
import { applyEvent, fromSnapshot } from './state.ts';
import type { ClientState } from './state.ts';

export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export type CloseKind = 'room-ended' | 'bad-token' | 'no-room' | 'server-stop' | 'client';
export interface ClosedInfo {
  kind: CloseKind;
  code: number;
  /** 利用者向けの案内 */
  message: string;
}

export interface ClientView {
  status: ConnectionStatus;
  /** snapshot を受けるまで undefined */
  state: ClientState | undefined;
  /** status === 'closed' のとき */
  closed: ClosedInfo | undefined;
  /** 直近の通信・仕様違反エラー（利用者に見せてよい文面） */
  lastError: string | undefined;
}

/** 再接続しない close コードと案内文 */
export const TERMINAL_CLOSES: Record<number, ClosedInfo> = {
  4401: { kind: 'bad-token', code: 4401, message: 'この招待リンクは無効です（トークンが違います）。' },
  4404: { kind: 'no-room', code: 4404, message: '部屋が見つかりません。終了したか、リンクが違います。' },
  4410: { kind: 'room-ended', code: 4410, message: '部屋が終了しました（全員が抜けて一定時間が経ちました）。控えから新しい部屋へ流し込めます。' },
  1001: { kind: 'server-stop', code: 1001, message: 'サーバが停止しました。部屋は失われました。控えから新しい部屋へ流し込めます。' },
};

export class CommandError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** 最小限の WebSocket 互換（ブラウザ・Node グローバル・テストの偽物で共通） */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type WebSocketFactory = (url: string) => WebSocketLike;

export interface RoomClientOptions {
  roomId: string;
  token: string;
  /** 表示名（接続時の ?name=）。省略時はサーバがロール名を付ける */
  name?: string;
  /** 前回の participant id（ページ再読込をまたいで復帰したいとき） */
  pid?: string;
  /** 例: 'ws://localhost:8787'。省略時はブラウザの location から作る */
  wsBase?: string;
  webSocket?: WebSocketFactory;
  /** 再接続の待ち（ms）。指数バックオフ minMs→maxMs */
  reconnect?: { minMs: number; maxMs: number };
  /** コマンドの reply を待つ上限（ms） */
  replyTimeoutMs?: number;
}

type Listener = (view: ClientView, event?: RoomEvent) => void;
/** reqId はクライアントが付ける */
export type Command = ClientMessage extends infer M ? (M extends { type: string } ? Omit<M, 'reqId'> : never) : never;

const WS_OPEN = 1;

export class RoomClient {
  private readonly o: RoomClientOptions;
  private ws: WebSocketLike | undefined;
  private view: ClientView = { status: 'idle', state: undefined, closed: undefined, lastError: undefined };
  private listeners = new Set<Listener>();
  private pending = new Map<string, { resolve: (r: { id?: string }) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private nextReq = 1;
  private pid: string | undefined;
  private name: string | undefined;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(o: RoomClientOptions) {
    this.o = o;
    this.pid = o.pid;
    this.name = o.name;
  }

  getView(): ClientView {
    return this.view;
  }

  /** 変更のたびに呼ばれる（イベント由来のときは第 2 引数にそのイベント）。戻り値で購読解除 */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  connect(): void {
    this.stopped = false;
    this.open('connecting');
  }

  /** 利用者操作での切断（再接続しない） */
  close(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.ws?.close(1000, 'client closing');
    this.ws = undefined;
    this.failPending(new Error('切断しました'));
    this.set({ status: 'closed', closed: { kind: 'client', code: 1000, message: '切断しました。' } });
  }

  /** 今の接続を捨てて、すぐつなぎ直す（snapshot を取り直す） */
  reconnectNow(): void {
    if (this.view.status === 'closed' && this.view.closed?.kind !== 'client') return;
    this.stopped = false;
    clearTimeout(this.retryTimer);
    const old = this.ws;
    this.ws = undefined;
    if (old) {
      old.onclose = null;
      old.close(4000, 'client resync');
    }
    this.failPending(new Error('再接続のため中断しました'));
    this.attempt = 0;
    this.open('reconnecting');
  }

  /**
   * コマンドを送り、reply を待つ。ok=false は CommandError で reject。
   * 戻り値の id は add 系で採番された id。
   */
  send(cmd: Command, timeoutMs = this.o.replyTimeoutMs ?? 15000): Promise<{ id?: string }> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) return Promise.reject(new Error('接続されていません'));
    const reqId = `c${this.nextReq++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('サーバの応答がありません（タイムアウト）'));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ ...cmd, reqId }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** 表示名を変える。再接続でも新しい名前を使う */
  async rename(name: string): Promise<void> {
    await this.send({ type: 'hello', name });
    this.name = name;
  }

  // ---- 内部 ----
  private url(): string {
    const base = this.o.wsBase ?? defaultWsBase();
    const q = new URLSearchParams({ token: this.o.token });
    if (this.name) q.set('name', this.name);
    if (this.pid) q.set('pid', this.pid);
    return `${base}/api/rooms/${encodeURIComponent(this.o.roomId)}/ws?${q}`;
  }

  private open(status: 'connecting' | 'reconnecting'): void {
    this.set({ status, lastError: undefined });
    const make = this.o.webSocket ?? ((u: string) => new WebSocket(u) as unknown as WebSocketLike);
    let ws: WebSocketLike;
    try {
      ws = make(this.url());
    } catch (e) {
      this.set({ lastError: `接続を開始できません: ${(e as Error).message}` });
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onmessage = (ev) => {
      if (this.ws === ws) this.onMessage(ev.data);
    };
    ws.onerror = () => {
      // 詳細は close で扱う（ブラウザの error イベントは情報を持たない）
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.failPending(new Error('接続が切れました'));
      const terminal = TERMINAL_CLOSES[ev.code];
      if (terminal) {
        this.stopped = true;
        this.set({ status: 'closed', closed: terminal });
        return;
      }
      if (this.stopped) return;
      this.scheduleRetry();
    };
  }

  private scheduleRetry(): void {
    const { minMs, maxMs } = this.o.reconnect ?? { minMs: 500, maxMs: 10000 };
    const delay = Math.min(maxMs, minMs * 2 ** this.attempt) * (0.75 + Math.random() * 0.5);
    this.attempt++;
    this.set({ status: 'reconnecting' });
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (!this.stopped) this.open('reconnecting');
    }, delay);
  }

  private onMessage(data: unknown): void {
    let json: unknown;
    try {
      json = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      this.resync('サーバから JSON でないメッセージが届きました');
      return;
    }
    const parsed = ServerMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.resync(`サーバのメッセージが仕様と一致しません: ${parsed.error.issues[0]?.path.join('.') ?? ''} ${parsed.error.issues[0]?.message ?? ''}`);
      return;
    }
    const msg = parsed.data;
    switch (msg.type) {
      case 'snapshot': {
        this.pid = msg.self.id;
        this.name = msg.self.name;
        this.attempt = 0;
        this.set({ status: 'open', state: fromSnapshot(msg), closed: undefined, lastError: undefined });
        return;
      }
      case 'event': {
        const cur = this.view.state;
        if (!cur) {
          this.resync('snapshot より先に event が届きました');
          return;
        }
        const r = applyEvent(cur, msg);
        if (r.kind === 'stale') return;
        if (r.kind === 'gap') {
          this.resync(`イベントの欠番を検出しました（期待 ${r.expected} / 受信 ${r.got}）。取り直します`);
          return;
        }
        this.set({ state: r.state }, msg.event);
        return;
      }
      case 'reply': {
        const p = msg.reqId ? this.pending.get(msg.reqId) : undefined;
        if (!p || !msg.reqId) return;
        clearTimeout(p.timer);
        this.pending.delete(msg.reqId);
        if (msg.ok) p.resolve(msg.result ?? {});
        else p.reject(new CommandError(msg.error?.code ?? 'INTERNAL', msg.error?.message ?? '失敗しました'));
        return;
      }
    }
  }

  /** 状態が信用できなくなったとき: 理由を残して接続し直し、snapshot を取り直す */
  private resync(reason: string): void {
    this.set({ lastError: reason });
    const keep = reason;
    this.reconnectNow();
    this.set({ lastError: keep });
  }

  private failPending(e: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
  }

  private set(patch: Partial<ClientView>, ev?: RoomEvent): void {
    this.view = { ...this.view, ...patch };
    for (const l of [...this.listeners]) l(this.view, ev);
  }
}

function defaultWsBase(): string {
  const loc = (globalThis as { location?: { protocol: string; host: string } }).location;
  if (!loc) throw new Error('wsBase を指定してください（location がありません）');
  return `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}`;
}

export type { Reply };
