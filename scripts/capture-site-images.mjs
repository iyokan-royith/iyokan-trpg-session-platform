// 紹介ページ用の画像を作る: node scripts/capture-site-images.mjs [出力先ディレクトリ]
// 付属クライアントでデモの部屋を作り（マップ・駒・チャット・ダイス結果）、その画面を
//   site/assets/screenshot.png（紹介ページの画面写真 1280x800）
//   site/assets/og.png（OGP / X カード 1200x630。画面にタイトルを重ねたもの）
// として書き出す。素材（マップ背景・キャラ画像）はこのファイル内の SVG で、外部の画像は使わない。
// 写るのは画面の中身だけ（ブラウザのアドレス欄は写らない）。招待リンクや接続先の URL は画像に入らない。
// CI では実行しない。生成した PNG をコミットする。
import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.argv[2] ?? join(root, 'site/assets'));

async function freePort() {
  const s = net.createServer();
  await new Promise((r, j) => s.listen(0, '127.0.0.1', r).once('error', j));
  const { port } = s.address();
  await new Promise((r, j) => s.close((e) => (e ? j(e) : r())));
  return port;
}

// ---- 自作の素材 ----
const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);
// 20x12 マス（1 マス 60px）の洋館の書斎
const mapBg = svg(1200, 720, `
<rect width="1200" height="720" fill="#5b4333"/>
${Array.from({ length: 24 }, (_, i) => `<rect x="${i * 50}" y="0" width="48" height="720" fill="${i % 2 ? '#664a38' : '#5e4535'}"/>`).join('')}
<rect x="0" y="0" width="1200" height="120" fill="#2f2420"/>
${Array.from({ length: 10 }, (_, i) => `<rect x="${20 + i * 118}" y="14" width="102" height="92" rx="4" fill="#4a3528"/><rect x="${28 + i * 118}" y="22" width="86" height="20" fill="${['#7a2e2e', '#2e5a7a', '#6a7a2e', '#7a5a2e'][i % 4]}"/><rect x="${28 + i * 118}" y="48" width="86" height="20" fill="${['#2e5a7a', '#7a2e2e', '#7a5a2e', '#6a7a2e'][i % 4]}"/><rect x="${28 + i * 118}" y="74" width="86" height="20" fill="${['#6a7a2e', '#7a5a2e', '#2e5a7a', '#7a2e2e'][i % 4]}"/>`).join('')}
<rect x="420" y="300" width="360" height="150" rx="14" fill="#3b2a1f" stroke="#241a13" stroke-width="6"/>
<rect x="440" y="318" width="320" height="114" rx="8" fill="#7d3b3b"/>
<circle cx="500" cy="375" r="16" fill="#e9d8a6"/><circle cx="700" cy="375" r="16" fill="#e9d8a6"/>
<rect x="60" y="540" width="200" height="120" rx="10" fill="#37507a" stroke="#22344f" stroke-width="5"/>
<rect x="900" y="520" width="240" height="140" rx="10" fill="#3d6b4d" stroke="#264532" stroke-width="5"/>
<circle cx="1050" cy="250" r="46" fill="#2b2b2b"/><circle cx="1050" cy="250" r="30" fill="#c0612b"/>
<rect x="540" y="690" width="120" height="30" fill="#241a13"/>
`);
const avatar = (bg, hair) => svg(128, 128, `<rect width="128" height="128" fill="${bg}"/><circle cx="64" cy="58" r="30" fill="#f1d3b3"/><path d="M32 56 Q64 6 96 56 Q64 36 32 56Z" fill="${hair}"/><circle cx="53" cy="62" r="4" fill="#222"/><circle cx="75" cy="62" r="4" fill="#222"/><path d="M52 78 Q64 88 76 78" stroke="#222" stroke-width="3" fill="none"/><path d="M20 128 Q64 82 108 128Z" fill="${hair}"/>`);

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), 'src/server/main.ts'], {
  cwd: root,
  env: { ...process.env, SERVER_PROFILE: 'selfhost', HOST: '127.0.0.1', PORT: String(port) },
  stdio: 'ignore',
});
let browser;
try {
  for (let i = 0; ; i++) {
    if (server.exitCode !== null) throw new Error('server exited before startup');
    try { if ((await fetch(`${base}/api/systems`)).ok) break; } catch { /* retry */ }
    if (i > 300) throw new Error('server startup timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
  const created = await (await fetch(`${base}/api/rooms`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '洋館の書斎', system: 'Cthulhu7th' }),
  })).json();

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/?${new URLSearchParams({ server: base, room: created.roomId, token: created.tokens.gm })}`);
  await page.getByLabel('表示名').fill('GM');
  await page.getByRole('button', { name: '入室' }).click();
  await page.locator('#conn-status').filter({ hasText: '接続済み' }).waitFor();

  // マップ
  await page.locator('#btn-map-settings').click();
  await page.locator('#ms-width').fill('20');
  await page.locator('#ms-height').fill('12');
  await page.locator('#ms-gridsize').fill('60');
  await page.locator('#ms-gridcolor').fill('#f2e6c9');
  await page.locator('[data-pick-of="foreground"] [data-pick="file"]').setInputFiles({ name: 'study.svg', mimeType: 'image/svg+xml', buffer: mapBg });
  await page.locator('[data-pick-of="foreground"] img').waitFor();
  await page.locator('#ms-ok').click();
  await page.locator('dialog[open]').waitFor({ state: 'detached' });

  // キャラクターと駒
  const cast = [
    { name: 'ミナ', color: '#cc3333', hp: [9, 11], bg: '#e7b8b8', hair: '#5a2a2a', x: 6, y: 4 },
    { name: 'ケン', color: '#2457c5', hp: [12, 14], bg: '#b8cbe7', hair: '#2a3a5a', x: 8, y: 7 },
    { name: '館の主', color: '#6b3fa0', hp: [30, 30], bg: '#cdb8e7', hair: '#3a2a5a', x: 14, y: 4 },
  ];
  for (const c of cast) {
    await page.locator('#btn-char-add').click();
    await page.locator('#char-name').fill(c.name);
    await page.locator('#char-color-text').fill(c.color);
    await page.locator('dialog[open] [data-add="status"]').click();
    await page.getByLabel('status1のラベル').fill('HP');
    await page.getByLabel('status1の値').fill(String(c.hp[0]));
    await page.getByLabel('status1の最大値').fill(String(c.hp[1]));
    await page.locator('#char-image-file').setInputFiles({ name: 'face.svg', mimeType: 'image/svg+xml', buffer: avatar(c.bg, c.hair) });
    await page.locator('dialog[open] img.avatar[data-hash]').waitFor();
    await page.locator('#char-save').click();
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    const card = page.locator('#char-list .char', { hasText: c.name });
    await card.locator('[data-act="piece"]').click();
    const piece = page.locator('#map-board .map-obj.piece', { hasText: c.name });
    await piece.waitFor();
    await piece.dblclick();
    await page.locator('#ob-x').fill(String(c.x));
    await page.locator('#ob-y').fill(String(c.y));
    await page.locator('#ob-save').click();
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
  }

  // チャットとダイス
  const say = async (speaker, text) => {
    if (speaker) await page.locator('#chat-speaker').selectOption({ label: speaker });
    await page.locator('#chat-input').fill(text);
    await page.locator('#chat-send').click();
    await page.locator('#chat-log .msg').filter({ hasText: text.replace(/<=.*/, '') }).last().waitFor();
  };
  const speakers = await page.locator('#chat-speaker option').allTextContents();
  const pick = (name) => speakers.find((s) => s.includes(name));
  await say(null, '夜の書斎です。机の上に古い日記が開いたままになっています。');
  await say(pick('ミナ'), '日記を調べます。CC<=60 【図書館】');
  await say(pick('ケン'), '背後の扉を警戒するよ。CC<=50 【聞き耳】');
  await say(pick('ミナ'), '1d3');
  await page.locator('#chat-log').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.getByText('控え: 保存済み').first().waitFor({ timeout: 15000 }).catch(() => {});
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); document.querySelectorAll('*').forEach((el) => { if (el.scrollTop && el.id !== 'chat-log') el.scrollTop = 0; }); });
  await page.waitForTimeout(600);
  if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);

  await mkdir(outDir, { recursive: true });
  const shot = await page.screenshot({ type: 'png' });
  await writeFile(join(outDir, 'screenshot.png'), shot);

  // OGP: 画面に帯を重ねてタイトルを載せる（1200x630）
  const og = await context.newPage();
  await og.setViewportSize({ width: 1200, height: 630 });
  await og.setContent(`<!doctype html><meta charset="utf-8"><style>
    body{margin:0;width:1200px;height:630px;position:relative;overflow:hidden;font-family:"Yu Gothic UI","Hiragino Sans","Noto Sans CJK JP",system-ui,sans-serif;background:#17181b}
    img{position:absolute;right:-40px;top:90px;width:720px;border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.55);border:1px solid #3a3d44}
    .shade{position:absolute;inset:0;background:linear-gradient(90deg,#17181b 0,#17181b 40%,rgba(23,24,27,0) 44%)}
    .t{position:absolute;left:64px;top:170px;width:520px;color:#fff}
    h1{margin:0;font-size:64px;line-height:1.2;letter-spacing:.02em}
    p{margin:26px 0 0;font-size:30px;line-height:1.55;color:#d8e2ff}
    .tag{position:absolute;left:64px;bottom:48px;font-size:22px;color:#9fb8f2}
  </style><img src="data:image/png;base64,${shot.toString('base64')}" alt=""><div class="shade"></div>
  <div class="t"><h1>TRPG<br>セッション基盤</h1><p>招待リンクを配るだけで、<br>ブラウザで卓が開く。</p></div>
  <div class="tag">アカウント登録なし ・ BCDice 対応 ・ オープンソース</div>`);
  await og.waitForLoadState('load');
  await writeFile(join(outDir, 'og.png'), await og.screenshot({ type: 'png' }));
  console.log(`wrote ${join(outDir, 'screenshot.png')} and ${join(outDir, 'og.png')}`);
} finally {
  await browser?.close();
  if (server.exitCode === null) server.kill();
}
