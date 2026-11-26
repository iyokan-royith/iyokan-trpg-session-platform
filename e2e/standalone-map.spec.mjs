// 単独クライアント（clients/standalone/index.html）S3 の E2E: マップ（背景・前景・グリッド）・駒・パネル・ドラッグ・矢印キー・ズーム/パン。
// file:// で開く。サーバは playwright.config.mjs の webServer（実サーバ）。サーバ配信版（GET /）との相互運用は standalone-served.spec.mjs。
// 座標は DOM の位置だけでなく GET /state の値でも照合する。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';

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
    await expect(spec.locator('#btn-piece-add')).toHaveCount(0); // 汎用の「駒を追加」は廃止（駒はキャラクターカードから置く）
    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-width').fill('20');
    await gm.locator('#ms-height').fill('12');
    await gm.locator('#ms-gridsize').fill('60');
    await gm.locator('#ms-gridcolor').fill('#ffee00');
    await gm.locator('[data-pick-of="background"] [data-pick="file"]').setInputFiles({ name: 'bg.svg', mimeType: 'image/svg+xml', buffer: BG_SVG });
    await expect(gm.locator('[data-pick-of="background"] img')).toBeVisible();
    await gm.locator('[data-pick-of="foreground"] [data-pick="file"]').setInputFiles({ name: 'fg.svg', mimeType: 'image/svg+xml', buffer: FG_SVG });
    await expect(gm.locator('[data-pick-of="foreground"] img')).toBeVisible();
    // 当てはめ方の既定は「全体を収める（余白あり）」・基準点は中央（foregroundRect の入力欄は無い）
    await expect(gm.locator('[data-fg="fit"] input[data-fit="contain"]')).toBeChecked();
    await expect(gm.locator('[data-fg="anchor"] input[data-anchor="center"]')).toBeChecked();
    await expect(gm.locator('#ms-fg-x')).toHaveCount(0);
    await gm.locator('#ms-ok').click();
    await expect(gm.locator('dialog[open]')).toHaveCount(0);
    for (const p of all) {
      await expect(p.locator('#map-status')).toContainText('20×12 マス');
      await expect.poll(() => imageLoaded(p.locator('#map-viewport > .map-screen-bg'))).toBe(true); // ?token= 付きで実際に読めた
      await expect.poll(() => imageLoaded(p.locator('#map-board .map-fg'))).toBe(true);
      await expect(p.locator('#map-board .map-grid')).toHaveAttribute('data-cells', '20x12');
      await expect(p.locator('#map-board .map-grid path')).toHaveAttribute('stroke', '#ffee00');
    }
    let st = await state();
    expect(st.map).toMatchObject({ width: 20, height: 12, gridSize: 60, showGrid: true, gridColor: '#ffee00', foregroundFit: 'contain', foregroundAnchor: 'center' });
    expect(st.map).not.toHaveProperty('foregroundRect');
    expect(st.map.background).toMatch(/^[0-9a-f]{64}$/);
    expect(st.map.foreground).toMatch(/^[0-9a-f]{64}$/);
    // 前景（200×100 = 縦横比 2）は盤面（20×12 マス）に縦横比を保って収まる（contain・中央）: 幅いっぱい・高さ 10 マス・上下に 1 マスずつ余白。引き伸ばさない
    const fgBox = async (p) => p.evaluate(() => {
      const b = document.querySelector('#map-board').getBoundingClientRect(), f = document.querySelector('#map-board .map-fg').getBoundingClientRect();
      return { x: (f.left - b.left) / b.width, y: (f.top - b.top) / b.height, w: f.width / b.width, h: f.height / b.height };
    });
    for (const p of all) {
      const b = await fgBox(p);
      expect(b.x).toBeCloseTo(0, 2); expect(b.y).toBeCloseTo(1 / 12, 2); expect(b.w).toBeCloseTo(1, 2); expect(b.h).toBeCloseTo(10 / 12, 2);
    }
    // グリッドを消す・背景を外す → 全員に反映（null で削除）
    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-showgrid').uncheck();
    await gm.locator('[data-pick-of="background"] [data-pick="clear"]').click();
    await gm.locator('#ms-ok').click();
    for (const p of all) {
      await expect(p.locator('#map-board .map-grid')).toHaveCount(0);
      await expect(p.locator('#map-viewport > .map-screen-bg')).toHaveCount(0);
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
      await expect.poll(() => imageLoaded(p.locator('#map-viewport > .map-screen-bg'))).toBe(true);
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
    await expect(spec.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-act="piece-remove"]')).toBeDisabled(); // 駒があるカードは「駒を下げる」（観戦は不可）
    await expect(pl.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-act="piece"]')).toHaveCount(0); // 1 キャラ 1 駒: もう「駒を置く」は出ない
    await expect(pl.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-piece-state]')).toHaveAttribute('data-piece-state', 'on');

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
    // ---- 2b. グリッドスナップ（既定 ON。自分の画面だけの設定）: 離した位置・矢印・新規配置が整数マスになる。OFF にすると小数も取れる ----
    const isInt = (v) => Number.isInteger(v);
    await expect(pl.locator('#btn-snap')).toHaveText('スナップ: ON');
    await expect(pl.locator('#btn-snap')).toHaveAttribute('aria-pressed', 'true');
    const s0 = await pieceNow();
    expect(isInt(s0.x) && isInt(s0.y)).toBe(true); // 新規配置（「駒を置く」）が整数マス
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), 2.4, 1.3); // 2.4 → 2、1.3 → 1 に吸着
    await expect.poll(async () => (await pieceNow()).x).toBe(s0.x + 2);
    expect(await pieceNow()).toMatchObject({ x: s0.x + 2, y: s0.y + 1 });
    for (const p of all) await expect(objOf(p, 'piece', 'アリス')).toHaveAttribute('data-x', String(s0.x + 2));
    await objOf(pl, 'piece', 'アリス').click();
    await pl.keyboard.press('ArrowRight'); await pl.keyboard.press('ArrowDown'); // スナップ ON の矢印は 1 マス
    await expect.poll(async () => (await pieceNow()).x).toBe(s0.x + 3);
    expect(await pieceNow()).toMatchObject({ x: s0.x + 3, y: s0.y + 2 });
    // パネル: ダイアログの直接入力は丸めない（1.5）。ドラッグで離すと整数へ
    await pl.locator('#btn-panel-add').click();
    await pl.locator('#ob-text').fill('スナップ板');
    await pl.locator('#ob-x').fill('1.5'); await pl.locator('#ob-y').fill('1.5');
    await pl.locator('#ob-save').click();
    await expect(objOf(pl, 'panel', 'スナップ板')).toBeVisible();
    expect((await state()).panels[0]).toMatchObject({ x: 1.5, y: 1.5 });
    await dragBy(pl, objOf(pl, 'panel', 'スナップ板'), 0.4, 0.4);
    await expect.poll(async () => (await state()).panels[0].x).toBe(2);
    expect((await state()).panels[0]).toMatchObject({ x: 2, y: 2 });
    await objOf(pl, 'panel', 'スナップ板').click();
    await pl.keyboard.press('Delete');
    await pl.getByRole('button', { name: '削除する' }).click();
    await expect.poll(async () => (await state()).panels.length).toBe(0);
    // OFF（個人設定。localStorage に保存。他の人の設定は変わらない）
    await pl.locator('#btn-snap').click();
    await expect(pl.locator('#btn-snap')).toHaveText('スナップ: OFF');
    expect(await pl.evaluate(() => localStorage.getItem('standalone.snap'))).toBe('0');
    await expect(gm.locator('#btn-snap')).toHaveText('スナップ: ON');
    const o0 = await pieceNow();
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), 0.5, 0.25);
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(o0.x + 0.5, 1);
    expect(isInt((await pieceNow()).x)).toBe(false); // OFF では小数のまま
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), -0.5, -0.25);
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(o0.x, 1);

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
    // 盤面の外（負座標と width/height 超え）へも置ける。外側も描かれ、「全体」で全部が見える
    const mp = (await state()).map;
    for (let i = 0; i < 4; i++) await pl.locator('#map-zoom-out').click(); // 余白が見えるところまで縮小
    const cur0 = await pieceNow();
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), -3 - cur0.x, -3 - cur0.y);
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(-3, 1);
    const neg = await pieceNow();
    near(neg.y, -3);
    for (const p of all) { const pos = await domPos(p, objOf(p, 'piece', 'アリス')); near(pos.x, neg.x, 1); near(pos.y, neg.y, 1); }
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), mp.width + 3 - neg.x, mp.height + 3 - neg.y);
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(mp.width + 3, 1);
    const far = await pieceNow();
    near(far.y, mp.height + 3);
    for (const p of all) { const pos = await domPos(p, objOf(p, 'piece', 'アリス')); near(pos.x, far.x, 1); near(pos.y, far.y, 1); }
    const inViewport = async (p, loc) => { const v = await p.locator('#map-viewport').boundingBox(), b = await loc.boundingBox(); return b.x >= v.x - 1 && b.y >= v.y - 1 && b.x + b.width <= v.x + v.width + 1 && b.y + b.height <= v.y + v.height + 1; };
    for (const p of all) { // 「全体」: 盤面と外の駒の両方が viewport に収まる
      await p.locator('#map-fit').click();
      expect(await inViewport(p, objOf(p, 'piece', 'アリス'))).toBe(true);
      expect(await inViewport(p, p.locator('#map-board'))).toBe(true);
    }
    await dragBy(pl, objOf(pl, 'piece', 'アリス'), -2 - far.x, -2 - far.y); // 左上の外へも「全体」の見え方のまま動かせる
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(-2, 1);
    // 盤面の中へ戻す（ダイアログの直接入力）。外が無くなれば「全体」は元の見え方
    await pl.locator('#map-fit').click();
    await objOf(pl, 'piece', 'アリス').dblclick();
    await pl.locator('#ob-x').fill('0'); await pl.locator('#ob-y').fill('0');
    await pl.locator('#ob-save').click();
    await expect.poll(async () => (await pieceNow()).x).toBe(0);
    expect((await pieceNow()).y).toBe(0);
    for (const p of all) await p.locator('#map-fit').click();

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


    // ---- 6. ホイールでズーム（カーソル基準）・ドラッグでパン・「全体」で戻す。視点は個人のもので同期しない ----
    const boardRect = (p) => p.locator('#map-board').evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; });
    const mapW = Number((await pl.locator('#map-status').textContent()).match(/(\d+)×/)[1]);
    const mapAt = async (p, cx, cy) => { const r = await boardRect(p); return { x: (cx - r.left) / r.width * mapW, y: (cy - r.top) / r.width * mapW }; };
    const zoomText = (p) => p.locator('#map-zoom-label').textContent();
    const pct = async (p) => Number((await zoomText(p)).replace('%', ''));
    const rect0 = await boardRect(pl);
    const pct0 = await pct(pl);
    const gmRect0 = await boardRect(gm);
    const target = await centerOf(objOf(pl, 'piece', 'アリス（斥候）'));
    const under0 = await mapAt(pl, target.x, target.y);
    await pl.mouse.move(target.x, target.y);
    for (let i = 0; i < 4; i++) { await pl.mouse.wheel(0, -120); await pl.waitForTimeout(40); }
    expect(await pct(pl)).toBeGreaterThan(pct0 * 1.4);        // 実倍率の表示が増える
    const rect1 = await boardRect(pl);
    expect(rect1.width / rect0.width).toBeCloseTo(1.12 ** 4, 1);
    const under1 = await mapAt(pl, target.x, target.y);
    near(under1.x, under0.x, 2); near(under1.y, under0.y, 2);  // カーソル下のマス座標は動かない（カーソル基準のズーム）
    // 他の人の視点は変わらない
    expect(await boardRect(gm)).toEqual(gmRect0);
    expect(await boardRect(spec)).toEqual(await boardRect(spec));
    // 空いている所をドラッグしてパン
    const vp = await pl.locator('#map-viewport').boundingBox();
    const blank = { x: vp.x + 6, y: vp.y + 6 };
    const rectBeforePan = await boardRect(pl);
    await pl.mouse.move(blank.x, blank.y); await pl.mouse.down(); await pl.mouse.move(blank.x + 20, blank.y + 12, { steps: 4 }); await pl.mouse.up();
    const rectAfterPan = await boardRect(pl);
    near(rectAfterPan.left - rectBeforePan.left, 20, 0); near(rectAfterPan.top - rectBeforePan.top, 12, 0);
    expect(await boardRect(gm)).toEqual(gmRect0);
    // ズーム・パンしたままの駒ドラッグ: 画面の動きを倍率で割った分だけ動く（サーバの値と DOM の両方で照合）
    const preDrag = await pieceNow();
    const rectD = await boardRect(pl);
    const pxPerCell = rectD.width / mapW;
    const pc = await centerOf(objOf(pl, 'piece', 'アリス（斥候）'));
    await pl.mouse.move(pc.x, pc.y); await pl.mouse.down();
    await pl.mouse.move(pc.x + 30, pc.y + 20, { steps: 4 }); await pl.mouse.move(pc.x - 45, pc.y - 25, { steps: 6 }); // いったん逆方向へ → 最後は左上へ
    await pl.mouse.up();
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(preDrag.x - 45 / pxPerCell, 2);
    const postDrag = await pieceNow();
    near(postDrag.y, preDrag.y - 25 / pxPerCell, 2);
    for (const p of [pl, gm, spec]) {
      const pos = await domPos(p, objOf(p, 'piece', 'アリス（斥候）'));
      near(pos.x, postDrag.x, 1); near(pos.y, postDrag.y, 1);
    }
    // 「全体」で元に戻る（倍率表示・盤面の位置）。他の人の視点には影響しない
    await pl.locator('#map-fit').click();
    expect(await pct(pl)).toBe(pct0);
    const rectFit = await boardRect(pl);
    near(rectFit.left, rect0.left, 0); near(rectFit.width, rect0.width, 0);
    expect(await boardRect(gm)).toEqual(gmRect0);
    // ＋ − ボタン
    await pl.locator('#map-zoom-in').click();
    expect(await pct(pl)).toBeGreaterThan(pct0);
    await pl.locator('#map-zoom-out').click();
    expect(await pct(pl)).toBe(pct0);
    // 観戦者もズーム・パンはできる（閲覧）
    const specRect0 = await boardRect(spec);
    await spec.locator('#map-zoom-in').click();
    expect((await boardRect(spec)).width).toBeGreaterThan(specRect0.width);
    await spec.locator('#map-fit').click();

    // ---- 7. 矢印キーで選択中の駒を 0.25 マスずつ動かす。文字入力中は反応しない ----
    const k0 = await pieceNow();
    await objOf(pl, 'piece', 'アリス（斥候）').click(); // 選択（3px 未満のクリックなので動かない）
    await pl.keyboard.press('ArrowRight'); await pl.keyboard.press('ArrowRight'); await pl.keyboard.press('ArrowRight');
    await pl.keyboard.press('ArrowDown');
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(k0.x + 0.75, 3);
    near((await pieceNow()).y, k0.y + 0.25, 3);
    for (const p of all) {
      const pos = await domPos(p, objOf(p, 'piece', 'アリス（斥候）'));
      near(pos.x, k0.x + 0.75, 1); near(pos.y, k0.y + 0.25, 1);
    }
    await pl.keyboard.press('ArrowLeft'); await pl.keyboard.press('ArrowUp');
    await expect.poll(async () => (await pieceNow()).x).toBeCloseTo(k0.x + 0.5, 3);
    near((await pieceNow()).y, k0.y, 3);
    // 文字入力中（チャット欄）の矢印は駒を動かさない
    await pl.locator('#chat-input').click();
    await pl.keyboard.type('abc');
    await pl.keyboard.press('ArrowLeft'); await pl.keyboard.press('ArrowRight'); await pl.keyboard.press('ArrowDown');
    await pl.waitForTimeout(300);
    expect(await pieceNow()).toMatchObject({ x: k0.x + 0.5, y: k0.y });
    await pl.locator('#chat-input').fill('');
    // ダイアログを開いている間も動かない（編集ダイアログの数値欄）
    await objOf(pl, 'piece', 'アリス（斥候）').dblclick();
    await pl.locator('#ob-x').focus();
    await pl.keyboard.press('ArrowUp');
    await pl.waitForTimeout(200);
    expect(await pieceNow()).toMatchObject({ x: k0.x + 0.5, y: k0.y });
    await pl.locator('dialog[open] button', { hasText: 'キャンセル' }).click();
    // 観戦者は選んでも矢印で動かせない
    await objOf(spec, 'piece', 'アリス（斥候）').click();
    await spec.keyboard.press('ArrowRight');
    await spec.waitForTimeout(300);
    expect(await pieceNow()).toMatchObject({ x: k0.x + 0.5, y: k0.y });
    // 盤面の端で止まる（範囲外に出ない）
    for (let i = 0; i < 6; i++) await pl.keyboard.press('ArrowUp'); // （選択は維持されている）
    await expect.poll(async () => (await pieceNow()).y).toBeGreaterThanOrEqual(0);
    // ロック中は矢印でも動かない（右クリックメニューのロック）
    await objOf(pl, 'piece', 'アリス（斥候）').click({ button: 'right' });
    await pl.locator('.map-menu [data-menu="lock"]').click();
    await expect.poll(async () => (await pieceNow()).locked).toBe(true);
    const lk = await pieceNow();
    await objOf(pl, 'piece', 'アリス（斥候）').click();
    await pl.keyboard.press('ArrowRight');
    await pl.waitForTimeout(300);
    expect(await pieceNow()).toMatchObject({ x: lk.x, y: lk.y });
    await objOf(pl, 'piece', 'アリス（斥候）').click({ button: 'right' });
    await expect(pl.locator('.map-menu [data-menu="lock"]')).toHaveText('ロックを解除');
    await pl.locator('.map-menu [data-menu="lock"]').click();
    await expect.poll(async () => (await pieceNow()).locked).toBe(false);

    // ---- 8. 右クリックメニュー: 編集・前面/背面・削除（確認）、Escape で閉じる。Delete キー ----
    await gm.locator('#btn-panel-add').click();
    await gm.locator('#ob-text').fill('メニュー用');
    await gm.locator('#ob-save').click();
    await expect(objOf(pl, 'panel', 'メニュー用')).toBeVisible();
    await objOf(pl, 'panel', 'メニュー用').click({ button: 'right' });
    await expect(pl.locator('.map-menu')).toBeVisible();
    await pl.keyboard.press('Escape');
    await expect(pl.locator('.map-menu')).toHaveCount(0);
    await objOf(pl, 'panel', 'メニュー用').click({ button: 'right' });
    await pl.locator('.map-menu [data-menu="edit"]').click();
    await pl.locator('#ob-text').fill('メニュー用2');
    await pl.locator('#ob-save').click();
    for (const p of all) await expect(objOf(p, 'panel', 'メニュー用2')).toBeVisible();
    await objOf(gm, 'panel', 'メニュー用2').click({ button: 'right' });
    await gm.locator('.map-menu [data-menu="back"]').click();
    await expect.poll(async () => { const s2 = await state(); return s2.panels[0].z < s2.pieces[0].z; }).toBe(true);
    // 右クリック → キャラクターを編集（駒のみ）
    await objOf(gm, 'piece', 'アリス（斥候）').click({ button: 'right' });
    await gm.locator('.map-menu [data-menu="char"]').click();
    await expect(gm.locator('dialog[open] #char-name')).toHaveValue('アリス');
    await gm.locator('dialog[open] button', { hasText: 'キャンセル' }).click();
    // 観戦は右クリックでメニューが出ない
    await objOf(spec, 'panel', 'メニュー用2').click({ button: 'right' });
    await expect(spec.locator('.map-menu')).toHaveCount(0);
    // Delete キー: 確認でキャンセル → 残る、確認 → 消える
    await objOf(pl, 'panel', 'メニュー用2').click();
    await pl.keyboard.press('Delete');
    await pl.getByRole('button', { name: 'キャンセル' }).click();
    await expect(objOf(pl, 'panel', 'メニュー用2')).toHaveCount(1);
    await objOf(pl, 'panel', 'メニュー用2').click();
    await pl.keyboard.press('Delete');
    await pl.getByRole('button', { name: '削除する' }).click();
    for (const p of all) await expect(objOf(p, 'panel', 'メニュー用2')).toHaveCount(0);
    // 駒を盤面から下げる（右クリック → 盤面から下げる → 確認）。キャラクターは残り、カードは「駒を置く」に戻る
    await expect(gm.locator('#map-board .map-obj.piece')).toHaveCount(1);
    await gm.locator(`#map-board .map-obj.piece[data-id="${pieceId}"]`).click({ button: 'right' });
    await expect(gm.locator('.map-menu [data-menu="remove"]')).toHaveText('盤面から下げる');
    await gm.locator('.map-menu [data-menu="remove"]').click();
    await gm.getByRole('button', { name: '下げる', exact: true }).click();
    for (const p of all) await expect(p.locator('#map-board .map-obj.piece')).toHaveCount(0);
    expect((await state()).characters.map((c) => c.name)).toContain('アリス'); // キャラは残る
    expect((await state()).pieces).toHaveLength(0);
    for (const p of all) await expect(p.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-piece-state]')).toHaveAttribute('data-piece-state', 'off');
    // カードの「駒を置く」で置き直せる。連打（ダブルクリック）しても 1 個だけ（2 つ目はサーバが CONFLICT で拒否）。「駒を下げる」は確認なし
    await gm.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-act="piece"]').dblclick();
    await expect(gm.locator('#map-board .map-obj.piece')).toHaveCount(1);
    await gm.waitForTimeout(300);
    expect((await state()).pieces).toHaveLength(1);
    const alice2 = (await state()).pieces[0];
    await gm.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-act="piece-remove"]').click();
    for (const p of all) await expect(p.locator('#map-board .map-obj.piece')).toHaveCount(0);
    await gm.locator('#char-list .char', { hasText: 'アリス' }).locator('[data-act="piece"]').click();
    await expect(gm.locator('#map-board .map-obj.piece')).toHaveCount(1);
    expect(alice2.characterId).toBe(alice.id);

    // ---- 10. キャラクターを作って駒を置く（駒の名前はキャラ名）と、画像つきパネル。見た目の確認用の盤面も作る ----
    await gm.locator('#btn-char-add').click();
    await gm.locator('#char-name').fill('ボス');
    await gm.locator('#char-save').click();
    await expect(gm.locator('dialog[open]')).toHaveCount(0);
    await gm.locator('#char-list .char', { hasText: 'ボス' }).locator('[data-act="piece"]').click();
    await expect(objOf(gm, 'piece', 'ボス')).toBeVisible();
    await objOf(gm, 'piece', 'ボス').dblclick();
    // 駒の編集で選べるキャラは「この駒のキャラ」と「まだ駒の無いキャラ」だけ（アリスは駒を持つので出ない）
    await expect(gm.locator('#ob-char option')).toHaveText(['ボス']);
    await gm.locator('#ob-w').fill('2');
    await gm.locator('#ob-h').fill('2');
    await gm.locator('#ob-x').fill('13');
    await gm.locator('#ob-y').fill('4');
    await gm.locator('#ob-save').click();
    for (const p of all) {
      await expect(objOf(p, 'piece', 'ボス')).toBeVisible();
      await expect(objOf(p, 'piece', 'ボス').locator('.initial')).toHaveText('ボ');
    }
    const boss = (await state()).characters.find((c) => c.name === 'ボス');
    expect((await state()).pieces.find((x) => x.characterId === boss.id)).toMatchObject({ x: 13, y: 4, width: 2, height: 2 });
    // 「駒へ移動」: 見えている範囲の中央にその駒が来る（自分の画面だけ）
    for (let i = 0; i < 3; i++) await gm.locator('#map-zoom-in').click();
    await gm.locator('#char-list .char', { hasText: 'ボス' }).locator('[data-act="piece-goto"]').click();
    await expect(objOf(gm, 'piece', 'ボス')).toHaveClass(/selected/);
    {
      const v = await gm.locator('#map-viewport').boundingBox(), b = await objOf(gm, 'piece', 'ボス').boundingBox();
      near((b.x + b.width / 2) - (v.x + v.width / 2), 0, 0); near((b.y + b.height / 2) - (v.y + v.height / 2), 0, 0);
    }
    await gm.locator('#map-fit').click();
    await pl.locator('#btn-panel-add').click();
    await pl.locator('#ob-text').fill('宿屋');
    await pl.locator('#ob-x').fill('2');
    await pl.locator('#ob-y').fill('8');
    await pl.locator('[data-pick="file"]').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: PNG });
    await expect(pl.locator('dialog[open] .img-pick img')).toBeVisible();
    await pl.locator('#ob-save').click();
    for (const p of all) {
      await expect(objOf(p, 'panel', '宿屋')).toBeVisible();
      await expect.poll(() => imageLoaded(objOf(p, 'panel', '宿屋').locator('img.face'))).toBe(true);
    }
    // 見た目の確認用スクリーンショット（STANDALONE_SHOT_DIR を指定したときだけ。リポジトリには入れない）
    if (process.env.STANDALONE_SHOT_DIR) {
      await gm.locator('#map-viewport').scrollIntoViewIfNeeded();
      await gm.screenshot({ path: resolve(process.env.STANDALONE_SHOT_DIR, 's3-gm-1280.png') });
      await spec.locator('#map-zoom-in').click(); await spec.locator('#map-zoom-in').click();
      await spec.screenshot({ path: resolve(process.env.STANDALONE_SHOT_DIR, 's3-spectator-zoomed-1280.png') });
    }

    if (process.env.STANDALONE_SHOT_DIR) { // 盤面の外に駒がある画面（P8）
      await objOf(gm, 'piece', 'ボス').dblclick();
      await gm.locator('#ob-x').fill('-3'); await gm.locator('#ob-y').fill('14');
      await gm.locator('#ob-save').click();
      await gm.locator('#map-fit').click();
      await gm.locator('#map-viewport').scrollIntoViewIfNeeded();
      await gm.screenshot({ path: resolve(process.env.STANDALONE_SHOT_DIR, 's8-outside-gm-1280.png') });
    }

    // ---- 99. コンソールエラー 0 件 ----
    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
