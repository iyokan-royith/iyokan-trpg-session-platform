import type { Character, Piece } from '../../../src/protocol/schemas.ts';
import { h } from './dom.ts';

/** Shared board/OBS token face, name and first-status meter. */
export function appendTokenVisual(el: HTMLElement, piece: Piece, character: Character | undefined, imageUrl: (hash: string) => string): void {
  const image = piece.image ?? character?.image;
  if (image) el.append(h('img', { src: imageUrl(image), alt: '' }));
  else {
    el.style.setProperty('--piece-color', character?.color ?? '#d7a84a');
    const label = character?.name ?? piece.label ?? '駒';
    el.append(h('strong', { class: 'piece-initial', 'aria-hidden': 'true' }, label.trim().slice(0, 1) || '駒'));
  }
  const name = character?.name || piece.label || '駒';
  el.append(h('span', { class: 'map-object-label obs-label' }, name));
  const status = character?.status[0];
  if (status) {
    const max = status.max !== undefined && status.max > 0 ? status.max : Math.max(1, status.value);
    const percent = Math.max(0, Math.min(100, status.value / max * 100));
    const meter = h('span', { class: 'token-meter', role: 'meter', 'aria-label': `${status.label} ${status.value} / ${status.max ?? max}`, 'aria-valuemin': '0', 'aria-valuemax': String(max), 'aria-valuenow': String(status.value) }, h('span', { class: 'token-meter-fill', style: { width: `${percent}%` } }));
    el.append(meter);
  }
}
