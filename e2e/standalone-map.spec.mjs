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

    // ---- 2. PL が自分のキャラを作り、「駒を置く」で駒を追加（キャラ画像・名前・HP バー） ----
    await pl.locator('#btn-char-add').click();
    await pl.locator('#char-name').fill('アリス');
    await pl.locator('#char-color-text').fill('#cc3333');
    await pl.locator('dialog[open] [data-add="status"]').click();
    await pl.getByLabel('status1のラベル').fill('HP');
    await pl.getByLabel('status1の値').fill('6');
    await pl.getByLabel('status1の最大値').fill('12');
    await pl.locator('#char-image-file').setInputFiles({ name: 'alice.png', mimeType: 'image/png', buffer: PNG });
    await expect(pl.locator('dialog[open] img.avatar[data-hash]')).toBeVisible();
    await pl.locator('#char-save').click();
    await expect(pl.locator('dialog[open]')).toHaveCount(0);
    await pl.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-act="piece"]').click();
    for (const p of all) {
      await expect(p.locator('#map-board .map-obj.piece')).toHaveCount(1);
      await expect(objOf(p, 'piece', 'アリス')).toBeVisible();
      await expect.poll(() => imageLoaded(objOf(p, 'piece', 'アリス').locator('img.face'))).toBe(true); // キャラ画像（piece.image が無いので character.image）
      await expect(objOf(p, 'piece', 'アリス').locator('.pmeter')).toHaveAttribute('aria-valuenow', '6');
    }
    st = await state();
    expect(st.pieces).toHaveLength(1);
    const alice = st.characters.find((c) => c.name === 'アリス');
    expect(st.pieces[0]).toMatchObject({ characterId: alice.id, width: 1, height: 1 });
    expect(typeof st.pieces[0].z).toBe('number');
    expect(st.pieces[0].image).toBeUndefined();
    const pieceId = st.pieces[0].id;
    // 観戦は追加できない
    await expect(spec.locator('#map-tools')).toBeHidden();
    await expect(spec.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-act="piece"]')).toBeDisabled();

    // ---- 3. ドラッグ移動（吸着なし）。座標は DOM と GET /state の両方で照合 ----
    const cellPx = async (p) => p.evaluate(() => document.querySelector('#map-board').getBoundingClientRect().width / Number(document.querySelector('#map-status').textContent.match(/(\d+)×/)[1]));
    const centerOf = async (loc) => { const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height }; };
    // DOM の位置（画面上の左上）をマス座標に直したもの
    const domPos = (p, loc) => loc.evaluate((el) => {
      const b = document.querySelector('#map-board').getBoundingClientRect(), r = el.getBoundingClientRect();
      const mw = Number(document.querySelector('#map-status').textContent.match(/(\d+)×/)[1]);
      const k = b.width / mw;
      return { x: (r.left - b.left) / k, y: (r.top - b.top) / k };
    });
    const pieceNow = async (id = pieceId) => (await state()).pieces.find((x) => x.id === id);
    const near = (a, b, digits = 1) => expect(a).toBeCloseTo(b, digits);
    const dragBy = async (p, loc, dxCells, dyCells) => {
      const c = await centerOf(loc), k = await cellPx(p);
      await p.mouse.move(c.x, c.y);
      await p.mouse.down();
      await p.mouse.move(c.x + dxCells * k / 2, c.y + dyCells * k / 2, { steps: 5 });
      await p.mouse.move(c.x + dxCells * k, c.y + dyCells * k, { steps: 5 });
      await p.mouse.up();
    };
    const before = await pieceNow();
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), 3, 2);
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(before.x + 3, 1);
    st = await state();
    near(st.pieces[0].x, before.x + 3); near(st.pieces[0].y, before.y + 2);
    for (const p of all) {
      await expect(objOf(p, 'piece', 'アリス')).toHaveAttribute('data-x', String(st.pieces[0].x));
      const pos = await domPos(p, objOf(p, 'piece', 'アリス'));
      near(pos.x, st.pieces[0].x, 1); near(pos.y, st.pieces[0].y, 1); // 画面上の位置もサーバの値どおり
    }
    // 自由な位置に置ける（マスに吸着しない）: 0.5 マスずらしたあと、小数のまま保たれる
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), 0.5, 0.25);
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(before.x + 3.5, 1);
    const afterFree = await pieceNow();
    near(afterFree.y, before.y + 2.25);
    expect(Math.abs(afterFree.x * 4 - Math.round(afterFree.x * 4))).toBeLessThan(0.3); // 値は 0.5 マスずらした位置のまま（整数マスへ吸着しない）
    expect(Math.abs(afterFree.y - Math.round(afterFree.y))).toBeGreaterThan(0.1);
    // クリックだけ（3px 未満）では動かない
    const c0 = await centerOf(objOf(pl, 'piece', 'アリス'));
    await pl.mouse.move(c0.x, c0.y); await pl.mouse.down(); await pl.mouse.up();
    await pl.waitForTimeout(300);
    expect(await pieceNow()).toMatchObject({ x: afterFree.x, y: afterFree.y });
    // 範囲外へドラッグしても盤面の中に収まる
    const kk = await cellPx(pl);
    const c1 = await centerOf(objOf(pl, 'piece', 'アリス'));
    await pl.mouse.move(c1.x, c1.y); await pl.mouse.down(); await pl.mouse.move(c1.x - 40 * kk, c1.y - 40 * kk, { steps: 4 }); await pl.mouse.up();
    await expect.poll(async () => (await pieceNow()).x).toBe(0);
    expect((await pieceNow()).y).toBe(0);

    // ---- 4. パネル: 追加（GM）・編集（PL）・削除の確認 ----
    await gm.locator('#btn-panel-add').click();
    await gm.locator('#ob-text').fill('エリアA');
    await gm.locator('#ob-color').fill('#3366cc');
    await gm.locator('#ob-x').fill('0');
    await gm.locator('#ob-y').fill('0');
    await gm.locator('#ob-w').fill('3');
    await gm.locator('#ob-h').fill('2');
    await gm.locator('#ob-save').click();
    await expect(gm.locator('dialog[open]')).toHaveCount(0);
    for (const p of all) {
      await expect(objOf(p, 'panel', 'エリアA')).toBeVisible();
      await expect(objOf(p, 'panel', 'エリアA')).toHaveCSS('background-color', 'rgb(51, 102, 204)');
    }
    st = await state();
    expect(st.panels).toHaveLength(1);
    expect(st.panels[0]).toMatchObject({ text: 'エリアA', color: '#3366cc', x: 0, y: 0, width: 3, height: 2 });
    const panelId = st.panels[0].id;
    // 後から追加したパネルは最前面（今ある z の最大 + 1 を送る）→ 駒の上に重なる
    expect(st.panels[0].z).toBeGreaterThan(st.pieces[0].z);
    const zi = (p, kind, text) => objOf(p, kind, text).evaluate((el) => Number(el.style.zIndex));
    for (const p of all) expect(await zi(p, 'panel', 'エリアA')).toBeGreaterThan(await zi(p, 'piece', 'アリス'));
    // PL が編集（ダブルクリック）。文字と大きさを変える
    await objOf(pl, 'panel', 'エリアA').dblclick();
    await pl.locator('#ob-text').fill('エリアB');
    await pl.locator('#ob-w').fill('4');
    await pl.locator('#ob-save').click();
    for (const p of all) await expect(objOf(p, 'panel', 'エリアB')).toBeVisible();
    expect((await state()).panels[0]).toMatchObject({ text: 'エリアB', width: 4 });
    // 最背面へ → 駒より後ろ（z が小さい）
    await objOf(pl, 'panel', 'エリアB').dblclick();
    await pl.locator('#ob-back').click();
    await expect.poll(async () => { const s2 = await state(); return s2.panels[0].z < s2.pieces[0].z; }).toBe(true);
    await pl.locator('dialog[open] button', { hasText: 'キャンセル' }).click();
    for (const p of all) await expect.poll(async () => (await zi(p, 'panel', 'エリアB')) < (await zi(p, 'piece', 'アリス'))).toBe(true);
    // 削除は確認つき: いいえ → 残る、はい → 消える
    await objOf(gm, 'panel', 'エリアB').dblclick();
    await gm.locator('#ob-remove').click();
    await gm.locator('dialog[open] button', { hasText: 'キャンセル' }).last().click();
    await expect(objOf(gm, 'panel', 'エリアB')).toHaveCount(1);
    await gm.locator('dialog[open] #ob-remove').click();
    await gm.getByRole('button', { name: '削除する' }).click();
    for (const p of all) await expect(objOf(p, 'panel', 'エリアB')).toHaveCount(0);
    expect((await state()).panels).toHaveLength(0);

    // ---- 5. 駒の編集（名前・ロック）。ロック中は動かせない ----
    await objOf(gm, 'piece', 'アリス').dblclick();
    await gm.locator('#ob-label').fill('アリス（斥候）');
    await gm.locator('#ob-locked').check();
    await gm.locator('#ob-save').click();
    for (const p of all) await expect(objOf(p, 'piece', 'アリス（斥候）')).toBeVisible();
    for (const p of all) await expect(objOf(p, 'piece', 'アリス（斥候）')).toHaveClass(/locked/);
    const lockedAt = await pieceNow();
    expect(lockedAt.locked).toBe(true);
    await dragBy(pl, objOf(pl, 'piece', 'アリス（斥候）'), 4, 3);
    await pl.waitForTimeout(400);
    expect(await pieceNow()).toMatchObject({ x: lockedAt.x, y: lockedAt.y });
    // 観戦も動かせない
    await dragBy(spec, objOf(spec, 'piece', 'アリス（斥候）'), 4, 3);
    await spec.waitForTimeout(300);
    expect(await pieceNow()).toMatchObject({ x: lockedAt.x, y: lockedAt.y });
    await expect(objOf(spec, 'piece', 'アリス（斥候）')).toHaveClass(/readonly/);
    // ロックを外す（GM が編集）→ 動く
    await objOf(gm, 'piece', 'アリス（斥候）').dblclick();
    await gm.locator('#ob-locked').uncheck();
    await gm.locator('#ob-save').click();
    await expect.poll(async () => (await pieceNow()).locked).toBe(false);
    await expect(objOf(spec, 'piece', 'アリス（斥候）')).not.toHaveClass(/locked/);
    await dragBy(spec, objOf(spec, 'piece', 'アリス（斥候）'), 4, 3); // 観戦はロックが無くても動かせない
    await spec.waitForTimeout(300);
    expect(await pieceNow()).toMatchObject({ x: lockedAt.x, y: lockedAt.y });
    await dragBy(pl, objOf(pl, 'piece', 'アリス（斥候）'), 4, 3);
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(lockedAt.x + 4, 1);

    // ---- 99. コンソールエラー 0 件 ----
    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
