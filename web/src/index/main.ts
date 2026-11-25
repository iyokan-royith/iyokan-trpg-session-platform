/**
 * index.html: 部屋の作成と、招待リンク（GM / PL / 観戦）の表示・コピー、作成済みの部屋の一覧（localStorage）。
 */
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/index.css';
import { ApiError, createRoom, listSystems } from '../lib/api.ts';
import { $, h, replaceChildren, uid } from '../lib/dom.ts';
import { confirmDialog } from '../lib/dialogs.ts';
import { forgetRoom, inviteUrls, loadRooms, saveRoom } from '../lib/storage.ts';
import type { SavedRoom } from '../lib/storage.ts';
import { createSystemPicker } from '../lib/system-picker.ts';

const api = { baseUrl: '' };
const picker = createSystemPicker('DiceBot');
$('#system-slot').append(picker.element);

const status = $('#create-status');
listSystems(api)
  .then((list) => picker.setSystems(list))
  .catch((e: unknown) => {
    status.textContent = `システム一覧を取得できません: ${e instanceof Error ? e.message : String(e)}`;
    status.className = 'error';
  });

/** コピー用の 1 行（読み取り専用 input + コピーボタン） */
function inviteLine(label: string, hint: string, url: string): HTMLElement {
  const id = uid('url');
  const feedback = h('span', { class: 'hint', role: 'status' });
  const input = h('input', { id, type: 'text', readOnly: true, value: url, 'aria-describedby': `${id}-hint` });
  input.addEventListener('focus', () => input.select());
  const copy = h('button', { type: 'button', class: 'btn btn-small' }, 'コピー');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url);
      feedback.textContent = 'コピーしました';
    } catch {
      input.select();
      feedback.textContent = 'コピーできませんでした。選択したので Ctrl+C してください';
    }
    setTimeout(() => (feedback.textContent = ''), 3000);
  });
  const open = h('a', { href: url, class: 'btn btn-small', target: '_blank', rel: 'noopener', style: { textDecoration: 'none' } }, '開く');
  return h('div', { class: 'invite' }, h('label', { for: id }, label), h('span', { id: `${id}-hint`, class: 'hint' }, hint), h('div', { class: 'invite-line' }, input, copy, open, feedback));
}

function inviteBlock(r: SavedRoom): HTMLElement {
  const u = inviteUrls(location.origin, r);
  return h(
    'div',
    { class: 'stack' },
    inviteLine('GM（管理者）', '部屋の設定・タブ・流し込みができます。自分用。', u.gm),
    inviteLine('PL（プレイヤー）', 'チャット・ダイス・キャラクター・駒を操作できます。', u.pl),
    inviteLine('観戦（OBS ブラウザソース用）', '読み取り専用。配信用の透過画面 obs.html を開きます。', u.spectator),
  );
}

function showResult(r: SavedRoom): void {
  const sec = $('#result');
  sec.hidden = false;
  replaceChildren($('#result-body'), h('p', null, `「${r.name || '（名前なし）'}」を作りました。GM のリンクで入って、PL・観戦のリンクを配ってください。`), inviteBlock(r));
  sec.scrollIntoView({ block: 'nearest' });
}

function renderRooms(): void {
  const rooms = loadRooms(localStorage);
  $('#rooms-empty').hidden = rooms.length > 0;
  replaceChildren(
    $('#rooms'),
    ...rooms.map((r) => {
      const u = inviteUrls(location.origin, r);
      const details = h('details', null, h('summary', null, '招待リンクを表示'), inviteBlock(r));
      const forget = h('button', { type: 'button', class: 'btn btn-small' }, '一覧から消す');
      forget.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '一覧から消しますか？', message: `「${r.name || r.roomId}」をこのブラウザの一覧から消します。部屋そのものは消えません（リンクを控えていなければ入れなくなります）。`, okLabel: '消す' }))) return;
        forgetRoom(localStorage, r.roomId);
        renderRooms();
      });
      return h(
        'li',
        { class: 'room-item' },
        h('div', { class: 'room-item-head' }, h('strong', null, r.name || '（名前なし）'), h('span', { class: 'hint' }, `${r.system} ・ ${new Date(r.createdAt).toLocaleString('ja-JP')}`)),
        h('div', { class: 'room-item-links' }, h('a', { class: 'btn btn-primary', href: u.gm, style: { textDecoration: 'none' } }, 'GM で入る'), h('a', { class: 'btn', href: u.pl, style: { textDecoration: 'none' } }, 'PL で入る'), forget),
        details,
      );
    }),
  );
}

$<HTMLFormElement>('#create-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $<HTMLButtonElement>('#create-btn');
  const name = $<HTMLInputElement>('#room-name').value.trim();
  btn.disabled = true;
  status.className = 'hint';
  status.textContent = '作成中…';
  try {
    const system = picker.value();
    const res = await createRoom(api, { ...(name ? { name } : {}), system });
    const saved: SavedRoom = { roomId: res.roomId, name, system, tokens: res.tokens, createdAt: Date.now() };
    saveRoom(localStorage, saved);
    status.textContent = '';
    showResult(saved);
    renderRooms();
  } catch (e) {
    status.className = 'error';
    status.textContent = e instanceof ApiError ? `作成できませんでした: ${e.message}` : `作成できませんでした: ${String(e)}`;
  } finally {
    btn.disabled = false;
  }
});

renderRooms();
