import { test, expect } from '@playwright/test';

async function mapAction(page, menu, action) { const summary=page.locator('.map-action-menu summary', { hasText: menu }); if (!(await summary.evaluate(el=>el.parentElement.open))) await summary.click(); await page.getByRole('button', { name: action }).click(); }

 test('GM can move, edit and delete map pieces and panels with PL synchronization', async ({ browser, baseURL }) => {
  const response = await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Map CRUD', system: 'DiceBot' }) });
  const created = await response.json();
  expect(response.ok).toBeTruthy();
  const url = role => `${baseURL}/play.html?room=${created.roomId}&token=${created.tokens[role]}`;
  const gmContext = await browser.newContext();
  const plContext = await browser.newContext();
  const gm = await gmContext.newPage();
  const pl = await plContext.newPage();
  gm.on('dialog', async dialog => {
    if (dialog.type() === 'prompt') await dialog.accept(dialog.message().includes('パネルの文字') ? 'Panel revised' : dialog.message().includes('パネルの色') ? '#ff0000' : 'Piece revised');
    else await dialog.accept();
  });
  try {
    await gm.goto(url('gm'));
    await gm.getByLabel('チャットや参加者一覧に出る名前').fill('GM');
    await gm.getByRole('button', { name: '入室' }).click();
    await expect(gm.getByText('あなたは GM')).toBeVisible();
    await pl.goto(url('pl'));
    await pl.getByLabel('チャットや参加者一覧に出る名前').fill('Player');
    await pl.getByRole('button', { name: '入室' }).click();
    await expect(pl.getByText('あなたは PL')).toBeVisible();

    await mapAction(gm, '追加', '駒を追加');
    await expect(gm.getByRole('button', { name: '駒 駒' })).toBeVisible();
    await expect(pl.getByRole('button', { name: '駒 駒' })).toBeVisible();
    await mapAction(gm, '追加', 'パネルを追加');
    await expect(gm.getByRole('button', { name: 'パネル マーカー' })).toBeVisible();
    await expect(pl.getByRole('button', { name: 'パネル マーカー' })).toBeVisible();
    const mapWidthBefore = (await gm.locator('#panel-map').boundingBox()).width;
    await gm.getByRole('button', { name: 'チャットを隠す' }).click();
    await expect(gm.locator('#panel-chat')).toBeHidden();
    const mapWidthAfter = (await gm.locator('#panel-map').boundingBox()).width;
    expect(mapWidthAfter).toBeGreaterThan(mapWidthBefore);
    await gm.getByRole('button', { name: 'チャットを表示' }).click();

    for (const [name, revisedName] of [['駒 駒', '駒 Piece revised'], ['パネル マーカー', 'パネル Panel revised']]) {
      const viewport = gm.locator('.map-viewport');
      await viewport.evaluate(el => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true, clientX: 500, clientY: 300 })); });
      await expect(gm.locator('.zoom-label')).toHaveText(/\d{3}%/);
      const object = gm.getByRole('button', { name });
      const beforeLeft = await object.evaluate(el => el.style.left);
      const box = await object.boundingBox();
      expect(box).toBeTruthy();
      await gm.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await gm.mouse.down();
      await gm.mouse.move(box.x + box.width / 2 + 36, box.y + box.height / 2 + 18, { steps: 3 });
      await gm.mouse.up();
      await expect.poll(() => gm.getByRole('button', { name }).evaluate(el => el.style.left)).not.toBe(beforeLeft);
      const movedLeft = await gm.getByRole('button', { name }).evaluate(el => el.style.left);
      await expect.poll(() => pl.getByRole('button', { name }).evaluate(el => el.style.left)).toBe(movedLeft);
      const edited = gm.getByRole('button', { name });
      await edited.click({ button: 'right' });
      await gm.getByRole('menu').getByRole('menuitem', { name: '編集' }).click();
      await expect(gm.getByRole('button', { name: revisedName })).toBeVisible();
      await expect(pl.getByRole('button', { name: revisedName })).toBeVisible();
      await gm.getByRole('button', { name: revisedName }).click({ button: 'right' });
      const menu = gm.getByRole('menu');
      await expect(menu).toBeVisible();
      await menu.getByRole('menuitem', { name: '削除' }).click();
      await expect(gm.getByRole('button', { name: revisedName })).toHaveCount(0);
      await expect(pl.getByRole('button', { name: revisedName })).toHaveCount(0);
    }
  } finally {
    await gmContext.close();
    await plContext.close();
  }
});
