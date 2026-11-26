// A-01: untrusted color is exercised through character.add/chat.send and rendered by peers + OBS.
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;

test('standalone color sinks are guarded in the single-file source (static inspection)', async () => {
  const source = await readFile(join(process.cwd(), 'clients', 'standalone', 'index.html'), 'utf8');
  expect(source).toContain("CSS.supports(checkProperty, value)");
  expect(source).not.toMatch(/style:\s*`(?:color|background):\$\{(?:m|msg|c)\.color\}`/);
  expect(source).not.toMatch(/style\.cssText[^\n]*\$\{[^}]*\.color/);
  expect(source.match(/<script\b/gi)).toHaveLength(1);
  expect(source).not.toMatch(/<script\b[^>]*\bsrc=/i);
  expect(source).not.toMatch(/<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=/i);
});

test('standalone received character/chat colors cannot inject CSS declarations (peers and OBS)', async ({ browser, baseURL }) => {
  let beaconHits = 0;
  const beacon = createServer((_req, res) => { beaconHits++; res.end('beacon'); });
  await new Promise((resolve, reject) => beacon.listen(0, '127.0.0.1', resolve).once('error', reject));
  const port = beacon.address().port;
  const contexts = [];
  const open = async (url) => {
    const context = await browser.newContext(); contexts.push(context);
    const page = await context.newPage(); await page.goto(url); return page;
  };
  const join = async (page, name) => {
    await page.getByLabel('表示名').fill(name);
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
  };
  try {
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'CSS回帰', system: 'DiceBot' }) })).json();
    const url = (role, obs = false) => `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens[role], ...(obs ? { view: 'obs' } : {}) })}`;
    const gm = await open(url('gm')); await join(gm, 'GM');
    const sender = await open(url('pl')); await join(sender, '送信者');
    const peer = await open(url('pl')); await join(peer, '受信者');
    const obs = await open(url('spectator', true)); await expect(obs.locator('#obs')).toBeVisible();

    const addCharacter = async (name, color) => {
      await sender.locator('#btn-char-add').click();
      await sender.locator('#char-name').fill(name);
      await sender.locator('#char-color-text').fill(color);
      await sender.locator('#char-save').click();
      await expect(sender.locator('#char-list .char', { hasText: name })).toBeVisible();
      await expect(peer.locator('#char-list .char', { hasText: name })).toBeVisible();
    };
    await addCharacter('通常色キャラ', '#cc3333');
    await sender.locator('#char-list .char', { hasText: '通常色キャラ' }).locator('[data-act="speak"]').click();
    await sender.locator('#chat-input').fill('合法色の本文'); await sender.locator('#chat-send').click();
    for (const page of [sender, peer]) {
      const text = page.locator('#chat-log .msg-text', { hasText: '合法色の本文' });
      await expect(text).toBeVisible(); await expect(text).toHaveCSS('color', 'rgb(204, 51, 51)');
    }
    await expect(obs.locator('#obs-messages .obs-text', { hasText: '合法色の本文' })).toBeVisible();
    await expect(obs.locator('#obs-messages .obs-text', { hasText: '合法色の本文' })).toHaveCSS('color', 'rgb(204, 51, 51)');

    const payload = `red;background-image:url(http://127.0.0.1:${port})`;
    expect(payload.length).toBeLessThanOrEqual(64);
    await addCharacter('攻撃色キャラ', payload);
    await sender.locator('#char-list .char', { hasText: '攻撃色キャラ' }).locator('[data-act="speak"]').click();
    await sender.locator('#chat-input').fill('悪意ある色でも本文表示'); await sender.locator('#chat-send').click();
    for (const page of [sender, peer]) {
      const text = page.locator('#chat-log .msg-text', { hasText: '悪意ある色でも本文表示' });
      await expect(text).toBeVisible();
      await expect(page.locator('#char-list .char', { hasText: '攻撃色キャラ' }).locator('.swatch')).toHaveCSS('background-image', 'none');
      await expect(text).toHaveCSS('background-image', 'none');
    }
    const obsText = obs.locator('#obs-messages .obs-text', { hasText: '悪意ある色でも本文表示' });
    await expect(obsText).toBeVisible(); await expect(obsText).toHaveCSS('background-image', 'none');
    await sender.locator('#char-list .char', { hasText: '攻撃色キャラ' }).locator('[data-act="piece"]').click();
    await expect(sender.locator('#map-board .map-obj.piece')).toBeVisible();
    await expect(sender.locator('#map-board .map-obj.piece')).toHaveCSS('background-image', 'none');

    const addPanel = async (name, color) => {
      await gm.locator('#btn-panel-add').click();
      await gm.locator('#ob-text').fill(name); await gm.locator('#ob-color').fill(color);
      await gm.locator('#ob-save').click();
      await expect(gm.locator('#map-board .map-obj.panel', { hasText: name })).toBeVisible();
      await expect(peer.locator('#map-board .map-obj.panel', { hasText: name })).toBeVisible();
      await expect(obs.locator('#obs-board .map-obj.panel', { hasText: name })).toBeVisible();
    };
    await addPanel('通常色パネル', '#3366cc');
    for (const page of [gm, peer]) await expect(page.locator('#map-board .map-obj.panel', { hasText: '通常色パネル' })).toHaveCSS('background-color', 'rgb(51, 102, 204)');
    await expect(obs.locator('#obs-board .map-obj.panel', { hasText: '通常色パネル' })).toHaveCSS('background-color', 'rgb(51, 102, 204)');
    await addPanel('攻撃色パネル', payload);
    for (const page of [gm, peer]) await expect(page.locator('#map-board .map-obj.panel', { hasText: '攻撃色パネル' })).toHaveCSS('background-image', 'none');
    await expect(obs.locator('#obs-board .map-obj.panel', { hasText: '攻撃色パネル' })).toHaveCSS('background-image', 'none');

    await gm.locator('#btn-map-settings').click();
    await gm.locator('#ms-gridcolor').fill(payload);
    await gm.locator('#ms-ok').click();
    for (const page of [gm, peer]) await expect(page.locator('#map-board .map-grid path')).toHaveAttribute('stroke', 'rgba(255,255,255,.4)');
    await expect(obs.locator('#obs-board .map-grid path')).toHaveAttribute('stroke', 'rgba(255,255,255,.4)');

    await expect.poll(() => beaconHits).toBe(0);
    expect(await sender.locator('#chat-log .msg-text', { hasText: '悪意ある色でも本文表示' }).textContent()).toContain('悪意ある色でも本文表示');
  } finally {
    for (const context of contexts) await context.close();
    await new Promise((resolve, reject) => beacon.close((error) => error ? reject(error) : resolve()));
  }
});
