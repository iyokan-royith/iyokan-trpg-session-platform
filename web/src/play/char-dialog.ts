/**
 * キャラクターの追加・編集ダイアログ（<dialog>）。
 * 名前・色・ステータス（ラベル/値/最大値）・パラメータ・メモ・チャットパレット。画像は P3b（画像アップロード UI）。
 */
import type { Character } from '../../../src/protocol/index.ts';
import { makeDialog, showDialog } from '../lib/dialogs.ts';
import { h, uid } from '../lib/dom.ts';
import type { PlayContext } from './context.ts';

const HEX = /^#[0-9a-fA-F]{6}$/;

function removeButton(row: HTMLElement, what: string): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'btn btn-small btn-icon', 'aria-label': `${what}の行を削除` }, '×');
  b.addEventListener('click', () => row.remove());
  return b;
}

export async function openCharacterDialog(ctx: PlayContext, c?: Character): Promise<void> {
  const ids = { name: uid('c-name'), color: uid('c-color'), useColor: uid('c-usecolor'), memo: uid('c-memo'), cmds: uid('c-cmds') };
  const name = h('input', { id: ids.name, type: 'text', required: true, maxlength: 200, autocomplete: 'off', autofocus: true, value: c?.name ?? '' });
  const useColor = h('input', { id: ids.useColor, type: 'checkbox', checked: !!c?.color });
  const color = h('input', { id: ids.color, type: 'color', value: c?.color && HEX.test(c.color) ? c.color : '#3366cc', disabled: !c?.color });
  useColor.addEventListener('change', () => (color.disabled = !useColor.checked));

  const statusRows = h('div', { class: 'rows' });
  const addStatus = (s: { label: string; value: number; max?: number | undefined } = { label: '', value: 0 }) => {
    const row = h('div', { class: 'row-edit row-edit-status', 'data-row': 'status' });
    row.append(
      h('input', { type: 'text', required: true, maxlength: 200, 'aria-label': 'ステータスのラベル', 'data-f': 'label', value: s.label, placeholder: 'HP' }),
      h('input', { type: 'number', step: 'any', required: true, 'aria-label': 'ステータスの値', 'data-f': 'value', value: String(s.value) }),
      h('input', { type: 'number', step: 'any', 'aria-label': 'ステータスの最大値（空欄で最大なし）', 'data-f': 'max', value: s.max === undefined ? '' : String(s.max) }),
      removeButton(row, 'ステータス'),
    );
    statusRows.append(row);
    return row;
  };
  for (const s of c?.status ?? []) addStatus(s);
  const addStatusBtn = h('button', { type: 'button', class: 'btn btn-small' }, 'ステータスを追加');
  addStatusBtn.addEventListener('click', () => addStatus().querySelector('input')?.focus());

  const paramRows = h('div', { class: 'rows' });
  const addParam = (p: { label: string; value: string } = { label: '', value: '' }) => {
    const row = h('div', { class: 'row-edit row-edit-param', 'data-row': 'param' });
    row.append(
      h('input', { type: 'text', required: true, maxlength: 200, 'aria-label': 'パラメータのラベル', 'data-f': 'label', value: p.label, placeholder: 'STR' }),
      h('input', { type: 'text', maxlength: 2000, 'aria-label': 'パラメータの値', 'data-f': 'value', value: p.value }),
      removeButton(row, 'パラメータ'),
    );
    paramRows.append(row);
    return row;
  };
  for (const p of c?.params ?? []) addParam(p);
  const addParamBtn = h('button', { type: 'button', class: 'btn btn-small' }, 'パラメータを追加');
  addParamBtn.addEventListener('click', () => addParam().querySelector('input')?.focus());

  const memo = h('textarea', { id: ids.memo, rows: 3, maxlength: 50000, class: 'grow', value: c?.memo ?? '' });
  const cmds = h('textarea', { id: ids.cmds, rows: 4, maxlength: 50000, class: 'grow', value: c?.commands ?? '', spellcheck: 'false', placeholder: 'CC<={STR} 【筋力】\n1d100<={HP}' });
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn-primary' }, c ? '保存' : '追加');
  const form = h(
    'form',
    { method: 'dialog' },
    h('div', { class: 'field' }, h('label', { for: ids.name }, '名前'), name),
    h('div', { class: 'field' }, h('span', { class: 'label-like' }, '色'), h('span', { class: 'color-row' }, useColor, h('label', { for: ids.useColor }, '色を付ける'), color)),
    h('fieldset', null, h('legend', null, 'ステータス（ラベル / 値 / 最大値）'), statusRows, addStatusBtn),
    h('fieldset', null, h('legend', null, 'パラメータ（ラベル / 値）'), paramRows, addParamBtn),
    h('div', { class: 'field' }, h('label', { for: ids.memo }, 'メモ'), memo),
    h('div', { class: 'field' }, h('label', { for: ids.cmds }, 'チャットパレット（1 行 1 コマンド。{HP} のようにステータス・パラメータを参照できます）'), cmds),
    error,
    h('div', { class: 'dialog-actions' }, h('button', { type: 'submit', value: 'cancel', formnovalidate: true, class: 'btn' }, 'キャンセル'), save),
  );
  const { dialog } = makeDialog(c ? `「${c.name}」を編集` : 'キャラクターを追加', [form], { class: 'dialog-wide' });

  form.addEventListener('submit', async (ev) => {
    const submitter = (ev as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.value === 'cancel') return; // method=dialog に任せて閉じる
    ev.preventDefault();
    const status = [...statusRows.querySelectorAll<HTMLElement>('[data-row]')].map((row) => {
      const f = (k: string) => row.querySelector<HTMLInputElement>(`[data-f="${k}"]`)!;
      const max = f('max').value.trim();
      return { label: f('label').value, value: f('value').valueAsNumber, ...(max !== '' && Number.isFinite(Number(max)) ? { max: Number(max) } : {}) };
    });
    const params = [...paramRows.querySelectorAll<HTMLElement>('[data-row]')].map((row) => ({
      label: row.querySelector<HTMLInputElement>('[data-f="label"]')!.value,
      value: row.querySelector<HTMLInputElement>('[data-f="value"]')!.value,
    }));
    const body = { name: name.value.trim(), status, params, memo: memo.value, commands: cmds.value };
    save.disabled = true;
    error.hidden = true;
    try {
      if (c) await ctx.client.send({ type: 'character.update', id: c.id, patch: { ...body, color: useColor.checked ? color.value : null } });
      else await ctx.client.send({ type: 'character.add', character: { ...body, ...(useColor.checked ? { color: color.value } : {}) } });
      dialog.close('saved');
    } catch (e) {
      error.textContent = `保存できませんでした: ${(e as Error).message}`;
      error.hidden = false;
      save.disabled = false;
    }
  });

  await showDialog(dialog);
}
