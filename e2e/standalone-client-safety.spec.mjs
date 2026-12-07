// 単独クライアント（clients/standalone/index.html）の軽微な安全対策: B-02 例外文言にトークンを出さない / B-03 ?server= は確認してから /
// B-05 referrer 方針 / B-07 OBS 用 URL に GM・PL のトークンを入れたときの警告。file:// で開く（サーバは playwright.config.mjs の実サーバ）。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;
const SECRET = 'SECRET-TOKEN-0123456789';

async function newPage(browser, { init } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  if (init) await page.addInitScript(init.fn, init.arg);
  return { ctx, page, requests };
}

test('B-03: ?server= は、同一オリジン・保存済みの値以外は確認してから通信・保存する', async ({ browser, baseURL }) => {
  const q = `${clientFile}?${new URLSearchParams({ server: baseURL })}`;
  // 1. 初見の別オリジン: 確認が出て、承認前は通信も保存もしない
  const a = await newPage(browser);
  try {
    await a.page.goto(q);
    const box = a.page.locator('#server-confirm');
    await expect(box).toBeVisible();
    await expect(box).toContainText('このサーバに接続します');
    await expect(box).toContainText(new URL(baseURL).host);
    await a.page.waitForTimeout(500);
    expect(a.requests.filter((u) => u.startsWith(baseURL))).toEqual([]);
    expect(await a.page.evaluate(() => localStorage.getItem('standalone.server'))).toBeNull();
    // 確認の間は、部屋の作成を押しても承認前の値へは送られない（入力欄は保存済み／既定の値のまま）
    expect(await a.page.locator('#server-input').inputValue()).not.toBe(baseURL);
    // 2. 接続する → 通信し、保存する
    await a.page.locator('[data-server-confirm="ok"]').click();
    await expect(box).toBeHidden();
    await expect(a.page.locator('#server-status')).toContainText('接続できました');
    expect(a.requests.some((u) => u.startsWith(`${baseURL}/api/systems`))).toBe(true);
    expect(await a.page.evaluate(() => localStorage.getItem('standalone.server'))).toBe(baseURL);
    expect(await a.page.locator('#server-input').inputValue()).toBe(baseURL);
  } finally { await a.ctx.close(); }

  // 3. やめる → 通信も保存もしないまま
  const b = await newPage(browser);
  try {
    await b.page.goto(q);
    await expect(b.page.locator('#server-confirm')).toBeVisible();
    await b.page.locator('[data-server-confirm="cancel"]').click();
    await expect(b.page.locator('#server-confirm')).toBeHidden();
    await b.page.waitForTimeout(500);
    expect(b.requests.filter((u) => u.startsWith(baseURL))).toEqual([]);
    expect(await b.page.evaluate(() => localStorage.getItem('standalone.server'))).toBeNull();
    expect(await b.page.locator('#server-input').inputValue()).not.toBe(baseURL);
  } finally { await b.ctx.close(); }

  // 4. すでに保存済みの接続先と同じ値: 確認なしで接続する
  const c = await newPage(browser, { init: { fn: (v) => { if (!localStorage.getItem('standalone.server')) localStorage.setItem('standalone.server', v); }, arg: baseURL } });
  try {
    await c.page.goto(q);
    await expect(c.page.locator('#server-status')).toContainText('接続できました');
    await expect(c.page.locator('#server-confirm')).toBeHidden();
  } finally { await c.ctx.close(); }

  // 5. ページを配信したサーバと同一オリジン: 確認なしで接続する
  const d = await newPage(browser);
  try {
    await d.page.goto(`${baseURL}/?${new URLSearchParams({ server: baseURL })}`);
    await expect(d.page.locator('#server-status')).toContainText('接続できました');
    await expect(d.page.locator('#server-confirm')).toBeHidden();
  } finally { await d.ctx.close(); }
});

test('B-02: WebSocket 構築の例外にトークン入り URL が載っても、通常画面にも OBS 表示にも出さない', async ({ browser, baseURL }) => {
  // 一部のブラウザは SyntaxError の message に接続先 URL を入れる。それを模す
  const init = { fn: () => { window.WebSocket = class { constructor(url) { throw new SyntaxError(`Failed to construct 'WebSocket': The URL '${url}' is invalid.`); } }; } };
  const a = await newPage(browser, init ? { init } : {});
  try {
    await a.page.goto(`${clientFile}?${new URLSearchParams({ server: baseURL, room: 'r1', token: SECRET })}`);
    await a.page.getByLabel('表示名').fill('試験');
    await a.page.getByRole('button', { name: '入室' }).click();
    await expect(a.page.locator('#global-error')).toBeVisible();
    await expect(a.page.locator('#global-error')).toContainText('接続を開始できません');
    expect(await a.page.locator('#global-error').textContent()).not.toContain(SECRET);
    expect(await a.page.locator('body').innerText()).not.toContain(SECRET);
  } finally { await a.ctx.close(); }
  const b = await newPage(browser, { init });
  try {
    await b.page.goto(`${clientFile}?${new URLSearchParams({ view: 'obs', server: baseURL, room: 'r1', token: SECRET })}`);
    await expect(b.page.locator('#obs-status')).toContainText('接続');
    await b.page.waitForTimeout(300);
    expect(await b.page.locator('#obs-status').textContent()).not.toContain(SECRET);
    expect(await b.page.locator('body').innerText()).not.toContain(SECRET);
  } finally { await b.ctx.close(); }
});

test('B-05: index.html は Referrer を送らない方針を持つ', async ({ browser }) => {
  const a = await newPage(browser);
  try {
    await a.page.goto(clientFile);
    await expect(a.page.locator('head meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  } finally { await a.ctx.close(); }
});

test('B-07: OBS 用 URL に GM・PL のトークンを入れると警告し（拒否はしない）、観戦トークンなら出さない', async ({ browser, baseURL }) => {
  const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '警告', system: 'DiceBot' }) })).json();
  const url = (role) => `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens[role] })}`;
  const a = await newPage(browser);
  try {
    await a.page.goto(url('gm'));
    await a.page.getByLabel('表示名').fill('GM太郎');
    await a.page.getByRole('button', { name: '入室' }).click();
    await expect(a.page.locator('#conn-status')).toHaveText('接続済み');
    await a.page.locator('#btn-backup').click();
    const warn = a.page.locator('dialog [data-obs="warning"]');
    const tok = a.page.locator('dialog [data-obs="token"]');
    await expect(warn).toBeHidden();
    await tok.fill(url('spectator'));
    await expect(warn).toBeHidden();
    // 自分の GM トークン（招待リンクの形でも、トークンそのものでも）
    await tok.fill(url('gm'));
    await expect(warn).toBeVisible();
    await expect(warn).toContainText('GM/PL');
    await expect(a.page.locator('dialog [data-obs="url"]')).toHaveValue(new RegExp(`token=${created.tokens.gm}`)); // 拒否はしない
    await tok.fill(created.tokens.spectator);
    await expect(warn).toBeHidden();
    await tok.fill(created.tokens.gm);
    await expect(warn).toBeVisible();
  } finally { await a.ctx.close(); }
});
