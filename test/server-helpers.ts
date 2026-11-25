/**
 * サーバ統合テスト用の道具。
 * - 空きポート（port 0）でサーバを起動する
 * - REST の応答と WS で受けた全メッセージを、コミット済みの spec/openapi.json・spec/events.json
 *   （zod ではなく JSON Schema の側）で検証する。違反は `violations` に溜まり、各テストの最後に確認する。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { WebSocket } from 'ws';
import { createApp } from '../src/server/index.ts';
import type { App, AppOptions } from '../src/server/index.ts';
import { SPEC_DIR } from '../scripts/gen-spec.ts';

const openapi = JSON.parse(readFileSync(resolve(SPEC_DIR, 'openapi.json'), 'utf8'));
const events = JSON.parse(readFileSync(resolve(SPEC_DIR, 'events.json'), 'utf8'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
const cache = new Map<string, ValidateFunction>();

function compile(key: string, make: () => object): ValidateFunction {
  let v = cache.get(key);
  if (!v) {
    v = ajv.compile(make());
    cache.set(key, v);
  }
  return v;
}

export const violations: string[] = [];
/** テスト全体で通した (operationId, status) と、受信した WS メッセージ種別 */
export const coverage = { rest: new Set<string>(), serverTypes: new Set<string>(), eventTypes: new Set<string>(), clientTypes: new Set<string>() };

function check(label: string, v: ValidateFunction, data: unknown): void {
  if (!v(data)) violations.push(`${label}: ${ajv.errorsText(v.errors)} :: ${JSON.stringify(data).slice(0, 300)}`);
}

/** OpenAPI の operationId → { path, method, op } */
export function opOf(operationId: string): { path: string; method: string; op: any } {
  for (const [path, item] of Object.entries<any>(openapi.paths)) {
    for (const [method, op] of Object.entries<any>(item)) if (op.operationId === operationId) return { path, method, op };
  }
  throw new Error(`operationId not in openapi.json: ${operationId}`);
}

function validateRest(operationId: string, status: number, contentType: string, json: unknown): void {
  const { op } = opOf(operationId);
  const resp = op.responses[String(status)];
  if (!resp) {
    violations.push(`${operationId}: status ${status} is not documented in openapi.json`);
    return;
  }
  coverage.rest.add(`${operationId} ${status}`);
  const schema = resp.content?.['application/json']?.schema;
  if (schema) {
    assert.match(contentType, /application\/json/, `${operationId} content-type`);
    check(
      `${operationId} ${status}`,
      compile(`rest:${schema.$ref ?? JSON.stringify(schema)}`, () => ({ components: openapi.components, allOf: [schema] })),
      json,
    );
  }
}

const validateServer = () => compile('ws:server', () => ({ $defs: events.$defs, ...events.serverMessage }));
const validateClient = () => compile('ws:client', () => ({ $defs: events.$defs, ...events.clientMessage }));

export interface Started {
  app: App;
  port: number;
  base: string;
  stop(): Promise<void>;
}
export async function start(opts: AppOptions = {}): Promise<Started> {
  const app = createApp({ pingIntervalMs: 0, log: (m, e) => violations.push(`server log: ${m} ${String(e)}`), ...opts });
  const port = await app.listen(0, '127.0.0.1');
  return { app, port, base: `http://127.0.0.1:${port}`, stop: () => app.close() };
}

export interface CallOpts {
  params?: Record<string, string>;
  token?: string;
  /** token の渡し方（既定 bearer） */
  via?: 'bearer' | 'query';
  json?: unknown;
  raw?: { body: Buffer; contentType: string };
  headers?: Record<string, string>;
  query?: Record<string, string>;
}
export interface CallResult {
  status: number;
  headers: Headers;
  json: any;
  bytes: Buffer;
}

/** operationId でエンドポイントを呼び、spec に照らして応答を検証する */
export async function call(s: Started, operationId: string, o: CallOpts = {}): Promise<CallResult> {
  const { path, method } = opOf(operationId);
  let url = path.replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent(o.params?.[k] ?? ''));
  const qs = new URLSearchParams(o.query);
  if (o.token && o.via === 'query') qs.set('token', o.token);
  if ([...qs].length) url += `?${qs}`;
  const headers: Record<string, string> = { ...o.headers };
  if (o.token && o.via !== 'query') headers.Authorization = `Bearer ${o.token}`;
  let body: Buffer | string | undefined;
  if (o.raw) {
    headers['Content-Type'] = o.raw.contentType;
    body = o.raw.body;
  } else if (o.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(o.json);
  }
  const res = await fetch(s.base + url, { method: method.toUpperCase(), headers, ...(body !== undefined ? { body: body as never } : {}) });
  const bytes = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get('content-type') ?? '';
  let json: any;
  if (ct.includes('application/json')) json = JSON.parse(bytes.toString('utf8'));
  if (res.status !== 304) validateRest(operationId, res.status, ct, json);
  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'CORS header');
  return { status: res.status, headers: res.headers, json, bytes };
}

export async function createRoom(s: Started, json: unknown = {}) {
  const r = await call(s, 'createRoom', { json });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json as { roomId: string; tokens: { gm: string; pl: string; spectator: string } };
}

/** WS クライアント。受信は全件 events.json で検証する */
export class Client {
  readonly ws: WebSocket;
  readonly received: any[] = [];
  closed?: { code: number; reason: string };
  private waiters: Array<() => void> = [];
  private reqSeq = 0;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8'));
      check(`ws ${msg?.type}`, validateServer(), msg);
      coverage.serverTypes.add(msg?.type);
      if (msg?.type === 'event') coverage.eventTypes.add(msg.event?.type);
      this.received.push(msg);
      this.wake();
    });
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString('utf8') };
      this.wake();
    });
  }
  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  static async connect(s: Started, roomId: string, token: string, query: Record<string, string> = {}): Promise<Client> {
    const qs = new URLSearchParams({ token, ...query });
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/rooms/${roomId}/ws?${qs}`);
    const c = new Client(ws);
    await new Promise<void>((res, rej) => {
      ws.once('open', () => res());
      ws.once('error', rej);
    });
    return c;
  }

  /** 条件に合う未読メッセージを 1 件取り出す（取り出したものは received から消す） */
  async next(pred: (m: any) => boolean, timeoutMs = 5000): Promise<any> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const i = this.received.findIndex(pred);
      if (i >= 0) return this.received.splice(i, 1)[0];
      if (this.closed) throw new Error(`socket closed (${this.closed.code}) while waiting`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timeout waiting for message; received: ${JSON.stringify(this.received).slice(0, 500)}`);
      await new Promise<void>((res) => {
        const t = setTimeout(res, left);
        this.waiters.push(() => {
          clearTimeout(t);
          res();
        });
      });
    }
  }
  snapshot() {
    return this.next((m) => m.type === 'snapshot');
  }
  event(type: string, extra: (e: any) => boolean = () => true) {
    return this.next((m) => m.type === 'event' && m.event.type === type && extra(m.event));
  }

  send(msg: Record<string, unknown>): void {
    coverage.clientTypes.add(String(msg.type));
    check(`client ${msg.type}`, validateClient(), msg);
    this.ws.send(JSON.stringify(msg));
  }
  /** reqId を付けて送り、対応する reply を返す */
  async request(msg: Record<string, unknown>, o: { invalid?: boolean } = {}): Promise<any> {
    const reqId = `q${++this.reqSeq}`;
    if (o.invalid) this.ws.send(JSON.stringify({ ...msg, reqId })); // わざと不正な入力（クライアント側の検証を通さない）
    else this.send({ ...msg, reqId });
    return this.next((m) => m.type === 'reply' && m.reqId === reqId);
  }
  /** 検証なしで生の文字列を送る（不正入力用） */
  sendRaw(data: string | Buffer): void {
    this.ws.send(data);
  }
  /** 受信待ちが無いことの確認用: しばらく待って、条件に合うものが来ていないこと */
  async expectNone(pred: (m: any) => boolean, ms = 200, since = 0): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
    const hits = this.received.slice(since).filter(pred);
    assert.equal(hits.length, 0, `unexpected: ${JSON.stringify(hits)}`);
  }
  async waitClosed(timeoutMs = 5000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error('timeout waiting for close');
      await new Promise<void>((res) => {
        const t = setTimeout(res, 50);
        this.waiters.push(() => {
          clearTimeout(t);
          res();
        });
      });
    }
    return this.closed;
  }
  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) this.ws.close();
  }
}

/** 1x1 の PNG */
export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export async function waitFor(cond: () => boolean, timeoutMs = 5000, stepMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
