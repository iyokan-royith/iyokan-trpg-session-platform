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

    const viewport = gm.locator('.map-viewport');
    const board = gm.locator('.map-board');
    const firstPiece = gm.getByRole('button', { name: '駒 駒' });
    const pieceLeftBeforePan = await firstPiece.evaluate(el => parseFloat(el.style.left));
    const transformBeforePan = await board.evaluate(el => el.style.transform);
    const viewportBoxBeforePan = await viewport.boundingBox();
    const panStartX = viewportBoxBeforePan.x + 5;
    const panStartY = viewportBoxBeforePan.y + 5;
    await gm.mouse.move(panStartX, panStartY);
    await gm.mouse.down();
    await gm.mouse.move(panStartX + 24, panStartY + 16, { steps: 3 });
    await gm.mouse.up();
    await expect.poll(() => board.evaluate(el => el.style.transform)).not.toBe(transformBeforePan);
    await expect.poll(() => firstPiece.evaluate(el => parseFloat(el.style.left))).toBe(pieceLeftBeforePan);

    for (const [name, revisedName] of [['駒 駒', '駒 Piece revised'], ['パネル マーカー', 'パネル Panel revised']]) {
      const scaleOf = async () => parseInt((await gm.locator('.zoom-label').textContent()) ?? '', 10);
      const scaleBefore = await scaleOf();
      await viewport.evaluate(el => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true, clientX: 500, clientY: 300 })); });
      await expect.poll(scaleOf).toBeGreaterThan(scaleBefore);
      const object = gm.getByRole('button', { name });
      const beforeLeft = parseFloat(await object.evaluate(el => el.style.left));
      const beforeTop = parseFloat(await object.evaluate(el => el.style.top));
      const box = await object.boundingBox();
      const boardBox = await board.boundingBox();
      expect(box).toBeTruthy();
      expect(boardBox).toBeTruthy();
      const cellWidth = boardBox.width / 30;
      const cellHeight = boardBox.height / 20;
      await gm.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await gm.mouse.down();
      await gm.mouse.move(box.x + box.width / 2 + cellWidth * 2, box.y + box.height / 2 + cellHeight, { steps: 4 });
      await gm.mouse.up();
      const expectedLeft = beforeLeft + 200 / 30;
      const expectedTop = beforeTop + 5;
      await expect.poll(() => object.evaluate((el, target) => Math.abs(parseFloat(el.style.left) - target), expectedLeft)).toBeLessThan(0.0001);
      await expect.poll(() => object.evaluate((el, target) => Math.abs(parseFloat(el.style.top) - target), expectedTop)).toBeLessThan(0.0001);
      const movedLeft = await object.evaluate(el => el.style.left);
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
