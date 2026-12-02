/**
 * データモデルの zod スキーマ（唯一の定義）。
 * 型は `z.infer` で得る。spec/*.json はここから生成する（scripts/gen-spec.ts）。
 *
 * 秘匿性は無い: ChatMessage.secret / to は「UI が隠すための印」であり、サーバは全員に配る。
 */
import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

/** F2: finite per-room structural ceilings; retain enough headroom for long sessions. */
export const ROOM_STATE_LIMITS = { characters: 500, pieces: 500, panels: 500, tabs: 32, messages: 5000, extBytes: 16 * 1024 } as const;

/**
 * spec（spec/openapi.json の info.version と spec/events.json の version）の版。定義はここ 1 か所。
 * SemVer。互換性が壊れる変更ではメジャーバージョンを上げる（ベータ中は 1.0.0-beta.YYYYMMDD）。変更点は CHANGELOG.md に書く。
 * PROTOCOL_VERSION（状態のデータ形式の版。RoomState.version）とは別物。
 */
export const SPEC_VERSION = '1.0.0-beta.20261202';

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
  ext: z.record(z.string(), z.unknown()).refine((value) => Buffer.byteLength(JSON.stringify(value)) <= ROOM_STATE_LIMITS.extBytes, `ext exceeds ${ROOM_STATE_LIMITS.extBytes} bytes`),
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
  characterId: Id.describe(
    'この駒のキャラクター（必須）。すべての駒は必ず 1 人のキャラクターに紐づき、キャラクターは駒を 0 または 1 個だけ持つ（サーバが強制）。' +
      '存在しないキャラクター → NOT_FOUND、すでに駒を持つキャラクター → CONFLICT。キャラクターを削除すると駒も一緒に消える',
  ),
  image: Sha256.optional().describe('駒の画像。省略するとキャラクターの画像（それも無ければ名前の頭文字）で描くのが標準的な見せ方'),
  x: Num,
  y: Num,
  width: Num.positive(),
  height: Num.positive(),
  z: Num,
  label: z.string().max(200).optional().describe('駒に出す名前。省略するとキャラクター名で描くのが標準的な見せ方'),
  locked: z.boolean().optional(),
};
export const PieceSchema = z
  .object({ id: Id, ...pieceFields })
  .meta({ id: 'Piece', description: '盤面に出ているキャラクター。キャラクターと 1 対 1（characterId 必須・同じキャラの駒は 1 個まで）。座標は盤面の外でもよい' });
export type Piece = z.infer<typeof PieceSchema>;
export const PieceInputSchema = z
  .object({ ...pieceFields })
  .partial({ width: true, height: true, z: true })
  .meta({ id: 'PieceInput', description: 'width/height 省略時 1、z 省略時は最前面。characterId は必須（キャラクターが駒を持っていなければ置ける）' });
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

export const ForegroundFitSchema = z.enum(['contain', 'cover']).meta({ id: 'ForegroundFit' });
export const ForegroundAnchorSchema = z
  .enum(['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'])
  .meta({ id: 'ForegroundAnchor' });

export const MapStateSchema = z
  .object({
    background: Sha256.optional().describe(
      '背景画像。盤面より後ろで、マップの表示領域（画面）全体に広がる画像。ズーム・パンには追従せず、表示領域をアスペクト比を保ったまま中央基準で埋める。' +
        '盤面の外に置いた駒の後ろにも見える',
    ),
    foreground: Sha256.optional().describe(
      '前景画像。盤面（width × height マス）に表示する画像。グリッドと駒はこの画像の上に重なる。当てはめ方は foregroundFit と foregroundAnchor。' +
        '以前は background が盤面の画像、foreground が駒の上に重ねる画像だったが、意味を入れ替えた',
    ),
    foregroundFit: ForegroundFitSchema.optional().describe(
      '前景画像を盤面に当てはめる方法（アスペクト比は常に保つ。引き伸ばさない）。省略時は contain。' +
        'contain = 画像全体が盤面に収まり、余白が出る。cover = 短辺を盤面いっぱいに合わせ、はみ出した部分は切る（CSS の object-fit と同じ）',
    ),
    foregroundAnchor: ForegroundAnchorSchema.optional().describe(
      '前景画像の基準点。contain で出る余白、cover で切り取る部分を、どちら寄せにするか（CSS の object-position 相当。top = 上端に寄せる、など）。省略時は center',
    ),
    gridSize: Num.positive().describe(
      'グリッドの基準サイズ（ピクセル）。サーバも標準クライアントも描画には使わず、保存するだけの値（グリッド線は width × height のマスごとに引く）。' +
        '以前は「1 マスのピクセル数（背景画像上）」と説明していたが、前景画像（盤面の画像）の寸法と結び付いた規則は無い',
    ),
    gridColor: Color.optional(),
    showGrid: z.boolean(),
    /** マップの幅・高さ（グリッド単位） */
    width: Num.positive(),
    height: Num.positive(),
  })
  .meta({
    id: 'MapState',
    description:
      'background = 画面全体の背景、foreground = 盤面の画像。座標・寸法はグリッド（マス）単位。古い foregroundRect は廃止（PUT /state や snapshot では無視され、map.update の patch に含めると BAD_REQUEST）',
  });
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
    characters: z.array(CharacterSchema).max(ROOM_STATE_LIMITS.characters),
    pieces: z.array(PieceSchema).max(ROOM_STATE_LIMITS.pieces),
    panels: z.array(PanelSchema).max(ROOM_STATE_LIMITS.panels),
    tabs: z.array(ChatTabSchema).min(1).max(ROOM_STATE_LIMITS.tabs),
    messages: z.array(ChatMessageSchema).max(ROOM_STATE_LIMITS.messages),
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
    /** 画像の形式が許可されていない・中身が宣言と違う・判定できない（415） */
    'UNSUPPORTED_IMAGE',
    /** 同時に存在できる部屋数の上限（公開サーバの満室。503） */
    'SERVER_FULL',
    /** サーバ全体の画像保存量の上限（503） */
    'STORAGE_FULL',
    /** 部屋状態の件数・バイト予算超過（413） */
    'STATE_LIMIT',
    /** IP ごとのレート制限（429。Retry-After 秒を見て待つ）。公開サーバ用。部屋作成・WS 接続・画像アップロード */
    'RATE_LIMITED',
    'INTERNAL',
  ])
  .meta({ id: 'ErrorCode' });
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export const ErrorBodySchema = z
  .object({ code: ErrorCodeSchema, message: z.string() })
  .meta({ id: 'ErrorBody' });
export type ErrorBody = z.infer<typeof ErrorBodySchema>;
