/**
 * BCDice（npm `bcdice` 4.10.0）による DiceRoller。
 *
 * 使った API（node_modules/bcdice/lib の型定義と README で確認したもの）:
 * - `new DynamicLoader()`: `listAvailableGameSystems()`（同期。{id,name,sortKey,...}）、`dynamicLoad(id)`（async。
 *   存在しない id は "GameSystem is not found" で reject）
 * - `GameSystemClass`: `COMMAND_PATTERN`（RegExp）、`eval(command)`（Result | null。ダイスでなければ null）
 * - `Result`: `text` / `detailedRands`（{kind,sides,value}[]）/ `success` / `failure` / `critical` / `fumble` / `secret`
 *
 * 通常発言のたびに呼ばれるので、システムは id ごとにキャッシュし、`COMMAND_PATTERN` に合わない発言は
 * `eval` を呼ばずに即 null を返す（BCDice の eval は Opal 経由で重い）。
 */
import bcdice from 'bcdice';
import type { DiceOutcome, DiceRoller } from '../core/index.ts';

// Node 22 cannot detect bcdice's Object.defineProperty-based CommonJS named exports.
const { DynamicLoader } = bcdice;

export interface SystemInfo {
  id: string;
  name: string;
  sortKey: string;
}

export class UnknownSystemError extends Error {
  readonly systemId: string;
  constructor(systemId: string) {
    super(`unknown dice system: ${systemId}`);
    this.systemId = systemId;
  }
}

/** bcdice が返す GameSystem クラスのうち使う部分（型定義の GameSystemClass のサブセット） */
interface LoadedSystem {
  COMMAND_PATTERN: RegExp;
  eval(command: string): {
    text: string;
    detailedRands: { kind: string; sides: number; value: number }[];
    success: boolean;
    failure: boolean;
    critical: boolean;
    fumble: boolean;
    secret?: boolean;
  } | null;
}

const MAX_RESULT_TEXT = 10_000; // DiceResultSchema.result の上限
const MAX_RANDS = 1_000; // 同 rands の上限

/**
 * eval に渡す式の上限（イベントループ占有の対策）。超えた式はダイスとして評価せず null（= 非ダイス）。
 * 実測（bcdice 4.10.0 / DiceBot）: `1D6+…` は 799 字で約 60ms、1999 字で約 170ms、9999 字で約 0.7〜0.9 秒。
 * 通常のダイス式は長くても数十〜200 字程度なので 500 字（約 50ms）で足りる。
 */
export const MAX_EVAL_LENGTH = 500;
/**
 * 繰り返し接頭辞（`x3 …` / `repeat3 …` / `rep3 …`、先頭に `s` 可）付きの式の「繰り返し回数 × 式の長さ」の上限。
 * 繰り返しは回数ぶん式を評価し直すので、短い式でも重い（実測: `x100 1D6` 8 字≒150ms、`x100 ` + `1D6+`×50 の 204 字≒1.7 秒、
 * `x100` + 490 項の 1964 字≒3.1 秒）。2000 なら `x100 choice[a,b,c]`（18 字≒160ms）は通り、
 * 約 350ms かかる 24 字（`x100 ` + 5 項）あたりから落ちる。
 */
export const MAX_REPEAT_COST = 2_000;
const REPEAT_PREFIX = /^s?(?:x|rep(?:eat)?)(\d+)/i;

export class BcdiceRoller implements DiceRoller {
  private readonly loader = new DynamicLoader();
  private readonly infos: SystemInfo[];
  private readonly ids: Set<string>;
  private readonly loaded = new Map<string, LoadedSystem>();
  private readonly loading = new Map<string, Promise<LoadedSystem>>();

  constructor() {
    this.infos = this.loader
      .listAvailableGameSystems()
      .map((i) => ({ id: i.id, name: i.name, sortKey: i.sortKey }))
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    this.ids = new Set(this.infos.map((i) => i.id));
  }

  listSystems(): SystemInfo[] {
    return this.infos;
  }

  hasSystem(id: string): boolean {
    return this.ids.has(id);
  }

  /** 読み込み済みなら同期で、未読み込みなら Promise で返す（失敗した Promise はキャッシュしない） */
  private system(id: string): LoadedSystem | Promise<LoadedSystem> {
    const hit = this.loaded.get(id);
    if (hit) return hit;
    if (!this.ids.has(id)) throw new UnknownSystemError(id);
    let p = this.loading.get(id);
    if (!p) {
      p = this.loader.dynamicLoad(id).then(
        (cls) => {
          this.loaded.set(id, cls as unknown as LoadedSystem);
          this.loading.delete(id);
          return cls as unknown as LoadedSystem;
        },
        (e: unknown) => {
          this.loading.delete(id);
          throw e;
        },
      );
      this.loading.set(id, p);
    }
    return p;
  }

  /** システムを先読みする（起動時やテストで使う）。存在しない id は UnknownSystemError */
  async preload(id: string): Promise<void> {
    await this.system(id);
  }

  loadedCount(): number {
    return this.loaded.size;
  }

  roll(systemId: string, command: string): DiceOutcome | null | Promise<DiceOutcome | null> {
    const sys = this.system(systemId);
    if (sys instanceof Promise) return sys.then((s) => this.run(s, command));
    return this.run(sys, command);
  }

  private run(sys: LoadedSystem, command: string): DiceOutcome | null {
    const text = command.trim();
    if (text.length > MAX_EVAL_LENGTH) return null; // 長すぎる式は評価しない（chat.send の長文を含む）
    if (!sys.COMMAND_PATTERN.test(text)) return null; // 軽い前置判定。ここで落ちる発言は eval しない
    const repeat = REPEAT_PREFIX.exec(text);
    if (repeat && Number(repeat[1]) * text.length > MAX_REPEAT_COST) return null; // 繰り返し × 長さが大きい式も評価しない
    const r = sys.eval(text);
    if (!r) return null;
    return {
      result: r.text.slice(0, MAX_RESULT_TEXT),
      ...(r.success ? { success: true } : {}),
      ...(r.failure ? { failure: true } : {}),
      ...(r.critical ? { critical: true } : {}),
      ...(r.fumble ? { fumble: true } : {}),
      ...(r.secret ? { secret: true } : {}),
      rands: r.detailedRands.slice(0, MAX_RANDS).map((d) => ({ kind: d.kind, sides: d.sides, value: d.value })),
    };
  }
}
