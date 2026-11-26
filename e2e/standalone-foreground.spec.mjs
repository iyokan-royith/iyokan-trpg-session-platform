// 単独クライアントの「背景と前景の意味」「前景の当てはめ（収める／埋める＋基準点）」「駒とキャラの 1 対 1」の E2E。
// 背景 = 盤面の後ろ・表示領域全体（cover・中央・ズームパンに追従しない）、前景 = 盤面の画像（縦横比を保つ。グリッドと駒より下）。
// 描画位置は DOM の矩形を数値で照合する（縦長・横長の実 PNG × contain/cover × 基準点 9 通り）。GM の設定は全ロールと OBS に同期する。
// 駒の 1 対 1 はサーバが強制する: 実サーバへ WebSocket / PUT /state を直接送って拒否（CONFLICT・BAD_REQUEST・400）を確かめる。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import zlib from 'node:zlib';
import WebSocket from 'ws';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;

/** 実際に読める単色の PNG（RGB 8bit）。色が違えば hash も違う */
function makePng(w, h, [r, g, b], pattern = false) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const bw = Math.max(2, Math.round(Math.min(w, h) / 12)), rad = Math.min(w, h) / 4;
  const rows = Array.from({ length: h }, (_, y) => {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) {
      let c = [r, g, b];
      if (pattern) { // 縦横比が目で分かるように、白い縁取りと中央の丸（引き伸ばすと楕円になる）を描く
        if (x < bw || y < bw || x >= w - bw || y >= h - bw) c = [255, 255, 255];
        else if (Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2) < rad) c = [255 - r, 255 - g, 255 - b];
      }
      row[1 + x * 3] = c[0]; row[2 + x * 3] = c[1]; row[3 + x * 3] = c[2];
    }
    return row;
  });
  const raw = Buffer.concat(rows);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const IMG = {
  tall: { w: 40, h: 100, png: makePng(40, 100, [200, 60, 60], true) },   // 縦長（比 0.4）
  wide: { w: 120, h: 40, png: makePng(120, 40, [60, 160, 90], true) },   // 横長（比 3）
  screen: { w: 90, h: 30, png: makePng(90, 30, [210, 40, 170]) },  // 背景用（横長・マゼンタ）
};
const ANCHORS = { center: [0.5, 0.5], top: [0.5, 0], bottom: [0.5, 1], left: [0, 0.5], right: [1, 0.5], 'top-left': [0, 0], 'top-right': [1, 0], 'bottom-left': [0, 1], 'bottom-right': [1, 1] };
/** 期待する前景の矩形（マス単位）。CSS の object-fit / object-position と同じ規則を、倍率から独立に計算する */
function expected(fit, anchor, W, H, nw, nh) {
  const s = fit === 'cover' ? Math.max(W / nw, H / nh) : Math.min(W / nw, H / nh);
  const iw = nw * s, ih = nh * s, [ax, ay] = ANCHORS[anchor];
  return { x: (W - iw) * ax, y: (H - ih) * ay, w: iw, h: ih };
}

test('背景は盤面の後ろ・表示領域全体、前景は盤面に縦横比を保って収める/埋める（基準点 9 通り）。全ロールと OBS に同期', async ({ browser, baseURL }) => {
  const errors = [];
  const contexts = [];
  const open = async (url, size = { width: 1280, height: 900 }) => {
    const context = await browser.newContext({ viewport: size });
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
  const W = 10, H = 8; // 盤面 10×8 マス（比 1.25）

  try {
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '前景部屋', system: 'DiceBot' }) })).json();
    const state = async () => (await fetch(`${baseURL}/api/rooms/${created.roomId}/state`, { headers: { Authorization: `Bearer ${created.tokens.gm}` } })).json();
    const url = (role) => `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens[role] })}`;
    const gm = await open(url('gm'));
    await join(gm, 'GM太郎');
    const pl = await open(url('pl'));
    await join(pl, 'PL花子');
    const spec = await open(url('spectator'));
    await join(spec, '観戦者');
    const obs = await open(`${clientFile}?${new URLSearchParams({ view: 'obs', server: baseURL, room: created.roomId, token: created.tokens.spectator })}`, { width: 1280, height: 720 });
    const normal = [gm, pl, spec];

    const upload = async (page, which, img, name) => {
      await page.locator(`[data-pick-of="${which}"] [data-pick="file"]`).setInputFiles({ name, mimeType: 'image/png', buffer: img.png });
      await expect(page.locator(`[data-pick-of="${which}"] .img-pick img`)).toBeVisible();
    };
    const openSettings = async () => { await gm.locator('#btn-map-settings').click(); await expect(gm.locator('dialog[open] #ms-ok')).toBeVisible(); };
    const save = async () => { await gm.locator('#ms-ok').click(); await expect(gm.locator('dialog[open]')).toHaveCount(0); };

    // ---- 1. マップ設定: 大きさ、背景（横長）、前景（縦長）。設定ダイアログに当てはめ方と 3×3 の基準点がある ----
    await openSettings();
    await gm.locator('#ms-width').fill(String(W));
    await gm.locator('#ms-height').fill(String(H));
    // 表示名（「全体を収める（余白あり）」「盤面を埋める（はみ出しは切る）」）と、3×3 の基準点
    await expect(gm.locator('[data-fg="fit"] label')).toHaveText([/全体を収める（余白あり）/, /盤面を埋める（はみ出しは切る）/]);
    await expect(gm.locator('[data-fg="anchor"] input')).toHaveCount(9);
    await expect(gm.locator('[data-fg="anchor"] label')).toHaveText([/左上/, /上/, /右上/, /左/, /中央/, /右/, /左下/, /下/, /右下/]);
    await expect(gm.locator('#ms-fg-x')).toHaveCount(0); // foregroundRect の入力欄は無い
    await expect(gm.locator('[data-pick-of="background"]')).toContainText('背景画像（盤面の後ろ・画面全体）');
    await expect(gm.locator('[data-pick-of="foreground"]')).toContainText('前景画像（盤面に表示・グリッドと駒の下）');
    await upload(gm, 'background', IMG.screen, 'screen.png');
    await upload(gm, 'foreground', IMG.tall, 'tall.png');
    await save();
    let st = await state();
    expect(st.map).toMatchObject({ width: W, height: H, foregroundFit: 'contain', foregroundAnchor: 'center' });
    expect(st.map).not.toHaveProperty('foregroundRect');
    expect(st.map.background).not.toBe(st.map.foreground); // 別の画像が別の役割

    // ---- 2. 背景: 表示領域（#map-viewport）全体を cover・中央で覆い、ズーム・パンに追従せず、盤面の外の駒の後ろにも見える ----
    const vpRect = (p) => p.locator('#map-viewport').evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + el.clientLeft, y: r.top + el.clientTop, w: el.clientWidth, h: el.clientHeight }; });
    const bgInfo = (p) => p.locator('#map-viewport > .map-screen-bg').evaluate((img) => {
      const r = img.getBoundingClientRect(), cs = getComputedStyle(img), bd = document.querySelector('#map-board').getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, fit: cs.objectFit, pos: cs.objectPosition, nw: img.naturalWidth, nh: img.naturalHeight, boardW: bd.width, boardX: bd.left };
    });
    const bgBefore = [];
    for (const p of normal) {
      await expect.poll(() => imageLoaded(p.locator('#map-viewport > .map-screen-bg'))).toBe(true);
      await expect(p.locator('#map-viewport > .map-screen-bg')).toHaveAttribute('data-hash', st.map.background);
      await expect(p.locator('#map-board .map-screen-bg')).toHaveCount(0); // 盤面の中には入っていない
      const vp = await vpRect(p), bg = await bgInfo(p);
      expect(Math.abs(bg.x - vp.x)).toBeLessThan(1); expect(Math.abs(bg.y - vp.y)).toBeLessThan(1);
      expect(Math.abs(bg.w - vp.w)).toBeLessThan(1); expect(Math.abs(bg.h - vp.h)).toBeLessThan(1); // 表示領域全体
      expect(bg.fit).toBe('cover'); expect(bg.pos).toBe('50% 50%'); // 縦横比を保って中央基準で埋める（引き伸ばさない）
      expect([bg.nw, bg.nh]).toEqual([IMG.screen.w, IMG.screen.h]);
      bgBefore.push({ vp, bg });
    }
    // ズームとパン（個人の視点）でも背景は動かない。盤面は動く
    await gm.locator('#map-zoom-in').click(); await gm.locator('#map-zoom-in').click();
    const vp0 = await gm.locator('#map-viewport').boundingBox();
    await gm.mouse.move(vp0.x + 6, vp0.y + 6); await gm.mouse.down(); await gm.mouse.move(vp0.x + 60, vp0.y + 40, { steps: 4 }); await gm.mouse.up();
    const bgZoomed = await bgInfo(gm);
    expect(bgZoomed.boardW).toBeGreaterThan(bgBefore[0].bg.boardW * 1.3); // 盤面は拡大された
    for (const k of ['x', 'y', 'w', 'h']) expect(bgZoomed[k]).toBeCloseTo(bgBefore[0].bg[k], 0); // 背景は同じ
    // 盤面の外に駒を置く → 背景はその後ろにも見える（駒の中心の画素が盤面の外で、その周りの画素が背景色）
    await gm.locator('#btn-char-add').click();
    await gm.locator('#char-name').fill('外の人');
    await gm.locator('#char-save').click();
    await expect(gm.locator('dialog[open]')).toHaveCount(0);
    await gm.locator('#char-list .char', { hasText: '外の人' }).locator('[data-act="piece"]').click();
    const outer = gm.locator('#map-board .map-obj.piece', { hasText: '外の人' });
    await expect(outer).toBeVisible();
    await outer.dblclick();
    await gm.locator('#ob-x').fill('-2'); await gm.locator('#ob-y').fill('3');
    await gm.locator('#ob-save').click();
    await gm.locator('#map-fit').click(); // 盤面と外の駒が収まる
    await expect.poll(async () => (await state()).pieces[0]?.x).toBe(-2);
    const outerBox = await outer.boundingBox();
    const boardBox = await gm.locator('#map-board').boundingBox();
    expect(outerBox.x + outerBox.width).toBeLessThanOrEqual(boardBox.x + 1); // 駒は盤面の外（左）
    const shot = await gm.screenshot();
    const pixel = async (buf, x, y) => {
      const pg = await gm.context().newPage();
      const px = await pg.evaluate(async ({ b64, x, y }) => {
        const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0); return [...g.getImageData(x, y, 1, 1).data];
      }, { b64: buf.toString('base64'), x: Math.round(x), y: Math.round(y) });
      await pg.close();
      return px;
    };
    const near = (px, [r, g, b], tol = 8) => Math.abs(px[0] - r) <= tol && Math.abs(px[1] - g) <= tol && Math.abs(px[2] - b) <= tol;
    // 駒のすぐ左（盤面より外・駒より外）は背景のマゼンタ。駒の上下の盤面外にも同じ色が広がる
    expect(near(await pixel(shot, outerBox.x - 8, outerBox.y + outerBox.height / 2), [210, 40, 170])).toBe(true);
    expect(near(await pixel(shot, outerBox.x + outerBox.width / 2, outerBox.y - 8), [210, 40, 170])).toBe(true);
    // 盤面の中は盤面の色（背景ではない）: 前景 contain の余白部分（縦長画像の左右）
    const inBoard = await pixel(shot, boardBox.x + 8, boardBox.y + boardBox.height / 2);
    expect(near(inBoard, [210, 40, 170])).toBe(false);

    // ---- 3. 前景: 縦長・横長 × contain/cover × 基準点 9 通り。描画位置（盤面に対する割合）と縦横比を数値で照合 ----
    const fgRect = (p) => p.evaluate(() => {
      const b = document.querySelector('#map-board').getBoundingClientRect(), f = document.querySelector('#map-board .map-fg'), r = f.getBoundingClientRect();
      const k = b.width / Number(document.querySelector('#map-status').textContent.match(/(\d+)×/)[1]);
      return { x: (r.left - b.left) / k, y: (r.top - b.top) / k, w: r.width / k, h: r.height / k, nw: f.naturalWidth, nh: f.naturalHeight, boardW: b.width, boardH: b.height, k };
    });
    const check = async (p, fit, anchor, img, label) => {
      await expect.poll(() => imageLoaded(p.locator('#map-board .map-fg')), { message: label }).toBe(true);
      await expect(p.locator('#map-board .map-fg-box')).toHaveAttribute('data-fit', fit);
      await expect(p.locator('#map-board .map-fg-box')).toHaveAttribute('data-anchor', anchor);
      const exp = expected(fit, anchor, W, H, img.w, img.h);
      // 位置決めはクライアントが画像を読んだあと（load）に行う。表示が整うまで待つ
      await expect.poll(async () => Math.round((await fgRect(p)).w * 100), { message: label }).toBe(Math.round(exp.w * 100));
      const got = await fgRect(p);
      expect(got.x, `${label} x`).toBeCloseTo(exp.x, 1); expect(got.y, `${label} y`).toBeCloseTo(exp.y, 1);
      expect(got.w, `${label} w`).toBeCloseTo(exp.w, 1); expect(got.h, `${label} h`).toBeCloseTo(exp.h, 1);
      expect(got.w / got.h, `${label} 縦横比`).toBeCloseTo(img.w / img.h, 2); // 引き伸ばさない（自然な縦横比のまま）
      expect([got.nw, got.nh]).toEqual([img.w, img.h]);
      if (fit === 'contain') { // 画像全体が盤面に収まり、余白が出る
        expect(got.x).toBeGreaterThanOrEqual(-0.01); expect(got.y).toBeGreaterThanOrEqual(-0.01);
        expect(got.x + got.w).toBeLessThanOrEqual(W + 0.01); expect(got.y + got.h).toBeLessThanOrEqual(H + 0.01);
        expect(got.w < W - 0.01 || got.h < H - 0.01).toBe(true); // 盤面と比が違うので必ずどちらかに余白
      } else { // 盤面を覆い、はみ出しは切る（短辺が盤面いっぱい）
        expect(got.x).toBeLessThanOrEqual(0.01); expect(got.y).toBeLessThanOrEqual(0.01);
        expect(got.x + got.w).toBeGreaterThanOrEqual(W - 0.01); expect(got.y + got.h).toBeGreaterThanOrEqual(H - 0.01);
        expect(Math.min(got.w - W, got.h - H)).toBeLessThan(0.01); // 短辺がちょうど合う
      }
    };
    const setFg = async (img, name, fit, anchor, withImage) => {
      await openSettings();
      if (withImage) await upload(gm, 'foreground', img, name);
      await gm.locator(`[data-fg="fit"] input[data-fit="${fit}"]`).check();
      await gm.locator(`[data-fg="anchor"] input[data-anchor="${anchor}"]`).check();
      await save();
    };
    let combos = 0, currentKey = 'tall'; // 前景は縦長で設定済み。画像の差し替えは切り替えの最初の 1 回だけ（ほかは設定ダイアログの保存で画像が維持される）
    for (const [key, name] of [['tall', 'tall.png'], ['wide', 'wide.png']]) {
      for (const fit of ['contain', 'cover']) {
        for (const anchor of Object.keys(ANCHORS)) {
          await setFg(IMG[key], name, fit, anchor, key !== currentKey);
          currentKey = key;
          const label = `${key}/${fit}/${anchor}`;
          await check(gm, fit, anchor, IMG[key], `GM ${label}`);
          st = await state();
          expect(st.map).toMatchObject({ foregroundFit: fit, foregroundAnchor: anchor });
          if (anchor === 'center' || anchor === 'bottom-right' || anchor === 'top-left') { // 一部は全ロール・OBS でも同じ位置
            for (const p of [pl, spec]) await check(p, fit, anchor, IMG[key], `${label} 他ロール`);
          }
          combos++;
        }
      }
    }
    expect(combos).toBe(36);

    // ---- 4. OBS: 背景はウィンドウ全体（cover・中央）、前景は盤面（外接の縮小に追従）に縦横比を保って当てはめ。駒の外側があっても切れない ----
    // 現在: 横長・cover・bottom-right。OBS（?view=obs）でも同じ規則で描く
    await expect.poll(() => imageLoaded(obs.locator('#obs-stage > .map-screen-bg'))).toBe(true);
    await expect.poll(() => imageLoaded(obs.locator('#obs-board .map-fg'))).toBe(true);
    const obsStage = await obs.locator('#obs-stage').boundingBox();
    const obsBg = await obs.locator('#obs-stage > .map-screen-bg').evaluate((img) => { const r = img.getBoundingClientRect(), cs = getComputedStyle(img); return { x: r.left, y: r.top, w: r.width, h: r.height, fit: cs.objectFit, pos: cs.objectPosition }; });
    expect(obsBg).toMatchObject({ x: obsStage.x, y: obsStage.y, w: obsStage.width, h: obsStage.height, fit: 'cover', pos: '50% 50%' });
    await expect(obs.locator('#obs-board .map-screen-bg')).toHaveCount(0);
    await expect.poll(async () => Math.round(((await obs.evaluate(() => { const f = document.querySelector('#obs-board .map-fg'), b = document.querySelector('#obs-board').getBoundingClientRect(), r = f.getBoundingClientRect(); return r.width / b.width; })) * W) * 100)).toBe(Math.round(expected('cover', 'bottom-right', W, H, IMG.wide.w, IMG.wide.h).w * 100));
    const obsFg = await obs.evaluate(() => {
      const b = document.querySelector('#obs-board').getBoundingClientRect(), f = document.querySelector('#obs-board .map-fg'), r = f.getBoundingClientRect();
      return { x: (r.left - b.left) / b.width, y: (r.top - b.top) / b.height, w: r.width / b.width, h: r.height / b.height, ratio: r.width / r.height };
    });
    const eObs = expected('cover', 'bottom-right', W, H, IMG.wide.w, IMG.wide.h);
    expect(obsFg.x).toBeCloseTo(eObs.x / W, 2); expect(obsFg.y).toBeCloseTo(eObs.y / H, 2);
    expect(obsFg.w).toBeCloseTo(eObs.w / W, 2); expect(obsFg.h).toBeCloseTo(eObs.h / H, 2);
    expect(obsFg.ratio).toBeCloseTo(IMG.wide.w / IMG.wide.h, 2);
    // OBS でも前景は駒より下（DOM 順・z-index で駒が前）
    expect(await obs.evaluate(() => { const fg = document.querySelector('#obs-board .map-fg-box'), grid = document.querySelector('#obs-board .map-grid'), pc = document.querySelector('#obs-board .map-obj.piece'); const kids = [...document.querySelector('#obs-board').children]; return [kids.indexOf(fg) < kids.indexOf(grid), Number(pc.style.zIndex) >= 1]; })).toEqual([true, true]);
    // 切り替えると OBS にも反映（縦長・contain・top）
    await setFg(IMG.tall, 'tall.png', 'contain', 'top', true);
    const eT = expected('contain', 'top', W, H, IMG.tall.w, IMG.tall.h);
    await expect.poll(async () => Math.round((await obs.evaluate(() => { const f = document.querySelector('#obs-board .map-fg'), b = document.querySelector('#obs-board').getBoundingClientRect(); return f.getBoundingClientRect().width / b.width; })) * W * 100)).toBe(Math.round(eT.w * 100));
    const obsFg2 = await obs.evaluate(() => { const b = document.querySelector('#obs-board').getBoundingClientRect(), r = document.querySelector('#obs-board .map-fg').getBoundingClientRect(); return { x: (r.left - b.left) / b.width, y: (r.top - b.top) / b.height, h: r.height / b.height }; });
    expect(obsFg2.x).toBeCloseTo(eT.x / W, 2); expect(obsFg2.y).toBeCloseTo(0, 2); expect(obsFg2.h).toBeCloseTo(eT.h / H, 2);

    // ---- 5. 描画順: 前景 < グリッド < 駒（通常画面）。前景が駒を覆わない ----
    const order = await gm.evaluate(() => {
      const board = document.querySelector('#map-board'), kids = [...board.children];
      const idx = (sel) => kids.indexOf(board.querySelector(sel));
      return { fg: idx(':scope > .map-fg-box'), grid: idx(':scope > .map-grid'), z: Number(board.querySelector('.map-obj.piece').style.zIndex) };
    });
    expect(order.fg).toBeGreaterThanOrEqual(0); expect(order.grid).toBeGreaterThan(order.fg); expect(order.z).toBeGreaterThanOrEqual(1);
    const topEl = await gm.evaluate(() => { const p = document.querySelector('#map-board .map-obj.piece').getBoundingClientRect(); const e = document.elementFromPoint(p.left + 4, p.top + 4); return !!e?.closest('.map-obj.piece'); });
    expect(topEl).toBe(true); // 駒の位置で最前面にあるのは駒（前景・グリッドではない）

    // ---- 6. スクリーンショット（STANDALONE_SHOT_DIR を指定したときだけ。リポジトリには入れない） ----
    if (process.env.STANDALONE_SHOT_DIR) {
      const out = (n) => resolve(process.env.STANDALONE_SHOT_DIR, n);
      await gm.setViewportSize({ width: 1280, height: 900 });
      await setFg(IMG.wide, 'wide.png', 'contain', 'center', true);
      await gm.locator('#map-fit').click();
      await gm.locator('#map-viewport').scrollIntoViewIfNeeded();
      await gm.screenshot({ path: out('p9-gm-contain-1280.png') });
      await setFg(IMG.wide, 'wide.png', 'cover', 'bottom-right', false);
      await gm.locator('#map-fit').click();
      await gm.screenshot({ path: out('p9-gm-cover-1280.png') });
      await openSettings();
      await gm.screenshot({ path: out('p9-map-settings-dialog-1280.png') });
      await gm.locator('dialog[open] button', { hasText: 'キャンセル' }).click();
    }

    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});

test('駒とキャラの 1 対 1: UI は 1 キャラ 1 駒、駒を下げてもキャラは残る。サーバは 2 個目・キャラ無し・付け替え・PUT /state の違反を拒否する', async ({ browser, baseURL }) => {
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
  const sockets = [];
  /** 生の WebSocket（クライアントを通さずサーバへ直接コマンドを送る） */
  const rawClient = async (roomId, token) => {
    const ws = new WebSocket(`${baseURL.replace('http', 'ws')}/api/rooms/${roomId}/ws?${new URLSearchParams({ token, name: 'raw' })}`);
    sockets.push(ws);
    const waiters = new Map();
    ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'reply' && waiters.has(m.reqId)) { waiters.get(m.reqId)(m); waiters.delete(m.reqId); } });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    let n = 0;
    return { request: (msg) => new Promise((res) => { const reqId = `q${++n}`; waiters.set(reqId, res); ws.send(JSON.stringify({ ...msg, reqId })); }) };
  };
  try {
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '1対1部屋', system: 'DiceBot' }) })).json();
    const get = async () => (await fetch(`${baseURL}/api/rooms/${created.roomId}/state`, { headers: { Authorization: `Bearer ${created.tokens.gm}` } })).json();
    const url = (role) => `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens[role] })}`;
    const gm = await open(url('gm'));
    await join(gm, 'GM太郎');
    const pl = await open(url('pl'));
    await join(pl, 'PL花子');
    const card = (p, name) => p.locator('#char-list .char', { hasText: name });
    const addChar = async (name) => {
      await gm.locator('#btn-char-add').click();
      await gm.locator('#char-name').fill(name);
      await gm.locator('#char-save').click();
      await expect(gm.locator('dialog[open]')).toHaveCount(0);
      await expect(card(gm, name)).toBeVisible();
    };

    // ---- UI: 駒が無いカードは「駒を置く」、あるカードは「駒へ移動」「駒を下げる」と状態表示。汎用の「駒を追加」は無い ----
    await expect(gm.locator('#btn-piece-add')).toHaveCount(0);
    await addChar('アリス'); await addChar('ボブ');
    for (const p of [gm, pl]) for (const n of ['アリス', 'ボブ']) {
      await expect(card(p, n).locator('[data-piece-state]')).toHaveAttribute('data-piece-state', 'off');
      await expect(card(p, n).locator('[data-act="piece"]')).toHaveText('駒を置く');
      await expect(card(p, n).locator('[data-act="piece-remove"], [data-act="piece-goto"]')).toHaveCount(0);
    }
    await card(gm, 'アリス').locator('[data-act="piece"]').click();
    for (const p of [gm, pl]) {
      await expect(card(p, 'アリス').locator('[data-piece-state]')).toHaveAttribute('data-piece-state', 'on');
      await expect(card(p, 'アリス').locator('[data-piece-state]')).toHaveText('駒: 盤面にいる');
      await expect(card(p, 'アリス').locator('[data-act="piece"]')).toHaveCount(0); // 2 個目は置けない（ボタンが無い）
      await expect(card(p, 'アリス').locator('[data-act="piece-goto"]')).toHaveText('駒へ移動');
      await expect(card(p, 'アリス').locator('[data-act="piece-remove"]')).toHaveText('駒を下げる');
      await expect(card(p, 'ボブ').locator('[data-act="piece"]')).toHaveText('駒を置く'); // 他のキャラは影響を受けない
    }
    // 駒の編集で選べるキャラは「この駒のキャラ」と「まだ駒の無いキャラ」だけ。「紐づけない」は無い
    await gm.locator('#map-board .map-obj.piece', { hasText: 'アリス' }).dblclick();
    await expect(gm.locator('#ob-char option')).toHaveText(['アリス', 'ボブ']);
    await gm.locator('dialog[open] button', { hasText: 'キャンセル' }).click();
    await card(gm, 'ボブ').locator('[data-act="piece"]').click();
    await gm.locator('#map-board .map-obj.piece', { hasText: 'アリス' }).dblclick();
    await expect(gm.locator('#ob-char option')).toHaveText(['アリス']); // ボブにも駒ができたので選択肢はアリスだけ
    await gm.locator('dialog[open] button', { hasText: 'キャンセル' }).click();
    let st = await get();
    const alice = st.characters.find((c) => c.name === 'アリス'), bob = st.characters.find((c) => c.name === 'ボブ');
    expect(st.pieces.map((p) => p.characterId).sort()).toEqual([alice.id, bob.id].sort());

    // 駒を下げる（確認なし）→ キャラは残る → 置き直せる
    await card(gm, 'アリス').locator('[data-act="piece-remove"]').click();
    for (const p of [gm, pl]) {
      await expect(p.locator('#map-board .map-obj.piece', { hasText: 'アリス' })).toHaveCount(0);
      await expect(card(p, 'アリス')).toBeVisible(); // キャラは残る
      await expect(card(p, 'アリス').locator('[data-act="piece"]')).toHaveText('駒を置く');
    }
    st = await get();
    expect(st.characters.map((c) => c.name).sort()).toEqual(['アリス', 'ボブ']);
    expect(st.pieces.map((p) => p.characterId)).toEqual([bob.id]);
    await card(pl, 'アリス').locator('[data-act="piece"]').click(); // PL でも置ける
    await expect(gm.locator('#map-board .map-obj.piece', { hasText: 'アリス' })).toBeVisible();
    // キャラを消すと駒も一緒に消える（確認ダイアログに明記）
    await card(gm, 'ボブ').locator('[data-act="remove"]').click();
    await expect(gm.getByRole('dialog').filter({ hasText: '盤面の駒も一緒に消えます' })).toBeVisible();
    await gm.getByRole('button', { name: '削除する' }).click();
    for (const p of [gm, pl]) await expect(p.locator('#map-board .map-obj.piece')).toHaveCount(1);
    st = await get();
    expect(st.pieces.every((p) => st.characters.some((c) => c.id === p.characterId))).toBe(true);

    // ---- サーバ: 生の WebSocket で 1 対 1 違反を直接送る ----
    const raw = await rawClient(created.roomId, created.tokens.gm);
    const carol = (await raw.request({ type: 'character.add', character: { name: 'キャロル' } })).result.id;
    const dave = (await raw.request({ type: 'character.add', character: { name: 'デイブ' } })).result.id;
    const first = await raw.request({ type: 'piece.add', piece: { characterId: carol, x: 1, y: 1 } });
    expect(first.ok).toBe(true);
    const code = (r) => (r.ok ? 'OK' : r.error.code);
    expect(code(await raw.request({ type: 'piece.add', piece: { characterId: carol, x: 2, y: 2 } }))).toBe('CONFLICT'); // 2 個目
    expect(code(await raw.request({ type: 'piece.add', piece: { x: 2, y: 2 } }))).toBe('BAD_REQUEST'); // キャラ無し
    expect(code(await raw.request({ type: 'piece.add', piece: { characterId: 'nobody', x: 2, y: 2 } }))).toBe('NOT_FOUND');
    const pd = (await raw.request({ type: 'piece.add', piece: { characterId: dave, x: 3, y: 3 } })).result.id;
    expect(code(await raw.request({ type: 'piece.update', id: pd, patch: { characterId: carol } }))).toBe('CONFLICT'); // 駒を持つ他のキャラへの付け替え
    expect(code(await raw.request({ type: 'piece.update', id: pd, patch: { characterId: null } }))).toBe('BAD_REQUEST'); // characterId の削除
    expect(code(await raw.request({ type: 'piece.update', id: pd, patch: { characterId: 'nobody' } }))).toBe('NOT_FOUND');
    st = await get();
    expect(st.pieces.filter((p) => p.characterId === carol)).toHaveLength(1);
    expect(st.pieces.find((p) => p.id === pd).characterId).toBe(dave);
    // 前景の項目（不正値は拒否、foregroundRect は patch に含められない）
    expect(code(await raw.request({ type: 'map.update', patch: { foregroundFit: 'stretch' } }))).toBe('BAD_REQUEST');
    expect(code(await raw.request({ type: 'map.update', patch: { foregroundAnchor: 'middle' } }))).toBe('BAD_REQUEST');
    expect(code(await raw.request({ type: 'map.update', patch: { foregroundRect: { x: 0, y: 0, width: 1, height: 1 } } }))).toBe('BAD_REQUEST');
    expect(code(await raw.request({ type: 'map.update', patch: { foregroundFit: 'cover', foregroundAnchor: 'top-right' } }))).toBe('OK');
    // PUT /state: キャラ無し・存在しないキャラ・同じキャラの駒が複数は 400、状態は変わらない
    st = await get();
    const put = async (body) => fetch(`${baseURL}/api/rooms/${created.roomId}/state`, { method: 'PUT', headers: { Authorization: `Bearer ${created.tokens.gm}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const p0 = st.pieces[0];
    const { characterId: _drop, ...noChar } = p0;
    for (const [label, pieces] of [['キャラ無し', [noChar]], ['存在しないキャラ', [{ ...p0, characterId: 'nobody' }]], ['同じキャラが複数', [p0, { ...p0, id: 'dup-piece' }]]]) {
      const r = await put({ ...st, pieces });
      expect(r.status, label).toBe(400);
      expect((await r.json()).error.code, label).toBe('BAD_REQUEST');
    }
    expect(await get()).toEqual(st); // 拒否では何も変わらない
    // 正しい state は通り、古い foregroundRect が入っていても無視される
    const old = { ...st, map: { ...st.map, foregroundRect: { x: 0, y: 0, width: 1, height: 1 } } };
    expect((await put(old)).status).toBe(200);
    expect((await get()).map).not.toHaveProperty('foregroundRect');
    expect(errors).toEqual([]);
  } finally {
    for (const w of sockets) w.close();
    for (const c of contexts) await c.close().catch(() => {});
  }
});
