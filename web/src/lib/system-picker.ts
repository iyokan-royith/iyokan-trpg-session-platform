/**
 * BCDice システムの検索付き選択。<input type=search> で絞り込み、<select size> のリストから選ぶ（ネイティブ部品のみ）。
 * index.html（部屋作成）と play.html（GM の部屋設定）で共用する。
 */
import { h, uid } from './dom.ts';

export interface SystemInfo {
  id: string;
  name: string;
  sortKey?: string | undefined;
}

export interface SystemPicker {
  element: HTMLElement;
  value(): string;
  setValue(id: string): void;
  setSystems(list: SystemInfo[]): void;
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase();

export function matchSystems(list: readonly SystemInfo[], query: string): SystemInfo[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...list];
  return list.filter((s) => {
    const hay = norm(`${s.name} ${s.id}`);
    return words.every((w) => hay.includes(w));
  });
}

export function createSystemPicker(initial: string, onChange?: (id: string) => void): SystemPicker {
  let systems: SystemInfo[] = [];
  let current = initial;
  const searchId = uid('sys-search');
  const listId = uid('sys-list');
  const countId = uid('sys-count');
  const search = h('input', { id: searchId, type: 'search', autocomplete: 'off', 'aria-controls': listId, 'aria-describedby': countId, placeholder: '例: クトゥルフ / Cthulhu' });
  const select = h('select', { id: listId, size: 7, 'aria-label': 'システムの候補' });
  const count = h('span', { id: countId, class: 'hint', role: 'status' });

  const render = () => {
    const shown = matchSystems(systems, search.value);
    select.replaceChildren(...shown.map((s) => h('option', { value: s.id, selected: s.id === current }, s.name === s.id ? s.name : `${s.name}（${s.id}）`)));
    count.textContent = systems.length === 0 ? '読み込み中…' : `${shown.length} 件 / 現在: ${systems.find((s) => s.id === current)?.name ?? current}`;
  };
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      select.focus();
    }
  });
  select.addEventListener('change', () => {
    current = select.value;
    render();
    onChange?.(current);
  });

  const element = h('div', { class: 'system-picker' }, h('label', { for: searchId }, 'システム（BCDice）'), search, select, count);
  render();
  return {
    element,
    value: () => current,
    setValue(id) {
      current = id;
      render();
    },
    setSystems(list) {
      systems = list;
      render();
    },
  };
}
