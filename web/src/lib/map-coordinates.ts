export type MapRect = { left: number; top: number; width: number; height: number };
export type MapDimensions = { width: number; height: number };
export type MapOffset = { x: number; y: number };

/** Convert viewport pointer coordinates through a centered board zoom and pan. */
export function mapPointFromViewport(clientX: number, clientY: number, rect: MapRect, map: MapDimensions, zoom: number, offset: MapOffset): { x: number; y: number } {
  const x = (clientX - rect.left - offset.x - (1 - zoom) * rect.width / 2) / (zoom * rect.width) * map.width;
  const y = (clientY - rect.top - offset.y - (1 - zoom) * rect.height / 2) / (zoom * rect.height) * map.height;
  return { x, y };
}

/** 倍率表示の基準: 画面上で 1 マスが 48 CSS px のとき 100%。 */
export const CELL_PX_AT_100 = 48;

/**
 * 実際の表示倍率（1 = 100%）。boardWidthPx は transform 前の盤面の幅（全体表示時の大きさ）、
 * zoom は全体表示に対する追加倍率。
 */
export function displayScale(boardWidthPx: number, mapWidthCells: number, zoom: number): number {
  if (!(boardWidthPx > 0) || !(mapWidthCells > 0)) return zoom;
  return (boardWidthPx / mapWidthCells / CELL_PX_AT_100) * zoom;
}

export function formatScalePercent(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}
