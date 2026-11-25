import { test, expect } from '@playwright/test';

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

    await gm.getByRole('button', { name: '駒を追加' }).click();
    await expect(gm.getByRole('button', { name: '駒 駒' })).toBeVisible();
    await expect(pl.getByRole('button', { name: '駒 駒' })).toBeVisible();
    await gm.getByRole('button', { name: 'パネルを追加' }).click();
    await expect(gm.getByRole('button', { name: 'パネル マーカー' })).toBeVisible();
    await expect(pl.getByRole('button', { name: 'パネル マーカー' })).toBeVisible();

    for (const [name, revisedName] of [['駒 駒', '駒 Piece revised'], ['パネル マーカー', 'パネル Panel revised']]) {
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
      await edited.dblclick();
      await expect(gm.getByRole('button', { name: revisedName })).toBeVisible();
      await expect(pl.getByRole('button', { name: revisedName })).toBeVisible();
      await gm.getByRole('button', { name: revisedName }).click({ button: 'right' });
      await expect(gm.getByRole('button', { name: revisedName })).toHaveCount(0);
      await expect(pl.getByRole('button', { name: revisedName })).toHaveCount(0);
    }
  } finally {
    await gmContext.close();
    await plContext.close();
  }
});
