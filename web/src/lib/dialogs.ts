/**
 * ネイティブ <dialog> を使う小さなダイアログ部品（modern-web-guidance: dialog）。
 * - showModal() で開く（role/aria-modal/フォーカストラップ/Esc は付けない・書かない。ブラウザが担う）
 * - closedby="any"（外側クリックで閉じる。未対応ブラウザでも Esc では閉じる）
 * - 閉じたらフォーカスは呼び出し元に戻る（ブラウザ任せ）。DOM から取り除く。
 */
import { h, uid } from './dom.ts';
import type { Child } from './dom.ts';

/** dialog を開き、閉じたとき returnValue（Esc などは ''）で解決する。閉じたら DOM から外す */
export function showDialog(dlg: HTMLDialogElement): Promise<string> {
  document.body.append(dlg);
  return new Promise((resolve) => {
    dlg.addEventListener(
      'close',
      () => {
        const v = dlg.returnValue;
        dlg.returnValue = '';
        dlg.remove();
        resolve(v);
      },
      { once: true },
    );
    dlg.showModal();
  });
}

export function makeDialog(title: string, body: Child[], opts: { closedby?: 'any' | 'closerequest' | 'none'; class?: string } = {}): { dialog: HTMLDialogElement; titleId: string } {
  const titleId = uid('dlg-title');
  const dialog = h('dialog', { 'aria-labelledby': titleId, closedby: opts.closedby ?? 'any', class: opts.class }, h('h1', { id: titleId, class: 'dialog-title' }, title), ...body);
  return { dialog, titleId };
}

export interface PromptOptions {
  title: string;
  label: string;
  value?: string;
  okLabel?: string;
  maxLength?: number;
}

/** 1 行入力。キャンセルは undefined */
export async function promptDialog(o: PromptOptions): Promise<string | undefined> {
  const inputId = uid('prompt');
  const input = h('input', { id: inputId, name: 'v', type: 'text', required: true, maxlength: o.maxLength ?? 200, autocomplete: 'off', autofocus: true, value: o.value ?? '' });
  const { dialog } = makeDialog(o.title, [
    h(
      'form',
      { method: 'dialog' },
      h('div', { class: 'field' }, h('label', { for: inputId }, o.label), input),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'submit', value: 'cancel', formnovalidate: true, class: 'btn' }, 'キャンセル'), h('button', { type: 'submit', value: 'ok', class: 'btn btn-primary' }, o.okLabel ?? 'OK')),
    ),
  ]);
  const r = await showDialog(dialog);
  const v = input.value.trim();
  return r === 'ok' && v !== '' ? v : undefined;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  okLabel?: string;
}

/** 確認。安全側（キャンセル）に autofocus */
export async function confirmDialog(o: ConfirmOptions): Promise<boolean> {
  const { dialog } = makeDialog(o.title, [
    h('p', null, o.message),
    h(
      'form',
      { method: 'dialog' },
      h('div', { class: 'dialog-actions' }, h('button', { type: 'submit', value: 'cancel', class: 'btn', autofocus: true }, 'キャンセル'), h('button', { type: 'submit', value: 'ok', class: 'btn btn-danger' }, o.okLabel ?? '削除')),
    ),
  ]);
  return (await showDialog(dialog)) === 'ok';
}
