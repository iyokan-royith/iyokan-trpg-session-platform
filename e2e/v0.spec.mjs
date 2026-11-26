import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

function pngChunk(type, data) {
  const name = Buffer.from(type);
  const crcInput = Buffer.concat([name, data]);
  let crc = 0xffffffff;
  for (const byte of crcInput) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const header = Buffer.alloc(4); header.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([header, name, data, checksum]);
}
const png = (() => {
  const width = 32, height = 20;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const pixels = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * (1 + width * 4) + 1 + x * 4; pixels[i] = 28; pixels[i + 1] = 128; pixels[i + 2] = 72; pixels[i + 3] = 255;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
})();
// 通常は gitignore 済みの test-results/evidence へ。追跡対象の docs/evidence を更新するのは UPDATE_EVIDENCE=1 のときだけ。
const evidence = process.env.UPDATE_EVIDENCE === '1' ? join(process.cwd(), 'docs', 'evidence') : join(process.cwd(), 'test-results', 'evidence');
async function mapAction(page, menu, action) { const summary=page.locator('.map-action-menu summary', { hasText: menu }); if (!(await summary.evaluate(el=>el.parentElement.open))) await summary.click(); await page.getByRole('button', { name: action }).click(); }

test('v0 room flow: GM, PL, spectator, map, chat, backup and OBS', async ({ browser, baseURL }) => {
  await mkdir(evidence, { recursive: true });
  const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'P5 browser session', system: 'DiceBot' }) })).json();
  expect(created.roomId).toBeTruthy();
  const room = created.roomId;
  const url = role => `${baseURL}/${role === 'spectator' ? 'obs.html' : 'play.html'}?room=${room}&token=${created.tokens[role]}`;
  const gmContext = await browser.newContext({ acceptDownloads: true });
  const gm = await gmContext.newPage();
  const plContext = await browser.newContext();
  const pl = await plContext.newPage();
  const obsContext = await browser.newContext();
  const obs = await obsContext.newPage();
  const errors = [];
  for (const page of [gm, pl, obs]) page.on('pageerror', error => errors.push(error.message));

  try {
    await gm.goto(url('gm'));
    await gm.getByLabel('チャットや参加者一覧に出る名前').fill('GM');
    await gm.getByRole('button', { name: '入室' }).click();
    await expect(gm.getByText('あなたは GM')).toBeVisible();

    await pl.goto(url('pl'));
    await pl.getByLabel('チャットや参加者一覧に出る名前').fill('Player');
    await pl.getByRole('button', { name: '入室' }).click();
    await expect(pl.getByText('あなたは PL')).toBeVisible();

    await obs.goto(url('spectator'), { waitUntil: 'domcontentloaded' });
    await expect(obs.locator('#obs-status')).toHaveText('');
    await expect(obs.getByLabel('セッション観戦画面')).toBeVisible();

    const message = 'Visible shared message';
    await pl.getByPlaceholder(/発言・ダイス/).fill(message);
    await pl.getByRole('button', { name: '送信' }).click();
    await expect(gm.getByText(message)).toBeVisible();
    await expect(obs.getByText(message)).toBeVisible();

    // Secret dice are masked to the spectator; secret flags are not sent to hide data from the server.
    await gm.getByLabel('シークレットダイス').check();
    await gm.getByPlaceholder(/発言・ダイス/).fill('1d6');
    await gm.getByRole('button', { name: '送信' }).click();
    await expect(gm.getByText('シークレットダイス')).toBeVisible();
    await expect(obs.getByText('シークレットダイス')).toBeVisible();
    await expect(obs.locator('body')).not.toContainText('1d6');

    // Character form, status and palette.
    await gm.getByRole('button', { name: 'キャラクターを追加' }).click();
    const characterDialog = gm.getByRole('dialog');
    await characterDialog.getByLabel('名前').fill('Astra');
    await characterDialog.getByRole('button', { name: 'ステータスを追加' }).click();
    await characterDialog.getByLabel('ステータスのラベル').fill('HP');
    await characterDialog.getByLabel('ステータスの値').fill('8');
    await characterDialog.getByLabel('ステータスの最大値（空欄で最大なし）').fill('10');
    await characterDialog.getByLabel(/チャットパレット/).fill('1d6+{HP}');
    await characterDialog.getByRole('button', { name: '追加', exact: true }).click();
    await expect(gm.getByRole('heading', { name: 'Astra' })).toBeVisible();
    await expect(pl.getByRole('heading', { name: 'Astra' })).toBeVisible();

    // Create/map controls are exercised as persisted state and observed by both clients.
    await mapAction(gm, '追加', '駒を追加');
    await expect(gm.getByText(/駒 1/)).toBeVisible();
    await expect(pl.getByText(/駒 1/)).toBeVisible();
    await mapAction(gm, '追加', 'パネルを追加');
    await expect(gm.getByText(/パネル 1/)).toBeVisible();
    await expect(pl.getByText(/パネル 1/)).toBeVisible();

    // Upload an actual PNG as a room background; the asset is served back by hash.
    const fileInput = gm.getByLabel('画像をアップロード');
    await fileInput.setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: png });
    await gm.getByRole('button', { name: 'マップ設定' }).click();
    const imageLayer = gm.getByLabel('背景画像');
    await expect(imageLayer.locator('option')).toHaveCount(2);
    await imageLayer.selectOption({ index: 1 });
    await gm.getByRole('button', { name: '設定を保存' }).click();
    await expect.poll(async () => (await fetch(`${baseURL}/api/rooms/${room}/state`, { headers: { authorization: `Bearer ${created.tokens.gm}` } }).then(r => r.json())).images.length).toBe(1);
    const stateResponse = await fetch(`${baseURL}/api/rooms/${room}/state`, { headers: { authorization: `Bearer ${created.tokens.gm}` } });
    const state = await stateResponse.json();
    expect(state.map?.background).toBeTruthy();
    await expect(pl.locator('img')).toHaveCount(1);
    await expect.poll(() => pl.locator('img').evaluate(img => img.complete && img.naturalWidth)).toBe(32);
    await expect.poll(() => obs.locator('img').evaluate(img => img.complete && img.naturalWidth)).toBe(32);

    // A PL can upload an image through the same menu (spectators have no such control).
    const plUpload = pl.waitForResponse(r => r.url().includes(`/api/rooms/${room}/images`) && r.request().method() === 'POST');
    await pl.getByLabel('画像をアップロード').setInputFiles({ name: 'pl.png', mimeType: 'image/png', buffer: png });
    expect((await plUpload).status()).toBe(200);

    // IndexedDB auto-save must finish after map edits; export is available via the adjacent JSON button.
    await expect(gm.getByText(/控えを保存しました/)).toBeVisible();
    await gm.screenshot({ path: join(evidence, 'play-gm.png'), fullPage: true });

    await obs.screenshot({ path: join(evidence, 'obs-spectator.png'), fullPage: true });
    const obsTransparent = await obs.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    expect(obsTransparent).toMatch(/rgba\(0,\s*0,\s*0,\s*0\)|transparent/);
    expect(errors).toEqual([]);
  } finally {
    await gmContext.close(); await plContext.close(); await obsContext.close();
  }
});
