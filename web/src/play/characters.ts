/**
 * キャラクター一覧: 追加・編集・削除、ステータスのその場増減、チャットパレット（クリックで入力欄へ）。
 */
import type { Character } from '../../../src/protocol/index.ts';
import { confirmDialog } from '../lib/dialogs.ts';
import { $, h, keepFocus, replaceChildren } from '../lib/dom.ts';
import { expandPalette, paletteLines } from '../lib/palette.ts';
import type { ClientState } from '../lib/state.ts';
import { openCharacterDialog } from './char-dialog.ts';
import type { Component, PlayContext } from './context.ts';
import { openImportDialog } from './import-dialog.ts';

export function mountCharacters(ctx: PlayContext): Component {
  const list = $('#char-list');
  const collapseBtn=$<HTMLButtonElement>('#btn-char-collapse');
  const empty = $('#char-empty');
  let collapsed=false;
  collapseBtn.addEventListener('click',()=>{collapsed=!collapsed;list.hidden=collapsed;empty.hidden=collapsed||list.childElementCount>0;collapseBtn.setAttribute('aria-expanded',String(!collapsed));$('#h-chars').textContent=`${collapsed?'›':'⌄'} キャラクター`;});
  const addBtn = $<HTMLButtonElement>('#btn-char-add');
  const importBtn = $<HTMLButtonElement>('#btn-char-import');
  let sig = '';

  addBtn.addEventListener('click', () => openCharacterDialog(ctx));
  importBtn.addEventListener('click', () => openImportDialog(ctx));

  async function patchStatus(c: Character, index: number, value: number): Promise<void> {
    if (!Number.isFinite(value)) return;
    const status = c.status.map((s, i) => (i === index ? { ...s, value } : s));
    try {
      await ctx.client.send({ type: 'character.update', id: c.id, patch: { status } });
    } catch (e) {
      ctx.report(`ステータスを更新できませんでした: ${(e as Error).message}`);
      // 入力欄の表示を状態に戻す
      sig = '';
      render(ctx.cs());
    }
  }

  function statusRow(c: Character, i: number, editable: boolean): HTMLElement {
    const s = c.status[i]!;
    const key = `s-${c.id}-${i}`;
    const input = h('input', { type: 'number', step: 'any', value: String(s.value), 'aria-label': `${s.label || 'ステータス'}の値`, disabled: !editable, 'data-key': `${key}-v` });
    input.addEventListener('change', () => {
      const n = input.valueAsNumber;
      if (Number.isNaN(n)) input.value = String(s.value);
      else void patchStatus(c, i, n);
    });
    const step = (d: number, text: string, name: string) => {
      const b = h('button', { type: 'button', class: 'btn btn-small btn-icon', 'aria-label': `${s.label || 'ステータス'}を${name}`, disabled: !editable, 'data-key': `${key}-${d}` }, text);
      b.addEventListener('click', () => void patchStatus(c, i, s.value + d));
      return b;
    };
    const max = s.max !== undefined && s.max > 0 ? s.max : Math.max(1, s.value);
    const percent = Math.max(0, Math.min(100, s.value / max * 100));
    return h('div', { class: 'stat' },
      h('span', { class: 'stat-label' }, s.label || '—'),
      h('span', { class: 'stat-meter', role: 'meter', 'aria-label': `${c.name} ${s.label} ${s.value}/${s.max ?? max}`, 'aria-valuemin': '0', 'aria-valuemax': String(max), 'aria-valuenow': String(s.value) }, h('span', { class: 'stat-meter-fill', style: { width: `${percent}%` } })),
      h('span', { class: 'stat-value' }, `${s.value}${s.max !== undefined ? `/${s.max}` : ''}`),
      step(-1, '−', '減らす'), step(1, '＋', '増やす'));
  }

  function card(c: Character, editable: boolean): HTMLElement {
    const del = h('button', { type: 'button', class: 'btn btn-small', 'data-key': `del-${c.id}`, 'aria-label': `${c.name}を削除` }, '削除');
    del.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: `「${c.name}」を削除しますか？`, message: 'マップ上の駒も消えます。元に戻せません。', okLabel: '削除する' }))) return;
      try {
        await ctx.client.send({ type: 'character.remove', id: c.id });
      } catch (e) {
        ctx.report(`削除できませんでした: ${(e as Error).message}`);
      }
    });
    const speak = h('button', { type: 'button', class: 'btn btn-small', 'aria-label': `${c.name}として発言する` }, '発言者にする');
    speak.addEventListener('click', () => ctx.composer.speakAs(c.id));

    const lines = paletteLines(c.commands);
    const palette = lines.length
      ? h(
          'details',
          { class: 'char-palette' },
          h('summary', null, `チャットパレット（${lines.length}）`),
          h(
            'ul',
            { class: 'palette-list' },
            ...lines.map((line, i) => {
              const text = expandPalette(line, c);
              const b = h('button', { type: 'button', class: 'palette-line', title: line === text ? undefined : line, 'data-key': `pal-${c.id}-${i}` }, text);
              b.addEventListener('click', () => ctx.composer.insert(text, c.id));
              return h('li', null, b);
            }),
          ),
        )
      : null;
    const params = c.params.length
      ? h('details', null, h('summary', null, `パラメータ（${c.params.length}）`), h('dl', { class: 'params' }, ...c.params.flatMap((p) => [h('dt', null, p.label), h('dd', null, p.value)])))
      : null;
    const memo = c.memo ? h('details', null, h('summary', null, 'メモ'), h('p', { class: 'memo' }, c.memo)) : null;

    const actions=h('details',{class:'char-more'});
    actions.append(h('summary',{ 'aria-label':`${c.name}のその他の操作`},'…'),h('div',{class:'char-more-menu'},editable?speak:null,editable?del:null));
    const item=h('li',{class:'char','data-id':c.id,tabindex:editable?'0':undefined,'aria-label':`${c.name}。クリックで編集`},
      h('div',{class:'char-head'},h('span',{class:'swatch',style:c.color?{background:c.color}:undefined,'aria-hidden':'true'}),h('h3',{class:'char-name'},c.name),actions),
      c.status.length?h('div',{class:'stats'},...c.status.map((_,i)=>statusRow(c,i,editable))):null,palette,params,memo);
    item.addEventListener('click',e=>{if(!editable||(e.target as HTMLElement).closest('button,input,details,summary,a'))return;openCharacterDialog(ctx,c);});
    item.addEventListener('keydown',e=>{if(editable&&(e.key==='Enter'||e.key===' ')){if(e.target!==item)return;e.preventDefault();openCharacterDialog(ctx,c);}});
    return item;
  }

  function render(cs: ClientState): void {
    const editable = cs.self.role !== 'spectator';
    addBtn.hidden = importBtn.hidden = !editable;
    const next = JSON.stringify([cs.state.characters, editable]);
    if (next === sig) return;
    sig = next;
    empty.hidden = cs.state.characters.length > 0;
    keepFocus(list, () => replaceChildren(list, ...cs.state.characters.map((c) => card(c, editable))));
  }
  return { update: render };
}
