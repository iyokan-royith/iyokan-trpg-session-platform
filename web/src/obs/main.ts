import { RoomClient } from '../lib/client.ts';
import { $, h, replaceChildren } from '../lib/dom.ts';
import { visibleMessages } from '../lib/visibility.ts';
import { appendTokenVisual } from '../lib/map-token.ts';
import type { ClientState } from '../lib/state.ts';
import type { Piece } from '../../../src/protocol/schemas.ts';

const params = new URLSearchParams(location.search);
const roomId = params.get('room') ?? '';
const token = params.get('token') ?? '';
const status = $('#obs-status');
const board = $('#obs-board');
const messages = $('#obs-messages');
const chat = $('#obs-chat');
const imageUrl = (hash: string) => `/api/rooms/${encodeURIComponent(roomId)}/images/${hash}?token=${encodeURIComponent(token)}`;
if (!roomId || !token) { status.textContent = '観戦 URL に room と token が必要です'; }
else {
  const client = new RoomClient({ roomId, token });
  client.subscribe((view) => {
    status.textContent = view.status === 'open' ? '' : view.lastError ?? (view.status === 'closed' ? '接続が終了しました' : '接続中…');
    if (view.state) render(view.state);
  });
  client.connect();
}
function render(cs: ClientState): void {
  if (cs.self.role !== 'spectator') {
    status.textContent = '観戦トークンで開き直してください';
    board.replaceChildren(); messages.replaceChildren();
    return;
  }
  const { state } = cs;
  board.style.aspectRatio = `${state.map.width}/${state.map.height}`;
  board.style.setProperty('--mw', String(state.map.width));
  board.style.setProperty('--mh', String(state.map.height));
  const children: HTMLElement[] = [];
  if (state.map.background) children.push(h('img', { class: 'obs-map', src: imageUrl(state.map.background), alt: '' }));
  if(state.map.showGrid)children.push(h('div',{class:'obs-grid','aria-hidden':'true'}));
  for (const item of [...state.panels, ...state.pieces].sort((a, b) => a.z - b.z)) {
    const isPiece = state.pieces.some(piece => piece.id===item.id);
    const el = h('div', { class: isPiece?'obs-object obs-piece':'obs-object obs-panel' });
    el.style.left = `${item.x / state.map.width * 100}%`; el.style.top = `${item.y / state.map.height * 100}%`;
    el.style.width = `${item.width / state.map.width * 100}%`; el.style.height = `${item.height / state.map.height * 100}%`; el.style.zIndex = String(Math.max(0, Math.min(10000, Math.round(item.z))));
    if(isPiece){const piece=item as Piece,char=piece.characterId?state.characters.find(c=>c.id===piece.characterId):undefined;appendTokenVisual(el,piece,char,imageUrl);}
    else {if(item.image)el.append(h('img',{src:imageUrl(item.image),alt:''}));if('color' in item&&item.color)el.style.backgroundColor=item.color;if('text' in item&&item.text)el.append(h('span',{class:'map-panel-label'},item.text));}
    children.push(el);
  }
  if (state.map.foreground) children.push(h('img', { class: 'obs-map', src: imageUrl(state.map.foreground), alt: '' }));
  replaceChildren(board, ...children);
  const visible = visibleMessages(state.messages, cs.self);
  replaceChildren(messages, ...visible.map(({ message, visibility }) => {
    if (visibility === 'masked') return h('li', { class: 'obs-message obs-masked' }, 'シークレットダイス');
    const who = message.speaker.name;
    const li = h('li', { class: 'obs-message' }, h('span', { class: 'obs-head' }, who), h('span', { class: 'obs-text', style: message.color ? { color: message.color } : undefined }, message.text));
    if (message.dice) li.append(h('strong', { class: 'obs-dice' }, message.dice.result));
    return li;
  }));
  const q = new URLSearchParams(location.search);
  board.hidden = q.get('map') === '0'; chat.hidden = q.get('chat') === '0';
}
