/**
 * REST エンドポイント定義（OpenAPI 生成元）。
 * 認証: `Authorization: Bearer <token>`。GET と WS は `?token=` も可（OBS・img タグ用）。
 * 秘匿性は無い: 観戦トークンでも secret/to 付きメッセージを含む全状態が読める。
 */
import { z } from 'zod';
import { ErrorBodySchema, Id, ImageMetaSchema, ParticipantSchema, RoleSchema, RoomSchema, RoomStateSchema } from './schemas.ts';
import type { Role } from './schemas.ts';

export const CreateRoomRequestSchema = z
  .object({ name: z.string().max(200).optional(), system: z.string().min(1).max(100).optional() })
  .meta({ id: 'CreateRoomRequest' });
export const CreateRoomResponseSchema = z
  .object({
    roomId: Id,
    tokens: z.object({ gm: z.string(), pl: z.string(), spectator: z.string() }),
  })
  .meta({ id: 'CreateRoomResponse', description: '3 種の招待トークン。GM トークンの持ち主が部屋の管理者' });
export const RoomSummarySchema = z
  .object({
    room: RoomSchema,
    role: RoleSchema,
    participants: z.array(ParticipantSchema),
    /** 部屋の強制終了時刻（epoch ms）。期限の無いサーバ（ROOM_MAX_LIFETIME_MS=0。セルフデプロイの既定）では無い */
    expiresAt: z.number().int().optional(),
  })
  .meta({ id: 'RoomSummary' });
export const SystemInfoSchema = z
  .object({ id: z.string(), name: z.string(), sortKey: z.string().optional() })
  .meta({ id: 'SystemInfo' });
export const SystemsResponseSchema = z.object({ systems: z.array(SystemInfoSchema) }).meta({ id: 'SystemsResponse' });
export const OkResponseSchema = z.object({ ok: z.literal(true) }).meta({ id: 'OkResponse' });
export const ErrorResponseSchema = z.object({ error: ErrorBodySchema }).meta({ id: 'ErrorResponse' });
export const ImageUploadResponseSchema = ImageMetaSchema.meta({ id: 'ImageUploadResponse' });

export interface Endpoint {
  operationId: string;
  method: 'get' | 'post' | 'put' | 'delete';
  /** OpenAPI 形式のパス */
  path: string;
  summary: string;
  /** 認証が要るか。要る場合の必要ロール。'admin' = 運営者の管理鍵（Bearer のみ。ADMIN_KEY 未設定のサーバでは 404） */
  auth: 'none' | 'admin' | Role[];
  pathParams?: string[];
  /** 追加のクエリパラメータ（token は auth から自動で付くので書かない。upgrade の場合は token も明示する） */
  query?: Array<{ name: string; description: string; required?: boolean }>;
  /** WebSocket（HTTP Upgrade）。成功は 101。メッセージは spec/events.json */
  upgrade?: boolean;
  /** JSON リクエストボディ */
  body?: z.ZodType;
  /** 生バイトのリクエストボディ（画像） */
  rawBody?: { contentTypes: string[] };
  /** 200 の JSON レスポンス */
  response?: z.ZodType;
  /** 200 の生バイトレスポンス */
  rawResponse?: { description: string; headers?: Record<string, string> };
}

const ALL: Role[] = ['gm', 'pl', 'spectator'];

export const ENDPOINTS: Endpoint[] = [
  {
    operationId: 'createRoom',
    method: 'post',
    path: '/api/rooms',
    summary: '部屋を作る',
    auth: 'none',
    body: CreateRoomRequestSchema,
    response: CreateRoomResponseSchema,
  },
  {
    operationId: 'getRoom',
    method: 'get',
    path: '/api/rooms/{roomId}',
    summary: '部屋の概要（自分のロールと参加者）',
    auth: ALL,
    pathParams: ['roomId'],
    response: RoomSummarySchema,
  },
  {
    operationId: 'getState',
    method: 'get',
    path: '/api/rooms/{roomId}/state',
    summary:
      '全状態（エクスポート・初回同期用）。同時に送れる数（全体・IP ごと）の上限を超えると 503（SERVER_FULL, Retry-After 付き）。' +
      '送出期限までに書き終わらない応答は接続ごと切られる（上限・期限はサーバ設定）',
    auth: ALL,
    pathParams: ['roomId'],
    response: RoomStateSchema,
  },
  {
    operationId: 'putState',
    method: 'put',
    path: '/api/rooms/{roomId}/state',
    summary: '状態の流し込み（GM のみ。接続中の全員に state.replaced が配られる）',
    auth: ['gm'],
    pathParams: ['roomId'],
    body: RoomStateSchema,
    response: OkResponseSchema,
  },
  {
    operationId: 'uploadImage',
    method: 'post',
    path: '/api/rooms/{roomId}/images',
    summary: '画像のアップロード（GM・PL。観戦は不可。メモリにのみ保持し、ディスクへは書かない）',
    auth: ['gm', 'pl'],
    pathParams: ['roomId'],
    rawBody: { contentTypes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'] },
    response: ImageUploadResponseSchema,
  },
  {
    operationId: 'getImage',
    method: 'get',
    path: '/api/rooms/{roomId}/images/{hash}',
    summary: '画像の取得（Cache-Control: immutable）',
    auth: ALL,
    pathParams: ['roomId', 'hash'],
    rawResponse: { description: '画像の生バイト', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } },
  },
  {
    operationId: 'connectWebSocket',
    method: 'get',
    path: '/api/rooms/{roomId}/ws',
    summary:
      'WebSocket 接続（メッセージは spec/events.json）。接続直後に snapshot、以後 event（seq 連番）と reply。' +
      '認証失敗・部屋なしは Upgrade 後に close コードで通知する（ブラウザから見えるように）: 4401=トークン無効 / 4404=部屋なし / ' +
      '4410=部屋が破棄された（reason が "room destroyed (expired)"=作成からの最大寿命 / "(admin)"=運営者による削除 / "(idle)"・無印=その他）/ ' +
      '4429=参加者履歴上限（connection close 前に STATE_LIMIT reply を送る）/ 1001=サーバ停止 / 1009=メッセージが大きすぎる。' +
      '429（RATE_LIMITED, Retry-After 付き）は接続頻度の上限（IP ごと）または同時接続数の上限（IP ごと・部屋ごと）で、Upgrade 前の HTTP 応答として返る（ブラウザの WebSocket API からは本文が見えず、接続失敗になる）',
    auth: ALL,
    pathParams: ['roomId'],
    upgrade: true,
    query: [
      { name: 'token', description: '招待トークン（gm / pl / spectator）', required: true },
      { name: 'pid', description: '再接続用: 前回の snapshot.self.id。同じロールの既存参加者なら id を引き継ぐ' },
      { name: 'name', description: '表示名（省略時は再接続なら前回の名前、初回はロール名）' },
    ],
  },
  {
    operationId: 'listSystems',
    method: 'get',
    path: '/api/systems',
    summary: 'BCDice のシステム一覧',
    auth: 'none',
    response: SystemsResponseSchema,
  },
  {
    operationId: 'deleteRoom',
    method: 'delete',
    path: '/api/admin/rooms/{roomId}',
    summary:
      '【運営者用】部屋を削除する。`Authorization: Bearer <管理鍵>`（環境変数 ADMIN_KEY。クエリでは受けない）。' +
      '接続中の WS は close 4410（reason "room destroyed (admin)"）で閉じ、画像も解放される。' +
      'サーバに ADMIN_KEY が設定されていなければこの操作は無効で、どの入力にも 404（存在しないパスと同じ応答）。' +
      '設定されていて鍵が無い・違う場合は 401。部屋が無ければ 404',
    auth: 'admin',
    pathParams: ['roomId'],
    response: OkResponseSchema,
  },
];
