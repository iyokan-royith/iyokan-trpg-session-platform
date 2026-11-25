/**
 * ココフォリア駒 JSON の取り込み（クリップボードの JSON を貼る）。core の importCcfoliaPiece を使う。
 * - textarea に貼る（paste イベントでも拾い、すぐ解析してプレビューする）
 * - 「クリップボードから貼り付け」ボタン（Clipboard API。許可が要る／使えない環境では textarea に貼ってもらう）
 * 駒の配置（placement）は P3b（マップ）で使う。ここではキャラクターだけを作る。
 */
import { CcfoliaImportError, importCcfoliaPiece } from '../../../src/core/ccfolia.ts';
import type { CcfoliaImport } from '../../../src/core/ccfolia.ts';
import { makeDialog, showDialog } from '../lib/dialogs.ts';
import { h, replaceChildren, uid } from '../lib/dom.ts';
import type { PlayContext } from './context.ts';

export function parseImport(text: string): { ok: true; value: CcfoliaImport } | { ok: false; message: string } | { ok: 'empty' } {
  if (text.trim() === '') return { ok: 'empty' };
  try {
    return { ok: true, value: importCcfoliaPiece(text) };
  } catch (e) {
    if (e instanceof CcfoliaImportError) return { ok: false, message: e.message };
    throw e;
  }
}

export async function openImportDialog(ctx: PlayContext): Promise<void> {
  const taId = uid('imp');
  const ta = h('textarea', { id: taId, rows: 8, spellcheck: 'false', autofocus: true, class: 'grow', placeholder: '{"kind":"character","data":{"name":"…", …}}' });
  const preview = h('div', { class: 'import-preview', 'aria-live': 'polite' });
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn-primary', disabled: true }, '取り込む');
  const pasteBtn = h('button', { type: 'button', class: 'btn btn-small' }, 'クリップボードから貼り付け');
  let current: CcfoliaImport | undefined;

  const refresh = () => {
    const r = parseImport(ta.value);
    current = undefined;
    submit.disabled = true;
    if (r.ok === 'empty') {
      replaceChildren(preview, h('p', { class: 'hint' }, 'ココフォリアで駒を「クリップボードにコピー」してから、ここに貼り付けます。'));
    } else if (r.ok === false) {
      replaceChildren(preview, h('p', { class: 'error' }, r.message));
    } else {
      current = r.value;
      const c = r.value.character;
      submit.disabled = false;
      replaceChildren(
        preview,
        h('p', null, h('strong', null, c.name), `（ステータス ${c.status?.length ?? 0}・パラメータ ${c.params?.length ?? 0}・パレット ${c.commands ? c.commands.split(/\r?\n/).filter(Boolean).length : 0} 行）`),
        c.memo ? h('p', { class: 'hint' }, c.memo.length > 80 ? `${c.memo.slice(0, 80)}…` : c.memo) : null,
      );
    }
  };
  ta.addEventListener('input', refresh);
  ta.addEventListener('paste', (e) => {
    // 貼り付けた内容が JSON 全体なら、既存の内容を置き換える（貼り間違いの追記を防ぐ）
    const text = e.clipboardData?.getData('text');
    if (text) {
      e.preventDefault();
      ta.value = text;
      refresh();
    }
  });
  pasteBtn.addEventListener('click', async () => {
    try {
      ta.value = await navigator.clipboard.readText();
      refresh();
    } catch {
      error.textContent = 'クリップボードを読めませんでした。入力欄に Ctrl+V で貼り付けてください。';
      error.hidden = false;
      ta.focus();
    }
  });
  refresh();

  const form = h(
    'form',
    { method: 'dialog' },
    h('div', { class: 'field' }, h('label', { for: taId }, 'ココフォリアの駒 JSON'), ta, h('div', null, pasteBtn)),
    preview,
    error,
    h('div', { class: 'dialog-actions' }, h('button', { type: 'submit', value: 'cancel', formnovalidate: true, class: 'btn' }, 'キャンセル'), submit),
  );
  const { dialog } = makeDialog('ココフォリアの駒を取り込む', [form], { class: 'dialog-wide' });
  form.addEventListener('submit', async (ev) => {
    if (((ev as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'cancel') return;
    ev.preventDefault();
    if (!current) return;
    submit.disabled = true;
    error.hidden = true;
    try {
      await ctx.client.send({ type: 'character.add', character: current.character });
      dialog.close('imported');
    } catch (e) {
      error.textContent = `取り込めませんでした: ${(e as Error).message}`;
      error.hidden = false;
      submit.disabled = false;
    }
  });
  await showDialog(dialog);
}
