/**
 * ココフォリア駒 JSON の取り込み。
 *
 * 【要検証】ココフォリアの「クリップボードにコピー」で出る JSON の実物は未採取。
 * 公開情報からの推定で、次の形を前提にしている:
 *   {"kind":"character","data":{name, memo, initiative, externalUrl, status:[{label,value,max}],
 *    params:[{label,value}], iconUrl, faces, x, y, angle, width, height, active, secret,
 *    invisible, hideStatus, color, commands, owner}}
 * 実物を採取したらこのコメントとテスト（test/ccfolia.test.ts）を実物に合わせて直すこと。
 * 閉じる条件: 実物 JSON をテストフィクスチャに入れて取り込みが通る。
 *
 * 方針: 寛容に読む。既知キーだけ Character に写し、未知キーと写せなかった既知キーは
 * ext.ccfolia に退避する。iconUrl は外部 URL なので image（sha256）には入れず ext.ccfolia.iconUrl に残す。
 * 必須は data.name のみ（欠けたら分かりやすいエラー）。
 */
import type { CharacterInput, PieceInput } from '../protocol/index.ts';

export class CcfoliaImportError extends Error {}

export interface CcfoliaImport {
  character: CharacterInput;
  /** 駒の配置の手がかり。単位はココフォリア側のもの（未検証）で、そのままグリッド値として使う */
  placement?: Pick<PieceInput, 'x' | 'y' | 'width' | 'height'>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

const KNOWN = new Set(['name', 'memo', 'initiative', 'status', 'params', 'color', 'commands', 'x', 'y', 'width', 'height']);

export function importCcfoliaPiece(input: unknown): CcfoliaImport {
  let json: unknown = input;
  if (typeof json === 'string') {
    try {
      json = JSON.parse(json);
    } catch (e) {
      throw new CcfoliaImportError(`ココフォリアの駒 JSON として読めません（JSON 構文エラー: ${(e as Error).message}）`);
    }
  }
  if (!isObj(json)) throw new CcfoliaImportError('ココフォリアの駒 JSON はオブジェクトである必要があります');

  // {kind, data} 形式。data だけ渡された場合も許す
  let data: Record<string, unknown>;
  let kind: unknown;
  if (isObj(json.data)) {
    data = json.data;
    kind = json.kind;
    if (kind !== undefined && kind !== 'character') {
      throw new CcfoliaImportError(`kind="${String(kind)}" は駒（character）ではないため取り込めません`);
    }
  } else {
    data = json;
  }

  const name = str(data.name);
  if (name === undefined || name.trim() === '') {
    throw new CcfoliaImportError('data.name（キャラクター名）がありません。ココフォリアの駒 JSON ではない可能性があります');
  }

  const status: NonNullable<CharacterInput['status']> = [];
  if (data.status !== undefined) {
    if (!Array.isArray(data.status)) throw new CcfoliaImportError('data.status は配列である必要があります');
    for (const [i, s] of data.status.entries()) {
      if (!isObj(s)) throw new CcfoliaImportError(`data.status[${i}] はオブジェクトである必要があります`);
      const value = num(s.value);
      if (value === undefined) throw new CcfoliaImportError(`data.status[${i}].value が数値ではありません`);
      const max = num(s.max);
      status.push({ label: str(s.label) ?? '', value, ...(max !== undefined ? { max } : {}) });
    }
  }
  const params: NonNullable<CharacterInput['params']> = [];
  if (data.params !== undefined) {
    if (!Array.isArray(data.params)) throw new CcfoliaImportError('data.params は配列である必要があります');
    for (const [i, p] of data.params.entries()) {
      if (!isObj(p)) throw new CcfoliaImportError(`data.params[${i}] はオブジェクトである必要があります`);
      params.push({ label: str(p.label) ?? '', value: str(p.value) ?? '' });
    }
  }

  const ccfolia: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!KNOWN.has(k)) ccfolia[k] = v;
  if (kind !== undefined) ccfolia.kind = kind;

  const initiative = num(data.initiative);
  const color = str(data.color);
  const character: CharacterInput = {
    name: name.trim(),
    status,
    params,
    memo: str(data.memo) ?? '',
    commands: str(data.commands) ?? '',
    ext: { ccfolia },
    ...(initiative !== undefined ? { initiative } : {}),
    ...(color ? { color } : {}),
  };

  const x = num(data.x);
  const y = num(data.y);
  const width = num(data.width);
  const height = num(data.height);
  const placement =
    x !== undefined && y !== undefined
      ? { x, y, ...(width !== undefined && width > 0 ? { width } : {}), ...(height !== undefined && height > 0 ? { height } : {}) }
      : undefined;

  return { character, ...(placement ? { placement } : {}) };
}
