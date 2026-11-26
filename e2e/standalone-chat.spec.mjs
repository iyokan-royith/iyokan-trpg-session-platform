// 単独クライアント（clients/standalone/index.html）を file:// で開く E2E（S1: 土台＋チャット）。
// サーバは playwright.config.mjs の webServer（実サーバ）。クライアントは spec だけを根拠にした 1 ファイル。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;

test('standalone client S1: 部屋作成・招待入室・チャット一式・再接続・同梱 UI との相互送信', async ({ browser, baseURL }) => {
  const errors = [];
  const contexts = [];
  const open = async (url, { routeWs } = {}) => {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    if (routeWs) await routeWs(page);
    await page.goto(url);
    return page;
  };
  const log = (page) => page.locator('#chat-log');
  const send = async (page, text) => {
    await page.locator('#chat-input').fill(text);
    await page.locator('#chat-send').click();
  };
  const join = async (page, name) => {
    await page.getByLabel('表示名').fill(name);
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
  };
  const pids = (page) => page.locator('#people li').evaluateAll((els) => els.map((e) => e.dataset.pid).sort());

  try {
    // ---- 1. 部屋作成（file:// から。サーバのアドレスはクエリで渡す。入力欄に入れるのと同じ） ----
    const gm = await open(`${clientFile}?server=${encodeURIComponent(baseURL)}`);
    expect(gm.url().startsWith('file:///')).toBe(true);
    await expect(gm.locator('#server-status')).toContainText('接続できました');
    await gm.locator('#sys-search').fill('DiceBot');
    await expect(gm.locator('#sys-list option').first()).toBeVisible();
    await gm.locator('#room-name').fill('おてほん部屋');
    await gm.getByRole('button', { name: '部屋を作る' }).click();
    await expect(gm.locator('#invites .invite')).toHaveCount(3);
    const link = (role) => gm.locator(`[data-open="${role}"]`).getAttribute('href');
    const [gmUrl, plUrl, specUrl] = [await link('gm'), await link('pl'), await link('spectator')];
    for (const u of [gmUrl, plUrl, specUrl]) {
      expect(u.startsWith(clientFile)).toBe(true); // 招待リンクはこのファイル自身へ
      expect(u).toContain('server=');
    }

    // ---- 2. 招待リンクで入室（GM・PL・観戦を別コンテキストで） ----
    await gm.goto(gmUrl);
    await join(gm, 'GM太郎');
    await expect(gm.locator('#room-meta')).toContainText('あなたは GM');
    await expect(gm.locator('#room-title')).toHaveText('おてほん部屋');
    const pl = await open(plUrl);
    await join(pl, 'PL花子');
    await expect(pl.locator('#room-meta')).toContainText('あなたは PL');
    const spec = await open(specUrl);
    await join(spec, '観戦者');
    await expect(spec.locator('#room-meta')).toContainText('あなたは 観戦');

    // ---- 3. 参加者一覧 ----
    for (const p of [gm, pl, spec]) await expect(p.locator('#people li')).toHaveCount(3);
    await expect(gm.locator('#people')).toContainText('PL花子');
    await expect(gm.locator('#people')).toContainText('観戦者');
    await expect(spec.locator('#chat-input')).toBeDisabled(); // 観戦は発言できない
    await expect(spec.locator('#tab-tools')).toBeHidden();
    await expect(gm.locator('#tab-tools')).toBeVisible();
    await expect(pl.locator('#tab-tools')).toBeHidden();

    // ---- 4. 通常チャット ----
    await send(pl, 'こんにちは-from-PL');
    for (const p of [gm, pl, spec]) await expect(log(p).getByText('こんにちは-from-PL')).toBeVisible();
    await expect(gm.locator('#chat-input')).toHaveValue('');

    // ---- 5. ダイス（BCDice）: chat.send の本文がダイスなら結果が付く／dice.roll ----
    await send(pl, '2d6');
    for (const p of [gm, pl, spec]) await expect(log(p).locator('.dice-result').first()).toContainText(/2D6/i);
    await pl.locator('#chat-input').fill('1d100');
    await pl.locator('#chat-dice').click();
    await expect(gm.locator('.dice-result', { hasText: /1D100/i })).toBeVisible();
    await pl.locator('#chat-input').fill('ダイスではない');
    await pl.locator('#chat-dice').click(); // NOT_DICE のエラーが出る
    await expect(pl.locator('#chat-error')).toContainText('送信できませんでした');
    await pl.locator('#chat-input').fill('');

    // ---- 6. 秘話: 宛先（GM）と本人だけに表示。観戦者には DOM にも出ない ----
    await pl.locator('#chat-whisper-btn').click();
    await pl.locator('#chat-whisper-list label', { hasText: 'GM太郎' }).locator('input').check();
    await expect(pl.locator('#chat-whisper-btn')).toContainText('GM太郎');
    await send(pl, 'ひみつ-to-GM');
    await expect(log(gm).getByText('ひみつ-to-GM')).toBeVisible();
    await expect(log(pl).getByText('ひみつ-to-GM')).toBeVisible();
    await expect(log(gm).getByText('秘話 → GM太郎').first()).toBeVisible();
    await expect(pl.locator('#chat-whisper-btn')).toHaveText('宛先'); // 送るたびに解除
    // 宛先でも本人でもない観戦者には出さない（通信上は届いているが UI が隠す）
    await send(pl, '全体-after-whisper');
    await expect(log(spec).getByText('全体-after-whisper')).toBeVisible(); // 後続が届いている = 秘話も届いた上で隠れている
    await expect(spec.locator('body')).not.toContainText('ひみつ-to-GM');
    // GM から PL への秘話でも、観戦者には出ない
    await gm.locator('#chat-whisper-btn').click();
    await gm.locator('#chat-whisper-list label', { hasText: 'PL花子' }).locator('input').check();
    await send(gm, 'gm-ひみつ-to-PL');
    await expect(log(pl).getByText('gm-ひみつ-to-PL')).toBeVisible();
    await send(gm, '全体-after-gm-whisper');
    await expect(log(spec).getByText('全体-after-gm-whisper')).toBeVisible();
    await expect(spec.locator('body')).not.toContainText('gm-ひみつ-to-PL');

    // ---- 7. シークレットダイス: 本人と GM は結果、観戦者はマスク ----
    const openDice = await log(spec).locator('.dice-result', { hasText: /1D100/i }).count(); // 先の公開ダイス分
    await pl.locator('#chat-secret').check();
    await send(pl, '1d100');
    await expect(spec.locator('[data-masked="true"]')).toHaveCount(1);
    await expect(spec.locator('[data-masked="true"]')).toContainText('シークレットダイス');
    await expect(log(gm).locator('[data-secret="true"] .dice-result')).toContainText(/1D100/i);
    await expect(log(pl).locator('[data-secret="true"] .dice-result')).toContainText(/1D100/i);
    await expect(log(spec).locator('.dice-result', { hasText: /1D100/i })).toHaveCount(openDice); // 観戦者に結果は増えない
    await expect(pl.locator('#chat-secret')).not.toBeChecked(); // 送るたびに解除

    // ---- 8. タブ: 追加（GM）・切替・未読・改名・削除 ----
    await gm.locator('#btn-tab-add').click();
    await gm.getByLabel('タブの名前').fill('雑談');
    await gm.getByRole('dialog').getByRole('button', { name: '追加' }).click(); // S2 でキャラ「追加」ボタンが増えたのでダイアログ内に限定
    for (const p of [gm, pl, spec]) await expect(p.getByRole('tab', { name: '雑談' })).toBeVisible();
    await expect(gm.getByRole('tab', { name: '雑談' })).toHaveAttribute('aria-selected', 'false'); // 追加しても選択は変わらない
    await pl.getByRole('tab', { name: '雑談' }).click();
    await send(pl, '雑談タブの発言');
    await expect(log(pl).getByText('雑談タブの発言')).toBeVisible();
    await expect(log(pl).getByText('こんにちは-from-PL')).toHaveCount(0); // 別タブの発言は出ない
    await expect(gm.getByRole('tab', { name: /雑談/ }).locator('.unread')).toHaveText(/1/); // 未読バッジ
    await expect(gm.locator('#chat-log').getByText('雑談タブの発言')).toHaveCount(0);
    await gm.getByRole('tab', { name: /雑談/ }).click();
    await expect(log(gm).getByText('雑談タブの発言')).toBeVisible();
    await expect(gm.getByRole('tab', { name: /雑談/ }).locator('.unread')).toHaveCount(0);
    await gm.locator('#btn-tab-rename').click();
    await gm.getByLabel('タブの名前').fill('雑談改');
    await gm.getByRole('button', { name: '改名' }).last().click();
    for (const p of [gm, pl, spec]) await expect(p.getByRole('tab', { name: '雑談改' })).toBeVisible();
    await gm.locator('#btn-tab-remove').click();
    await gm.getByRole('button', { name: '削除する' }).click();
    for (const p of [gm, pl, spec]) await expect(p.getByRole('tab', { name: '雑談改' })).toHaveCount(0);
    await expect(pl.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true'); // 消えたら先頭へ
    await expect(gm.locator('#btn-tab-remove')).toBeDisabled(); // 最後の 1 枚

    // ---- 9. 再接続: 再読み込み・「再接続」ボタンのどちらでも同じ参加者として戻る ----
    const before = await pids(gm);
    expect(before).toHaveLength(3);
    await pl.reload();
    await expect(pl.locator('#conn-status')).toHaveText('接続済み'); // 名前を聞かずに戻る
    await expect(pl.locator('#room-meta')).toContainText('PL花子');
    await expect(pl.locator('#people li')).toHaveCount(3);
    await expect(gm.locator('#people li')).toHaveCount(3);
    expect(await pids(gm)).toEqual(before);
    await expect(log(pl).getByText('こんにちは-from-PL')).toBeVisible(); // 履歴は snapshot で戻る
    await expect(log(pl).getByText('ひみつ-to-GM')).toBeVisible();       // 自分の秘話も自分として見える（同じ参加者）
    await spec.getByRole('button', { name: '再接続' }).click();
    await expect(spec.locator('#conn-status')).toHaveText('接続済み');
    await expect(spec.locator('#people li')).toHaveCount(3);
    expect(await pids(gm)).toEqual(before);
    await send(pl, '再接続後の発言');
    await expect(log(gm).getByText('再接続後の発言')).toBeVisible();
    await expect(log(spec).getByText('再接続後の発言')).toBeVisible();

    // ---- 10. seq の欠番: 1 件だけ event を落とすと、クライアントが取り直して追いつく ----
    let dropOnce = false;
    let dropped = 0;
    const pl2 = await open(plUrl, {
      routeWs: (page) => page.routeWebSocket(/\/ws\?/, (ws) => {
        const upstream = ws.connectToServer();
        ws.onMessage((m) => upstream.send(m));
        ws.onClose((code, reason) => upstream.close({ code, reason }));
        upstream.onMessage((m) => {
          if (dropOnce && typeof m === 'string' && m.includes('GAP-1')) { dropOnce = false; dropped++; return; }
          ws.send(m);
        });
        upstream.onClose((code, reason) => ws.close({ code, reason }));
      }),
    });
    await join(pl2, 'PL次郎');
    await expect(gm.locator('#people li')).toHaveCount(4);
    dropOnce = true;
    await send(gm, 'GAP-1 落とされる発言');
    await expect.poll(() => dropped).toBe(1);
    await send(gm, 'GAP-2 欠番の後の発言');
    await expect(log(pl2).getByText('GAP-2 欠番の後の発言')).toBeVisible();
    await expect(log(pl2).getByText('GAP-1 落とされる発言')).toBeVisible(); // 取り直しで復元された
    await expect(pl2.locator('#people li')).toHaveCount(4);

    // ---- 11. 同梱 UI（play.html）の参加者との双方向 ----
    const roomId = new URL(plUrl).searchParams.get('room');
    const plToken = new URL(plUrl).searchParams.get('token');
    const bundled = await open(`${baseURL}/play.html?room=${roomId}&token=${plToken}`);
    await bundled.getByLabel('チャットや参加者一覧に出る名前').fill('旧UIさん');
    await bundled.getByRole('button', { name: '入室' }).click();
    await expect(bundled.getByText('あなたは PL')).toBeVisible();
    await expect(gm.locator('#people')).toContainText('旧UIさん');
    await send(gm, 'standalone→bundled');
    await expect(bundled.locator('#chat-log').getByText('standalone→bundled')).toBeVisible();
    await bundled.getByPlaceholder(/発言・ダイス/).fill('bundled→standalone');
    await bundled.getByRole('button', { name: '送信' }).click();
    await expect(log(gm).getByText('bundled→standalone')).toBeVisible();
    await expect(log(spec).getByText('bundled→standalone')).toBeVisible();

    // ---- 12. コンソールエラー 0 件 ----
    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
