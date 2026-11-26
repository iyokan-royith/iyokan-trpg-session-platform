// サーバが GET / で単独クライアントを配ること、サーバ配信版と file:// 版の相互運用（同じ部屋に両方で入る）を検査する。
// サーバは playwright.config.mjs の webServer（実サーバ）。
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const clientPath = join(process.cwd(), 'clients', 'standalone', 'index.html');
const clientFile = pathToFileURL(clientPath).href;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('サーバは GET / と /index.html で単独クライアントだけを no-cache で配り、他のパスは 404', async ({ baseURL }) => {
  const bytes = readFileSync(clientPath);
  for (const p of ['/', '/index.html']) {
    const r = await fetch(`${baseURL}${p}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/text\/html/);
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect(Buffer.from(await r.arrayBuffer()).equals(bytes)).toBe(true);
  }
  for (const p of ['/play.html', '/obs.html', '/assets/x.js', '/clients/standalone/index.html', '/nope']) {
    expect((await fetch(`${baseURL}${p}`)).status, p).toBe(404);
  }
});

test('サーバ配信版: 初期のサーバアドレスは location.origin、招待リンクは開いたページ基準。file:// 版と相互運用できる', async ({ browser, baseURL }) => {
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
  const send = async (page, text) => {
    await page.locator('#chat-input').fill(text);
    await page.locator('#chat-send').click();
  };
  const log = (page) => page.locator('#chat-log');
  const imageLoaded = (loc) => loc.evaluate((img) => img.complete && img.naturalWidth > 0);

  try {
    // ---- 1. サーバ配信版の入口: クエリ無しで開くとサーバ欄の初期値が location.origin。そのまま部屋を作れる ----
    const origin = new URL(baseURL).origin;
    const gm = await open(`${baseURL}/`);
    const policyNav = gm.getByRole('navigation', { name: 'サービス情報' });
    for (const file of ['terms.html', 'privacy.html', 'contact.html']) {
      await expect(policyNav.getByRole('link', { name: file === 'terms.html' ? '利用規約・免責' : file === 'privacy.html' ? 'データ保持' : '連絡先' }))
        .toHaveAttribute('href', `https://github.com/iyokan-royith/iyokan-trpg-session-platform/blob/main/docs/${file}`);
    }
    const fileEntry = await browser.newPage();
    await fileEntry.goto(clientFile);
    const fileEntryNav = fileEntry.getByRole('navigation', { name: 'サービス情報' });
    for (const file of ['terms.html', 'privacy.html', 'contact.html']) {
      await expect(fileEntryNav.getByRole('link', { name: file === 'terms.html' ? '利用規約・免責' : file === 'privacy.html' ? 'データ保持' : '連絡先' }))
        .toHaveAttribute('href', `https://github.com/iyokan-royith/iyokan-trpg-session-platform/blob/main/docs/${file}`);
    }
    await expect(gm.locator('#server-input')).toHaveValue(origin);
    await expect(gm.locator('#server-status')).toContainText('接続できました');
    await gm.locator('#room-name').fill('配信版の部屋');
    await gm.getByRole('button', { name: '部屋を作る' }).click();
    await expect(gm.locator('#invites .invite')).toHaveCount(3);
    const link = (role) => gm.locator(`[data-open="${role}"]`).getAttribute('href');
    const [gmUrl, plUrl, specUrl] = [await link('gm'), await link('pl'), await link('spectator')];
    for (const u of [gmUrl, plUrl, specUrl]) {
      expect(u.startsWith(`${origin}/?`), u).toBe(true); // 招待リンクは開いたページ（サーバ配信版）自身へ
      expect(new URL(u).searchParams.get('server')).toBe(origin);
    }
    await expect(gm.locator('#invites [data-obs="url"]')).toHaveValue(new RegExp(`^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\?.*view=obs`));
    const plSp = new URL(plUrl).searchParams;
    const roomId = plSp.get('room');
    const tokens = { gm: new URL(gmUrl).searchParams.get('token'), pl: plSp.get('token'), spectator: new URL(specUrl).searchParams.get('token') };
    const state = async () => (await fetch(`${baseURL}/api/rooms/${roomId}/state`, { headers: { Authorization: `Bearer ${tokens.gm}` } })).json();

    // ---- 2. GM はサーバ配信版、PL は file://（server= をクエリで渡す）、観戦はサーバ配信版 ----
    await gm.goto(gmUrl);
    await join(gm, 'GM配信');
    await expect(gm.locator('#room-meta')).toContainText('あなたは GM');
    expect(gm.url().startsWith(`${origin}/`)).toBe(true);
    const pl = await open(`${clientFile}?${new URLSearchParams({ server: baseURL, room: roomId, token: tokens.pl })}`);
    expect(pl.url().startsWith('file:///')).toBe(true);
    await join(pl, 'PLファイル');
    await expect(pl.locator('#room-meta')).toContainText('あなたは PL');
    const spec = await open(specUrl);
    await join(spec, '観戦配信');
    await expect(gm.locator('#people')).toContainText('PLファイル');
    await expect(pl.locator('#people')).toContainText('GM配信');

    // ---- 3. チャットの双方向 ----
    await send(gm, '配信版→ファイル版');
    await expect(log(pl).getByText('配信版→ファイル版')).toBeVisible();
    await send(pl, 'ファイル版→配信版');
    await expect(log(gm).getByText('ファイル版→配信版')).toBeVisible();
    await expect(log(spec).getByText('ファイル版→配信版')).toBeVisible();

    // ---- 4. キャラ・画像・駒・HP の双方向（file:// 版で作る → 配信版に出る → 配信版で動かす/HP → file:// 版に出る） ----
    await pl.locator('#btn-char-add').click();
    await pl.locator('#char-name').fill('相互アリス');
    await pl.locator('dialog[open] [data-add="status"]').click();
    await pl.getByLabel('status1のラベル').fill('HP');
    await pl.getByLabel('status1の値').fill('6');
    await pl.getByLabel('status1の最大値').fill('12');
    await pl.locator('#char-image-file').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG });
    await expect(pl.locator('dialog[open] img.avatar[data-hash]')).toBeVisible();
    await pl.locator('#char-save').click();
    await expect(pl.locator('dialog[open]')).toHaveCount(0);
    await pl.locator('#char-list .char', { hasText: '相互アリス' }).locator('[data-act="piece"]').click();
    for (const p of [gm, pl, spec]) {
      const piece = p.locator('#map-board .map-obj.piece', { hasText: '相互アリス' });
      await expect(piece).toBeVisible();
      await expect.poll(() => imageLoaded(piece.locator('img.face'))).toBe(true); // 配信版でも画像が引ける
      await expect(piece.locator('.pmeter')).toHaveAttribute('aria-valuenow', '6');
    }
    const before = (await state()).pieces[0];
    const gmPiece = gm.locator('#map-board .map-obj.piece', { hasText: '相互アリス' });
    await gmPiece.click();
    await gm.keyboard.press('ArrowRight');
    await expect.poll(async () => (await state()).pieces[0].x).not.toBe(before.x); // 矢印 1 回で動く（グリッドスナップ既定 ON なので 1 マス）
    const moved = (await state()).pieces[0].x;
    for (const p of [gm, pl, spec]) await expect.poll(async () => Number(await p.locator('#map-board .map-obj.piece', { hasText: '相互アリス' }).getAttribute('data-x'))).toBeCloseTo(moved, 3);
    const hp = (p) => p.locator('#char-list .char', { hasText: '相互アリス' }).locator('.stat[data-label="HP"]');
    await hp(gm).locator('[data-delta="-1"]').click(); // 配信版で HP を触る → file:// 版にも出る
    for (const p of [gm, pl, spec]) await expect(hp(p)).toContainText('5/12');
    await hp(pl).locator('[data-delta="1"]').click(); // file:// 版で触る → 配信版にも出る
    for (const p of [gm, pl, spec]) await expect(hp(p)).toContainText('6/12');

    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
