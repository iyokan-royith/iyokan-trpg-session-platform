import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapPointFromViewport } from '../web/src/lib/map-coordinates.ts';

test('map pointer coordinates reverse centered zoom and pan', () => {
  const rect = { left: 100, top: 50, width: 600, height: 400 };
  const map = { width: 30, height: 20 };
  const zoom = 2;
  const offset = { x: 30, y: -20 };
  // Board-local point (400px, 240px) is rendered at (630px, 310px).
  const point = mapPointFromViewport(630, 310, rect, map, zoom, offset);
  assert.ok(Math.abs(point.x - 20) < 1e-10);
  assert.ok(Math.abs(point.y - 12) < 1e-10);
});

test('map pointer coordinates work at fit scale at the map center', () => {
  const point = mapPointFromViewport(330, 250, { left: 30, top: 50, width: 600, height: 400 }, { width: 30, height: 20 }, 1, { x: 0, y: 0 });
  assert.deepEqual(point, { x: 15, y: 10 });
});
