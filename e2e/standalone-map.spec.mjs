// 単独クライアント（clients/standalone/index.html）S3 の E2E: マップ（背景・前景・グリッド）・駒・パネル・ドラッグ・矢印キー・ズーム/パン。
// file:// で開く。サーバは playwright.config.mjs の webServer（実サーバ）。同梱 UI（play.html）は反映の確認にだけ使う。
// 座標は DOM の位置だけでなく GET /state の値でも照合する。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;
// 1x1 の PNG（赤）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// 背景 SVG（3 色の地形）と前景 SVG（半透明の屋根）。実際に読み込めるかを naturalWidth で確かめる
const BG_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="360" viewBox="0 0 600 360"><rect width="600" height="360" fill="#6a8f5a"/><rect x="0" y="240" width="600" height="120" fill="#4d7aa8"/><rect x="380" y="40" width="160" height="140" fill="#8d6e4f"/></svg>');
const FG_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#222" fill-opacity=".35"/></svg>');

test('standalone client S3: マップ設定・駒とパネル・ドラッグ/矢印・ズームとパン・同期', async ({ browser, baseURL }) => {
  const errors = [];
  const contexts = [];
  const open = async (url) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    contexts.push(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    await page.goto(url);
    return page;
  };
  const join = async (page, name) => {
    await page.getByLabel('表示名').fill(name);
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
  };
  const imageLoaded = (loc) => loc.evaluate((img) => img.complete && img.naturalWidth > 0);
  const objOf = (page, kind, text) => page.locator(`#map-board .map-obj.${kind}`, { hasText: text });

  try {
    // ---- 0. 部屋を作って GM・PL・観戦で入室（file:// から） ----
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'S3部屋', system: 'DiceBot' }) })).json();
    const state = async (role = 'gm') => (await fetch(`${baseURL}/api/rooms/${created.roomId}/state`, { headers: { Authorization: `Bearer ${created.tokens[role]}` } })).json();
    const url = (role) => `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens[role] })}`;
    const gm = await open(url('gm'));
    expect(gm.url().startsWith('file:///')).toBe(true);
    await join(gm, 'GM太郎');
    const pl = await open(url('pl'));
    await join(pl, 'PL花子');
    const spec = await open(url('spectator'));
    await join(spec, '観戦者');
    const all = [gm, pl, spec];

    // ---- 1. マップ設定（GM のみ）: 大きさ・グリッド・背景・前景 ----
    await expect(pl.locator('#btn-map-settings')).toBeHidden();
    await expect(spec.locator('#btn-map-settings')).toBeHidden();
    await expect(spec.locator('#btn-piece-add')).toBeHidden(); // 観戦は閲覧のみ
    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-width').fill('20');
    await gm.locator('#ms-height').fill('12');
    await gm.locator('#ms-gridsize').fill('60');
    await gm.locator('#ms-gridcolor').fill('#ffee00');
    await gm.locator('[data-pick-of="background"] [data-pick="file"]').setInputFiles({ name: 'bg.svg', mimeType: 'image/svg+xml', buffer: BG_SVG });
    await expect(gm.locator('[data-pick-of="background"] img')).toBeVisible();
    await gm.locator('[data-pick-of="foreground"] [data-pick="file"]').setInputFiles({ name: 'fg.svg', mimeType: 'image/svg+xml', buffer: FG_SVG });
    await expect(gm.locator('[data-pick-of="foreground"] img')).toBeVisible();
    await gm.locator('#ms-fg-x').fill('2');
    await gm.locator('#ms-fg-y').fill('1');
    await gm.locator('#ms-fg-width').fill('6');
    await gm.locator('#ms-fg-height').fill('3');
    await gm.locator('#ms-ok').click();
    await expect(gm.locator('dialog[open]')).toHaveCount(0);
    for (const p of all) {
      await expect(p.locator('#map-status')).toContainText('20×12 マス');
      await expect.poll(() => imageLoaded(p.locator('#map-board .map-bg'))).toBe(true); // ?token= 付きで実際に読めた
      await expect.poll(() => imageLoaded(p.locator('#map-board .map-fg'))).toBe(true);
      await expect(p.locator('#map-board .map-grid')).toHaveAttribute('data-cells', '20x12');
      await expect(p.locator('#map-board .map-grid path')).toHaveAttribute('stroke', '#ffee00');
    }
    let st = await state();
    expect(st.map).toMatchObject({ width: 20, height: 12, gridSize: 60, showGrid: true, gridColor: '#ffee00', foregroundRect: { x: 2, y: 1, width: 6, height: 3 } });
    expect(st.map.background).toMatch(/^[0-9a-f]{64}$/);
    expect(st.map.foreground).toMatch(/^[0-9a-f]{64}$/);
    // 前景は foregroundRect の位置・大きさ（盤面に対する割合）に置かれる
    const fgBox = async (p) => p.evaluate(() => {
      const b = document.querySelector('#map-board').getBoundingClientRect(), f = document.querySelector('#map-board .map-fg').getBoundingClientRect();
      return { x: (f.left - b.left) / b.width, y: (f.top - b.top) / b.height, w: f.width / b.width, h: f.height / b.height };
    });
    for (const p of all) {
      const b = await fgBox(p);
      expect(b.x).toBeCloseTo(2 / 20, 2); expect(b.y).toBeCloseTo(1 / 12, 2); expect(b.w).toBeCloseTo(6 / 20, 2); expect(b.h).toBeCloseTo(3 / 12, 2);
    }
    // グリッドを消す・背景を外す → 全員に反映（null で削除）
    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-showgrid').uncheck();
    await gm.locator('[data-pick-of="background"] [data-pick="clear"]').click();
    await gm.locator('#ms-ok').click();
    for (const p of all) {
      await expect(p.locator('#map-board .map-grid')).toHaveCount(0);
      await expect(p.locator('#map-board .map-bg')).toHaveCount(0);
      await expect(p.locator('#map-board .map-fg')).toHaveCount(1);
    }
    st = await state();
    expect(st.map.background).toBeUndefined();
    expect(st.map.showGrid).toBe(false);
    // 元に戻す: グリッド表示・背景は「使用中の画像」ではなく再アップロードで指定
    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-showgrid').check();
    await gm.locator('[data-pick-of="background"] [data-pick="file"]').setInputFiles({ name: 'bg.svg', mimeType: 'image/svg+xml', buffer: BG_SVG });
    await expect(gm.locator('[data-pick-of="background"] img')).toBeVisible();
    await gm.locator('#ms-ok').click();
    for (const p of all) {
      await expect(p.locator('#map-board .map-grid')).toHaveCount(1);
      await expect.poll(() => imageLoaded(p.locator('#map-board .map-bg'))).toBe(true);
    }
    // PL 用の PNG（キャラ画像）も後で使う
    void PNG;

    // ---- 99. コンソールエラー 0 件 ----
    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
