// 単独クライアント（clients/standalone/index.html）S4 の E2E: 控えと復元（JSON 書き出し・ファイル復元・IndexedDB 控え・壊れた JSON）と OBS 観戦表示（?view=obs）。
// file:// で開く。サーバは playwright.config.mjs の webServer（実サーバ）。画像は実際の PNG（バイト一致まで確かめる）。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import zlib from 'node:zlib';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;

/** 実際に読める PNG（RGB 8bit、縦じまで色を変える）を作る。色が違えば hash も違う */
function makePng(w, h, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { const k = x % 4 === 0 ? 0.6 : 1; row[1 + x * 3] = r * k; row[2 + x * 3] = g * k; row[3 + x * 3] = b * k; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG_BG = makePng(32, 20, [40, 70, 190]);
const PNG_FG = makePng(8, 8, [250, 200, 0]);
const PNG_CHAR = makePng(16, 16, [220, 40, 40]);
const PNG_PANEL = makePng(12, 12, [40, 180, 60]);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

test('standalone client S4: 控えの書き出し・ファイル復元・IndexedDB 控え・壊れた JSON・OBS 観戦表示', async ({ browser, baseURL }) => {
  const errors = [];
  const contexts = [];
  const dir = mkdtempSync(join(tmpdir(), 'standalone-s4-'));
  const newContext = async (viewport = { width: 1280, height: 900 }) => { const c = await browser.newContext({ viewport }); contexts.push(c); return c; };
  const open = async (ctx, url) => {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    await page.goto(url);
    if (await page.locator('#server-confirm').isVisible()) await page.locator('[data-server-confirm="ok"]').click(); // ?server= の確認（B-03）
    return page;
  };
  const join_ = async (page, name) => {
    await page.getByLabel('表示名').fill(name);
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
  };
  const imageLoaded = (loc) => loc.evaluate((img) => img.complete && img.naturalWidth > 0);
  const objOf = (page, kind, text) => page.locator(`.map-obj.${kind}`, { hasText: text });
  const api = (room, tokens, role = 'gm') => ({
    state: async () => (await fetch(`${baseURL}/api/rooms/${room}/state`, { headers: { Authorization: `Bearer ${tokens[role]}` } })).json(),
    image: async (hash) => Buffer.from(await (await fetch(`${baseURL}/api/rooms/${room}/images/${hash}`, { headers: { Authorization: `Bearer ${tokens[role]}` } })).arrayBuffer()),
  });
  // 送信中の次の送信は無視される仕様なので、入力欄が空になる（reply が返る）まで待ってから次へ進む
  const send = async (page, text) => { await page.locator('#chat-input').fill(text); await page.locator('#chat-send').click(); await expect(page.locator('#chat-input')).toHaveValue(''); await expect(page.locator('#chat-log')).toContainText(text); };
  const sendDice = async (page, text) => { await page.locator('#chat-input').fill(text); await page.locator('#chat-dice').click(); await expect(page.locator('#chat-input')).toHaveValue(''); await expect(page.locator('#chat-log')).toContainText(text); };

  try {
    // ---- 0. 部屋 A を作り、GM・PL・観戦で入室。GM の context は IndexedDB 控えのために最後まで使う ----
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '控えA', system: 'DiceBot' }) })).json();
    const A = api(created.roomId, created.tokens);
    const url = (role) => `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens[role] })}`;
    const gmCtx = await newContext();
    const gm = await open(gmCtx, url('gm'));
    expect(gm.url().startsWith('file:///')).toBe(true);
    await join_(gm, 'GM太郎');
    const pl = await open(await newContext(), url('pl'));
    await join_(pl, 'PL花子');
    await expect(gm.locator('#backup-state')).toBeVisible(); // GM だけに控えの状態が出る
    await expect(pl.locator('#backup-state')).toBeHidden();

    // ---- 1. 部屋の中身を作る: 背景・前景（PNG）、キャラ（PNG・HP）と駒、パネル（PNG・文字）、チャット（通常・ダイス・シークレット・秘話） ----
    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-width').fill('16');
    await gm.locator('#ms-height').fill('10');
    await gm.locator('[data-pick-of="background"] [data-pick="file"]').setInputFiles({ name: 'bg.png', mimeType: 'image/png', buffer: PNG_BG });
    await expect(gm.locator('[data-pick-of="background"] img')).toBeVisible();
    await gm.locator('[data-pick-of="foreground"] [data-pick="file"]').setInputFiles({ name: 'fg.png', mimeType: 'image/png', buffer: PNG_FG });
    await expect(gm.locator('[data-pick-of="foreground"] img')).toBeVisible();
    await gm.locator('[data-fg="fit"] input[data-fit="cover"]').check(); await gm.locator('[data-fg="anchor"] input[data-anchor="top-left"]').check(); // 新しい MapState 項目も控えに入る
    await gm.locator('#ms-ok').click();
    await expect(gm.locator('dialog[open]')).toHaveCount(0);

    await pl.locator('#btn-char-add').click();
    await pl.locator('#char-name').fill('アリス');
    await pl.locator('#char-color-text').fill('#cc3333');
    await pl.locator('dialog[open] [data-add="status"]').click();
    await pl.getByLabel('status1のラベル').fill('HP');
    await pl.getByLabel('status1の値').fill('6');
    await pl.getByLabel('status1の最大値').fill('12');
    await pl.locator('#char-image-file').setInputFiles({ name: 'alice.png', mimeType: 'image/png', buffer: PNG_CHAR });
    await expect(pl.locator('dialog[open] img.avatar[data-hash]')).toBeVisible();
    await pl.locator('#char-save').click();
    await expect(pl.locator('.char', { hasText: 'アリス' })).toBeVisible();
    await pl.locator('.char [data-act="piece"]').click();
    await expect(objOf(gm, 'piece', 'アリス')).toBeVisible();

    await gm.locator('#btn-panel-add').click();
    await gm.locator('#ob-text').fill('宿屋');
    await gm.locator('#ob-x').fill('2'); await gm.locator('#ob-y').fill('6');
    await gm.locator('[data-pick="file"]').setInputFiles({ name: 'inn.png', mimeType: 'image/png', buffer: PNG_PANEL });
    await expect(gm.locator('dialog[open] .img-pick img')).toBeVisible();
    await gm.locator('#ob-save').click();
    await expect(objOf(gm, 'panel', '宿屋')).toBeVisible();

    await send(gm, 'こんにちは-GM');
    await sendDice(gm, '2d6');
    await gm.locator('#chat-secret').check();
    await sendDice(gm, '1d100'); // シークレットダイス
    await pl.locator('#chat-whisper-btn').click();
    await pl.locator('#chat-whisper-list label', { hasText: 'GM太郎' }).locator('input').check();
    await send(pl, 'ひみつの囁き');
    await expect(gm.locator('#chat-log')).toContainText('ひみつの囁き'); // GM は宛先なので見える
    await expect(gm.locator('#chat-log')).toContainText('シークレットダイス');

    // 自動控え（GM）: 変更が止まってから保存済みになる。ここまでの変更がすべて入る
    await expect(gm.locator('#backup-state')).toContainText('保存済み', { timeout: 20_000 });

    const src = await A.state();
    expect(src.images).toHaveLength(4); // 背景・前景・キャラ・パネル
    expect(src.pieces).toHaveLength(1); expect(src.panels).toHaveLength(1); expect(src.characters).toHaveLength(1);
    expect(src.messages.length).toBeGreaterThanOrEqual(4);
    const originals = new Map(await Promise.all(src.images.map(async (image) => [image.hash, { bytes: await A.image(image.hash), mime: image.mime }])));
    expect(originals.size).toBe(4);
    for (const [hash, image] of originals) {
      expect(image.mime).toMatch(/^image\/(webp|jpeg)$/);
      expect(sha256(image.bytes)).toBe(hash);
    }
    expect([...originals.keys()].sort()).toEqual(src.images.map((i) => i.hash).sort());

    // 復元した部屋の中身を、元の state と画像のバイトまで照合する
    const strip = (s) => { const { room, images, ...rest } = s; return rest; };
    const expectSameRoom = async (roomId, tokens, label, ref = src) => {
      const R = api(roomId, tokens);
      const got = await R.state();
      expect(got.room.id, label).toBe(roomId);
      expect(got.room.id).not.toBe(ref.room.id);
      expect(got.room.name, label).toBe(ref.room.name);
      expect(got.room.system, label).toBe(ref.room.system);
      expect(strip(got), `${label}: 地図・キャラ・駒・パネル・タブ・チャットが同じ`).toEqual(strip(ref));
      expect(got.images.map((i) => i.hash).sort(), label).toEqual([...originals.keys()].sort());
      for (const [hash, image] of originals) expect((await R.image(hash)).equals(image.bytes), `${label}: 画像 ${hash.slice(0, 8)} のバイトが一致`).toBe(true);
    };
    /** 復元した部屋を GM として開き、見た目も確かめる */
    const expectRestoredScreen = async (roomId, tokens, ctx) => {
      const page = await open(ctx, `${clientFile}?${new URLSearchParams({ server: baseURL, room: roomId, token: tokens.gm })}`);
      await join_(page, 'GM復元');
      await expect(objOf(page, 'piece', 'アリス')).toBeVisible();
      await expect.poll(() => imageLoaded(objOf(page, 'piece', 'アリス').locator('img.face'))).toBe(true);
      await expect.poll(() => imageLoaded(objOf(page, 'panel', '宿屋').locator('img.face'))).toBe(true);
      await expect.poll(() => imageLoaded(page.locator('#map-viewport > .map-screen-bg'))).toBe(true);
      await expect.poll(() => imageLoaded(page.locator('#map-board .map-fg'))).toBe(true);
      await expect(page.locator('#chat-log')).toContainText('こんにちは-GM');
      await expect(page.locator('.char', { hasText: 'アリス' }).locator('img.avatar')).toBeVisible();
      return page;
    };
    const inviteOf = async (page) => {
      await expect(page.locator('#invites .invite[data-role="gm"] input')).toBeVisible();
      const read = async (role) => new URL(await page.locator(`#invites .invite[data-role="${role}"] input`).inputValue()).searchParams;
      const gmQ = await read('gm'), plQ = await read('pl'), spQ = await read('spectator');
      return { roomId: gmQ.get('room'), tokens: { gm: gmQ.get('token'), pl: plQ.get('token'), spectator: spQ.get('token') } };
    };

    // ---- ① JSON を実際にダウンロード → トークン非包含 → 別の新しい部屋へファイルから復元 ----
    await gm.locator('#btn-backup').click();
    const [download] = await Promise.all([gm.waitForEvent('download'), gm.locator('#bk-export').click()]);
    const file = join(dir, 'backup.json');
    await download.saveAs(file);
    expect(download.suggestedFilename()).toMatch(/^otehon-backup-.*\.json$/);
    const text = readFileSync(file, 'utf8');
    for (const role of ['gm', 'pl', 'spectator']) expect(text, `${role} トークンがファイルに入っていない`).not.toContain(created.tokens[role]);
    expect(text).not.toMatch(/Bearer|"token"/);
    const backup = JSON.parse(text);
    expect(backup).toMatchObject({ format: 'trpg-standalone-backup', version: 2 });
    expect(backup.state.map).toMatchObject({ foregroundFit: 'cover', foregroundAnchor: 'top-left' });
    expect(backup.state.map).not.toHaveProperty('foregroundRect');
    expect(backup.state.room.name).toBe('控えA');
    expect(Object.keys(backup.images).sort()).toEqual([...originals.keys()].sort());
    for (const [hash, e] of Object.entries(backup.images)) {
      expect(e.mime).toBe(originals.get(hash).mime);
      expect(Buffer.from(e.data, 'base64').equals(originals.get(hash).bytes)).toBe(true);
    }
    expect(strip(backup.state)).toEqual(strip(src));
    await expect(gm.locator('dialog [data-bk="info"]')).toContainText('招待トークンは含みません');
    await gm.locator('dialog button', { hasText: '閉じる' }).click();

    const fresh = await newContext(); // IndexedDB も localStorage も空の別 context で、ファイルだけから復元する
    const ent1 = await open(fresh, `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await expect(ent1.locator('[data-restore="idb-list"] option')).toHaveCount(0);
    await ent1.locator('[data-restore="file"]').setInputFiles(file);
    await expect(ent1.locator('#restore-summary')).toContainText('控えA');
    await expect(ent1.locator('#restore-summary')).toContainText('画像 4 枚');
    await ent1.locator('#restore-go').click();
    const r1 = await inviteOf(ent1);
    expect(r1.roomId).not.toBe(created.roomId);
    await expectSameRoom(r1.roomId, r1.tokens, 'ファイル復元');
    // 復元した部屋の招待に OBS 用 URL（観戦トークン入り）が出る
    await expect(ent1.locator('#invites [data-obs="url"]')).toHaveValue(new RegExp(`view=obs.*token=${r1.tokens.spectator}`));
    await expect(ent1.locator('#rooms-list li')).toHaveCount(1); // 作った部屋の一覧に載る
    const r1gm = await expectRestoredScreen(r1.roomId, r1.tokens, fresh);

    // 現在の部屋への上書き復元（GM のダイアログ）。先に余計な発言をして、復元で消えることを確かめる
    await send(r1gm, '復元前の余計な発言');
    await expect(r1gm.locator('#chat-log')).toContainText('復元前の余計な発言');
    await r1gm.locator('#btn-backup').click();
    await r1gm.locator('dialog [data-restore="file"]').setInputFiles(file);
    await expect(r1gm.locator('dialog [data-bk="summary"]')).toContainText('控えA');
    await r1gm.locator('#bk-restore-go').click();
    await r1gm.locator('dialog form button.primary', { hasText: '置き換える' }).click();
    await expect(r1gm.locator('dialog [data-bk="info"]')).toContainText('復元しました');
    await expect(r1gm.locator('#chat-log')).not.toContainText('復元前の余計な発言'); // state.replaced が反映された
    await expect(r1gm.locator('#chat-log')).toContainText('こんにちは-GM');
    await expectSameRoom(r1.roomId, r1.tokens, '現在の部屋への上書き復元');
    await r1gm.locator('dialog button', { hasText: '閉じる' }).click();

    // ---- ② IndexedDB の控えから、また別の新しい部屋へ復元（GM の context = 控えを作ったブラウザ）。同梱 UI の控え形式（format なし）も読める ----
    const ent2 = await open(gmCtx, `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await expect(ent2.locator('[data-restore="idb-list"] option')).toHaveCount(1);
    await expect(ent2.locator('[data-restore="idb-list"] option')).toContainText('控えA');
    await ent2.locator('[data-restore="idb-list"]').selectOption({ index: 0 });
    await ent2.locator('[data-restore="idb-load"]').click();
    await expect(ent2.locator('#restore-summary')).toContainText('画像 4 枚');
    await ent2.locator('#restore-go').click();
    const r2 = await inviteOf(ent2);
    expect(r2.roomId).not.toBe(created.roomId); expect(r2.roomId).not.toBe(r1.roomId);
    await expectSameRoom(r2.roomId, r2.tokens, 'IndexedDB 復元');
    // 入口の「作った部屋」一覧: 稼働中の表示、一覧から消す
    await expect(ent2.locator('#rooms-list [data-room]').first().locator('[data-alive]')).toHaveText('稼働中');
    await ent2.locator('#rooms-list [data-room]').first().locator('summary').click();
    await expect(ent2.locator('#rooms-list [data-room] .invite[data-role="gm"]')).toBeVisible();
    await ent2.locator('#rooms-list [data-act="forget"]').first().click();
    await expect(ent2.locator('#rooms-list li')).toHaveCount(0);

    // ---- ③ 壊れた控え・足りない画像・書き換えられた画像は、分かるエラーになり、部屋は作られない ----
    const roomsBefore = (await (await fetch(`${baseURL}/api/systems`)).json()).systems.length > 0; // サーバは生きている
    expect(roomsBefore).toBe(true);
    const ent3 = await open(await newContext(), `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    const tryFile = async (name, content) => {
      await ent3.locator('[data-restore="file"]').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
      await expect(ent3.locator('#restore-error')).toBeVisible();
      await expect(ent3.locator('#restore-ready')).toBeHidden();
      await expect(ent3.locator('#invites')).toBeEmpty();
      return ent3.locator('#restore-error').textContent();
    };
    expect(await tryFile('broken.json', '{"version":1,"state":')).toMatch(/broken\.json は JSON として読めません/);
    expect(await tryFile('empty.json', '{}')).toMatch(/未対応の version|version がありません/);
    expect(await tryFile('array.json', '[1,2]')).toMatch(/JSON のオブジェクトではありません/);
    const mutate = (fn) => { const b = JSON.parse(text); fn(b); return JSON.stringify(b); };
    expect(await tryFile('v3.json', mutate((b) => { b.version = 3; }))).toMatch(/未対応の version/); // version 1（旧形式。読み込み時に変換）と 2 だけ読める
    expect(await tryFile('other.json', mutate((b) => { b.format = 'something-else'; }))).toMatch(/形式が違います/);
    expect(await tryFile('nostate.json', mutate((b) => { delete b.state; }))).toMatch(/state（部屋の状態）がありません/);
    expect(await tryFile('notabs.json', mutate((b) => { b.state.tabs = []; }))).toMatch(/state\.tabs が空/);
    const lostHash = Object.keys(backup.images)[0];
    expect(await tryFile('lost.json', mutate((b) => { delete b.images[lostHash]; }))).toMatch(new RegExp(`画像が 1 枚欠けています.*${lostHash.slice(0, 8)}`));
    expect(await tryFile('tampered.json', mutate((b) => { b.images[lostHash].data = Buffer.from('これは画像ではありません').toString('base64'); }))).toMatch(/ハッシュと一致しません/);
    expect(await tryFile('flipped.json', mutate((b) => { const buf = Buffer.from(b.images[lostHash].data, 'base64'); buf[buf.length - 20] ^= 0xff; b.images[lostHash].data = buf.toString('base64'); }))).toMatch(/ハッシュと一致しません/); // 大きさは同じで 1 バイトだけ違う
    expect(await tryFile('badb64.json', mutate((b) => { b.images[lostHash].data = '***'; }))).toMatch(/base64 が壊れています/);
    // 同梱 UI の控え形式（format・exportedAt なしの { version, state, images }）は読める
    await ent3.locator('[data-restore="file"]').setInputFiles({ name: 'bundled.json', mimeType: 'application/json', buffer: Buffer.from(mutate((b) => { delete b.format; delete b.exportedAt; })) });
    await expect(ent3.locator('#restore-ready')).toBeVisible();
    await expect(ent3.locator('#restore-error')).toBeHidden();
    await expect(ent3.locator('#restore-summary')).toContainText('bundled.json');

    // ---- ④ OBS 観戦表示（?view=obs）。観戦トークンで開く ----
    const obsQuery = (extra = {}, token = created.tokens.spectator) => `${clientFile}?${new URLSearchParams({ view: 'obs', server: baseURL, room: created.roomId, token, ...extra })}`;
    const obsCtx = await newContext({ width: 1280, height: 720 });
    const obs = await open(obsCtx, obsQuery());
    await expect(objOf(obs, 'piece', 'アリス')).toBeVisible();
    // 背景が透過（html・body ともに透明）。実際にスクリーンショットを透過で撮り、隅のピクセルの alpha が 0 であることも見る
    const bgOf = (sel) => obs.evaluate((s) => getComputedStyle(document.querySelector(s)).backgroundColor, sel);
    expect(await bgOf('html')).toBe('rgba(0, 0, 0, 0)');
    expect(await bgOf('body')).toBe('rgba(0, 0, 0, 0)');
    expect(await bgOf('#obs-board')).toBe('rgba(0, 0, 0, 0)');
    // 背景画像は表示領域（ウィンドウ）全体に敷くので、背景ありの隅は不透明（alpha=255）。背景を外す（bg=0）と隅は完全に透明
    await expect.poll(() => imageLoaded(obs.locator('#obs-stage > .map-screen-bg'))).toBe(true);
    const obsPlain = await open(obsCtx, obsQuery({ bg: '0' }));
    await expect(objOf(obsPlain, 'piece', 'アリス')).toBeVisible();
    expect(await bgOf('html')).toBe('rgba(0, 0, 0, 0)');
    const alphaAt = async (shot, x, y) => { // 別ページの canvas で PNG を読んで alpha を見る
      const p = await obsCtx.newPage();
      const a = await p.evaluate(async ({ b64, x, y }) => {
        const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(x, y, 1, 1).data[3];
      }, { b64: shot.toString('base64'), x, y });
      await p.close();
      return a;
    };
    const shotPlain = await obsPlain.screenshot({ omitBackground: true });
    expect(await alphaAt(shotPlain, 2, 2)).toBe(0); // 左上の隅（盤面の外）は完全に透明
    expect(await alphaAt(shotPlain, 1277, 2)).toBe(0);
    const shot = await obs.screenshot({ omitBackground: true });
    expect(await alphaAt(shot, 2, 2)).toBe(255); // 背景あり: ウィンドウ全体が背景で覆われる
    expect(await alphaAt(shot, 1277, 717)).toBe(255);
    await obsPlain.close();
    // マップ: 背景・前景・グリッド・駒（キャラ画像・名前・HP バー）・パネル（画像・文字）が描かれる
    await expect.poll(() => imageLoaded(obs.locator('#obs-stage > .map-screen-bg'))).toBe(true);
    await expect.poll(() => imageLoaded(obs.locator('#obs-board .map-fg'))).toBe(true);
    await expect(obs.locator('#obs-board .map-grid')).toHaveCount(1);
    const piece = objOf(obs, 'piece', 'アリス');
    await expect.poll(() => imageLoaded(piece.locator('img.face'))).toBe(true);
    await expect(piece.locator('.pmeter')).toHaveAttribute('aria-valuenow', '6');
    await expect.poll(() => imageLoaded(objOf(obs, 'panel', '宿屋').locator('img.face'))).toBe(true);
    const box = await obs.locator('#obs-board').boundingBox();
    expect(box.width / box.height).toBeCloseTo(16 / 10, 1); // マス数の縦横比のまま、ウィンドウに収まる
    expect(box.height).toBeLessThanOrEqual(720 + 1);
    const pBox = await piece.boundingBox();
    expect(pBox.x).toBeGreaterThanOrEqual(box.x - 1);
    // チャット: 通常発言・ダイス結果が出る。シークレットダイスは伏せ字、秘話は DOM にも無い
    await expect(obs.locator('#obs-chat')).toContainText('こんにちは-GM');
    await expect(obs.locator('#obs-chat .obs-dice').first()).toContainText(/2D6|2d6/);
    await expect(obs.locator('#obs-chat [data-masked="true"]')).toHaveCount(1);
    await expect(obs.locator('#obs-chat [data-masked="true"]')).toHaveText('シークレットダイス');
    const html = await obs.content();
    expect(html).not.toContain('ひみつの囁き');
    expect(html).not.toMatch(/1d100|1D100/);
    // 操作 UI が無い（見えているボタン・入力・リンク・フォーカスできる要素が 1 つも無い）
    await expect(obs.locator('button:visible, input:visible, textarea:visible, select:visible, a:visible, [role="button"]:visible, [tabindex]:visible')).toHaveCount(0);
    await expect(obs.locator('#obs button, #obs input, #obs textarea, #obs select, #obs a, #obs [role="button"], #obs [contenteditable]')).toHaveCount(0);
    for (const id of ['#room', '#entrance', '#join']) await expect(obs.locator(id)).toBeHidden();

    // GM の操作が OBS 表示に同期する（チャット・駒の移動・グリッド・HP）
    await send(gm, 'OBS同期テスト');
    await expect(obs.locator('#obs-chat')).toContainText('OBS同期テスト');
    await objOf(gm, 'piece', 'アリス').dblclick();
    await gm.locator('#ob-x').fill('8'); await gm.locator('#ob-y').fill('3');
    await gm.locator('#ob-save').click();
    await expect.poll(async () => piece.evaluate((el) => el.style.left)).toBe(`${(8 / 16) * 100}%`);
    await expect.poll(async () => piece.evaluate((el) => el.style.top)).toBe(`${(3 / 10) * 100}%`);
    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-showgrid').uncheck();
    await gm.locator('#ms-ok').click();
    await expect(obs.locator('#obs-board .map-grid')).toHaveCount(0);
    await pl.locator('.char [data-delta="-1"]').click();
    await expect(piece.locator('.pmeter')).toHaveAttribute('aria-valuenow', '5');

    // 盤面の外（負座標・width/height 超え）の駒も切れずに描かれる: ウィンドウに収まり、盤面に対する位置はサーバの値どおり
    const setPos = async (x, y) => { await gm.locator('#map-fit').click(); await objOf(gm, 'piece', 'アリス').dblclick(); await gm.locator('#ob-x').fill(String(x)); await gm.locator('#ob-y').fill(String(y)); await gm.locator('#ob-save').click(); };
    for (const [x, y] of [[-4, -2], [18, 12]]) {
      await setPos(x, y);
      await expect.poll(async () => piece.evaluate((el) => el.style.left)).toBe(`${(x / 16) * 100}%`);
      const b2 = await obs.locator('#obs-board').boundingBox(), p2 = await piece.boundingBox();
      const k2 = b2.width / 16;
      expect((p2.x - b2.x) / k2).toBeCloseTo(x, 1); expect((p2.y - b2.y) / k2).toBeCloseTo(y, 1);
      expect(p2.x).toBeGreaterThanOrEqual(-1); expect(p2.y).toBeGreaterThanOrEqual(-1);
      expect(p2.x + p2.width).toBeLessThanOrEqual(1280 + 1); expect(p2.y + p2.height).toBeLessThanOrEqual(720 + 1);
      expect(b2.width).toBeLessThan(box.width); // 外側の分だけ全体が縮む
    }
    await setPos(8, 3);
    await expect.poll(async () => piece.evaluate((el) => el.style.left)).toBe(`${(8 / 16) * 100}%`);
    await expect.poll(async () => (await obs.locator('#obs-board').boundingBox()).width).toBeCloseTo(box.width, 0); // 外が無くなれば盤面だけに戻る

    // クエリで表示を選ぶ: map=0（チャットだけ）、chat=0 & bg=0 & fg=0 & pieces=0（パネルだけ）、panels=0（駒だけ）、lines=1・chatbg=0
    const o2 = await open(obsCtx, obsQuery({ map: '0' }));
    await expect(o2.locator('#obs-chat')).toContainText('こんにちは-GM');
    await expect(o2.locator('#obs-stage')).toBeHidden();
    const o3 = await open(obsCtx, obsQuery({ chat: '0', bg: '0', fg: '0', pieces: '0' }));
    await expect(objOf(o3, 'panel', '宿屋')).toBeVisible();
    await expect(o3.locator('#obs-chat')).toBeHidden();
    await expect(o3.locator('#obs-stage > .map-screen-bg, #obs-board .map-fg, #obs-board .map-obj.piece')).toHaveCount(0);
    const o4 = await open(obsCtx, obsQuery({ panels: '0', grid: '0', lines: '1', chatbg: '0' }));
    await expect(objOf(o4, 'piece', 'アリス')).toBeVisible();
    await expect(o4.locator('#obs-board .map-obj.panel')).toHaveCount(0);
    await expect(o4.locator('#obs-messages li')).toHaveCount(1);
    await expect(o4.locator('#obs-chat')).toContainText('OBS同期テスト'); // 最新の 1 件
    expect(await o4.evaluate(() => getComputedStyle(document.querySelector('#obs-chat')).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    // GM トークンで開いても何も出さない（秘話などを配信に出さないため）
    const o5 = await open(obsCtx, obsQuery({}, created.tokens.gm));
    await expect(o5.locator('#obs-status')).toContainText('観戦トークンで開き直してください');
    await expect(o5.locator('.map-obj')).toHaveCount(0);
    await expect(o5.locator('#obs-messages li')).toHaveCount(0);
    // token なしは案内
    const o6 = await open(obsCtx, `${clientFile}?${new URLSearchParams({ view: 'obs', server: baseURL })}`);
    await expect(o6.locator('#obs-status')).toContainText('観戦トークン');

    // 通常画面（GM）の「OBS 用 URL」: 観戦トークンが分からない部屋では貼り付けで作れる。選択に応じて URL が変わり、開くと反映される
    await gm.locator('#btn-backup').click();
    await expect(gm.locator('dialog [data-obs="url"]')).toHaveValue('');
    await gm.locator('dialog [data-obs="token"]').fill(url('spectator')); // 観戦の招待リンクを貼る（リンクからトークンを抜き出す）
    await gm.locator('dialog [data-obs-part="chat"]').uncheck();
    const obsUrlFromGm = await gm.locator('dialog [data-obs="url"]').inputValue();
    const q = new URL(obsUrlFromGm).searchParams;
    expect(q.get('view')).toBe('obs'); expect(q.get('room')).toBe(created.roomId); expect(q.get('token')).toBe(created.tokens.spectator);
    expect(q.get('server')).toBe(baseURL); expect(q.get('chat')).toBe('0'); expect(q.get('map')).toBeNull();
    await gm.locator('dialog button', { hasText: '閉じる' }).click();
    const o7 = await open(obsCtx, obsUrlFromGm);
    await expect(objOf(o7, 'piece', 'アリス')).toBeVisible();
    await expect(o7.locator('#obs-chat')).toBeHidden();

    // ---- ⑤ 部屋の終了（WS close 4410）の案内 → 控えから復元へ ----
    await expect(gm.locator('.char .stat-value')).toHaveText('5/12'); // GM 側にも最後の変更が届いた → 控えは「保存待ち」を経て保存済みになる
    await expect(gm.locator('#backup-state')).toContainText('保存済み', { timeout: 20_000 });
    const srcNow = await A.state();
    expect(srcNow.pieces[0]).toMatchObject({ x: 8, y: 3 });
    const endCtx = gmCtx; // 控え（IndexedDB）のある context
    const ended = await endCtx.newPage();
    ended.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    ended.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    let routed;
    await ended.routeWebSocket(/\/api\/rooms\/.*\/ws/, (ws) => { routed = ws; ws.connectToServer(); });
    await ended.goto(url('gm'));
    await join_(ended, 'GM太郎');
    routed.close({ code: 4410, reason: 'room destroyed' });
    await expect(ended.locator('#closed-banner')).toContainText('部屋が終了しました');
    await expect(ended.locator('#closed-banner [data-backup-note]')).toContainText('この部屋の控えがあります');
    await ended.locator('#closed-banner [data-act="restore"]').click();
    await expect(ended.locator('[data-restore="idb-list"] option:checked')).toContainText(created.roomId); // この部屋の控えが選ばれている
    await ended.locator('[data-restore="idb-load"]').click();
    await ended.locator('#restore-go').click();
    const r3 = await inviteOf(ended);
    await expectSameRoom(r3.roomId, r3.tokens, '終了案内からの復元', srcNow); // ③④の操作（駒の移動・グリッド・HP・発言）まで控えに入っている

    // 見た目の確認用スクリーンショット（STANDALONE_SHOT_DIR を指定したときだけ。リポジトリには入れない）
    if (process.env.STANDALONE_SHOT_DIR) {
      const out = (n) => resolve(process.env.STANDALONE_SHOT_DIR, n);
      await gm.setViewportSize({ width: 1280, height: 900 });
      await gm.locator('#btn-backup').click();
      await gm.screenshot({ path: out('s4-gm-backup-dialog-1280.png') });
      await gm.locator('dialog button', { hasText: '閉じる' }).click();
      await gm.screenshot({ path: out('s4-gm-1280.png') });
      await ent1.screenshot({ path: out('s4-entrance-restored-1280.png'), fullPage: true });
      await ent3.screenshot({ path: out('s4-entrance-error-1280.png'), fullPage: true });
      await obs.screenshot({ path: out('s4-obs-transparent-1280.png'), omitBackground: true });
      await obs.addStyleTag({ content: 'html.obs { background: repeating-conic-gradient(#777 0 25%, #aaa 0 50%) 0 0 / 24px 24px !important; }' });
      await obs.screenshot({ path: out('s4-obs-on-checkerboard-1280.png') });
    }

    // ---- 99. コンソールエラー 0 件 ----
    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
