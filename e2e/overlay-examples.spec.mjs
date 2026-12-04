// 配信用オーバーレイの見本（clients/examples/overlay-*.html）の E2E。
// OBS と同じく file:// で開き、観戦トークンで実サーバへ接続する。GM / PL は ws で発言・ダイス・キャラの値変更を行う。
// 確かめること: 表示・値の即時反映・秘話とシークレットの中身が DOM に出ない・HTML/CSS 注入が効かない・
// トークンがコンソールに出ない・部屋の削除で終了表示・資格エラーの表示・3 ファイルの共通部が同一。
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { root, freePort, buildPages, startPages } from './pages-helpers.mjs';

const FILES = ['overlay-subtitle', 'overlay-status', 'overlay-novel'];
const fileUrl = (name) => pathToFileURL(join(root, 'clients/examples', `${name}.html`)).href;
const ADMIN_KEY = randomBytes(24).toString('hex');
// 1x1 の PNG（selfhost の既定は PNG を受け付ける）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let base; let server;
test.beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), 'src/server/main.ts'], {
    cwd: root, stdio: 'ignore', env: { ...process.env, SERVER_PROFILE: 'selfhost', HOST: '127.0.0.1', PORT: String(port), ADMIN_KEY },
  });
  for (let i = 0; ; i++) {
    if (server.exitCode !== null) throw new Error('server exited before startup');
    try { if ((await fetch(`${base}/api/systems`)).ok) break; } catch { /* retry */ }
    if (i > 300) throw new Error('server startup timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
});
test.afterAll(() => { server?.kill(); });

function client(roomId, token, name) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/${roomId}/ws?${new URLSearchParams({ token, name })}`);
  const c = { ws, events: [], replies: new Map(), n: 0 };
  c.ready = new Promise((resolve, reject) => {
    ws.on('error', reject);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'snapshot') { c.self = m.self; c.tab = m.state.tabs[0].id; resolve(); }
      else if (m.type === 'event') c.events.push(m.event);
      else if (m.type === 'reply') c.replies.get(m.reqId)?.(m);
    });
  });
  // reply は event より先に届くので、イベントは届くまで待つ
  c.waitEvent = async (pred) => { for (let i = 0; i < 100; i++) { const e = c.events.findLast(pred); if (e) return e; await new Promise((r) => setTimeout(r, 50)); } throw new Error('event timeout'); };
  c.send = (msg) => new Promise((resolve, reject) => {
    const reqId = `r${++c.n}`;
    c.replies.set(reqId, (r) => (r.ok ? resolve(r.result) : reject(new Error(r.error.message))));
    ws.send(JSON.stringify({ ...msg, reqId }));
  });
  return c;
}

async function newRoom() {
  const created = await (await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'overlay', system: 'Cthulhu7th' }) })).json();
  const { roomId, tokens } = created;
  const gm = client(roomId, tokens.gm, 'GM'); const pl = client(roomId, tokens.pl, 'PL');
  await Promise.all([gm.ready, pl.ready]);
  const up = await fetch(`${base}/api/rooms/${roomId}/images`, { method: 'POST', headers: { authorization: `Bearer ${tokens.gm}`, 'content-type': 'image/png' }, body: PNG });
  const { hash } = await up.json();
  return { roomId, tokens, gm, pl, hash, close: () => { gm.ws.close(); pl.ws.close(); } };
}

const overlayUrl = (name, r, token = r.tokens.spectator) => `${fileUrl(name)}?${new URLSearchParams({ server: base, room: r.roomId, token })}`;
// 画面（title・属性・文字を含む HTML 全体）に出た内容を、変化のたびにすべて記録する。表示が移り変わる途中の秘密も拾うため
const RECORD = () => {
  window.__seen = [];
  const rec = () => window.__seen.push(document.title + '\n' + document.documentElement.outerHTML + '\n' + document.documentElement.textContent);
  new MutationObserver(rec).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  document.addEventListener('DOMContentLoaded', rec);
};
async function open(context, url, logs) {
  const page = await context.newPage();
  await page.addInitScript(RECORD);
  page.on('console', (m) => logs.push(m.text()));
  page.on('pageerror', (e) => logs.push(String(e)));
  await page.goto(url);
  return page;
}

// 接続後に画像を上げ、その画像つきのキャラを足す（state.images は更新されない）。顔が表示されることを確かめる
async function lateImage(r, page, selector, speak = false) {
  const body = Buffer.concat([PNG, Buffer.from('late-' + Date.now())]);
  const up = await fetch(`${base}/api/rooms/${r.roomId}/images`, { method: 'POST', headers: { authorization: `Bearer ${r.tokens.gm}`, 'content-type': 'image/png' }, body });
  const { hash } = await up.json();
  const c = await r.gm.send({ type: 'character.add', character: { name: 'LateA', image: hash, status: [{ label: 'HP', value: 1, max: 2 }] } });
  if (speak) await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'LateA', characterId: c.id }, text: '遅れて来た顔' });
  await expect.poll(() => page.locator(selector).evaluate((i) => i.complete && i.naturalWidth > 0, undefined, { timeout: 1000 }).catch(() => false)).toBe(true);
}

for (const name of FILES) {
  test(`${name}: 表示・値の反映・マスク・注入対策・トークン非表示・部屋の終了`, async ({ browser }) => {
    const r = await newRoom();
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const logs = [];
    try {
      // キャラクター（顔画像つき・HP つき）。名前と色に注入文字列を含むキャラも置く
      const mina = await r.gm.send({ type: 'character.add', character: { name: 'ミナ', color: '#cc3333', image: r.hash, status: [{ label: 'HP', value: 9, max: 11 }] } });
      await r.gm.send({ type: 'character.add', character: { name: '<img src=x onerror="window.__pwn=1">', color: 'red;background:url(http://127.0.0.1:9/leak)', status: [{ label: 'HP', value: 3, max: 10 }] } });
      // シークレットのダイスは公開のダイス（<=100）と別のコマンドにする。結果の文字列が偶然一致して誤検知しないように
      // 履歴（snapshot 経由）: 秘話・message.secret・dice.secret のみ・秘話つきシークレットを、オーバーレイを開く前に入れる。最後は秘話にする
      await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: 'GM' }, text: '1d100<=99 【HIST-SECRET-LABEL】', secret: true });
      const histSecret = (await r.gm.waitEvent((e) => e.type === 'chat.message' && e.message.text.includes('HIST-SECRET-LABEL'))).message.dice.result;
      const cur = await (await fetch(`${base}/api/rooms/${r.roomId}/state?token=${r.tokens.gm}`)).json();
      const hist = (id, extra) => ({ id, tabId: r.gm.tab, speaker: { kind: 'player', name: 'HIST-NAME-' + id }, text: 'HIST-TEXT-' + id, createdAt: Date.now(), authorId: r.gm.self.id, ...extra });
      cur.messages.push(
        hist('dsecret', { dice: { system: 'Cthulhu7th', command: 'HIST-DSECRET-CMD', result: 'HIST-DSECRET-RESULT', secret: true, success: true } }),
        hist('both', { to: [r.gm.self.id], secret: true, dice: { system: 'Cthulhu7th', command: 'HIST-BOTH-CMD', result: 'HIST-BOTH-RESULT', secret: true } }),
        hist('whisper', { to: [r.gm.self.id] }),
      );
      const put = await fetch(`${base}/api/rooms/${r.roomId}/state?token=${r.tokens.gm}`, { method: 'PUT', headers: { authorization: `Bearer ${r.tokens.gm}`, 'content-type': 'application/json' }, body: JSON.stringify(cur) });
      expect(put.ok).toBe(true);
      const HIST_SECRETS = ['HIST-', histSecret];
      const page = await open(context, overlayUrl(name, r), logs);
      await r.gm.waitEvent((e) => e.type === 'participant.joined' && e.participant.role === 'spectator'); // 接続済み（字幕は接続後のイベントだけ出す）

      // GM・PL の発言とダイス
      await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: 'GM' }, text: 'GM-LINE 扉が開きます' });
      await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'ミナ', characterId: mina.id }, text: 'PL-LINE 調べます' });
      await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'ミナ', characterId: mina.id }, text: '1d100<=100 【図書館】' });
      const diceEv = await r.gm.waitEvent((e) => e.type === 'chat.message' && e.message.text.includes('図書館'));
      // 秘話（GM 宛）とシークレットダイス
      await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'player', name: 'PL' }, text: 'SECRET-WHISPER-BODY', to: [r.gm.self.id] });
      await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: 'GM' }, text: '1d100<=99 【SECRET-DICE-LABEL】', secret: true });
      const secretEv = await r.gm.waitEvent((e) => e.type === 'chat.message' && e.message.text.includes('SECRET-DICE-LABEL'));
      const secretResult = secretEv.message.dice.result;
      // 注入: 発言者名・本文・色
      await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: '<b id="evil-name">GM</b>' }, text: '<script>window.__pwn=1</script><i id="evil-text">x</i> INJECT-LINE', color: 'red;background:url(http://127.0.0.1:9/leak)' });
      // 最後に通常の発言を 1 つ（novel は最新の 1 件だけを出すので、これで確かめる）
      await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: 'GM' }, text: 'LAST-LINE おしまい', color: 'rgb(255, 0, 0)' });

      if (name === 'overlay-subtitle') {
        await expect(page.locator('#app')).toContainText('INJECT-LINE');
        await expect(page.locator('#app')).toContainText('LAST-LINE');
        // 件数は MAX_LINES まで。古いものは消える
        await expect(page.locator('#app .line')).toHaveCount(0, { timeout: 20000 });
        await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'ミナ', characterId: mina.id }, text: '1d100<=100 【聞き耳】' });
        await expect(page.locator('#app .line.dice .badge')).toHaveText(/成功|クリティカル/);
        // 長いダイス結果（名前・コマンド・結果・判定ラベル）も、1920x1080 で 1 行に収まる
        await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'ミナ', characterId: mina.id }, text: 'CC<=85 【図書館】' });
        const long = page.locator('#app .line.dice', { hasText: 'ボーナス・ペナルティダイス' }).last();
        await expect(long).toBeVisible();
        expect((await long.boundingBox()).height).toBeLessThan(80); // 2 行なら約 108px
        await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'ミナ', characterId: mina.id }, text: '1d100<=0 【運】' });
        await expect(page.locator('#app .line.dice[data-outcome=failure], #app .line.dice[data-outcome=fumble]').last()).toBeVisible(); // 先に出した CC<=85 も失敗し得るので、件数は問わない
        await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: 'GM' }, text: '1d100<=99 【SECRET-DICE-LABEL】', secret: true });
        await expect(page.locator('#app')).toContainText('シークレットダイス');
        await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: 'GM' }, text: 'LAST-LINE2', color: 'rgb(255, 0, 0)' });
        await expect(page.locator('#app .line .who').last()).toHaveCSS('color', 'rgb(255, 0, 0)');
      } else if (name === 'overlay-status') {
        await expect(page.locator('.card .name').first()).toHaveText('ミナ');
        await expect(page.locator('.card').first().locator('.val')).toHaveText('9/11');
        await expect(page.locator('.card img.face').first()).toBeVisible();
        expect(await page.locator('.card img.face').first().evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
        await expect(page.locator('#dice .roll', { hasText: diceEv.message.dice.result })).toHaveCount(1);
        await expect(page.locator('#dice')).toContainText('シークレットダイス');
        // 値の変更が即座に反映される（character.update の patch は status 全体を置き換える）
        await r.gm.send({ type: 'character.update', id: mina.id, patch: { status: [{ label: 'HP', value: 2, max: 11 }] } });
        await expect(page.locator('.card').first().locator('.val')).toHaveText('2/11');
        await expect(page.locator('.card').first().locator('.fill')).toHaveAttribute('data-level', 'low');
        await expect(page.locator('.card').first().locator('.bar')).toHaveAttribute('data-changed', '');
        // 2 人目（HP 3/10）のバーは幅の 30%
        const ratio = await page.locator('.card').nth(1).locator('.fill').evaluate((f) => f.offsetWidth / f.parentElement.offsetWidth);
        expect(ratio).toBeCloseTo(0.3, 1);
        await lateImage(r, page, '.card:has(.name:text-is("LateA")) img.face');
      } else {
        await expect(page.locator('#text')).toHaveText('LAST-LINE おしまい', { timeout: 15000 });
        await expect(page.locator('#who')).toHaveText('GM');
        await expect(page.locator('#who')).toHaveCSS('color', 'rgb(255, 0, 0)');
        await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'ミナ', characterId: mina.id }, text: 'ミナの台詞です' });
        await expect(page.locator('#text')).toHaveText('ミナの台詞です', { timeout: 15000 });
        await expect(page.locator('#who')).toHaveText('ミナ');
        await expect(page.locator('#face')).toBeVisible();
        expect(await page.locator('#face').evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
        await r.pl.send({ type: 'chat.send', tabId: r.pl.tab, speaker: { kind: 'character', name: 'ミナ', characterId: mina.id }, text: '1d100<=100 【目星】' });
        await expect(page.locator('#text')).toContainText(/成功|クリティカル/, { timeout: 15000 });
        await expect(page.locator('#box')).toHaveAttribute('data-outcome', /success|critical/);
        // ダイスはコマンドと結果の 2 行。どちらも枠で切れずに見える（文字送りが終わってから測る）
        await expect.poll(() => page.locator('#text').evaluate((e) => e.scrollHeight - e.clientHeight), { timeout: 15000 }).toBeLessThanOrEqual(1);
        const [textBox, frame] = [await page.locator('#text').boundingBox(), await page.locator('#box').boundingBox()];
        expect(textBox.y + textBox.height).toBeLessThanOrEqual(frame.y + frame.height);
        await lateImage(r, page, '#face', true);
      }

      // マスク: 秘話の本文・シークレットの中身（履歴・接続後の両方）は、表示の移り変わりの途中を含め、DOM のどこにも一度も出ていない
      const seen = await page.evaluate(() => window.__seen);
      const dom = { text: await page.evaluate(() => document.documentElement.textContent) };
      expect(seen.length).toBeGreaterThan(3);
      for (const secret of ['SECRET-WHISPER-BODY', 'SECRET-DICE-LABEL', secretResult, ...HIST_SECRETS]) {
        for (const snapshot of seen) expect(snapshot.includes(secret), secret).toBe(false);
      }
      // 注入が効かない: スクリプトは動かず、タグは要素にならず、色は style に入らない
      expect(await page.evaluate(() => window.__pwn)).toBeUndefined();
      expect(await page.locator('#evil-name, #evil-text, #app img[onerror]').count()).toBe(0);
      expect(await page.evaluate(() => [...document.querySelectorAll('[style]')].map((e) => e.getAttribute('style')).join(' '))).not.toMatch(/url\(|leak/);
      // 画像は観戦トークンで取得できる。トークンは画面の文字・コンソールに出ない
      for (const t of Object.values(r.tokens)) {
        expect(dom.text).not.toContain(t);
        expect(logs.join('\n')).not.toContain(t);
      }
      expect(logs.filter((l) => /error/i.test(l)), logs.join('\n')).toEqual([]);

      // 部屋の削除（管理）→ 終了表示になり、内容は消える
      const del = await fetch(`${base}/api/admin/rooms/${r.roomId}`, { method: 'DELETE', headers: { authorization: `Bearer ${ADMIN_KEY}` } });
      expect(del.ok).toBe(true);
      await expect(page.locator('#note')).toHaveText('セッションは終了しました');
      await expect(page.locator('#app > *')).toHaveCount(0);
    } finally {
      r.close();
      await context.close();
    }
  });
}

test('接続情報なし・資格エラー・GM/PL のトークン・存在しない部屋の表示', async ({ browser }) => {
  const r = await newRoom();
  const context = await browser.newContext();
  try {
    for (const name of FILES) {
      const logs = [];
      let page = await open(context, fileUrl(name), logs);
      await expect(page.locator('#paste')).toContainText('招待リンクを貼ってください');
      await page.close();
      page = await open(context, overlayUrl(name, r, 'x'.repeat(40)), logs);
      await expect(page.locator('#paste p').first()).toHaveText('招待リンクのトークンが無効です'); // 貼り直せる
      await page.close();
      page = await open(context, overlayUrl(name, { ...r, roomId: 'nonexistent00' }), logs);
      await expect(page.locator('#paste p').first()).toHaveText('部屋が見つかりません');
      await page.close();
      // GM・PL のトークンでは何も表示せず、観戦用リンクを案内する（秘話が見える立場になるため）
      for (const t of [r.tokens.gm, r.tokens.pl]) {
        page = await open(context, overlayUrl(name, r, t), logs);
        await expect(page.locator('#paste p').first()).toHaveText('観戦用の招待リンクで開いてください');
        await expect(page.locator('#app > *')).toHaveCount(0);
        await page.close();
      }
    }
  } finally {
    r.close();
    await context.close();
  }
});

// 接続情報が無いとき: 招待リンクを貼るパネル。3 つの形式・Enter・足りない入力・遷移後の URL・接続中の非表示・トークンの非表示
test('招待リンクを貼るパネル（file:// と http 配信、3 形式）', async ({ browser }) => {
  buildPages();
  const pages = await startPages();
  const r = await newRoom();
  const context = await browser.newContext();
  const logs = [];
  const query = new URLSearchParams({ server: base, room: r.roomId, token: r.tokens.spectator }).toString();
  try {
    let n = 0;
    for (const origin of ['file', 'http']) {
      for (const name of FILES) {
        const start = origin === 'file' ? fileUrl(name) : `${pages.url}/examples/${name}.html`;
        for (const [format, enter] of [[(q) => `  https://example.test/app/?${q}&x=1#frag\n`, false], [(q) => `?${q}&x=1`, true], [(q) => `${q}&x=1`, false]]) {
          const watch = `Panel-${++n}`;
          const f = { text: format(`${query}&name=${watch}`), enter };
          const page = await open(context, start, logs);
          const input = page.locator('#paste input');
          await expect(input).toBeVisible();
          await expect(page.locator('#app')).toHaveText('');
          // 足りない入力: エラーを出し、遷移しない。エラー文にトークンの値は出ない
          await input.fill(`?server=${encodeURIComponent(base)}&token=${r.tokens.spectator}`);
          await page.locator('#paste button').click();
          await expect(page.locator('#paste .err')).toContainText('room');
          expect(await page.locator('#paste').textContent()).not.toContain(r.tokens.spectator);
          expect(page.url()).toBe(start);
          await input.fill('');
          await page.locator('#paste button').click();
          await expect(page.locator('#paste .err')).toContainText('server・room・token');
          // 正しい入力: server / room / token（と name）だけの URL に移り、接続する
          await input.fill(f.text);
          if (f.enter) await input.press('Enter'); else await page.locator('#paste button').click();
          await page.waitForURL((u) => u.searchParams.has('token'));
          const u = new URL(page.url());
          expect([...u.searchParams.keys()].sort()).toEqual(['name', 'room', 'server', 'token']);
          expect(u.searchParams.get('server')).toBe(base);
          expect(u.searchParams.get('room')).toBe(r.roomId);
          expect(u.searchParams.get('token')).toBe(r.tokens.spectator);
          expect(u.hash).toBe('');
          const joinedName = u.searchParams.get('name');
          await r.gm.waitEvent((e) => e.type === 'participant.joined' && e.participant.name === joinedName);
          await expect(page.locator('#paste')).toHaveCount(0); // 接続できている間は出ない
          await expect(page.locator('#note')).toBeHidden();
          await page.close();
        }
      }
    }
    for (const t of Object.values(r.tokens)) expect(logs.join('\n')).not.toContain(t);
  } finally {
    r.close();
    pages.server.close();
    await context.close();
  }
});

// &map=1: 部屋のマップの背景・前景を敷く。snapshot・map.update・state.replaced に追従し、無ければ従来の背景、map 無しなら描かない
test('map=1: マップの背景と前景の同期', async ({ browser }) => {
  const r = await newRoom();
  const context = await browser.newContext();
  const logs = [];
  const upload = async (tag) => (await (await fetch(`${base}/api/rooms/${r.roomId}/images`, { method: 'POST', headers: { authorization: `Bearer ${r.tokens.gm}`, 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.from(`map-${tag}-${Date.now()}`)]) })).json()).hash;
  const loaded = (loc) => loc.evaluate((i) => i.complete && i.naturalWidth > 0);
  try {
    const [bg1, fg1, bg2, bg3] = [await upload('bg1'), await upload('fg1'), await upload('bg2'), await upload('bg3')];
    for (const name of FILES) {
      await r.gm.send({ type: 'map.update', patch: { background: bg1, foreground: fg1, foregroundFit: 'cover', foregroundAnchor: 'top-left' } });
      const joined = (n) => r.gm.waitEvent((e) => e.type === 'participant.joined' && e.participant.name === n);
      const qs = (extra) => new URLSearchParams({ server: base, room: r.roomId, token: r.tokens.spectator, ...extra });
      // map=1: 接続時（snapshot）に背景→前景の順で出る。配置: 背景は cover・中央、前景は foregroundFit / foregroundAnchor
      const page = await open(context, `${fileUrl(name)}?${qs({ map: '1', name: `M-${name}` })}`, logs);
      await joined(`M-${name}`);
      const imgs = page.locator('#map img');
      await expect(imgs).toHaveCount(2);
      await expect(imgs.nth(0)).toHaveAttribute('src', new RegExp(`/images/${bg1}\\?`));
      await expect(imgs.nth(1)).toHaveAttribute('src', new RegExp(`/images/${fg1}\\?`));
      expect(await imgs.nth(0).evaluate((i) => [getComputedStyle(i).objectFit, getComputedStyle(i).objectPosition])).toEqual(['cover', '50% 50%']);
      expect(await imgs.nth(1).evaluate((i) => [getComputedStyle(i).objectFit, getComputedStyle(i).objectPosition])).toEqual(['cover', '0% 0%']);
      await expect.poll(() => loaded(imgs.nth(0))).toBe(true);
      expect(await page.evaluate(() => document.body.classList.contains('preview'))).toBe(false); // 画像があるので市松は出ない
      // map.update に追従（背景の差し替え、前景の取り外し、Fit / Anchor の変更）
      await r.gm.send({ type: 'map.update', patch: { background: bg2, foreground: fg1, foregroundFit: 'contain', foregroundAnchor: 'bottom-right' } });
      await expect(imgs.nth(0)).toHaveAttribute('src', new RegExp(`/images/${bg2}\\?`));
      await expect.poll(() => imgs.nth(1).evaluate((i) => [getComputedStyle(i).objectFit, getComputedStyle(i).objectPosition])).toEqual(['contain', '100% 100%']);
      await r.gm.send({ type: 'map.update', patch: { foreground: null } });
      await expect(imgs).toHaveCount(1);
      // state.replaced に追従
      const cur = await (await fetch(`${base}/api/rooms/${r.roomId}/state?token=${r.tokens.gm}`)).json();
      cur.map.background = bg3;
      expect((await fetch(`${base}/api/rooms/${r.roomId}/state`, { method: 'PUT', headers: { authorization: `Bearer ${r.tokens.gm}`, 'content-type': 'application/json' }, body: JSON.stringify(cur) })).ok).toBe(true);
      await expect(imgs.nth(0)).toHaveAttribute('src', new RegExp(`/images/${bg3}\\?`));
      // 画像が 1 枚も無ければ従来の背景（OBS 外では市松、transparent=1 なら透明）
      await r.gm.send({ type: 'map.update', patch: { background: null } });
      await expect(imgs).toHaveCount(0);
      await expect(page.locator('body.preview')).toHaveCount(1);
      await page.close();
      const clear = await open(context, `${fileUrl(name)}?${qs({ map: '1', transparent: '1', name: `C-${name}` })}`, logs);
      await joined(`C-${name}`);
      await expect(clear.locator('#map img')).toHaveCount(0);
      await expect(clear.locator('body.preview')).toHaveCount(0);
      await clear.close();
      // map 無しでは、画像があってもマップを描かない
      await r.gm.send({ type: 'map.update', patch: { background: bg1 } });
      const plain = await open(context, `${fileUrl(name)}?${qs({ name: `P-${name}` })}`, logs);
      await joined(`P-${name}`);
      await expect(plain.locator('#map')).toHaveCount(0);
      await expect(plain.locator('img[src*="/images/' + bg1 + '"]')).toHaveCount(0);
      await plain.close();
      // 貼り付けパネルからの遷移: いまのページの map=1・transparent=1 は引き継ぎ、招待リンク由来の他のキーは持ち込まない
      const panel = await open(context, `${fileUrl(name)}?map=1&transparent=1`, logs);
      await panel.locator('#paste input').fill(`https://example.test/app/?${qs({ map: '0', transparent: '0', x: '1', name: `Q-${name}` })}`);
      await panel.locator('#paste button').click();
      await panel.waitForURL((u) => u.searchParams.has('token'));
      const u = new URL(panel.url());
      expect([...u.searchParams.keys()].sort()).toEqual(['map', 'name', 'room', 'server', 'token', 'transparent']);
      expect([u.searchParams.get('map'), u.searchParams.get('transparent')]).toEqual(['1', '1']);
      await joined(`Q-${name}`);
      await expect(panel.locator('#map img')).toHaveCount(1); // bg1 が出ている（map=1 が効いている）
      await panel.close();
    }
    for (const t of Object.values(r.tokens)) expect(logs.join('\n')).not.toContain(t);
  } finally {
    r.close();
    await context.close();
  }
});

test('Pages の配布物（別オリジン）から実サーバへ接続できる', async ({ browser }) => {
  buildPages();
  const pages = await startPages();
  const r = await newRoom();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${pages.url}/examples/overlay-subtitle.html?${new URLSearchParams({ server: base, room: r.roomId, token: r.tokens.spectator })}`);
    await expect.poll(async () => { await r.gm.send({ type: 'chat.send', tabId: r.gm.tab, speaker: { kind: 'player', name: 'GM' }, text: 'FROM-PAGES' }); return page.locator('#app').textContent(); }).toContain('FROM-PAGES');
  } finally {
    r.close();
    pages.server.close();
    await context.close();
  }
});

test('背景: 普通のブラウザでは確認用の背景、OBS（window.obsstudio）と &transparent=1 では透明', async ({ browser }) => {
  for (const name of FILES) {
    const plain = await browser.newContext();
    const p1 = await plain.newPage(); await p1.goto(fileUrl(name));
    expect(await p1.evaluate(() => document.body.classList.contains('preview'))).toBe(true);
    expect(await p1.evaluate(() => getComputedStyle(document.body).backgroundImage)).not.toBe('none');
    const p2 = await plain.newPage(); await p2.goto(`${fileUrl(name)}?transparent=1`);
    expect(await p2.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await plain.close();
    const obs = await browser.newContext();
    await obs.addInitScript(() => { window.obsstudio = { pluginVersion: 'test' }; });
    const p3 = await obs.newPage(); await p3.goto(fileUrl(name));
    expect(await p3.evaluate(() => document.body.classList.contains('preview'))).toBe(false);
    expect(await p3.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await obs.close();
  }
});

test('3 つの見本の共通部（接続・マスク）は同一', () => {
  const core = (name) => {
    const s = readFileSync(join(root, 'clients/examples', `${name}.html`), 'utf8');
    return s.slice(s.indexOf('// ==== 共通部（'), s.indexOf('// ==== 共通部ここまで ===='));
  };
  const first = core(FILES[0]);
  expect(first.length).toBeGreaterThan(1000);
  for (const name of FILES) expect(core(name)).toBe(first);
});
