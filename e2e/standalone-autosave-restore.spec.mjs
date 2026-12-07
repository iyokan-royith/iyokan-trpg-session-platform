// 単独クライアントの自動控えが、サーバ状態とずれず復元できること。
// (i) タブ削除でそのタブの発言も消える（サーバ room.ts と同じ）→ 自動控えから復元できる
// (ii) 発言が 5000 件を超えたら古い順に落とす（サーバと同じ）
// (iii) 存在しないタブを指す発言・5000 件超の発言を含む控えは、復元前に分かる文言で弾く
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;

test('standalone autosave: タブ削除後の自動控えから復元できる・発言 5000 件上限・不正な控えを弾く', async ({ browser, baseURL }) => {
  const errors = [];
  const contexts = [];
  const dir = mkdtempSync(join(tmpdir(), 'standalone-autosave-'));
  const newContext = async () => { const c = await browser.newContext({ viewport: { width: 1280, height: 900 } }); contexts.push(c); return c; };
  const open = async (ctx, url) => {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    await page.goto(url);
    if (await page.locator('#server-confirm').isVisible()) await page.locator('[data-server-confirm="ok"]').click(); // ?server= の確認（B-03）
    return page;
  };
  const join_ = async (page, name) => {
    await page.getByLabel('表示名').fill(name);
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
  };
  const send = async (page, text) => { await page.locator('#chat-input').fill(text); await page.locator('#chat-send').click(); await expect(page.locator('#chat-input')).toHaveValue(''); await expect(page.locator('#chat-log')).toContainText(text); };
  const stateOf = async (room, token) => (await fetch(`${baseURL}/api/rooms/${room}/state`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const inviteOf = async (page) => {
    await expect(page.locator('#invites .invite[data-role="gm"] input')).toBeVisible();
    const q = new URL(await page.locator('#invites .invite[data-role="gm"] input').inputValue()).searchParams;
    return { roomId: q.get('room'), token: q.get('token') };
  };

  try {
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '自動控え', system: 'DiceBot' }) })).json();
    const gmToken = created.tokens.gm;
    const gmCtx = await newContext();
    const gm = await open(gmCtx, `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: gmToken })}`);
    await join_(gm, 'GM太郎');

    // ---- (i) タブを足して発言し、そのタブを消す → 自動控え → IndexedDB から復元 ----
    await send(gm, '残る発言');
    await gm.locator('#btn-tab-add').click();
    await gm.locator('dialog[open] input').fill('別卓');
    await gm.locator('dialog[open] button', { hasText: '追加' }).click();
    await gm.locator('[role="tab"]', { hasText: '別卓' }).click();
    await send(gm, '別卓の発言');
    await gm.locator('#btn-tab-remove').click();
    await gm.locator('dialog[open] button', { hasText: '削除する' }).click();
    await expect(gm.locator('[role="tab"]', { hasText: '別卓' })).toHaveCount(0);
    await expect(gm.locator('#backup-state')).toContainText('保存済み', { timeout: 20_000 });
    const srv = await stateOf(created.roomId, gmToken);
    expect(srv.messages.map((m) => m.text)).toEqual(['残る発言']); // サーバはそのタブの発言も消している

    const ent = await open(gmCtx, `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await expect(ent.locator('[data-restore="idb-list"] option')).toHaveCount(1);
    await ent.locator('[data-restore="idb-list"]').selectOption({ index: 0 });
    await ent.locator('[data-restore="idb-load"]').click();
    await expect(ent.locator('#restore-error')).toBeHidden();
    await ent.locator('#restore-go').click();
    await expect(ent.locator('#restore-result')).toBeVisible(); // 修正前: #restore-error に「復元できませんでした: …unknown tab…」が出る（失敗しても招待は出る）
    await expect(ent.locator('#restore-error')).toBeHidden();
    const restored = await inviteOf(ent);
    const back = await stateOf(restored.roomId, restored.token);
    expect(back.messages.map((m) => m.text)).toEqual(['残る発言']);

    // ---- 控えのひな型（書き出し）----
    await gm.locator('#btn-backup').click();
    const [download] = await Promise.all([gm.waitForEvent('download'), gm.locator('#bk-export').click()]);
    const file = join(dir, 'backup.json');
    await download.saveAs(file);
    await gm.locator('dialog button', { hasText: '閉じる' }).click();
    const base = JSON.parse(readFileSync(file, 'utf8'));
    const tabId = base.state.tabs[0].id;
    const proto = base.state.messages[0];
    const withMessages = (n, tab = tabId) => {
      const b = structuredClone(base);
      b.state.messages = Array.from({ length: n }, (_, i) => ({ ...proto, id: `bulk-${i}`, tabId: tab, text: `bulk-${i}`, createdAt: 1000 + i }));
      return b;
    };
    const writeBackup = (name, b) => { const f = join(dir, name); writeFileSync(f, JSON.stringify(b)); return f; };

    // ---- (iii) 不正な控えを復元前に弾く ----
    const ent3 = await open(await newContext(), `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    const tryFile = async (f) => {
      await ent3.locator('[data-restore="file"]').setInputFiles(f);
      await expect(ent3.locator('#restore-error')).toBeVisible();
      await expect(ent3.locator('#restore-ready')).toBeHidden();
      return ent3.locator('#restore-error').textContent();
    };
    expect(await tryFile(writeBackup('orphan.json', withMessages(3, 'no-such-tab')))).toMatch(/存在しないタブを指す発言が 3 件/);
    expect(await tryFile(writeBackup('over.json', withMessages(5001)))).toMatch(/発言が 5001 件あります.*5000 件まで/);

    // ---- (ii) ちょうど 5000 件の控えを復元 → 1 件足すと古い方から落ちる（クライアントもサーバも）----
    await ent3.locator('[data-restore="file"]').setInputFiles(writeBackup('full.json', withMessages(5000)));
    await expect(ent3.locator('#restore-ready')).toBeVisible();
    await ent3.locator('#restore-go').click();
    await expect(ent3.locator('#restore-result')).toBeVisible();
    const full = await inviteOf(ent3);
    const fullPage = await open(await newContext(), `${clientFile}?${new URLSearchParams({ server: baseURL, room: full.roomId, token: full.token })}`);
    await join_(fullPage, 'GM二郎');
    await send(fullPage, '5001件目');
    await expect(fullPage.locator('#backup-state')).toContainText('保存済み', { timeout: 20_000 });
    const fullSrv = await stateOf(full.roomId, full.token);
    expect(fullSrv.messages).toHaveLength(5000);
    expect(fullSrv.messages[0].id).toBe('bulk-1'); // bulk-0 が落ちた
    // 自動控え（クライアントの cs.state から作る）も 5000 件に収まり、読み込める（落とさないと 5001 件になり (iii) で弾かれる）
    const ent4 = await open(fullPage.context(), `${clientFile}?${new URLSearchParams({ server: baseURL })}`);
    await ent4.locator('[data-restore="idb-list"]').selectOption({ label: await ent4.locator('[data-restore="idb-list"] option', { hasText: full.roomId }).textContent() });
    await ent4.locator('[data-restore="idb-load"]').click();
    await expect(ent4.locator('#restore-error')).toBeHidden();
    await expect(ent4.locator('#restore-summary')).toContainText('発言 5000');

    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
