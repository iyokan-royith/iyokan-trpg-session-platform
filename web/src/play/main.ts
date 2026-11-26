/**
 * play.html: 部屋への接続と各部品の組み立て。
 * `?room=<id>&token=<token>`（招待リンク）。表示名は初回に聞いて localStorage に覚える。
 */
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/play.css';
import { RoomClient } from '../lib/client.ts';
import type { ClientView } from '../lib/client.ts';
import { promptDialog } from '../lib/dialogs.ts';
import { $, h, replaceChildren } from '../lib/dom.ts';
import { loadDisplayName, loadPid, saveDisplayName, savePid } from '../lib/storage.ts';
import type { ClientState } from '../lib/state.ts';
import { mountCharacters } from './characters.ts';
import { mountChat } from './chat.ts';
import type { Component, PlayContext } from './context.ts';
import { mountMap } from './map-slot.ts';
import { mountParticipants } from './participants.ts';

const params = new URLSearchParams(location.search);
const roomId = params.get('room') ?? '';
const token = params.get('token') ?? '';

const closedBanner = $('#closed-banner');
const globalError = $('#global-error');
const connStatus = $('#conn-status');

function fatal(message: string): void {
  $('#room-title').textContent = '入室できません';
  replaceChildren(closedBanner, message, ' ', h('a', { href: '/' }, '部屋作成ページへ'));
  closedBanner.hidden = false;
  connStatus.textContent = '未接続';
}

const STATUS_LABEL: Record<ClientView['status'], string> = {
  idle: '未接続',
  connecting: '接続中…',
  open: '接続済み',
  reconnecting: '再接続中…',
  closed: '切断',
};

async function ensureName(): Promise<string | undefined> {
  const saved = loadDisplayName(localStorage).trim();
  if (saved) return saved;
  const name = await promptDialog({ title: '表示名を入力', label: 'チャットや参加者一覧に出る名前', okLabel: '入室', maxLength: 200 });
  if (name) saveDisplayName(localStorage, name);
  return name; // キャンセルならサーバ既定（ロール名）
}

async function main(): Promise<void> {
  if (!roomId || !token) {
    fatal('招待リンクが不完全です（room と token が必要です）。');
    return;
  }
  const name = await ensureName();
  const pid = loadPid(sessionStorage, roomId, 'tab');
  const client = new RoomClient({ roomId, token, ...(name ? { name } : {}), ...(pid ? { pid } : {}) });

  let latest: ClientState | undefined;
  const ctx: PlayContext = {
    client,
    api: { baseUrl: '' },
    roomId,
    cs: () => {
      if (!latest) throw new Error('まだ接続していません');
      return latest;
    },
    canEdit: () => latest?.self.role !== 'spectator',
    isGm: () => latest?.self.role === 'gm',
    composer: { insert() {}, speakAs() {} },
    report(message) {
      globalError.hidden = !message;
      globalError.textContent = message ?? '';
    },
  };

  const components: Component[] = [];
  const chat = mountChat(ctx);
  ctx.composer = chat.composer;
  components.push(mountParticipants(ctx), chat, mountCharacters(ctx), mountMap($('#map-slot'), ctx));

  // 幅 1024px 未満ではチャットは既定で閉じた引き出し（マップに重なる）。開閉はヘッダーのボタン。
  const narrow = matchMedia('(max-width: 1023.98px)');
  const toggleBtn = $<HTMLButtonElement>('#toggle-chat');
  let chatUnread = 0;
  const setChatOpen = (open: boolean): void => {
    $('#panel-chat').classList.toggle('chat-hidden', !open);
    if (open) chatUnread = 0;
    const label = open ? 'チャットを隠す' : chatUnread > 0 ? `チャットを表示（未読 ${chatUnread} 件）` : 'チャットを表示';
    toggleBtn.setAttribute('aria-expanded', String(open));
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.title = label;
    toggleBtn.textContent = open ? '▤' : '▥';
    toggleBtn.dataset.unread = !open && chatUnread > 0 ? String(chatUnread) : '';
  };
  const isChatOpen = (): boolean => !$('#panel-chat').classList.contains('chat-hidden');
  setChatOpen(!narrow.matches);
  narrow.addEventListener('change', () => setChatOpen(!narrow.matches));
  toggleBtn.addEventListener('click', () => setChatOpen(!isChatOpen()));
  $('#btn-rename').addEventListener('click', async () => {
    const next = await promptDialog({ title: '表示名の変更', label: '新しい名前', value: latest?.self.name ?? '', okLabel: '変更' });
    if (!next) return;
    try {
      await client.rename(next);
      saveDisplayName(localStorage, next);
    } catch (e) {
      ctx.report(`名前を変更できませんでした: ${(e as Error).message}`);
    }
  });

  let lastShown: ClientState | undefined;
  client.subscribe((view, ev) => {
    connStatus.textContent = STATUS_LABEL[view.status];
    connStatus.dataset.status = view.status;
    if (view.lastError) ctx.report(view.lastError);
    else if (view.status === 'open') ctx.report(undefined);
    if (view.closed && view.closed.kind !== 'client') {
      replaceChildren(closedBanner, view.closed.message, ' ', h('a', { href: '/' }, '部屋作成ページへ'), ' ', h('button', { type: 'button', class: 'btn btn-small', onclick: () => location.reload() }, '再読み込み'));
      closedBanner.hidden = false;
    } else {
      closedBanner.hidden = true;
    }
    const cs = view.state;
    if (cs && cs !== lastShown) {
      lastShown = latest = cs;
      savePid(sessionStorage, roomId, 'tab', cs.self.id);
      for (const c of components) c.update(cs, ev);
      if (ev?.type === 'chat.message' && ev.message.authorId !== cs.self.id && !isChatOpen()) {
        chatUnread++;
        setChatOpen(false);
      }
    }
  });
  client.connect();
}

void main().catch((e: unknown) => {
  fatal(`画面の初期化に失敗しました: ${e instanceof Error ? e.message : String(e)}`);
  console.error(e);
});
