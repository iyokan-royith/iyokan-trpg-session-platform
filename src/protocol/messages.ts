/**
 * WebSocket メッセージ: クライアント→サーバのコマンド、サーバ→クライアントの snapshot / event / reply。
 * すべて `type` で判別するユニオン。
 */
import { z } from 'zod';
import {
  CharacterInputSchema,
  CharacterSchema,
  ChatMessageSchema,
  ChatTabSchema,
  ErrorBodySchema,
  Id,
  MapStateSchema,
  PanelInputSchema,
  PanelSchema,
  ParticipantSchema,
  PieceInputSchema,
  PieceSchema,
  RoomSchema,
  RoomStateSchema,
  SpeakerSchema,
} from './schemas.ts';

/**
 * 部分更新スキーマを作る。全フィールドが省略可能で、元々 optional なフィールドは null で「削除」できる。
 * id は更新対象から除く。
 */
export function patchOf<T extends z.ZodObject<z.ZodRawShape>>(schema: T, omit: string[] = ['id']) {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(schema.shape)) {
    if (omit.includes(k)) continue;
    const t = v as z.ZodType;
    const optional = t.safeParse(undefined).success;
    shape[k] = optional ? t.nullable().optional() : t.optional();
  }
  return z.object(shape).strict();
}

export const CharacterPatchSchema = patchOf(CharacterSchema).meta({ id: 'CharacterPatch' });
export const PiecePatchSchema = patchOf(PieceSchema).meta({ id: 'PiecePatch' });
export const PanelPatchSchema = patchOf(PanelSchema).meta({ id: 'PanelPatch' });
export const MapPatchSchema = patchOf(MapStateSchema, []).meta({ id: 'MapPatch' });
export const TabPatchSchema = patchOf(ChatTabSchema).meta({ id: 'TabPatch' });
export const RoomPatchSchema = z
  .object({ name: z.string().max(200).optional(), system: z.string().min(1).max(100).optional() })
  .strict()
  .meta({ id: 'RoomPatch', description: 'GM のみ' });

const req = { reqId: z.string().max(100).optional() };
const cmd = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), ...req, ...shape });

const chatCommon = {
  tabId: Id,
  speaker: SpeakerSchema,
  color: z.string().max(64).optional(),
  /** 秘話の宛先（フラグとして全員に配られる） */
  to: z.array(Id).max(100).optional(),
  /** シークレットダイス（フラグとして全員に配られる） */
  secret: z.boolean().optional(),
};

// ---- client → server ----
export const ClientMessageSchema = z
  .discriminatedUnion('type', [
    cmd('hello', { name: z.string().min(1).max(200) }).meta({ description: '表示名の設定。join は接続（トークン）で暗黙に行われる' }),
    cmd('chat.send', { ...chatCommon, text: z.string().min(1).max(10000) }).meta({
      description: '発言。text がダイスコマンドとして解釈できる場合はダイスとして振られる',
    }),
    cmd('dice.roll', { ...chatCommon, command: z.string().min(1).max(2000) }),
    cmd('character.add', { character: CharacterInputSchema }),
    cmd('character.update', { id: Id, patch: CharacterPatchSchema }),
    cmd('character.remove', { id: Id }),
    cmd('piece.add', { piece: PieceInputSchema }),
    cmd('piece.update', { id: Id, patch: PiecePatchSchema }),
    cmd('piece.remove', { id: Id }),
    cmd('panel.add', { panel: PanelInputSchema }),
    cmd('panel.update', { id: Id, patch: PanelPatchSchema }),
    cmd('panel.remove', { id: Id }),
    cmd('map.update', { patch: MapPatchSchema }),
    cmd('tab.add', { name: z.string().min(1).max(200) }),
    cmd('tab.update', { id: Id, patch: TabPatchSchema }),
    cmd('tab.remove', { id: Id }),
    cmd('room.update', { patch: RoomPatchSchema }),
  ])
  .meta({ id: 'ClientMessage' });
export type ClientMessage = z.infer<typeof ClientMessageSchema>;
export type ClientMessageType = ClientMessage['type'];

// ---- server → client ----
const ev = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), ...shape });

export const RoomEventSchema = z
  .discriminatedUnion('type', [
    ev('chat.message', { message: ChatMessageSchema }),
    ev('character.added', { character: CharacterSchema }),
    ev('character.updated', { character: CharacterSchema }),
    ev('character.removed', { id: Id }),
    ev('piece.added', { piece: PieceSchema }),
    ev('piece.updated', { piece: PieceSchema }),
    ev('piece.removed', { id: Id }),
    ev('panel.added', { panel: PanelSchema }),
    ev('panel.updated', { panel: PanelSchema }),
    ev('panel.removed', { id: Id }),
    ev('map.updated', { map: MapStateSchema }),
    ev('tab.added', { tab: ChatTabSchema }),
    ev('tab.updated', { tab: ChatTabSchema }),
    ev('tab.removed', { id: Id }),
    ev('room.updated', { room: RoomSchema }),
    ev('participant.joined', { participant: ParticipantSchema }),
    ev('participant.left', { id: Id }),
    ev('participant.updated', { participant: ParticipantSchema }),
    ev('state.replaced', { state: RoomStateSchema }),
    ev('room.expiring', { expiresAt: z.number().int() }).meta({
      description:
        '部屋の強制終了（作成から ROOM_MAX_LIFETIME_MS）の予告。終了の ROOM_EXPIRY_WARNING_MS 前に、接続中の全員へ 1 回配る。' +
        'expiresAt = 終了時刻（epoch ms）。その時刻に WS は close 4410（reason "room destroyed (expired)"）で閉じ、部屋は消える。' +
        '状態（state）には載らない。予告より後に入った人は snapshot.expiresAt・GET /api/rooms/{roomId} の expiresAt で終了時刻を知る',
    }),
  ])
  .meta({ id: 'RoomEvent', description: '更新系イベントは更新後の完全なオブジェクトを運ぶ（クライアントは差し替えるだけでよい）' });
export type RoomEvent = z.infer<typeof RoomEventSchema>;

export const SnapshotMessageSchema = z
  .object({
    type: z.literal('snapshot'),
    seq: z.number().int().nonnegative(),
    state: RoomStateSchema,
    self: ParticipantSchema,
    participants: z.array(ParticipantSchema),
    /** 部屋の強制終了時刻（epoch ms）。期限の無いサーバ（ROOM_MAX_LIFETIME_MS=0。セルフデプロイの既定）では無い */
    expiresAt: z.number().int().optional(),
  })
  .meta({ id: 'SnapshotMessage', description: '接続直後に 1 回。以降の event の seq は snapshot.seq + 1 から連番' });

export const EventMessageSchema = z
  .object({ type: z.literal('event'), seq: z.number().int().positive(), event: RoomEventSchema })
  .meta({ id: 'EventMessage' });
export type EventMessage = z.infer<typeof EventMessageSchema>;

export const ReplySchema = z
  .object({
    type: z.literal('reply'),
    reqId: z.string().optional(),
    ok: z.boolean(),
    /** 成功時の付加情報（add 系は採番した id を返す） */
    result: z.object({ id: Id.optional() }).optional(),
    error: ErrorBodySchema.optional(),
  })
  .meta({ id: 'Reply' });
export type Reply = z.infer<typeof ReplySchema>;

export const ServerMessageSchema = z
  .discriminatedUnion('type', [SnapshotMessageSchema, EventMessageSchema, ReplySchema])
  .meta({ id: 'ServerMessage' });
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
export type SnapshotMessage = z.infer<typeof SnapshotMessageSchema>;
