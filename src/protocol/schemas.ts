/**
 * データモデルの zod スキーマ（唯一の定義）。
 * 型は `z.infer` で得る。spec/*.json はここから生成する（scripts/gen-spec.ts）。
 *
 * 秘匿性は無い: ChatMessage.secret / to は「UI が隠すための印」であり、サーバは全員に配る。
 */
import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

export const Id = z.string().min(1).max(100).meta({ id: 'Id' });
export const Sha256 = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'sha256 hex (lowercase, 64 chars)')
  .meta({ id: 'Sha256', description: '画像の sha256（小文字 hex）。メッセージ中の画像は常にこれで参照する' });
const Name = z.string().min(1).max(200);
const Color = z.string().max(64);
const Int = z.number().int();
/** グリッド単位の座標・寸法 */
const Num = z.number().finite();

export const RoleSchema = z.enum(['gm', 'pl', 'spectator']).meta({ id: 'Role' });
export type Role = z.infer<typeof RoleSchema>;

export const RoomSchema = z
  .object({
    id: Id,
    name: z.string().max(200),
    /** BCDice のシステム ID（例: "DiceBot", "Cthulhu7th"） */
    system: z.string().min(1).max(100),
    createdAt: Int,
  })
  .meta({ id: 'Room' });
export type Room = z.infer<typeof RoomSchema>;

export const StatusSchema = z
  .object({ label: z.string().max(200), value: Num, max: Num.optional() })
  .meta({ id: 'Status' });
export const ParamSchema = z
  .object({ label: z.string().max(200), value: z.string().max(2000) })
  .meta({ id: 'Param' });

/** キャラクターの本体フィールド（id 以外）。作成・更新・保存の共通元 */
const characterFields = {
  name: Name,
  image: Sha256.optional(),
  color: Color.optional(),
  status: z.array(StatusSchema).max(200),
  params: z.array(ParamSchema).max(200),
  memo: z.string().max(50000),
  /** チャットパレット（改行区切りのコマンド文字列） */
  commands: z.string().max(50000),
  initiative: Num.optional(),
  /** サーバが解釈しない拡張欄（任意 JSON オブジェクト）。ココフォリア由来の未知キーは ext.ccfolia に入る */
  ext: z.record(z.string(), z.unknown()),
  /** 所有者の participant id（v0 では表示用。強制しない） */
  owner: Id.optional(),
};

export const CharacterSchema = z.object({ id: Id, ...characterFields }).meta({ id: 'Character' });
export type Character = z.infer<typeof CharacterSchema>;

export const CharacterInputSchema = z
  .object({ ...characterFields })
  .partial({ status: true, params: true, memo: true, commands: true, ext: true })
  .meta({ id: 'CharacterInput', description: 'id はサーバが採番する。省略した配列/文字列は空になる' });
export type CharacterInput = z.infer<typeof CharacterInputSchema>;

const pieceFields = {
  characterId: Id.optional(),
  image: Sha256.optional(),
  x: Num,
  y: Num,
  width: Num.positive(),
  height: Num.positive(),
  z: Num,
  label: z.string().max(200).optional(),
  locked: z.boolean().optional(),
};
export const PieceSchema = z.object({ id: Id, ...pieceFields }).meta({ id: 'Piece' });
export type Piece = z.infer<typeof PieceSchema>;
export const PieceInputSchema = z
  .object({ ...pieceFields })
  .partial({ width: true, height: true, z: true })
  .meta({ id: 'PieceInput', description: 'width/height 省略時 1、z 省略時は最前面' });
export type PieceInput = z.infer<typeof PieceInputSchema>;

const panelFields = {
  image: Sha256.optional(),
  color: Color.optional(),
  text: z.string().max(2000).optional(),
  x: Num,
  y: Num,
  width: Num.positive(),
  height: Num.positive(),
  z: Num,
  locked: z.boolean().optional(),
};
export const PanelSchema = z.object({ id: Id, ...panelFields }).meta({ id: 'Panel' });
export type Panel = z.infer<typeof PanelSchema>;
export const PanelInputSchema = z
  .object({ ...panelFields })
  .partial({ width: true, height: true, z: true })
  .meta({ id: 'PanelInput' });
export type PanelInput = z.infer<typeof PanelInputSchema>;

export const RectSchema = z.object({ x: Num, y: Num, width: Num.positive(), height: Num.positive() }).meta({ id: 'Rect' });

export const MapStateSchema = z
  .object({
    background: Sha256.optional(),
    foreground: Sha256.optional(),
    foregroundRect: RectSchema.optional(),
    /** 1 マスのピクセル数（背景画像上） */
    gridSize: Num.positive(),
    gridColor: Color.optional(),
    showGrid: z.boolean(),
    /** マップの幅・高さ（グリッド単位） */
    width: Num.positive(),
    height: Num.positive(),
  })
  .meta({ id: 'MapState' });
export type MapState = z.infer<typeof MapStateSchema>;

export const ChatTabSchema = z.object({ id: Id, name: Name }).meta({ id: 'ChatTab' });
export type ChatTab = z.infer<typeof ChatTabSchema>;

export const SpeakerSchema = z
  .object({
    kind: z.enum(['character', 'player']),
    characterId: Id.optional(),
    name: Name,
  })
  .meta({ id: 'Speaker' });
export type Speaker = z.infer<typeof SpeakerSchema>;

export const DiceRandSchema = z.object({ kind: z.string().max(50), sides: Int, value: Int }).meta({ id: 'DiceRand' });
export const DiceResultSchema = z
  .object({
    system: z.string().min(1).max(100),
    command: z.string().max(2000),
    result: z.string().max(10000),
    success: z.boolean().optional(),
    failure: z.boolean().optional(),
    critical: z.boolean().optional(),
    fumble: z.boolean().optional(),
    /** BCDice secret result flag (e.g. s2d6). */
    secret: z.boolean().optional(),
    rands: z.array(DiceRandSchema).max(1000).optional(),
  })
  .meta({ id: 'DiceResult' });
export type DiceResult = z.infer<typeof DiceResultSchema>;

export const ChatMessageSchema = z
  .object({
    id: Id,
    tabId: Id,
    speaker: SpeakerSchema,
    text: z.string().max(10000),
    color: Color.optional(),
    /** 秘話の宛先 participant id。**フィルタされない**（全員に配られる。隠すのは UI の責任） */
    to: z.array(Id).max(100).optional(),
    /** シークレットダイス。**フィルタされない** */
    secret: z.boolean().optional(),
    dice: DiceResultSchema.optional(),
    createdAt: Int,
    authorId: Id,
  })
  .meta({ id: 'ChatMessage' });
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ParticipantSchema = z
  .object({ id: Id, name: Name, role: RoleSchema, connected: z.boolean() })
  .meta({ id: 'Participant' });
export type Participant = z.infer<typeof ParticipantSchema>;

export const ImageMetaSchema = z
  .object({ hash: Sha256, mime: z.string().max(100), size: Int.nonnegative() })
  .meta({ id: 'ImageMeta' });
export type ImageMeta = z.infer<typeof ImageMetaSchema>;

/** 完全状態。GET/PUT /state・エクスポートファイル・snapshot の共通形式 */
export const RoomStateSchema = z
  .object({
    version: z.literal(PROTOCOL_VERSION),
    room: RoomSchema,
    map: MapStateSchema,
    characters: z.array(CharacterSchema),
    pieces: z.array(PieceSchema),
    panels: z.array(PanelSchema),
    tabs: z.array(ChatTabSchema).min(1),
    messages: z.array(ChatMessageSchema),
    /** 状態から参照されている画像のメタ（実体は含まない。取得は画像 API） */
    images: z.array(ImageMetaSchema),
  })
  .meta({ id: 'RoomState' });
export type RoomState = z.infer<typeof RoomStateSchema>;

export const ErrorCodeSchema = z
  .enum([
    'BAD_REQUEST',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'CONFLICT',
    'NOT_DICE',
    'PAYLOAD_TOO_LARGE',
    'INTERNAL',
  ])
  .meta({ id: 'ErrorCode' });
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export const ErrorBodySchema = z
  .object({ code: ErrorCodeSchema, message: z.string() })
  .meta({ id: 'ErrorBody' });
export type ErrorBody = z.infer<typeof ErrorBodySchema>;
