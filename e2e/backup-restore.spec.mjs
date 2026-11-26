import { test, expect } from '@playwright/test';
import { deflateSync } from 'node:zlib';

function pngChunk(type, data) {
  const name=Buffer.from(type), input=Buffer.concat([name,data]); let crc=0xffffffff;
  for(const byte of input){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(crc&1?0xedb88320:0);}
  const size=Buffer.alloc(4);size.writeUInt32BE(data.length);const sum=Buffer.alloc(4);sum.writeUInt32BE((crc^0xffffffff)>>>0);
  return Buffer.concat([size,name,data,sum]);
}
const png = (() => { const w=32,h=20,ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w,0);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=6;const pixels=Buffer.alloc(h*(1+w*4));for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*(1+w*4)+1+x*4;pixels[i]=28;pixels[i+1]=128;pixels[i+2]=72;pixels[i+3]=255;}return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',deflateSync(pixels)),pngChunk('IEND',Buffer.alloc(0))]); })();

// Official clipboard-format minimal example, not captured from an actual CCFOLIA clipboard.
// Source: https://docs.ccfolia.com/developer-api/clipboard-api.md
const officialCcfoliaExample = { kind: 'character', data: { name: 'Chicken' } };

async function mapAction(page, menu, action) { const summary=page.locator('.map-action-menu summary', { hasText: menu }); if (!(await summary.evaluate(el=>el.parentElement.open))) await summary.click(); await page.getByRole('button', { name: action }).click(); }

async function createRoom(baseURL, name) {
  const response = await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, system: 'DiceBot' }) });
  const created = await response.json();
  expect(response.ok).toBeTruthy();
  return created;
}
async function enter(page, url, name) {
  await page.goto(url);
  await page.getByLabel('チャットや参加者一覧に出る名前').fill(name);
  await page.getByRole('button', { name: '入室' }).click();
  await expect(page.getByText(/あなたは GM|あなたは PL/)).toBeVisible();
}
async function getRoomState(baseURL, roomId, token) {
  const response = await fetch(`${baseURL}/api/rooms/${roomId}/state`, { headers: { authorization: `Bearer ${token}` } });
  expect(response.ok).toBeTruthy();
  return response.json();
}
async function roomLinkFromIndex(page) {
  const link = page.locator('#rooms a[href*="token="]').first();
  await expect(link).toBeVisible();
  const url = new URL(await link.getAttribute('href'));
  return { roomId: url.searchParams.get('room'), token: url.searchParams.get('token') };
}

test('PNG room exports and imports through UI; IndexedDB restores to a new room; official CCFOLIA example imports', async ({ browser, baseURL }) => {
  const created = await createRoom(baseURL, 'Backup acceptance');
  const roomId = created.roomId;
  const gmContext = await browser.newContext({ acceptDownloads: true });
  const gm = await gmContext.newPage();
  let restoredId;
  try {
    await enter(gm, `${baseURL}/play.html?room=${roomId}&token=${created.tokens.gm}`, 'GM');
    await gm.getByRole('button', { name: 'JSON取込' }).click();
    await gm.getByLabel('ココフォリアの駒 JSON').fill(JSON.stringify(officialCcfoliaExample));
    await expect(gm.getByText('Chicken')).toBeVisible();
    await gm.getByRole('button', { name: '取り込む', exact: true }).click();
    await expect(gm.getByRole('heading', { name: 'Chicken' })).toBeVisible();

    await mapAction(gm, '追加', '駒を追加');
    await mapAction(gm, '追加', 'パネルを追加');
    const fileInput = gm.getByLabel('画像をアップロード');
    await fileInput.setInputFiles({ name: 'acceptance.png', mimeType: 'image/png', buffer: png });
    await gm.getByRole('button', { name: 'マップ設定' }).click();
    const layer = gm.getByLabel('背景画像');
    await expect(layer.locator('option')).toHaveCount(2);
    await layer.selectOption({ index: 1 });
    await gm.getByRole('button', { name: '設定を保存' }).click();
    await expect(gm.getByRole('dialog', { name: 'マップ設定' })).toBeHidden();
    const chatComposer = gm.getByPlaceholder(/発言・ダイス/);
    await chatComposer.fill('Backup chat survives');
    await expect(chatComposer).toHaveValue('Backup chat survives');
    await gm.getByRole('button', { name: '送信' }).click();
    await expect.poll(async () => (await getRoomState(baseURL, roomId, created.tokens.gm)).messages.some(message => message.text === 'Backup chat survives'), { timeout: 20_000 }).toBeTruthy();
    await expect(gm.getByText('Backup chat survives')).toBeVisible();
    await expect(gm.getByText(/控えを保存しました/)).toBeVisible({ timeout: 15_000 });

    await gm.locator('.header-menu summary', { hasText: '…' }).click();
    const downloadPromise = gm.waitForEvent('download');
    await gm.getByRole('button', { name: 'JSONを書き出す' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^trpg-.*-backup\.json$/);
    const path = await download.path();
    const { readFile } = await import('node:fs/promises');
    const backupText = await readFile(path, 'utf8');
    const backup = JSON.parse(backupText);
    expect(backup.state.characters.some(c => c.name === 'Chicken')).toBeTruthy();
    expect(backup.state.pieces.length).toBe(1);
    expect(backup.state.panels.length).toBe(1);
    expect(backup.state.map.background).toBeTruthy();
    expect(backup.state.messages.some(m => m.text === 'Backup chat survives')).toBeTruthy();
    expect(Object.values(backup.images).length).toBe(1);
    expect(Buffer.from(backup.images[backup.state.map.background].data, 'base64')).toEqual(png);
    for (const token of Object.values(created.tokens)) expect(backupText).not.toContain(token);

    // Restore actual downloaded JSON through index.html's file input into a newly-created room.
    const index = await gmContext.newPage();
    await index.goto(baseURL);
    await index.locator('#restore-file').setInputFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(backupText) });
    await expect(index.getByText('新しい部屋へ復元しました。招待リンクを確認してください。')).toBeVisible({ timeout: 15_000 });
    const restored = await roomLinkFromIndex(index);
    restoredId = restored.roomId;
    expect(restoredId).not.toBe(roomId);
    const restoredState = await getRoomState(baseURL, restoredId, restored.token);
    expect(restoredState.characters.map(c => c.name)).toContain('Chicken');
    expect(restoredState.pieces).toHaveLength(1);
    expect(restoredState.panels).toHaveLength(1);
    expect(restoredState.map.background).toBe(backup.state.map.background);
    expect(restoredState.messages.some(m => m.text === 'Backup chat survives')).toBeTruthy();
    const restoredImage = await fetch(`${baseURL}/api/rooms/${restoredId}/images/${backup.state.map.background}?token=${restored.token}`);
    expect(restoredImage.ok).toBeTruthy();
    expect(Buffer.from(await restoredImage.arrayBuffer())).toEqual(png);

    // IndexedDB backup listing and restore button are also exercised through the real index UI.
    await index.reload();
    await expect(index.locator('#backup-select option', { hasText: roomId })).toBeAttached({ timeout: 10_000 });
    await index.locator('#backup-select').selectOption(roomId);
    await index.getByRole('button', { name: '選択した控えを復元' }).click();
    await expect(index.getByText('新しい部屋へ復元しました。招待リンクを確認してください。')).toBeVisible({ timeout: 15_000 });
    const localRestored = await roomLinkFromIndex(index);
    expect(localRestored.roomId).not.toBe(roomId);
    expect(localRestored.roomId).not.toBe(restoredId);
    const localState = await getRoomState(baseURL, localRestored.roomId, localRestored.token);
    expect(localState.characters.map(c => c.name)).toContain('Chicken');
    expect(localState.pieces).toHaveLength(1);
    expect(localState.panels).toHaveLength(1);
    expect(localState.map.background).toBe(backup.state.map.background);
    expect(localState.messages.some(m => m.text === 'Backup chat survives')).toBeTruthy();
    const localImage = await fetch(`${baseURL}/api/rooms/${localRestored.roomId}/images/${backup.state.map.background}?token=${localRestored.token}`);
    expect(Buffer.from(await localImage.arrayBuffer())).toEqual(png);
  } finally {
    await gmContext.close();
  }
});
