export type MapRect = { left: number; top: number; width: number; height: number };
export type MapDimensions = { width: number; height: number };
export type MapOffset = { x: number; y: number };

/** Convert viewport pointer coordinates through a centered board zoom and pan. */
export function mapPointFromViewport(clientX: number, clientY: number, rect: MapRect, map: MapDimensions, zoom: number, offset: MapOffset): { x: number; y: number } {
  const x = (clientX - rect.left - offset.x - (1 - zoom) * rect.width / 2) / (zoom * rect.width) * map.width;
  const y = (clientY - rect.top - offset.y - (1 - zoom) * rect.height / 2) / (zoom * rect.height) * map.height;
  return { x, y };
}
