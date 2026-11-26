// 単独クライアント（clients/standalone/index.html）S2 の E2E: 部屋設定・キャラクター・画像・パレット・ココフォリア取り込み。
// file:// で開く。サーバは playwright.config.mjs の webServer（実サーバ）。同梱 UI（play.html）は反映の確認にだけ使う。
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const clientFile = pathToFileURL(join(process.cwd(), 'clients', 'standalone', 'index.html')).href;
// 1x1 の PNG（赤）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('standalone client S2: 部屋設定・キャラ作成と画像・ステータス増減・キャラ発言・パレット・ココフォリア取り込み・観戦は編集不可', async ({ browser, baseURL }) => {
  const errors = [];
  const contexts = [];
  const open = async (url) => {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
    await page.goto(url);
    return page;
  };
  const join = async (page, name) => {
    await page.getByLabel('表示名').fill(name);
    await page.getByRole('button', { name: '入室' }).click();
    await expect(page.locator('#conn-status')).toHaveText('接続済み');
  };
  const log = (page) => page.locator('#chat-log');
  const card = (page, name) => page.locator('#char-list .char', { has: page.locator('.char-name', { hasText: name }) });
  const stat = (page, name, label) => card(page, name).locator(`.stat[data-label="${label}"]`);
  const imageLoaded = (loc) => loc.evaluate((img) => img.complete && img.naturalWidth > 0);

  try {
    // ---- 0. 部屋を作って GM・PL・観戦で入室（file:// から） ----
    const created = await (await fetch(`${baseURL}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'S2部屋', system: 'DiceBot' }) })).json();
    const url = (role) => `${clientFile}?${new URLSearchParams({ server: baseURL, room: created.roomId, token: created.tokens[role] })}`;
    const gm = await open(url('gm'));
    expect(gm.url().startsWith('file:///')).toBe(true);
    await join(gm, 'GM太郎');
    const pl = await open(url('pl'));
    await join(pl, 'PL花子');
    const spec = await open(url('spectator'));
    await join(spec, '観戦者');

    // ---- 1. 部屋名・システムの変更（GM のみ。全員に反映） ----
    await expect(pl.locator('#btn-room-settings')).toBeHidden();
    await expect(spec.locator('#btn-room-settings')).toBeHidden();
    await gm.locator('#btn-room-settings').click();
    await gm.locator('#rs-name').fill('改名したS2部屋');
    await gm.locator('#rs-search').fill('Cthulhu');
    await expect(gm.locator('#rs-list option').first()).toBeVisible();
    const systemId = await gm.locator('#rs-list option').first().getAttribute('value');
    expect(systemId).toBeTruthy();
    await gm.locator('#rs-list').selectOption(systemId);
    await gm.locator('#rs-ok').click();
    for (const p of [gm, pl, spec]) {
      await expect(p.locator('#room-title')).toHaveText('改名したS2部屋');
      await expect(p.locator('#room-meta')).toContainText(`システム: ${systemId}`);
    }

    // ---- 2. PL がキャラを作り、画像をアップロードして割り当てる ----
    await pl.locator('#btn-char-add').click();
    await pl.locator('#char-name').fill('探索者アリス');
    await pl.locator('#char-color-text').fill('#cc3333');
    await pl.locator('dialog[open] [data-add="status"]').click();
    await pl.getByLabel('status1のラベル').fill('HP');
    await pl.getByLabel('status1の値').fill('10');
    await pl.getByLabel('status1の最大値').fill('12');
    await pl.locator('dialog[open] [data-add="status"]').click();
    await pl.getByLabel('status2のラベル').fill('MP');
    await pl.getByLabel('status2の値').fill('5');
    await pl.getByLabel('status2の最大値').fill('5');
    await pl.locator('dialog[open] [data-add="param"]').click();
    await pl.getByLabel('param1のラベル').fill('筋力');
    await pl.getByLabel('param1の値').fill('13');
    await pl.locator('#char-commands').fill('2d6+{筋力}\n1d100<={HP}\n\nCC<=60 【目星】');
    await pl.locator('#char-memo').fill('メモ本文-alice');
    await pl.locator('#char-image-file').setInputFiles({ name: 'alice.png', mimeType: 'image/png', buffer: PNG });
    await expect(pl.locator('dialog[open] img.avatar[data-hash]')).toBeVisible();
    await pl.locator('#char-save').click();
    await expect(pl.locator('dialog[open]')).toHaveCount(0);

    for (const p of [pl, gm, spec]) {
      await expect(card(p, '探索者アリス')).toHaveCount(1);
      await expect(card(p, '探索者アリス').locator('img.avatar')).toBeVisible();
      await expect.poll(() => imageLoaded(card(p, '探索者アリス').locator('img.avatar'))).toBe(true); // ?token= 付きの GET で実際に読めた
      await expect(stat(p, '探索者アリス', 'HP')).toContainText('10/12');
      await expect(p.locator('#char-count')).toHaveText('1');
    }
    const hash = await card(gm, '探索者アリス').locator('img.avatar').getAttribute('data-hash');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await card(gm, '探索者アリス').locator('img.avatar').getAttribute('src')).toContain('?token=');
    await expect(card(gm, '探索者アリス').locator('.swatch')).toHaveCSS('background-color', 'rgb(204, 51, 51)');

    // ---- 3. ステータスの増減が同期する ----
    await stat(pl, '探索者アリス', 'HP').locator('[data-delta="-1"]').click();
    for (const p of [pl, gm, spec]) await expect(stat(p, '探索者アリス', 'HP')).toContainText('9/12');
    await stat(gm, '探索者アリス', 'HP').locator('[data-delta="1"]').click();
    await expect(stat(pl, '探索者アリス', 'HP')).toContainText('10/12');
    await stat(gm, '探索者アリス', 'HP').locator('[data-delta="1"]').click();
    for (const p of [pl, gm, spec]) await expect(stat(p, '探索者アリス', 'HP')).toContainText('11/12');
    await expect(stat(gm, '探索者アリス', 'MP')).toContainText('5/5'); // 他のステータスは変わらない

    // ---- 4. キャラとして発言（名前・色・画像） ----
    await pl.locator('#chat-speaker').selectOption({ label: '探索者アリス' });
    await expect(pl.locator('#chat-color')).toHaveValue('#cc3333'); // キャラ色を採用
    await pl.locator('#chat-input').fill('キャラ発言-alice');
    await pl.locator('#chat-send').click();
    for (const p of [gm, pl, spec]) {
      const msg = log(p).locator('.msg', { hasText: 'キャラ発言-alice' });
      await expect(msg.locator('.who')).toHaveText('探索者アリス');
      await expect(msg.locator('.badge', { hasText: 'キャラ' })).toBeVisible();
      await expect(msg.locator('.msg-text')).toHaveCSS('color', 'rgb(204, 51, 51)');
      await expect.poll(() => imageLoaded(msg.locator('img.avatar'))).toBe(true);
    }
    // 自分で色を選んだらそちらが優先される
    await pl.locator('#chat-color').fill('#0000ff');
    await pl.locator('#chat-input').fill('青い発言');
    await pl.locator('#chat-send').click();
    await expect(log(gm).locator('.msg', { hasText: '青い発言' }).locator('.msg-text')).toHaveCSS('color', 'rgb(0, 0, 255)');
    await pl.locator('#chat-color-reset').click();
    await expect(pl.locator('#chat-color')).toHaveValue('#cc3333');

    // ---- 5. チャットパレット: {筋力}→13・{HP}→11 に展開され、クリックで入力欄へ。送るとダイスになる ----
    await pl.locator('#chat-speaker').selectOption({ label: 'PL花子（プレイヤー）' }); // わざと別の発言者にしておく
    await card(pl, '探索者アリス').locator('details[data-part="palette"] summary').click();
    const lines = card(pl, '探索者アリス').locator('.palette-line');
    await expect(lines).toHaveText(['2d6+13', '1d100<=11', 'CC<=60 【目星】']);
    await lines.first().click();
    await expect(pl.locator('#chat-input')).toHaveValue('2d6+13');
    await expect(pl.locator('#chat-speaker option:checked')).toHaveText('探索者アリス'); // クリックで発言者もそのキャラになる
    await pl.locator('#chat-send').click();
    for (const p of [gm, spec]) {
      const dice = log(p).locator('.msg', { has: p.locator('.dice-result', { hasText: /2D6/i }) }).last();
      await expect(dice.locator('.who')).toHaveText('探索者アリス');
    }
    // HP を変えるとパレットの展開結果も変わる（開いたままの状態も保たれる）
    await stat(gm, '探索者アリス', 'HP').locator('[data-delta="-1"]').click();
    await expect(card(pl, '探索者アリス').locator('.palette-line').nth(1)).toHaveText('1d100<=10');
    await expect(card(pl, '探索者アリス').locator('details[data-part="palette"]')).toHaveJSProperty('open', true);

    // ダブルクリックで即送信: そのキャラを発言者にして、今のタブへダイス結果つきで 1 件だけ届く。入力欄は空のまま。観戦は送らない
    await pl.locator('#chat-input').fill('');
    await pl.locator('#chat-speaker').selectOption({ label: 'PL花子（プレイヤー）' });
    const dice2d6 = (p) => log(p).locator('.msg', { has: p.locator('.dice-result', { hasText: /2D6/i }) });
    const n2d6 = await dice2d6(gm).count();
    await lines.first().dblclick();
    await expect(dice2d6(gm)).toHaveCount(n2d6 + 1);
    await expect(dice2d6(gm).last().locator('.who')).toHaveText('探索者アリス');
    await expect(dice2d6(spec)).toHaveCount(n2d6 + 1);
    await expect(pl.locator('#chat-input')).toHaveValue('');
    await expect(pl.locator('#chat-speaker option:checked')).toHaveText('探索者アリス');
    await pl.waitForTimeout(700);
    await expect(dice2d6(gm)).toHaveCount(n2d6 + 1); // 二重送信されない
    // 打ちかけの文があれば、ダブルクリックのあとも残る
    await pl.locator('#chat-input').fill('打ちかけ');
    await lines.nth(2).dblclick();
    await expect(log(gm).locator('.msg', { hasText: 'CC<=60' })).toHaveCount(1);
    await expect(pl.locator('#chat-input')).toHaveValue('打ちかけ');
    await pl.locator('#chat-input').fill('');
    // 観戦者は送れない（ボタンは無効。イベントを直接投げても送らない）
    await spec.locator('.palette-line').first().dispatchEvent('dblclick');
    await spec.waitForTimeout(500);
    await expect(dice2d6(gm)).toHaveCount(n2d6 + 1);

    // ---- 6. ココフォリア取り込み: 公式の最小例 ----
    await pl.locator('#btn-char-import').click();
    await pl.locator('#import-text').fill('{"kind":"character","data":{"name":"Chicken"}}');
    await pl.locator('#import-ok').click();
    await expect(pl.locator('dialog[open]')).toHaveCount(0);
    for (const p of [gm, pl, spec]) await expect(card(p, 'Chicken')).toHaveCount(1);
    // 壊れた JSON・name 無しは追加されず、理由が出る
    await pl.locator('#btn-char-import').click();
    await pl.locator('#import-text').fill('{"kind":"character","data":{');
    await pl.locator('#import-ok').click();
    await expect(pl.locator('dialog[open] .error')).toContainText('JSON として読めません');
    await pl.locator('#import-text').fill('{"kind":"character","data":{"memo":"nameなし"}}');
    await pl.locator('#import-ok').click();
    await expect(pl.locator('dialog[open] .error')).toContainText('name');
    await pl.locator('#import-text').fill('{"kind":"item","data":{"name":"x"}}');
    await pl.locator('#import-ok').click();
    await expect(pl.locator('dialog[open] .error')).toContainText('kind');
    // 項目つき（ステータス・パラメータ・パレット・外部 URL のアイコン）
    const rich = { kind: 'character', data: { name: 'ココ太', memo: 'ココメモ', initiative: 7, color: '#00aa88', commands: '1d6+{DEX}', status: [{ label: 'HP', value: 8, max: 10 }, { label: 'SAN', value: '40' }], params: [{ label: 'DEX', value: '16' }], iconUrl: 'https://example.com/x.png', x: 3, y: 4, faces: [{ iconUrl: 'https://example.com/y.png', label: '笑' }] } };
    await pl.locator('#import-text').fill(JSON.stringify(rich));
    await pl.locator('#import-ok').click();
    await expect(pl.locator('dialog[open]')).toHaveCount(0);
    await expect(card(gm, 'Chicken')).toHaveCount(1); // 壊れた入力で増えていない
    await expect(card(gm, 'ココ太')).toHaveCount(1);
    await expect(stat(gm, 'ココ太', 'HP')).toContainText('8/10');
    await expect(stat(gm, 'ココ太', 'SAN')).toContainText('40');
    await expect(gm.locator('#char-count')).toHaveText('3');
    const state = await (await fetch(`${baseURL}/api/rooms/${created.roomId}/state`, { headers: { Authorization: `Bearer ${created.tokens.gm}` } })).json();
    const koko = state.characters.find((c) => c.name === 'ココ太');
    expect(koko).toMatchObject({ memo: 'ココメモ', initiative: 7, color: '#00aa88', commands: '1d6+{DEX}', params: [{ label: 'DEX', value: '16' }] });
    expect(koko.image).toBeUndefined(); // 外部 URL は画像にしない
    expect(koko.ext.ccfolia).toMatchObject({ kind: 'character', iconUrl: 'https://example.com/x.png', x: 3 }); // 捨てずに ext へ
    // 取り込んだキャラの色も発言色になる
    await gm.locator('#chat-speaker').selectOption({ label: 'ココ太' });
    await expect(gm.locator('#chat-color')).toHaveValue('#00aa88');

    // ---- 7. 編集（GM が PL のキャラを編集）と削除 ----
    await card(gm, 'Chicken').locator('[data-act="edit"]').click();
    await gm.locator('#char-name').fill('Chicken改');
    await gm.locator('#char-memo').fill('編集後メモ');
    await gm.locator('#char-save').click();
    for (const p of [gm, pl, spec]) await expect(card(p, 'Chicken改')).toHaveCount(1);
    await card(pl, 'Chicken改').locator('details[data-part="memo"] summary').click();
    await expect(card(pl, 'Chicken改')).toContainText('編集後メモ');
    // 画像を外す（アリスの編集 → 画像を外す → 保存）
    await card(gm, '探索者アリス').locator('[data-act="edit"]').click();
    await expect(gm.locator('#char-name')).toHaveValue('探索者アリス');
    await expect(gm.locator('#char-color-text')).toHaveValue('#cc3333');
    await gm.locator('#char-image-clear').click();
    await gm.locator('#char-save').click();
    for (const p of [gm, pl, spec]) await expect(card(p, '探索者アリス').locator('img.avatar')).toHaveCount(0);
    // PL が再び画像を割り当てる（自分で作ったキャラ）
    await card(pl, '探索者アリス').locator('[data-act="edit"]').click();
    await pl.locator('#char-image-file').setInputFiles({ name: 'alice2.png', mimeType: 'image/png', buffer: PNG });
    await expect(pl.locator('dialog[open] img.avatar[data-hash]')).toBeVisible();
    await pl.locator('#char-save').click();
    for (const p of [gm, pl, spec]) await expect.poll(() => imageLoaded(card(p, '探索者アリス').locator('img.avatar'))).toBe(true);
    // 削除（確認つき）
    await card(gm, 'Chicken改').locator('[data-act="remove"]').click();
    await gm.getByRole('button', { name: '削除する' }).click();
    for (const p of [gm, pl, spec]) await expect(card(p, 'Chicken改')).toHaveCount(0);
    await expect(gm.locator('#chat-speaker option', { hasText: 'Chicken改' })).toHaveCount(0);

    // ---- 8. 観戦は編集できない（ボタンが出ない／効かない） ----
    await expect(spec.locator('#btn-char-add')).toBeHidden();
    await expect(spec.locator('#btn-char-import')).toBeHidden();
    await expect(spec.locator('#char-readonly')).toBeVisible();
    await expect(card(spec, '探索者アリス').locator('[data-act="edit"]')).toBeDisabled();
    await expect(card(spec, '探索者アリス').locator('[data-act="remove"]')).toBeDisabled();
    await expect(stat(spec, '探索者アリス', 'HP').locator('[data-delta]').first()).toBeDisabled();
    await card(spec, '探索者アリス').locator('details[data-part="palette"] summary').click();
    await expect(card(spec, '探索者アリス').locator('.palette-line').first()).toBeDisabled();
    // サーバ側も拒否する（観戦トークンで画像アップロード → 403）
    const denied = await fetch(`${baseURL}/api/rooms/${created.roomId}/images`, { method: 'POST', headers: { Authorization: `Bearer ${created.tokens.spectator}`, 'Content-Type': 'image/png' }, body: PNG });
    expect(denied.status).toBe(403);

    // ---- 9. 同梱 UI（play.html）側にも反映: キャラ一覧と、画像つきの駒 ----
    const bundled = await open(`${baseURL}/play.html?room=${created.roomId}&token=${created.tokens.pl}`);
    await bundled.getByLabel('チャットや参加者一覧に出る名前').fill('旧UIさん');
    await bundled.getByRole('button', { name: '入室' }).click();
    await expect(bundled.getByText('あなたは PL')).toBeVisible();
    await expect(bundled.locator('#char-list')).toContainText('探索者アリス');
    await expect(bundled.locator('#char-list')).toContainText('ココ太');
    await expect(bundled.locator('#char-list')).toContainText('10/12'); // 同期済みの HP
    await bundled.locator('.map-action-menu summary', { hasText: '追加' }).click();
    await bundled.getByRole('button', { name: '駒を追加' }).click(); // 先頭のキャラ（アリス）の駒。画像 hash を引き継ぐ
    const aliceHash = await card(gm, '探索者アリス').locator('img.avatar').getAttribute('data-hash');
    const pieceImg = bundled.locator(`img[src*="/images/${aliceHash}"]`);
    await expect(pieceImg.first()).toBeVisible();
    await expect.poll(() => imageLoaded(pieceImg.first())).toBe(true);
    // 同梱 UI で HP を触ると単独クライアントに同期される（相互）
    await bundled.getByRole('button', { name: /HP.*増やす/ }).first().click();
    await expect(stat(gm, '探索者アリス', 'HP')).toContainText('11/12');

    // ---- 10. コンソールエラー 0 件 ----
    expect(errors).toEqual([]);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
  }
});
