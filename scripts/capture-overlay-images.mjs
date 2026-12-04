// 配信オーバーレイの見本の写真を作る: node scripts/capture-overlay-images.mjs [出力先ディレクトリ]
// ローカルサーバにデモの部屋を作り（キャラクター・顔画像・発言・ダイス・秘話・シークレットダイス）、
// 各見本（clients/examples/overlay-*.html）を観戦トークンで実際に接続して、自作の背景の上に重ねた 1920x1080 を
//   overlay-subtitle / overlay-status / overlay-novel の JPEG として書き出す。
// 素材（背景・顔画像）はこのファイル内の SVG で、外部の画像は使わない。URL・トークンは画像に写らない（ブラウザの枠なし）。
// 秘話の本文とシークレットダイスの中身が画面（DOM）に無いことも確かめ、あれば失敗する。CI では実行しない。生成物をコミットする。
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import WebSocket from 'ws';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.argv[2] ?? join(root, 'clients/examples/images'));
const NAMES = ['overlay-subtitle', 'overlay-status', 'overlay-novel'];
const WHISPER = 'WHISPER-BODY-DO-NOT-SHOW', SECRET_LABEL = 'SECRET-LABEL-DO-NOT-SHOW';

async function freePort() {
  const s = net.createServer();
  await new Promise((r, j) => s.listen(0, '127.0.0.1', r).once('error', j));
  const { port } = s.address();
  await new Promise((r, j) => s.close((e) => (e ? j(e) : r())));
  return port;
}

// ---- 自作の素材 ----
const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);
// 夜の書斎（ゲーム画面を模した背景）
const books = (x0, n) => Array.from({ length: n }, (_, i) => `<rect x="${x0 + i * 26}" y="${0}" width="22" height="${70 + (i * 37) % 40}" fill="${['#7a2e2e', '#2e5a7a', '#6a7a2e', '#7a5a2e', '#4a2e6a'][i % 5]}"/>`).join('');
const shelf = (x, y) => `<g transform="translate(${x} ${y})"><rect width="360" height="620" fill="#2a1d15"/>${[0, 1, 2, 3, 4].map((r) => `<g transform="translate(14 ${r * 120 + 36})">${books(0, 12)}<rect y="${84 + 8}" width="330" height="8" fill="#4a3426"/></g>`).join('')}</g>`;
const backdrop = svg(1920, 1080, `
<defs><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b2338"/><stop offset="1" stop-color="#3a2c3a"/></linearGradient>
<radialGradient id="l" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffd28a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd28a" stop-opacity="0"/></radialGradient></defs>
<rect width="1920" height="1080" fill="url(#w)"/>
<rect x="0" y="760" width="1920" height="320" fill="#4a3427"/>
${Array.from({ length: 20 }, (_, i) => `<rect x="${i * 100}" y="760" width="96" height="320" fill="${i % 2 ? '#52392b' : '#4a3427'}"/>`).join('')}
${shelf(60, 120)}${shelf(1500, 120)}
<rect x="760" y="150" width="400" height="430" rx="12" fill="#10192b" stroke="#4a3426" stroke-width="14"/>
<circle cx="1010" cy="300" r="62" fill="#f4efd6"/><circle cx="1040" cy="282" r="56" fill="#10192b"/>
<path d="M760 580 L1160 150 M960 150 V580" stroke="#4a3426" stroke-width="8" fill="none" opacity=".0"/>
<rect x="960" y="150" width="8" height="430" fill="#4a3426"/><rect x="760" y="360" width="400" height="8" fill="#4a3426"/>
<ellipse cx="960" cy="800" rx="520" ry="110" fill="#6a2f35"/><ellipse cx="960" cy="800" rx="470" ry="88" fill="none" stroke="#c9a15a" stroke-width="5"/>
<rect x="640" y="600" width="640" height="150" rx="14" fill="#3b2a1f" stroke="#241a13" stroke-width="8"/>
<rect x="670" y="740" width="30" height="130" fill="#2a1d15"/><rect x="1220" y="740" width="30" height="130" fill="#2a1d15"/>
<rect x="900" y="560" width="120" height="40" rx="6" fill="#7d3b3b"/><rect x="1060" y="574" width="120" height="26" rx="4" fill="#e9d8a6"/>
<circle cx="760" cy="520" r="200" fill="url(#l)"/><rect x="752" y="520" width="16" height="80" fill="#8a6a3a"/><path d="M720 520 H800 L784 468 H736Z" fill="#d9a441"/>
<rect width="1920" height="1080" fill="#000" opacity=".18"/>`);
// 顔画像（縦長のバストアップ。透過。status の小さなアイコンは上寄せで切り出される）
const portrait = ({ hair, cloth, skin = '#f6d9bd', long = true }) => svg(480, 640, `
${long ? `<path d="M110 250 Q110 60 240 60 Q370 60 370 250 L400 470 L80 470Z" fill="${hair}"/>` : ''}
<path d="M30 640 Q40 430 170 400 L310 400 Q440 430 450 640Z" fill="${cloth}"/>
<path d="M200 380 H280 V430 Q240 470 200 430Z" fill="${skin}"/>
<ellipse cx="240" cy="235" rx="112" ry="132" fill="${skin}"/>
<path d="M120 235 Q112 80 240 78 Q368 80 360 235 Q330 150 250 140 Q170 150 120 235Z" fill="${hair}"/>
<ellipse cx="198" cy="250" rx="19" ry="25" fill="#fff"/><ellipse cx="282" cy="250" rx="19" ry="25" fill="#fff"/>
<circle cx="200" cy="254" r="13" fill="#2b3a55"/><circle cx="284" cy="254" r="13" fill="#2b3a55"/>
<circle cx="204" cy="248" r="4" fill="#fff"/><circle cx="288" cy="248" r="4" fill="#fff"/>
<path d="M214 322 Q240 340 266 322" stroke="#8a4a4a" stroke-width="6" fill="none" stroke-linecap="round"/>
<ellipse cx="170" cy="300" rx="20" ry="10" fill="#f2a6a0" opacity=".5"/><ellipse cx="310" cy="300" rx="20" ry="10" fill="#f2a6a0" opacity=".5"/>`);
const CAST = [
  { name: 'ミナ', color: '#e0566a', hp: [9, 11], san: [58, 65], img: portrait({ hair: '#5a2a2a', cloth: '#b83b4d' }) },
  { name: 'ケン', color: '#5b8def', hp: [12, 14], san: [47, 50], img: portrait({ hair: '#26385e', cloth: '#2f4d86', long: false }) },
  { name: '館の主', color: '#a77be0', hp: [30, 30], san: [80, 80], img: portrait({ hair: '#d8d8e6', cloth: '#5a3d8a', skin: '#e8d2c4' }) },
];

// ---- ローカルサーバと部屋 ----
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), 'src/server/main.ts'], {
  cwd: root, env: { ...process.env, SERVER_PROFILE: 'selfhost', HOST: '127.0.0.1', PORT: String(port) }, stdio: 'ignore',
});

function client(roomId, token, name) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/${roomId}/ws?${new URLSearchParams({ token, name })}`);
  const c = { ws, replies: new Map(), n: 0, events: [] };
  c.ready = new Promise((resolve, reject) => {
    ws.on('error', reject);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'snapshot') { c.self = m.self; c.tab = m.state.tabs[0].id; resolve(); }
      else if (m.type === 'event') c.events.push(m.event);
      else if (m.type === 'reply') c.replies.get(m.reqId)?.(m);
    });
  });
  c.send = (msg) => new Promise((resolve, reject) => {
    const reqId = `r${++c.n}`;
    c.replies.set(reqId, (r) => (r.ok ? resolve(r.result) : reject(new Error(r.error.message))));
    ws.send(JSON.stringify({ ...msg, reqId }));
  });
  return c;
}

async function makeRoom() {
  const created = await (await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '洋館の書斎', system: 'Cthulhu7th' }) })).json();
  const { roomId, tokens } = created;
  const gm = client(roomId, tokens.gm, 'GM'), pl = client(roomId, tokens.pl, 'PL');
  await Promise.all([gm.ready, pl.ready]);
  const ids = {};
  for (const c of CAST) {
    const up = await fetch(`${base}/api/rooms/${roomId}/images`, { method: 'POST', headers: { authorization: `Bearer ${tokens.gm}`, 'content-type': 'image/svg+xml' }, body: c.img });
    const { hash } = await up.json();
    ids[c.name] = (await gm.send({ type: 'character.add', character: { name: c.name, color: c.color, image: hash, status: [{ label: 'HP', value: c.hp[0], max: c.hp[1] }, { label: 'SAN', value: c.san[0], max: c.san[1] }] } })).id;
  }
  const say = (who, text, extra = {}) => (who === 'GM' ? gm : pl).send({ type: 'chat.send', tabId: gm.tab, speaker: who === 'GM' ? { kind: 'player', name: 'GM' } : { kind: 'character', name: who, characterId: ids[who] }, text, ...extra });
  return { roomId, tokens, gm, pl, ids, say, close: () => { gm.ws.close(); pl.ws.close(); } };
}

// 絵の組み立て: 背景 + 見本（iframe。背景透明）。見本の URL（トークン入り）はページの中だけにあり、画像には写らない
const composite = (src) => `<!doctype html><meta charset="utf-8"><body style="margin:0;width:1920px;height:1080px;position:relative;overflow:hidden;background:#000"><img src="/bg.svg" style="position:absolute;inset:0"><iframe src="${src}" style="position:absolute;inset:0;width:1920px;height:1080px;border:0;background:transparent"></iframe>`;
const web = http.createServer(async (req, res) => {
  const url = new URL(req.url, base);
  if (url.pathname === '/bg.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml' }); res.end(backdrop); return; }
  if (url.pathname === '/frame') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(composite(`/o/${url.searchParams.get('name')}.html?${url.searchParams.get('q')}`)); return; }
  const m = url.pathname.match(/^\/o\/(overlay-[a-z]+)\.html$/);
  if (m && NAMES.includes(m[1])) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(await readFile(join(root, 'clients/examples', `${m[1]}.html`))); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const webBase = `http://127.0.0.1:${web.address().port}`;

let browser;
try {
  for (let i = 0; ; i++) {
    if (server.exitCode !== null) throw new Error('server exited before startup');
    try { if ((await fetch(`${base}/api/systems`)).ok) break; } catch { /* retry */ }
    if (i > 300) throw new Error('server startup timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch();
  await mkdir(outDir, { recursive: true });

  for (const name of NAMES) {
    // ダイスの出目は乱数なので、見せたい結果（ミナ成功・ケン失敗）にならなければ部屋を作り直す
    for (let attempt = 1; ; attempt++) {
      if (attempt > 12) throw new Error(`${name}: could not get the intended dice outcomes`);
      const r = await makeRoom();
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const logs = [];
      page.on('console', (m) => logs.push(m.text()));
      page.on('pageerror', (e) => logs.push(String(e)));
      try {
        // 履歴: 描写・ダイス・秘話・シークレットダイス、そしてミナの HP の変化
        await r.say('GM', '夜の書斎です。机の上に古い日記が開いたままになっています。');
        await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'player', name: 'PL' }, text: WHISPER, to: [r.gm.self.id] });
        await r.say('GM', `CC<=70 【${SECRET_LABEL}】`, { secret: true });
        await r.gm.send({ type: 'character.update', id: r.ids['ミナ'], patch: { status: [{ label: 'HP', value: 7, max: 11 }, { label: 'SAN', value: 58, max: 65 }] } });
        if (name !== 'overlay-subtitle') { // 字幕は接続後に届いたものだけを出すので、履歴は status / novel だけに入れる
          await r.say('ミナ', '日記を調べます。', {});
          await r.say('ミナ', 'CC<=85 【図書館】');
          await r.say('ケン', '背後の扉を警戒するよ。');
          await r.say('ケン', 'CC<=15 【聞き耳】');
          await r.say('GM', `CC<=70 【${SECRET_LABEL}】`, { secret: true });
        }
        const q = new URLSearchParams({ server: base, room: r.roomId, token: r.tokens.spectator, name: '配信' });
        await page.goto(`${webBase}/frame?${new URLSearchParams({ name, q: q.toString() })}`);
        const f = page.frameLocator('iframe');
        await f.locator('body').waitFor();
        await page.waitForTimeout(1200); // 接続（snapshot）を待つ

        if (name === 'overlay-subtitle') {
          await r.say('ミナ', '日記を調べます。');
          await r.say('ミナ', 'CC<=85 【図書館】');
          await r.say('ケン', 'CC<=15 【聞き耳】');
          await r.say('GM', `CC<=70 【${SECRET_LABEL}】`, { secret: true });
          await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'player', name: 'PL' }, text: WHISPER, to: [r.gm.self.id] });
          await f.locator('#app .line').nth(3).waitFor();
        } else if (name === 'overlay-novel') {
          await r.say('ミナ', 'これは……日記の最後のページに、私たちの名前が書いてあります。');
          await f.locator('#text').filter({ hasText: '私たちの名前が書いてあります。' }).waitFor({ timeout: 15000 });
        } else {
          await f.locator('.card').first().waitFor();
        }
        await page.waitForTimeout(500);

        // 見せたい出目か（status / novel は履歴の最後のダイスで確かめる）
        const dice = [...r.gm.events, ...[]].filter((e) => e.type === 'chat.message' && e.message.dice && !e.message.secret).map((e) => e.message);
        const rolled = dice.length >= 2 ? dice.slice(-2) : [];
        const intended = name === 'overlay-novel' || (rolled.length === 2 && rolled[0].dice.success && !rolled[0].dice.fumble && rolled[1].dice.failure);
        if (!intended) { console.log(`${name}: retry (${attempt})`); continue; }

        // 秘話の本文・シークレットの中身が DOM のどこにも無いこと、トークンが画面・コンソールに無いこと
        const frame = page.frames().find((x) => x !== page.mainFrame());
        const dom = await frame.evaluate(() => document.documentElement.outerHTML);
        const secretResults = [...r.gm.events].filter((e) => e.type === 'chat.message' && e.message.secret).map((e) => e.message.dice.result);
        for (const s of [WHISPER, SECRET_LABEL, ...secretResults]) if (dom.includes(s)) throw new Error(`${name}: secret leaked into the DOM: ${s}`);
        for (const t of Object.values(r.tokens)) if ((await frame.evaluate(() => document.documentElement.textContent)).includes(t) || logs.join('\n').includes(t)) throw new Error(`${name}: token visible`);
        if (logs.some((l) => /error/i.test(l))) throw new Error(`${name}: console errors: ${logs.join('; ')}`);

        const file = join(outDir, `${name}.jpg`);
        await writeFile(file, await page.screenshot({ type: 'jpeg', quality: 88 }));
        console.log(`wrote ${file}`);
        break;
      } finally {
        r.close();
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  web.close();
  if (server.exitCode === null) server.kill();
}
