// Pages の紹介ページ（/）: リンクの到達、OGP と画像の実寸、旧 URL（招待リンク形式）の引き継ぎ。
import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile, stat, mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root, PAGES_URL, buildPages, startApi, startPages, pngSize } from './pages-helpers.mjs';

const REPO = '/iyokan-royith/iyokan-trpg-session-platform';
test.beforeAll(() => { buildPages(); });

test('紹介ページ: 全リンクが届く（同一サイトは 200、GitHub はリポジトリに実在するパス）', async ({ page }, testInfo) => {
  const pages = await startPages();
  try {
    await page.goto(`${pages.url}/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/配信画面を/);
    await expect(page.getByRole('heading', { name: '公開サーバの試用条件' })).toBeVisible();
    await expect(page.getByText(/誰もいない状態が10分/)).toBeVisible();
    await expect(page.getByText(/作成から24時間/)).toBeVisible();
    await expect(page.getByText(/終了の30分前/)).toBeVisible();
    await expect(page.getByText(/同時に作れる部屋は20/)).toBeVisible();
    await expect(page.getByText(/控えJSONを保存/)).toBeVisible();
    // 主導線は「部屋を作って配信画面を試す」。3 ステップの流れと、見本の画像・主リンクは部屋作成（/app/）へ、見本の直リンクは副次
    await expect(page.getByRole('link', { name: '部屋を作って配信画面を試す' })).toHaveAttribute('href', 'app/');
    const flow = page.locator('#flow .step');
    await expect(flow).toHaveCount(3);
    await expect(flow.nth(0)).toContainText('部屋を作る');
    await expect(flow.nth(1)).toContainText('配信画面を開く');
    await expect(flow.nth(2)).toContainText('GMの画面で発言すると同期');
    await expect(page.getByText(/画像を選ぶと、部屋を作る画面へ進みます/)).toBeVisible();
    for (const card of await page.locator('#examples .card').all()) {
      await expect(card.locator('a:has(img)')).toHaveAttribute('href', 'app/');
      await expect(card.getByRole('link', { name: /部屋を作って試す/ })).toHaveAttribute('href', 'app/');
      await expect(card.getByRole('link', { name: '招待リンクを貼って開く' })).toHaveAttribute('href', /^examples\/overlay-[a-z]+\.html$/);
    }
    await expect(page.getByText('配信に映したり、公開の場所に貼ったりしないでください')).toBeVisible();
    await expect(page.getByRole('link', { name: '見本の使い方' }).first()).toHaveAttribute('href', /clients\/examples\/README\.md/);
    const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => a.href));
    expect(hrefs.length).toBeGreaterThanOrEqual(10);
    for (const name of ['subtitle', 'status', 'novel']) {
      const link = `/examples/overlay-${name}.html`;
      expect(hrefs.map((h) => new URL(h).pathname)).toContain(link);
      expect((await page.request.get(`${pages.url}${link}`)).status()).toBe(200);
      expect((await page.request.get(`${pages.url}/assets/overlay-${name}.jpg`)).status()).toBe(200);
    }
    const same = hrefs.filter((h) => h.startsWith(pages.url));
    const github = hrefs.filter((h) => !h.startsWith(pages.url));
    expect(same.map((h) => new URL(h).pathname)).toEqual(expect.arrayContaining(['/app/', '/terms.html', '/privacy.html', '/contact.html']));
    for (const h of same) expect((await page.request.get(h)).status(), h).toBe(200);
    expect(github.length).toBeGreaterThanOrEqual(3);
    for (const h of github) {
      const u = new URL(h);
      expect(u.origin, h).toBe('https://github.com');
      expect(u.pathname.startsWith(REPO), h).toBe(true);
      const rest = u.pathname.slice(REPO.length);
      if (rest !== '') {
        const m = rest.match(/^\/blob\/main\/(.+)$/);
        expect(m, h).not.toBeNull();
        expect(existsSync(join(root, m[1])), h).toBe(true);
      }
    }
    const imgs = page.locator('main img');
    await expect(imgs).toHaveCount(3);
    for (const img of await imgs.all()) {
      await expect(img).toHaveAttribute('alt', /.+/);
      await expect.poll(() => img.evaluate((i) => i.complete && i.naturalWidth)).toBe(1920);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const shots = testInfo.outputPath('pages-custom-ui');
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/desktop-1280.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `${shots}/mobile-390.png`, fullPage: true });
    await copyFile(join(root, 'dist/pages/assets/og.png'), `${shots}/og.png`);
    // CDN / 外部依存を参照しない
    const html = await readFile(join(root, 'dist/pages/index.html'), 'utf8');
    expect(html).not.toMatch(/<(script|link)[^>]+(src|href)="https?:/);
  } finally { pages.server.close(); }
});

test('紹介ページ: OGP メタが揃い、画像は 1200x630 で 1MB 以下、絶対 URL は PAGES_URL 配下', async ({ page }) => {
  const pages = await startPages();
  try {
    await page.goto(`${pages.url}/`);
    const meta = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('meta[property], meta[name]')].map((m) => [m.getAttribute('property') ?? m.getAttribute('name'), m.content])));
    for (const k of ['description', 'og:title', 'og:description', 'og:type', 'og:url', 'og:image', 'og:image:width', 'og:image:height', 'og:image:alt', 'twitter:card']) expect(meta[k], k).toBeTruthy();
    expect(meta['twitter:card']).toBe('summary_large_image');
    expect(meta['twitter:site']).toBe('@RoYith_Iyokan');
    expect(meta['twitter:creator']).toBe('@RoYith_Iyokan');
    expect(meta['og:url']).toBe(PAGES_URL);
    expect(meta['og:image']).toBe(`${PAGES_URL}assets/og.png`);
    const file = join(root, 'dist/pages', new URL(meta['og:image']).pathname.slice(new URL(PAGES_URL).pathname.length));
    const buf = await readFile(file);
    expect(pngSize(buf)).toEqual({ width: Number(meta['og:image:width']), height: Number(meta['og:image:height']) });
    expect(pngSize(buf)).toEqual({ width: 1200, height: 630 });
    expect((await stat(file)).size).toBeLessThanOrEqual(1024 * 1024);
    // 公開 URL 相当の値を外して配信しても、同じパスで画像が届く
    expect((await page.request.get(`${pages.url}/assets/og.png`)).status()).toBe(200);
  } finally { pages.server.close(); }
});

test('旧 URL: 招待リンク形式の query / hash 付きのトップは app/ へ引き継がれ、入室画面まで進む', async ({ browser }) => {
  const api = await startApi();
  const pages = await startPages();
  const context = await browser.newContext();
  try {
    const created = await (await fetch(`${api.url}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '旧URL', system: 'DiceBot' }) })).json();
    const q = new URLSearchParams({ server: api.url, room: created.roomId, token: created.tokens.pl });
    const requests = [];
    const page = await context.newPage();
    page.on('request', (r) => requests.push(r.url()));
    // query 付き（招待リンク）
    await page.goto(`${pages.url}/?${q}`);
    await expect(page.locator('#join')).toBeVisible({ timeout: 10000 });
    const u = new URL(page.url());
    expect(u.pathname).toBe('/app/');
    expect(u.searchParams.get('room')).toBe(created.roomId);
    expect(u.searchParams.get('token')).toBe(created.tokens.pl);
    expect(u.searchParams.get('server')).toBe(api.url);
    // 引き継ぎの途中でも、トークンを紹介ページ側の外部リクエストに出さない（Pages 自身と API 以外へ送っていない）
    for (const r of requests) expect([pages.url, api.url].some((o) => r.startsWith(o)), r).toBe(true);
    // 入口だけ（?server=）と、hash は保たれる
    await page.goto(`${pages.url}/?server=${encodeURIComponent(api.url)}#memo`);
    await expect(page.locator('#server-confirm')).toBeVisible(); // ?server= は確認してから使う（B-03）
    await expect(page.locator('#server-input')).not.toHaveValue(api.url);
    await page.locator('[data-server-confirm="ok"]').click();
    await expect(page.locator('#server-input')).toHaveValue(api.url);
    expect(new URL(page.url()).pathname).toBe('/app/');
    expect(new URL(page.url()).hash).toBe('#memo');
    // hash 形式（#server=...&room=...&token=...）も app/ へ渡る
    await page.goto(`${pages.url}/#${q}`);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/app/');
    expect(new URL(page.url()).hash).toBe(`#${q}`);
    // 復元・OBS 表示用のパラメータでも渡る
    await page.goto(`${pages.url}/?server=${encodeURIComponent(api.url)}&restore=abc`);
    await expect.poll(() => new URL(page.url()).pathname).toBe('/app/');
    // query 無しのトップは紹介ページのまま
    await page.goto(`${pages.url}/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/配信画面を/);
    expect(new URL(page.url()).pathname).toBe('/');
    // 無関係な query（広告用の印など）はそのまま紹介ページ
    await page.goto(`${pages.url}/?utm_source=x`);
    expect(new URL(page.url()).pathname).toBe('/');
  } finally { await context.close(); pages.server.close(); if (api.child.exitCode === null) api.child.kill(); }
});
