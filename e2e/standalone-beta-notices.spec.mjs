// B2 前半: 公開設定の実サーバで snapshot・expiry event・画像制限を検証する。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import WebSocket from 'ws';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function startPublicServer() {
  const port = await freePort();
  const tsx = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsx, 'src/server/main.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, SERVER_PROFILE: 'public', HOST: '127.0.0.1', PORT: String(port), SERVE_CLIENT: 'false', ROOM_MAX_LIFETIME_MS: '60000', ROOM_EXPIRY_WARNING_MS: '55000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (s) => { output += s; });
  child.stderr.setEncoding('utf8').on('data', (s) => { output += s; });
  const baseURL = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`public test server exited (${child.exitCode}): ${output}`);
    try { if ((await fetch(baseURL)).status < 500) return { child, baseURL }; } catch { /* wait for listener */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error(`public test server did not start: ${output}`);
}

test('standalone B2: 公開設定で JPEG fallback・拒否理由・snapshot/room.expiring 予告', async ({ browser }) => {
  const { child, baseURL } = await startPublicServer();
  const context = await browser.newContext();
  let protocolSocket;
  try {
    const createdResponse = await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'B2通知', system: 'DiceBot' }) });
    expect(createdResponse.ok).toBe(true);
    const created = await createdResponse.json();
    const protocolMessages = [];
    protocolSocket = new WebSocket(`${baseURL.replace(/^http/, 'ws')}/api/rooms/${created.roomId}/ws?token=${encodeURIComponent(created.tokens.gm)}`);
    protocolSocket.on('message', (data) => { protocolMessages.push(JSON.parse(data.toString())); });
    await expect.poll(() => protocolMessages.find((message) => message.type === 'snapshot' && Number.isFinite(message.expiresAt))).toBeTruthy();
    const snapshot = protocolMessages.find((message) => message.type === 'snapshot' && Number.isFinite(message.expiresAt));
    const page = await context.newPage();
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        if (type === 'image/webp') return callback(null);
        return original.call(this, callback, type, quality);
      };
    });
    await page.goto(`${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens.gm })}`);
    await page.getByLabel('表示名').fill('B2 GM');
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
    await expect(page.locator('#expiry-warning')).toContainText(new Date(snapshot.expiresAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
    await expect(page.locator('#expiry-warning')).toContainText('終了前に');

    await page.locator('#btn-char-add').click();
    await page.locator('#char-name').fill('画像テスト');
    const upload = page.locator('#char-image-file');
    const uploadRequest = page.waitForRequest((request) => request.url().endsWith(`/api/rooms/${created.roomId}/images`) && request.method() === 'POST');
    await upload.setInputFiles({ name: 'tiny.png', mimeType: 'image/png', buffer: PNG });
    const sent = await uploadRequest;
    expect(sent.headers()['content-type']).toBe('image/jpeg');
    expect(sent.postDataBuffer()).not.toEqual(PNG);
    await expect(page.locator('dialog[open] img.avatar[data-hash]')).toBeVisible();

    const rejection = page.waitForResponse((response) => response.url().endsWith(`/api/rooms/${created.roomId}/images`) && response.request().method() === 'POST');
    await upload.setInputFiles({ name: 'rejected.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
    const rejected = await rejection;
    expect(rejected.status()).toBe(415);
    await expect(page.getByRole('alert')).toContainText('サーバで許可されていない画像形式です');

    await expect.poll(() => protocolMessages.find((message) => message.type === 'event' && message.event?.type === 'room.expiring'), { timeout: 20_000 }).toBeTruthy();
    const expiring = protocolMessages.find((message) => message.type === 'event' && message.event?.type === 'room.expiring');
    expect(Number.isFinite(expiring.event.expiresAt)).toBe(true);
    await expect(page.locator('#expiry-warning')).toContainText(new Date(expiring.event.expiresAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
    await expect(page.locator('#expiry-warning')).toContainText('終了前に');
  } finally {
    await context.close();
    protocolSocket.close();
    if (child.exitCode === null) child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
  }
});
