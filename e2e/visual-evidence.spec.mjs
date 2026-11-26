import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// 通常は gitignore 済みの test-results/evidence へ。追跡対象の docs/evidence を更新するのは UPDATE_EVIDENCE=1 のときだけ。
const evidence = process.env.UPDATE_EVIDENCE === '1' ? join(process.cwd(), 'docs', 'evidence') : join(process.cwd(), 'test-results', 'evidence');
async function mapAction(page, action) {
  const summary = page.locator('.map-action-menu summary', { hasText: '追加' });
  if (!(await summary.evaluate(el => el.parentElement.open))) await summary.click();
  await page.getByRole('button', { name: action }).click();
}
async function createCharacter(page, name, hp) {
  await page.getByRole('button', { name: 'キャラクターを追加' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('名前').fill(name);
  await dialog.getByRole('button', { name: 'ステータスを追加' }).click();
  await dialog.getByLabel('ステータスのラベル').fill('HP');
  await dialog.getByLabel('ステータスの値').fill(String(hp));
  await dialog.getByLabel('ステータスの最大値（空欄で最大なし）').fill('10');
  await dialog.getByRole('button', { name: '追加', exact: true }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('capture GM play UI at requested sizes/themes and OBS spectator', async ({ browser, baseURL }) => {
  await mkdir(evidence, { recursive: true });
  const response = await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Play UI evidence', system: 'DiceBot' }) });
  expect(response.ok).toBeTruthy();
  const room = await response.json();
  const gmContext = await browser.newContext({ viewport: { width: 1280, height: 720 }, colorScheme: 'dark' });
  const gm = await gmContext.newPage();
  const obsContext = await browser.newContext({ viewport: { width: 1920, height: 1080 }, colorScheme: 'dark' });
  const obs = await obsContext.newPage();
  try {
    await gm.goto(`${baseURL}/play.html?room=${room.roomId}&token=${room.tokens.gm}`);
    await gm.getByLabel('チャットや参加者一覧に出る名前').fill('GM');
    await gm.getByRole('button', { name: '入室' }).click();
    await expect(gm.getByText('あなたは GM')).toBeVisible();
    await createCharacter(gm, 'Astra', 8);
    await createCharacter(gm, 'Mira', 6);
    for (let i = 0; i < 3; i++) await mapAction(gm, '駒を追加');
    await mapAction(gm, 'パネルを追加');
    await expect(gm.locator('.map-piece')).toHaveCount(3);
    await expect(gm.locator('.map-piece .token-meter')).toHaveCount(3);
    await expect(gm.locator('.map-panel-object .map-panel-label')).toHaveText('マーカー');
    await expect(gm.locator('.map-object-label')).toContainText(['Astra', 'Mira', 'Astra']);
    for (const text of ['入口は北側です', '明かりが揺れています', '足音が近づきます']) {
      await gm.getByPlaceholder(/発言・ダイス/).fill(text);
      await gm.getByRole('button', { name: '送信' }).click();
      await expect(gm.getByText(text)).toBeVisible();
    }
    await expect(gm.getByText(/控えを保存しました/)).toBeVisible({ timeout: 15_000 });

    await gm.screenshot({ path: join(evidence, 'play-gm-1280-dark.png') });
    await gm.setViewportSize({ width: 1920, height: 1080 });
    await gm.screenshot({ path: join(evidence, 'play-gm-1920-dark.png') });
    await gm.emulateMedia({ colorScheme: 'light' });
    await gm.setViewportSize({ width: 1280, height: 720 });
    await gm.screenshot({ path: join(evidence, 'play-gm-1280-light.png') });
    await gm.emulateMedia({ colorScheme: 'dark' });
    await gm.setViewportSize({ width: 900, height: 720 });
    await gm.screenshot({ path: join(evidence, 'play-gm-900-dark.png') });

    await obs.goto(`${baseURL}/obs.html?room=${room.roomId}&token=${room.tokens.spectator}`);
    await expect(obs.locator('#obs-status')).toHaveText('');
    await expect(obs.locator('.obs-piece')).toHaveCount(3);
    await expect(obs.locator('.obs-piece .token-meter')).toHaveCount(3);
    await expect(obs.locator('.obs-panel .map-panel-label')).toHaveText('マーカー');
    await obs.screenshot({ path: join(evidence, 'obs-spectator.png') });
  } finally {
    await gmContext.close();
    await obsContext.close();
  }
});
