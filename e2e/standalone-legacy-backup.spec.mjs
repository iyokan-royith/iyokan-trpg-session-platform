// 旧形式の控え（version 1・format あり/なし）を読み込むときの移行の E2E（2026-11-27 の利用者決定）。
//   旧 background → 新 foreground（cover・center）、旧 foreground → 新 background、foregroundRect は捨てる。
//   駒: キャラ無し・存在しないキャラの駒 → 同じ位置・大きさ・画像・ラベル（→ text）のパネル。同じキャラの駒が複数 → z 最大の 1 個を残し他はパネル。
//   変換した件数を復元前の概要と復元後に表示する。経路: 入口（ファイル）／入口（IndexedDB の旧控え）／部屋の中の上書き復元。
// 旧形式の JSON は試験内で作る（実画像 PNG の hash も実際に計算する）。サーバは playwright.config.mjs の webServer（実サーバ）。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;

function makePng(w, h, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const OLD_BG = makePng(48, 30, [40, 70, 190]);   // 旧 background（盤面いっぱいの画像）
const OLD_FG = makePng(24, 24, [250, 200, 0]);   // 旧 foreground（駒の上に重ねる画像）
const BOSS_IMG = makePng(16, 16, [220, 40, 40]); // キャラ無しの駒の画像
const HASH = { bg: sha256(OLD_BG), fg: sha256(OLD_FG), boss: sha256(BOSS_IMG) };

/** 旧形式（version 1）の控え。キャラ無しの駒・存在しないキャラの駒・同じキャラの駒 2 個・正常な駒 1 個・既存パネル（id が衝突する）を含む */
function legacyBackup({ withFormat = true, images = true } = {}) {
  const map = { gridSize: 50, showGrid: true, width: 12, height: 8, foregroundRect: { x: 2, y: 1, width: 6, height: 3 } };
  if (images) { map.background = HASH.bg; map.foreground = HASH.fg; }
  const state = {
    version: 1,
    room: { id: 'old-room', name: 'レガシー部屋', system: 'DiceBot', createdAt: 1700000000000 },
    map,
    characters: [
      { id: 'c1', name: 'アリス', status: [], params: [], memo: '', commands: '', ext: {} },
      { id: 'c2', name: 'ボブ', color: '#3366cc', status: [], params: [], memo: '', commands: '', ext: {} },
    ],
    pieces: [
      { id: 'p-ok', characterId: 'c1', x: 1, y: 1, width: 1, height: 1, z: 1 },
      { id: 'p-nochar', x: 3, y: 4, width: 2, height: 2, z: 5, label: 'ボス', ...(images ? { image: HASH.boss } : {}), locked: true },
      { id: 'p-ghost', characterId: 'zzz-gone', x: 6, y: 1, width: 1, height: 1, z: 2, label: 'ゴースト' },
      { id: 'p-bob-low', characterId: 'c2', x: 8, y: 5, width: 1, height: 1, z: 1, label: 'ボブ旧' },
      { id: 'p-bob-high', characterId: 'c2', x: 9, y: 5, width: 1, height: 1, z: 7, label: 'ボブ新' },
    ],
    panels: [{ id: 'p-ghost', x: 0, y: 7, width: 2, height: 1, z: 3, text: '既存パネル', color: '#445566' }], // 変換後のパネル id と衝突する
    tabs: [{ id: 't1', name: 'メイン' }],
    messages: [],
    images: images ? [HASH.bg, HASH.fg, HASH.boss].map((hash, i) => ({ hash, mime: 'image/png', size: [OLD_BG, OLD_FG, BOSS_IMG][i].length })) : [],
  };
  const imgs = images ? Object.fromEntries([[HASH.bg, OLD_BG], [HASH.fg, OLD_FG], [HASH.boss, BOSS_IMG]].map(([h, b]) => [h, { mime: 'image/png', data: b.toString('base64') }])) : {};
  return { ...(withFormat ? { format: 'trpg-standalone-backup', exportedAt: '2026-11-26T00:00:00.000Z' } : {}), version: 1, state, images: imgs };
}

test('旧形式の控え（version 1）: 背景/前景の入れ替え・駒のパネル変換・件数表示。ファイル／IndexedDB／部屋の上書きの各経路', async ({ browser, baseURL }) => {
  const errors = [];
  const contexts = [];
  const newContext = async () => { const c = await browser.newContext({ viewport: { width: 1280, height: 900 } }); contexts.push(c); return c; };
  const open = async (ctx, url) => {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    await page.goto(url);
    if (await page.locator('#server-confirm').isVisible()) await page.locator('[data-server-confirm="ok"]').click(); // ?server= の確認（B-03）
    return page;
  };
  const join = async (page, name) => {
    await page.getByLabel('表示名').fill(name);
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
  };
  const imageLoaded = (loc) => loc.evaluate((img) => img.complete && img.naturalWidth > 0);
  const stateOf = async (roomId, token) => (await fetch(`${baseURL}/api/rooms/${roomId}/state`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const inviteOf = async (page) => {
    await expect(page.locator('#invites .invite[data-role="gm"] input')).toBeVisible();
    const read = async (role) => new URL(await page.locator(`#invites .invite[data-role="${role}"] input`).inputValue()).searchParams;
    const gmQ = await read('gm');
    return { roomId: gmQ.get('room'), gmToken: gmQ.get('token') };
  };
  const asFile = (name, obj) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)) });
  const NOTE = '駒 3 個をパネルに変換（キャラ無し・存在しないキャラ 2、同じキャラの重複 1）';

  /** 復元後の state が新形式の規則どおりか */
  const expectMigrated = (st) => {
    // マップ: 旧 background → 新 foreground（cover・center）、旧 foreground → 新 background、foregroundRect は無い
    expect(st.map).toMatchObject({ foreground: HASH.bg, foregroundFit: 'cover', foregroundAnchor: 'center', background: HASH.fg, width: 12, height: 8 });
    expect(st.map).not.toHaveProperty('foregroundRect');
    // 駒: キャラに紐づく 2 個だけが残る（同じキャラの駒は z が最大の p-bob-high）
    expect(st.pieces.map((p) => p.id).sort()).toEqual(['p-bob-high', 'p-ok']);
    expect(st.pieces.find((p) => p.id === 'p-bob-high')).toMatchObject({ characterId: 'c2', x: 9, y: 5, z: 7, label: 'ボブ新' });
    expect(new Set(st.pieces.map((p) => p.characterId)).size).toBe(st.pieces.length); // 1 対 1
    // 変換されたパネル: 位置・大きさ・画像・ラベル（→ text）が同じ。id が衝突する分は別 id
    expect(st.panels).toHaveLength(4); // 既存 1 + 変換 3
    const panelByText = (text) => st.panels.find((p) => p.text === text);
    expect(panelByText('ボス')).toMatchObject({ x: 3, y: 4, width: 2, height: 2, z: 5, image: HASH.boss, locked: true });
    expect(panelByText('ゴースト')).toMatchObject({ x: 6, y: 1, width: 1, height: 1, z: 2 });
    expect(panelByText('ボブ旧')).toMatchObject({ x: 8, y: 5, width: 1, height: 1, z: 1, color: '#3366cc' }); // 画像が無い分、キャラの色を引き継ぐ
    expect(panelByText('既存パネル')).toMatchObject({ x: 0, y: 7, width: 2, height: 1, z: 3, color: '#445566' });
    expect(new Set(st.panels.map((p) => p.id)).size).toBe(4);
    expect(st.panels.filter((p) => p.id.startsWith('p-ghost')).length).toBe(2); // 'p-ghost' の衝突は別 id になった
  };

  try {
    // ---- ① 入口: format ありの旧ファイル → 概要に変換件数 → 復元 → 復元後にも件数 ----
    const ctx1 = await newContext();
    const ent1 = await open(ctx1, `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await ent1.locator('[data-restore="file"]').setInputFiles(asFile('legacy.json', legacyBackup()));
    await expect(ent1.locator('#restore-error')).toBeHidden();
    await expect(ent1.locator('#restore-summary')).toContainText('旧形式の控えを新形式に変換しました');
    await expect(ent1.locator('#restore-summary')).toContainText(NOTE);
    await expect(ent1.locator('#restore-summary')).toContainText('背景と前景を入れ替え');
    await expect(ent1.locator('#restore-summary')).toContainText('駒 2'); // 変換後の駒（2）・パネル（4）で数える
    await expect(ent1.locator('#restore-summary')).toContainText('パネル 4');
    await ent1.locator('#restore-go').click();
    const r1 = await inviteOf(ent1);
    await expect(ent1.locator('#restore-result')).toBeVisible();
    await expect(ent1.locator('#restore-result')).toContainText('復元しました');
    await expect(ent1.locator('#restore-result')).toContainText(NOTE);
    const st1 = await stateOf(r1.roomId, r1.gmToken);
    expectMigrated(st1);
    // 画面でも入れ替わっている: 背景（表示領域全体）は旧 foreground の画像、前景（盤面）は旧 background の画像
    const gm1 = await open(ctx1, `${clientFile}?${new URLSearchParams({ server: baseURL, room: r1.roomId, token: r1.gmToken })}`);
    await join(gm1, 'GM復元');
    await expect.poll(() => imageLoaded(gm1.locator('#map-viewport > .map-screen-bg'))).toBe(true);
    await expect(gm1.locator('#map-viewport > .map-screen-bg')).toHaveAttribute('data-hash', HASH.fg);
    await expect.poll(() => imageLoaded(gm1.locator('#map-board .map-fg'))).toBe(true);
    await expect(gm1.locator('#map-board .map-fg')).toHaveAttribute('data-hash', HASH.bg);
    await expect(gm1.locator('#map-board .map-fg-box')).toHaveAttribute('data-fit', 'cover');
    await expect(gm1.locator('#map-board .map-obj.piece')).toHaveCount(2);
    await expect(gm1.locator('#map-board .map-obj.panel')).toHaveCount(4);
    await expect(gm1.locator('#map-board .map-obj.panel', { hasText: 'ボス' }).locator('img.face')).toBeVisible();
    // 駒のあるキャラはカードで「駒を下げる」、無いキャラは無い（アリス・ボブは両方駒を持つ）
    for (const n of ['アリス', 'ボブ']) await expect(gm1.locator('#char-list .char', { hasText: n }).locator('[data-piece-state]')).toHaveAttribute('data-piece-state', 'on');
    // 復元した state をそのまま書き出すと version 2（新形式）で、読み直しても変換は起きない
    await gm1.locator('#btn-backup').click();
    const [dl] = await Promise.all([gm1.waitForEvent('download'), gm1.locator('#bk-export').click()]);
    const exported = JSON.parse(await (await import('node:fs/promises')).readFile(await dl.path(), 'utf8'));
    expect(exported).toMatchObject({ format: 'trpg-standalone-backup', version: 2 });
    expect(exported.state.map).toMatchObject({ foreground: HASH.bg, foregroundFit: 'cover' });
    await gm1.locator('dialog button', { hasText: '閉じる' }).click();
    const ent1b = await open(await newContext(), `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await ent1b.locator('[data-restore="file"]').setInputFiles(asFile('v2.json', exported));
    await expect(ent1b.locator('#restore-ready')).toBeVisible();
    await expect(ent1b.locator('#restore-summary')).not.toContainText('旧形式');

    // ---- ② 入口: format の無い旧ファイル（同梱 UI の形式）も同じ変換 ----
    const ctx2 = await newContext();
    const ent2 = await open(ctx2, `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await ent2.locator('[data-restore="file"]').setInputFiles(asFile('bundled-legacy.json', legacyBackup({ withFormat: false })));
    await expect(ent2.locator('#restore-summary')).toContainText(NOTE);
    await ent2.locator('#restore-go').click();
    const r2 = await inviteOf(ent2);
    expectMigrated(await stateOf(r2.roomId, r2.gmToken));
    await expect(ent2.locator('#restore-result')).toContainText(NOTE);

    // ---- ③ IndexedDB の旧控え（旧クライアントが保存した形）も読み込み時に同じ移行を通す ----
    const ctx3 = await newContext();
    const ent3 = await open(ctx3, `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    const legacy = legacyBackup();
    await ent3.evaluate(async ({ legacy }) => { // 旧クライアントが保存したのと同じ構造（DB standalone-backups の meta / data）で入れる
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open('standalone-backups', 1);
        r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'key' }); r.result.createObjectStore('data', { keyPath: 'key' }); };
        r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
      });
      const key = 'http://legacy|old-room';
      await new Promise((resolve, reject) => {
        const t = db.transaction(['meta', 'data'], 'readwrite');
        t.objectStore('meta').put({ key, server: 'http://legacy', roomId: 'old-room', name: 'レガシー部屋', savedAt: Date.now(), images: 3, messages: 0 });
        t.objectStore('data').put({ key, backup: legacy });
        t.oncomplete = resolve; t.onerror = () => reject(t.error);
      });
      db.close();
    }, { legacy });
    await ent3.reload();
    await expect(ent3.locator('[data-restore="idb-list"] option')).toHaveCount(1);
    await ent3.locator('[data-restore="idb-list"]').selectOption({ index: 0 });
    await ent3.locator('[data-restore="idb-load"]').click();
    await expect(ent3.locator('#restore-summary')).toContainText(NOTE);
    await ent3.locator('#restore-go').click();
    const r3 = await inviteOf(ent3);
    expectMigrated(await stateOf(r3.roomId, r3.gmToken));
    await expect(ent3.locator('#restore-result')).toContainText(NOTE);

    // ---- ④ 部屋の中の上書き復元（GM）。背景・前景の画像が無い旧控えは「画像はありませんでした」と出る。キャラ無しの駒 1 個 → パネル 1 個 ----
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '上書き先', system: 'DiceBot' }) })).json();
    const gm4 = await open(await newContext(), `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens.gm })}`);
    await join(gm4, 'GM上書き');
    await gm4.locator('#btn-backup').click();
    await gm4.locator('dialog [data-restore="file"]').setInputFiles(asFile('legacy-noimg.json', legacyBackup({ images: false })));
    await expect(gm4.locator('dialog [data-bk="summary"]')).toContainText('旧形式の控えを新形式に変換しました');
    await expect(gm4.locator('dialog [data-bk="summary"]')).toContainText('背景・前景の画像はありませんでした');
    await gm4.locator('#bk-restore-go').click();
    await gm4.locator('dialog form button.primary', { hasText: '置き換える' }).click();
    await expect(gm4.locator('dialog [data-bk="info"]')).toContainText('復元しました');
    await expect(gm4.locator('dialog [data-bk="info"]')).toContainText(NOTE);
    await gm4.locator('dialog button', { hasText: '閉じる' }).click();
    const st4 = await stateOf(created.roomId, created.tokens.gm);
    expect(st4.map).not.toHaveProperty('background'); expect(st4.map).not.toHaveProperty('foreground'); expect(st4.map).not.toHaveProperty('foregroundRect');
    expect(st4.pieces).toHaveLength(2); expect(st4.panels).toHaveLength(4);
    await expect(gm4.locator('#map-board .map-obj.piece')).toHaveCount(2); // state.replaced が画面に届く
    await expect(gm4.locator('#map-board .map-obj.panel')).toHaveCount(4);

    // ---- ⑤ 未対応の version は引き続き拒否 ----
    const ent5 = await open(await newContext(), `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await ent5.locator('[data-restore="file"]').setInputFiles(asFile('v3.json', { ...legacyBackup(), version: 3 }));
    await expect(ent5.locator('#restore-error')).toContainText('未対応の version');
    await expect(ent5.locator('#restore-ready')).toBeHidden();

    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
