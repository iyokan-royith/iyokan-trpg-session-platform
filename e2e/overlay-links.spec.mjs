// 部屋作成直後の「配信画面」リンク（字幕風・ステータス風・ノベル風）の E2E。
// Pages 版: 同じサイトの /examples/ を指し、観戦トークンだけで接続して GM の発言が届く。
// ソース版（サーバ同梱）: 公開ページの絶対 URL を指す。http の非ローカルなサーバではリンクを出さず理由を書く。
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, buildPages, startApi, startPages } from './pages-helpers.mjs';

const SCREENS = ['subtitle', 'status', 'novel'];
const PUBLIC_EXAMPLES = 'https://iyokan-royith.github.io/iyokan-trpg-session-platform/examples/';

async function create(page, serverUrl, name) {
  await page.locator('#server-input').fill(serverUrl);
  await page.locator('#room-name').fill(name);
  await page.locator('#create-btn').click();
  await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });
  const token = async (role) => new URL(await page.locator(`#invites a[data-open="${role}"]`).getAttribute('href')).searchParams.get('token');
  return { gm: await token('gm'), pl: await token('pl'), spectator: await token('spectator') };
}

test('Pages 版: 配信画面リンク 3 つは観戦トークンだけで同じサイトの見本を指し、開くと観戦者として接続して GM の発言が届く', async ({ browser }, testInfo) => {
  buildPages();
  const api = await startApi();
  const pages = await startPages();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const home = await context.newPage();
    await home.goto(`${pages.url}/app/`);
    const tokens = await create(home, api.url, '配信画面リンク');
    const roomId = new URL(await home.locator('#invites a[data-open="gm"]').getAttribute('href')).searchParams.get('room');
    const box = home.locator('#invites [data-role="overlay"]');
    await expect(box.locator('a[data-overlay]')).toHaveCount(3);

    const text = await box.textContent();
    for (const t of [tokens.gm, tokens.pl]) expect(text).not.toContain(t);
    const html = await box.innerHTML();
    for (const t of [tokens.gm, tokens.pl]) expect(html).not.toContain(t);
    // 注意書き: OBS・映さない・参加枠・秘話が届く・参加者一覧に出る。安全の断言はしない
    for (const word of ['OBS のブラウザソース', '映したり', '参加者の枠', '秘話', '参加者一覧']) expect(text, word).toContain(word);
    expect(text).not.toMatch(/安全|荒らされ/);

    for (const key of SCREENS) {
      const link = box.locator(`a[data-overlay="${key}"]`);
      await expect(link).toHaveAttribute('target', '_blank');
      expect(await link.getAttribute('rel')).toMatch(/noopener/);
      expect(await link.getAttribute('rel')).toMatch(/noreferrer/);
      const u = new URL(await link.getAttribute('href'));
      expect(u.origin + u.pathname).toBe(`${pages.url}/examples/overlay-${key}.html`);
      expect([...u.searchParams.keys()]).toEqual(['server', 'room', 'token']); // map は付けない
      expect(u.searchParams.get('server')).toBe(api.url);
      expect(u.searchParams.get('room')).toBe(roomId);
      expect(u.searchParams.get('token')).toBe(tokens.spectator);
      expect((await home.request.get(`${pages.url}/examples/overlay-${key}.html`)).status()).toBe(200);
    }
    await home.screenshot({ path: testInfo.outputPath('after-create.png'), fullPage: true, mask: [home.locator('#invites input'), home.locator('#invites a')] });

    // 3 つとも新しいタブで開き、観戦者として参加者一覧に出る。GM の画面で発言すると、字幕風とノベル風に届く
    const popups = {};
    for (const key of SCREENS) {
      const [popup] = await Promise.all([context.waitForEvent('page'), box.locator(`a[data-overlay="${key}"]`).click()]);
      popups[key] = popup;
      expect(new URL(popup.url()).searchParams.get('token')).toBe(tokens.spectator);
    }
    const gm = await context.newPage();
    await gm.goto(await home.locator('#invites a[data-open="gm"]').getAttribute('href'));
    await gm.getByLabel('表示名').fill('GM');
    await gm.getByRole('button', { name: '入室' }).click();
    await expect(gm.locator('#conn-status')).toHaveText('接続済み');
    await expect(gm.locator('body')).toContainText('オーバーレイ');
    let n = 0;
    await expect.poll(async () => { // 接続できるまで繰り返し発言し、字幕風に出たら次へ
      await gm.locator('#chat-input').fill(`SYNC-${++n} 扉が開きます`);
      await gm.locator('#chat-send').click();
      return (await popups.subtitle.locator('#app').textContent()).includes('SYNC-');
    }, { timeout: 20000 }).toBe(true);
    await gm.locator('#chat-input').fill('FINAL-LINE 扉が開きます');
    await gm.locator('#chat-send').click();
    await expect(popups.subtitle.locator('#app')).toContainText('FINAL-LINE');
    await expect(popups.novel.locator('#text')).toHaveText('FINAL-LINE 扉が開きます', { timeout: 20000 }); // 文字送りが終わるまで待つ
    await expect(popups.status.locator('#paste')).toHaveCount(0); // 接続できている
    for (const key of SCREENS) {
      expect(popups[key].url()).not.toContain(tokens.gm);
      expect(popups[key].url()).not.toContain(tokens.pl);
    }
  } finally {
    await context.close();
    pages.server.close();
    if (api.child.exitCode === null) api.child.kill();
  }
});

test('ソース版（サーバ同梱）: 公開ページの絶対 URL を指す。ローカルのサーバなら見本が接続でき、http の非ローカルなサーバではリンクを出さない', async ({ browser, baseURL }) => {
  // https の公開ページから自分の PC のサーバへの接続は、ブラウザが許可を求める（Chromium の local-network-access）。試験ではそれを許可する
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['local-network-access'] });
  try {
    // 公開ページへの接続は試験中は遮断し、見本のファイルを返す（https のページから http の 127.0.0.1 へ接続できるかも見る）
    await context.route(`${PUBLIC_EXAMPLES}*`, (route) => {
      const name = new URL(route.request().url()).pathname.split('/').pop();
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(join(root, 'clients/examples', name)) });
    });
    const page = await context.newPage();
    await page.goto(`${baseURL}/`);
    const tokens = await create(page, baseURL, 'ソース版');
    const box = page.locator('#invites [data-role="overlay"]');
    await expect(box.locator('a[data-overlay]')).toHaveCount(3);
    await expect(box.locator('[data-overlay-permission]')).toContainText('許可');
    for (const key of SCREENS) {
      const u = new URL(await box.locator(`a[data-overlay="${key}"]`).getAttribute('href'));
      expect(u.origin + u.pathname).toBe(`${PUBLIC_EXAMPLES}overlay-${key}.html`);
      expect(u.searchParams.get('token')).toBe(tokens.spectator);
      expect(u.searchParams.get('server')).toBe(baseURL);
      expect(u.search).not.toContain(tokens.gm);
      expect(u.search).not.toContain(tokens.pl);
    }
    const [popup] = await Promise.all([context.waitForEvent('page'), box.locator('a[data-overlay="subtitle"]').click()]);
    await expect(popup.locator('#paste')).toHaveCount(0);
    const gmUrl = await page.locator('#invites a[data-open="gm"]').getAttribute('href');
    const gm = await context.newPage();
    await gm.goto(gmUrl);
    await gm.getByLabel('表示名').fill('GM');
    await gm.getByRole('button', { name: '入室' }).click();
    await expect(gm.locator('#conn-status')).toHaveText('接続済み');
    let n = 0;
    await expect.poll(async () => {
      await gm.locator('#chat-input').fill(`SRC-${++n}`);
      await gm.locator('#chat-send').click();
      return (await popup.locator('#app').textContent()).includes('SRC-');
    }, { timeout: 20000 }).toBe(true);

    // http の非ローカルなサーバ（API は試験用に差し替える）: 見本が https なので接続できない。リンクは出さず、理由と代替を書く
    const fake = 'http://selfhost.example.test:8787';
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    await context.route(`${fake}/**`, (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const url = new URL(req.url());
      if (url.pathname === '/api/systems') return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ systems: [{ id: 'DiceBot', name: 'DiceBot', sortKey: 'a' }] }) });
      if (url.pathname === '/api/rooms') return route.fulfill({ status: 201, headers: cors, contentType: 'application/json', body: JSON.stringify({ roomId: 'room-blocked-1', tokens: { gm: 'g'.repeat(32), pl: 'p'.repeat(32), spectator: 's'.repeat(32) } }) });
      return route.fulfill({ status: 404, headers: cors, body: '{}' });
    });
    const blocked = await context.newPage();
    await blocked.goto(`${baseURL}/`);
    await create(blocked, fake, '遮断される組み合わせ');
    const note = blocked.locator('#invites [data-role="overlay"][data-blocked]');
    await expect(note).toBeVisible();
    await expect(note.locator('a')).toHaveCount(0);
    await expect(note).toContainText('http://');
    await expect(note).toContainText('clients/examples');
    expect(await note.innerHTML()).not.toContain('s'.repeat(32));
  } finally {
    await context.close();
  }
});
