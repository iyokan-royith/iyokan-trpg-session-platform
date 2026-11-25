/**
 * マップ領域の差し込み口（P3b がここを実装する）。
 *
 * main.ts は snapshot が届いたあと、イベントのたびに `component.update(cs, ev)` を呼ぶ。
 * cs.state.map / pieces / panels / images が材料。変更は ctx.client.send({ type: 'piece.update', ... }) などで送り、
 * 画面は event で更新する（reply では更新しない）。画像表示は
 * `/api/rooms/${roomId}/images/${hash}?token=...`（画像アップロードは Bearer=gm で POST /images）。
 * 今は枠だけ。
 */
import { h, replaceChildren } from '../lib/dom.ts';
import type { ClientState } from '../lib/state.ts';
import type { Component, PlayContext } from './context.ts';

export function mountMap(container: HTMLElement, _ctx: PlayContext): Component {
  const info = h('p', { class: 'hint' });
  replaceChildren(container, h('div', { class: 'map-placeholder' }, h('p', { class: 'map-placeholder-title' }, 'マップ領域'), h('p', { class: 'hint' }, '背景・駒・パネルの表示と操作は P3b で実装します。'), info));
  return {
    update(cs: ClientState) {
      const m = cs.state.map;
      info.textContent = `${m.width}×${m.height} マス（1 マス ${m.gridSize}px）／ 駒 ${cs.state.pieces.length}・パネル ${cs.state.panels.length}`;
    },
  };
}
