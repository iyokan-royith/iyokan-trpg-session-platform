/**
 * zod（src/protocol）から spec/openapi.json と spec/events.json を生成する。
 * `npm run spec:gen` で書き出し。test/spec.test.ts が「生成結果 == コミット済みファイル」を検査する。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ClientMessageSchema, ENDPOINTS, ErrorResponseSchema, PROTOCOL_VERSION, SPEC_VERSION, ServerMessageSchema } from '../src/protocol/index.ts';
import type { Endpoint } from '../src/protocol/index.ts';

type Json = Record<string, unknown>;

/** `.meta({id})` 付きスキーマ群を `$defs`（id → JSON Schema）に集める。参照は `refPrefix + id` */
function bundle(root: z.ZodType, refPrefix: string, io: 'input' | 'output' = 'output') {
  const out = z.toJSONSchema(root, {
    target: 'draft-2020-12',
    io,
    reused: 'inline',
    unrepresentable: 'throw',
    uri: (id: string) => `${refPrefix}${id}`,
  } as never) as Json;
  return out;
}

function stripDefs(j: Json): { schema: Json; defs: Record<string, Json> } {
  const { $defs, $schema: _s, ...rest } = j as { $defs?: Record<string, Json>; $schema?: string };
  return { schema: rest as Json, defs: $defs ?? {} };
}

function collect(schemas: z.ZodType[], refPrefix: string, io: 'input' | 'output') {
  const defs: Record<string, Json> = {};
  const roots: Json[] = [];
  for (const s of schemas) {
    const { schema, defs: d } = stripDefs(bundle(s, refPrefix, io));
    Object.assign(defs, d);
    roots.push(schema);
  }
  return { roots, defs };
}

export function buildOpenApi(): Json {
  // zod はルート直下の参照だけ `#/$defs/` で出すため、最後に全体を components 参照へ揃える
  return JSON.parse(JSON.stringify(buildOpenApiRaw()).replaceAll('#/$defs/', '#/components/schemas/')) as Json;
}

function buildOpenApiRaw(): Json {
  const paths: Json = {};
  const allSchemas: z.ZodType[] = [ErrorResponseSchema];
  const refPrefix = '#/components/schemas/';
  const jsonSchemaOf = (s: z.ZodType) => {
    allSchemas.push(s);
    // ルートがメタ id を持つなら $ref、無ければ inline
    const { schema } = stripDefs(bundle(s, refPrefix));
    return schema;
  };

  for (const ep of ENDPOINTS as Endpoint[]) {
    const op: Json = { operationId: ep.operationId, summary: ep.summary };
    const parameters: Json[] = (ep.pathParams ?? []).map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: name === 'hash' ? { type: 'string', pattern: '^[0-9a-f]{64}$' } : { type: 'string' },
    }));
    if (ep.auth === 'admin') {
      op.security = [{ adminKey: [] }];
    } else if (ep.auth !== 'none') {
      // 実装（src/server/http.ts の bearer）は GET 以外ではクエリの token を読まない
      if (!ep.upgrade && ep.method === 'get') {
        parameters.push({ name: 'token', in: 'query', required: false, schema: { type: 'string' }, description: 'Bearer の代替（GET のみ。OBS・img タグ用）' });
      }
      op.security = [{ bearer: [] }];
      op['x-roles'] = ep.auth;
    }
    for (const q of ep.query ?? []) {
      parameters.push({ name: q.name, in: 'query', required: q.required ?? false, schema: { type: 'string' }, description: q.description });
    }
    if (parameters.length) op.parameters = parameters;
    if (ep.body) op.requestBody = { required: true, content: { 'application/json': { schema: jsonSchemaOf(ep.body) } } };
    if (ep.rawBody) {
      op.requestBody = {
        required: true,
        content: Object.fromEntries(ep.rawBody.contentTypes.map((c) => [c, { schema: { type: 'string', format: 'binary' } }])),
      };
    }
    const responses: Json = {};
    if (ep.response) responses['200'] = { description: 'OK', content: { 'application/json': { schema: jsonSchemaOf(ep.response) } } };
    if (ep.rawResponse) {
      responses['200'] = {
        description: ep.rawResponse.description,
        ...(ep.rawResponse.headers
          ? { headers: Object.fromEntries(Object.entries(ep.rawResponse.headers).map(([k, v]) => [k, { schema: { type: 'string', example: v } }])) }
          : {}),
        content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
      };
    }
    if (ep.upgrade) responses['101'] = { description: 'Switching Protocols（WebSocket）' };
    const err = { description: 'エラー', content: { 'application/json': { schema: { $ref: `${refPrefix}ErrorResponse` } } } };
    const codes = ep.auth === 'none' ? ['400'] : ep.auth === 'admin' ? ['401', '404'] : ['400', '401', '403', '404'];
    if (ep.body || ep.rawBody) codes.push('413');
    if (ep.operationId === 'createRoom') codes.push('503'); // SERVER_FULL
    if (ep.operationId === 'putState') codes.push('503'); // STORAGE_FULL (image metadata count)
    if (ep.operationId === 'getState') codes.push('503'); // SERVER_FULL (concurrent state responses)
    if (ep.operationId === 'uploadImage') codes.push('415', '503'); // UNSUPPORTED_IMAGE / STORAGE_FULL
    // 公開サーバのレート制限・同時数の上限（RATE_LIMITED）。selfhost の既定では無効
    if (['createRoom', 'uploadImage', 'connectWebSocket'].includes(ep.operationId)) codes.push('429');
    for (const code of codes) {
      responses[code] =
        code === '429'
          ? {
              ...err,
              description: 'IP ごとのレート制限、または同時数の上限（error.code = RATE_LIMITED）。Retry-After（秒）だけ待ってやり直す',
              headers: { 'Retry-After': { description: '再試行までの秒数', schema: { type: 'integer', minimum: 1 } } },
            }
          : err;
    }
    op.responses = responses;
    const p = (paths[ep.path] ??= {}) as Json;
    p[ep.method] = op;
  }

  const { defs } = collect(allSchemas, refPrefix, 'output');
  const schemas = Object.fromEntries(Object.entries(defs).sort(([a], [b]) => a.localeCompare(b)));
  return {
    openapi: '3.1.0',
    info: {
      title: 'trpg-session-platform API',
      version: SPEC_VERSION,
      description:
        `spec のバージョン ${SPEC_VERSION}。互換性が壊れる変更ではメジャーバージョンを上げる。変更点は CHANGELOG.md。\n` +
        '生成物（src/protocol から scripts/gen-spec.ts で生成。手で編集しない）。\n' +
        '秘匿性は無い: メッセージの secret / to はフラグであり、サーバは全員（観戦者含む）に配る。隠すのは UI の責任。\n' +
        'WebSocket（GET /api/rooms/{roomId}/ws?token=）のメッセージは spec/events.json を参照。',
    },
    paths,
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: '部屋の招待トークン（gm / pl / spectator）' },
        adminKey: { type: 'http', scheme: 'bearer', description: '運営者の管理鍵（サーバの環境変数 ADMIN_KEY）。部屋の招待トークンとは別。Authorization ヘッダのみ' },
      },
      schemas,
    },
  };
}

export function buildEvents(): Json {
  const prefix = '#/$defs/';
  const client = stripDefs(bundle(ClientMessageSchema, prefix, 'input'));
  const server = stripDefs(bundle(ServerMessageSchema, prefix, 'output'));
  const defs = { ...server.defs, ...client.defs };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'trpg-session-platform WebSocket messages',
    description:
      `生成物（手で編集しない）。spec バージョン ${SPEC_VERSION}（互換性が壊れる変更ではメジャーバージョンを上げる）。接続: GET /api/rooms/{roomId}/ws?token=<token>。` +
      '接続直後に snapshot、以降は event（seq 連番）と reply（reqId 対応）。秘匿性は無い（secret/to は全員に配られるフラグ）。',
    version: SPEC_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    clientMessage: client.schema,
    serverMessage: server.schema,
    $defs: Object.fromEntries(Object.entries(defs).sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function serialize(j: Json): string {
  return JSON.stringify(j, null, 2) + '\n';
}

export const SPEC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'spec');

export function buildAll(): Record<string, string> {
  return { 'openapi.json': serialize(buildOpenApi()), 'events.json': serialize(buildEvents()) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(SPEC_DIR, { recursive: true });
  for (const [name, text] of Object.entries(buildAll())) {
    writeFileSync(resolve(SPEC_DIR, name), text, 'utf8');
    console.log(`wrote spec/${name} (${text.length} bytes)`);
  }
}
