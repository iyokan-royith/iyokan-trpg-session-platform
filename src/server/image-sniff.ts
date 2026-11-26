/**
 * 画像の形式を先頭バイト（マジックナンバー）で判定する。宣言された Content-Type は信用しない。
 * 依存なし。判定できなければ undefined。
 */
export function sniffImageType(b: Buffer): string | undefined {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6) {
    const h = b.subarray(0, 6).toString('latin1');
    if (h === 'GIF87a' || h === 'GIF89a') return 'image/gif';
  }
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (looksLikeSvg(b)) return 'image/svg+xml';
  return undefined;
}

/** SVG は先頭が `<`（BOM・空白は除く）で、先頭 2KiB 以内に `<svg` 要素がある XML テキスト */
function looksLikeSvg(b: Buffer): boolean {
  const head = b.subarray(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!head.startsWith('<')) return false;
  if (head.includes('\u0000')) return false;
  return /<svg[\s>/]/i.test(head);
}
