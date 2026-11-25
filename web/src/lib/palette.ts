/**
 * チャットパレット。`commands` は改行区切りの文字列。
 * `{HP}` のような参照はキャラクターのステータス（label→value）→ パラメータ（label→value）の順で探して置換する
 * （ココフォリア同様。ステータスを先に見るのは、同名ならその場で増減する現在値を優先したいから）。
 * 見つからない参照はそのまま残す（ダイスコマンドの `{` は通常使わないが、壊さない）。
 */
import type { Character } from '../../../src/protocol/index.ts';

export function paletteLines(commands: string): string[] {
  return commands
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');
}

export function expandPalette(line: string, c: Pick<Character, 'status' | 'params'>): string {
  return line.replace(/\{([^{}\r\n]+)\}/g, (whole, raw: string) => {
    const label = raw.trim();
    const s = c.status.find((x) => x.label === label);
    if (s) return String(s.value);
    const p = c.params.find((x) => x.label === label);
    if (p) return p.value;
    return whole;
  });
}
