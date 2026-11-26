/**
 * 参加者一覧（role・接続状態）と、GM の部屋設定（部屋名・システム）。
 */
import type { Role } from '../../../src/protocol/index.ts';
import { listSystems } from '../lib/api.ts';
import { makeDialog, showDialog } from '../lib/dialogs.ts';
import { $, h, replaceChildren, uid } from '../lib/dom.ts';
import type { ClientState } from '../lib/state.ts';
import { createSystemPicker } from '../lib/system-picker.ts';
import type { Component, PlayContext } from './context.ts';

export const ROLE_LABEL: Record<Role, string> = { gm: 'GM', pl: 'PL', spectator: '観戦' };

export function mountParticipants(ctx: PlayContext): Component {
  const list = $('#people');
  const count = $('#participant-count');
  const settingsBtn = $<HTMLButtonElement>('#btn-room-settings');
  const title = $('#room-title');
  const meta = $('#room-meta');
  let sig = '';

  settingsBtn.addEventListener('click', () => void openRoomSettings(ctx));

  return {
    update(cs: ClientState) {
      title.textContent = cs.state.room.name || '（名前のない部屋）';
      meta.textContent = `システム: ${cs.state.room.system} ／ あなたは ${ROLE_LABEL[cs.self.role]}`;
      document.title = `${cs.state.room.name || '部屋'} — TRPG`;
      settingsBtn.hidden = cs.self.role !== 'gm';
      const next = JSON.stringify([cs.participants, cs.self.id]);
      count.textContent=String(cs.participants.length);
      if (next === sig) return;
      sig = next;
      const order: Record<Role, number> = { gm: 0, pl: 1, spectator: 2 };
      const sorted = [...cs.participants].sort((a, b) => order[a.role] - order[b.role] || Number(b.connected) - Number(a.connected));
      replaceChildren(
        list,
        ...sorted.map((p) =>
          h(
            'li',
            { class: 'person', 'data-connected': String(p.connected) },
            h('span', { class: 'presence', 'aria-hidden': 'true' }),
            h('span', { class: 'person-name' }, p.name, p.id === cs.self.id ? h('span', { class: 'hint' }, '（あなた）') : null),
            h('span', { class: 'badge' }, ROLE_LABEL[p.role]),
            h('span', { class: 'hint' }, p.connected ? '接続中' : '切断'),
          ),
        ),
      );
    },
  };
}

async function openRoomSettings(ctx: PlayContext): Promise<void> {
  const room = ctx.cs().state.room;
  const nameId = uid('rs-name');
  const name = h('input', { id: nameId, type: 'text', maxlength: 200, autocomplete: 'off', value: room.name, autofocus: true });
  const picker = createSystemPicker(room.system);
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn-primary' }, '保存');
  listSystems(ctx.api)
    .then((l) => picker.setSystems(l))
    .catch((e: unknown) => {
      error.textContent = `システム一覧を取得できません: ${e instanceof Error ? e.message : String(e)}`;
      error.hidden = false;
    });
  const form = h(
    'form',
    { method: 'dialog' },
    h('div', { class: 'field' }, h('label', { for: nameId }, '部屋の名前'), name),
    picker.element,
    h('p', { class: 'hint' }, 'システムを変えると、以後の発言は新しいシステムでダイス判定されます。'),
    error,
    h('div', { class: 'dialog-actions' }, h('button', { type: 'submit', value: 'cancel', formnovalidate: true, class: 'btn' }, 'キャンセル'), save),
  );
  const { dialog } = makeDialog('部屋の設定', [form]);
  form.addEventListener('submit', async (ev) => {
    if (((ev as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'cancel') return;
    ev.preventDefault();
    const patch: { name?: string; system?: string } = {};
    if (name.value.trim() !== room.name) patch.name = name.value.trim();
    if (picker.value() !== room.system) patch.system = picker.value();
    if (Object.keys(patch).length === 0) {
      dialog.close('nochange');
      return;
    }
    save.disabled = true;
    error.hidden = true;
    try {
      await ctx.client.send({ type: 'room.update', patch });
      dialog.close('saved');
    } catch (e) {
      error.textContent = `保存できませんでした: ${(e as Error).message}`;
      error.hidden = false;
      save.disabled = false;
    }
  });
  await showDialog(dialog);
}
