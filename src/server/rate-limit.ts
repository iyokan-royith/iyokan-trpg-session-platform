/**
 * IP ごとのレート制限（トークンバケット。依存なし）。記録はメモリのみ（ディスク・ログには出さない）。
 *
 * - バケットの容量 = max（瞬間的に許す回数）、補充速度 = max / windowMs。つまり「windowMs の間に平均 max 回」まで、
 *   空の状態から windowMs 待てば満タンに戻る。max = 0 は無効（常に許可）。
 * - 古い記録の掃除: 満タンに戻ったバケット（= 覚えておく意味が無い）を一定間隔で捨てる。さらに記録数の上限
 *   （maxKeys）を超えたら、最後に使われた順に古いものから捨てる（大量の別 IP による記録の肥大を防ぐ）。
 */
import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

export interface RateLimitSpec {
  /** 容量（0 = 無効） */
  max: number;
  /** 容量が空から満タンに戻るまでの時間（ms） */
  windowMs: number;
}

export type RateDecision = { ok: true } | { ok: false; retryAfterMs: number };

interface Bucket {
  tokens: number;
  at: number;
}

export const DEFAULT_MAX_KEYS = 50_000;
const SWEEP_INTERVAL_MS = 60_000;

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastSweep: number;
  readonly spec: RateLimitSpec;
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(spec: RateLimitSpec, now: () => number = Date.now, maxKeys = DEFAULT_MAX_KEYS) {
    this.spec = spec;
    this.now = now;
    this.maxKeys = maxKeys;
    this.lastSweep = now();
  }

  get enabled(): boolean {
    return this.spec.max > 0 && this.spec.windowMs > 0;
  }
  /** 覚えているキーの数（試験・監視用） */
  get size(): number {
    return this.buckets.size;
  }

  /** 1 回分を消費する。足りなければ拒否し、あと何 ms で 1 回分が戻るかを返す */
  check(key: string): RateDecision {
    if (!this.enabled) return { ok: true };
    const t = this.now();
    this.sweepIfDue(t);
    const { max, windowMs } = this.spec;
    const rate = max / windowMs; // トークン / ms
    const b = this.buckets.get(key);
    let tokens = b ? Math.min(max, b.tokens + Math.max(0, t - b.at) * rate) : max;
    let decision: RateDecision;
    if (tokens >= 1) {
      tokens -= 1;
      decision = { ok: true };
    } else {
      decision = { ok: false, retryAfterMs: Math.ceil((1 - tokens) / rate) };
    }
    // 再挿入して Map の順序を「最後に使われた順」に保つ
    this.buckets.delete(key);
    this.buckets.set(key, { tokens, at: t });
    while (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value as string);
    return decision;
  }

  /** 満タンに戻ったバケットを捨てる（試験から直接呼べる） */
  sweep(): void {
    const t = this.now();
    this.lastSweep = t;
    const { max, windowMs } = this.spec;
    const rate = max / windowMs;
    for (const [k, b] of this.buckets) if (b.tokens + (t - b.at) * rate >= max) this.buckets.delete(k);
  }

  private sweepIfDue(t: number): void {
    if (t - this.lastSweep >= SWEEP_INTERVAL_MS) this.sweep();
  }
}

/** IPv6 を 8 グループに展開（"::" と末尾の IPv4 表記を解く）。不正なら undefined */
function expandIPv6(addr: string): number[] | undefined {
  let a = addr.split('%')[0]!.toLowerCase();
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) {
    const p = v4[1]!.split('.').map(Number);
    a = a.slice(0, a.length - v4[1]!.length) + ((p[0]! << 8) | p[1]!).toString(16) + ':' + ((p[2]! << 8) | p[3]!).toString(16);
  }
  const halves = a.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return undefined;
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : undefined;
}

/**
 * レート判定のキーにする形へ正規化する。IPv4 はそのまま、IPv4 射影 IPv6（::ffff:a.b.c.d）は IPv4 に、
 * IPv6 は /64（1 契約が丸ごと持つ単位。末尾を変えるだけで回避されないように）にまとめる。
 */
export function normalizeIp(addr: string): string {
  const kind = isIP(addr.split('%')[0]!);
  if (kind === 4) return addr;
  if (kind !== 6) return addr;
  const g = expandIPv6(addr);
  if (!g) return addr;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
  return g.slice(0, 4).map((x) => x.toString(16)).join(':') + '::/64';
}

/**
 * 利用者の IP（レート判定のキー）。既定は接続元アドレス。
 * trustHeader（CLIENT_IP_HEADER）を名指ししたときだけ、そのヘッダの値を信じる。
 * 注意: ヘッダは名指しした時点で無条件に信じる。サーバがリバースプロキシや CDN を経由せず直接届く状態では、
 * 誰でも偽の値を送ってレート制限を回避できる（前段以外からの接続を塞ぐのは運用側の責任）。
 * ヘッダが無い・IP として不正なら接続元アドレスに戻す。カンマ区切りなら先頭（x-real-ip のような単一値のヘッダ向け）。
 */
export function clientIp(req: IncomingMessage, trustHeader?: string): string {
  if (trustHeader) {
    const v = req.headers[trustHeader.toLowerCase()];
    const first = (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
    if (first && isIP(first.split('%')[0]!)) return normalizeIp(first);
  }
  return normalizeIp(req.socket.remoteAddress ?? 'unknown');
}
