/**
 * チャット: タブ・ログ・発言フォーム。
 * - 秘匿は UI の責任（lib/visibility.ts）: 自分宛でも自分発でもない秘話は DOM にも出さない。
 *   シークレットダイスは GM と本人以外には「シークレットダイス」とだけ出す。
 * - 送信は IME 安全な Enter（isComposing / keyCode 229 を見る。modern-web-guidance: ime-safe-enter-submit）。
 * - ログは role="log"（aria-live=polite 相当）。末尾にいるときだけ自動スクロールし、離れているときは「新着 ↓」を出す。
 */
import type { ChatMessage, RoomEvent } from '../../../src/protocol/index.ts';
import { CommandError } from '../lib/client.ts';
import { confirmDialog, promptDialog } from '../lib/dialogs.ts';
import { $, formatTime, h, keepFocus, replaceChildren } from '../lib/dom.ts';
import type { ClientState } from '../lib/state.ts';
import { DICE_OUTCOME_LABEL, diceOutcome, visibleMessages } from '../lib/visibility.ts';
import type { Component, Composer, PlayContext } from './context.ts';

const HEX = /^#[0-9a-fA-F]{6}$/;

export function mountChat(ctx: PlayContext): Component & { composer: Composer } {
  const tabsEl = $('#chat-tabs');
  const wrap = $('.chat-log-wrap');
  const log = $('#chat-log');
  const newBtn = $<HTMLButtonElement>('#chat-new');
  const form = $<HTMLFormElement>('#chat-form');
  const speakerSel = $<HTMLSelectElement>('#chat-speaker');
  const colorIn = $<HTMLInputElement>('#chat-color');
  const colorReset = $<HTMLButtonElement>('#chat-color-reset');
  const whisperBtn = $<HTMLButtonElement>('#chat-whisper-btn');
  const whisperState = $('#chat-whisper-state');
  const whisperList = $('#chat-whisper-list');
  const secretIn = $<HTMLInputElement>('#chat-secret');
  const input = $<HTMLTextAreaElement>('#chat-input');
  const sendBtn = $<HTMLButtonElement>('#chat-send');
  const errorEl = $('#chat-error');
  const tools = $('#chat-tab-tools');

  let activeTab: string | undefined;
  let unread = new Map<string, number>();
  let color: string | undefined;
  let whisperTo = new Set<string>();
  let rendered: string[] = [];
  let tabsSig = '';
  let speakerSig = '';
  let whisperSig = '';
  let latest: ClientState | undefined;
  let sending = false;
  let pendingTab: string | undefined;
  const prefersReduced = matchMedia('(prefers-reduced-motion: reduce)');

  // ---- 発言者・色・秘話 ----
  const speakerOf = (cs: ClientState): ChatMessage['speaker'] => {
    const v = speakerSel.value;
    if (v.startsWith('c:')) {
      const c = cs.state.characters.find((x) => x.id === v.slice(2));
      if (c) return { kind: 'character', characterId: c.id, name: c.name };
    }
    return { kind: 'player', name: cs.self.name };
  };

  function renderSpeakers(cs: ClientState): void {
    const sig = JSON.stringify([cs.self.name, cs.state.characters.map((c) => [c.id, c.name])]);
    if (sig === speakerSig) return;
    speakerSig = sig;
    const cur = speakerSel.value;
    speakerSel.replaceChildren(
      h('option', { value: 'p' }, `${cs.self.name}（プレイヤー）`),
      ...cs.state.characters.map((c) => h('option', { value: `c:${c.id}` }, c.name)),
    );
    speakerSel.value = [...speakerSel.options].some((o) => o.value === cur) ? cur : 'p';
  }

  function setColor(c: string | undefined): void {
    color = c;
    if (c) colorIn.value = c;
    colorReset.disabled = !c;
  }
  colorIn.addEventListener('input', () => setColor(colorIn.value));
  colorReset.addEventListener('click', () => {
    setColor(undefined);
    colorIn.value = '#888888';
  });
  speakerSel.addEventListener('change', () => {
    const cs = latest;
    if (!cs) return;
    const c = speakerSel.value.startsWith('c:') ? cs.state.characters.find((x) => x.id === speakerSel.value.slice(2)) : undefined;
    if (c?.color && HEX.test(c.color)) setColor(c.color);
  });

  function renderWhisper(cs: ClientState): void {
    const others = cs.participants.filter((p) => p.id !== cs.self.id);
    const sig = JSON.stringify(others.map((p) => [p.id, p.name, p.connected]));
    if (sig !== whisperSig) {
      whisperSig = sig;
      whisperTo = new Set([...whisperTo].filter((id) => others.some((p) => p.id === id)));
      keepFocus(whisperList, () =>
        replaceChildren(
          whisperList,
          ...others.map((p) => {
            const cb = h('input', { type: 'checkbox', checked: whisperTo.has(p.id), 'data-key': `w-${p.id}` });
            cb.addEventListener('change', () => {
              if (cb.checked) whisperTo.add(p.id);
              else whisperTo.delete(p.id);
              updateWhisperLabel(cs);
            });
            return h('label', { class: 'check' }, cb, ` ${p.name}`, p.connected ? '' : '（切断中）');
          }),
          others.length === 0 ? h('p', { class: 'hint' }, '他に参加者がいません') : null,
        ),
      );
    }
    updateWhisperLabel(cs);
  }
  function updateWhisperLabel(cs: ClientState): void {
    const names = cs.participants.filter((p) => whisperTo.has(p.id)).map((p) => p.name);
    whisperBtn.textContent = names.length ? `秘話: ${names.join('、')}` : '宛先を選ぶ';
    whisperBtn.classList.toggle('btn-primary', names.length > 0);
    whisperState.textContent = names.length ? `秘話の宛先: ${names.join('、')}` : '秘話なし（全員に送ります）';
  }

  // ---- タブ ----
  function renderTabs(cs: ClientState): void {
    const sig = JSON.stringify([cs.state.tabs, activeTab, [...unread]]);
    if (sig === tabsSig) return;
    tabsSig = sig;
    keepFocus(tabsEl, () =>
      replaceChildren(
        tabsEl,
        ...cs.state.tabs.map((t) => {
          const selected = t.id === activeTab;
          const n = unread.get(t.id) ?? 0;
          const b = h(
            'button',
            { type: 'button', role: 'tab', id: `tab-${t.id}`, 'aria-selected': String(selected), tabindex: selected ? '0' : '-1', class: 'chat-tab', 'data-key': `tab-${t.id}` },
            t.name,
            n > 0 ? h('span', { class: 'badge unread' }, String(n), h('span', { class: 'visually-hidden' }, '件の新着')) : null,
          );
          b.addEventListener('click', () => selectTab(t.id));
          return b;
        }),
      ),
    );
    wrap.setAttribute('role', 'tabpanel');
    if (activeTab) wrap.setAttribute('aria-labelledby', `tab-${activeTab}`);
    $<HTMLButtonElement>('#btn-tab-remove').disabled = cs.state.tabs.length <= 1;
  }
  tabsEl.addEventListener('keydown', (e) => {
    const cs = latest;
    if (!cs || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const tabs = cs.state.tabs;
    const i = tabs.findIndex((t) => t.id === activeTab);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    const t = tabs[next];
    if (!t) return;
    e.preventDefault();
    selectTab(t.id);
    $(`#tab-${CSS.escape(t.id)}`).focus();
  });
  function selectTab(id: string): void {
    if (id === activeTab || !latest) return;
    activeTab = id;
    unread.delete(id);
    rendered = [];
    refresh(latest, undefined, true);
  }

  // ---- ログ ----
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 32;
  const toBottom = () => {
    log.scrollTo({ top: log.scrollHeight, behavior: prefersReduced.matches ? 'instant' : 'smooth' });
    newBtn.hidden = true;
  };
  newBtn.addEventListener('click', () => {
    toBottom();
    log.focus();
  });
  log.addEventListener('scroll', () => {
    if (nearBottom()) newBtn.hidden = true;
  });

  function nameOf(cs: ClientState, id: string): string {
    return cs.participants.find((p) => p.id === id)?.name ?? '（不明）';
  }

  function renderMessage(cs: ClientState, m: ChatMessage, vis: 'full' | 'masked'): HTMLElement {
    const time = h('time', { class: 'msg-time', datetime: new Date(m.createdAt).toISOString() }, formatTime(m.createdAt));
    if (vis === 'masked') {
      return h('li', { class: 'msg msg-masked' }, h('span', { class: 'msg-secret' }, 'シークレットダイス'), time);
    }
    const head = h('div', { class: 'msg-head' }, h('span', { class: 'msg-speaker' }, m.speaker.name), m.speaker.kind === 'character' ? h('span', { class: 'badge' }, 'キャラ') : null);
    if (m.to && m.to.length > 0) {
      head.append(h('span', { class: 'badge badge-secret' }, `秘話 → ${m.to.map((id) => nameOf(cs, id)).join('、')}`));
    }
    if (m.secret) head.append(h('span', { class: 'badge badge-secret' }, 'シークレットダイス'));
    head.append(time);
    const li = h('li', { class: 'msg', 'data-secret': m.secret || (m.to && m.to.length > 0) ? 'true' : null }, head, h('p', { class: 'msg-text', style: m.color ? { color: m.color } : undefined }, m.text));
    if (m.dice) {
      const kind = diceOutcome(m.dice);
      li.append(h('div', { class: 'dice', 'data-outcome': kind }, DICE_OUTCOME_LABEL[kind] ? h('strong', { class: 'dice-label' }, DICE_OUTCOME_LABEL[kind]) : null, h('span', { class: 'dice-result' }, m.dice.result)));
    }
    return li;
  }

  function renderLog(cs: ClientState, forceBottom: boolean): void {
    const items = activeTab ? visibleMessages(cs.state.messages.filter((m) => m.tabId === activeTab), cs.self) : [];
    const keys = items.map((i) => `${i.message.id}:${i.visibility}`);
    let off = 0;
    let append = rendered.length > 0;
    if (rendered.length > 0) {
      // 古い側が捨てられた（上限）場合も差分で扱う
      off = keys.indexOf(rendered[0]!);
      append = off >= 0 && rendered.every((k, i) => keys[off + i] === k);
    }
    const stick = forceBottom || nearBottom();
    let added = 0;
    if (append) {
      for (let i = 0; i < off; i++) log.firstElementChild?.remove();
      const add = items.slice(off + rendered.length);
      let list = log.querySelector('ol');
      if (!list) log.append((list = h('ol', { class: 'msg-list' })));
      for (const it of add) list.append(renderMessage(cs, it.message, it.visibility));
      rendered = keys.slice(off);
      added = add.length;
      if (added > 0 && !stick) newBtn.hidden = false;
    } else {
      const list = h('ol', { class: 'msg-list' }, ...items.map((it) => renderMessage(cs, it.message, it.visibility)));
      log.replaceChildren(list);
      rendered = keys;
      if (items.length === 0) log.append(h('p', { class: 'hint msg-empty' }, 'まだ発言がありません。'));
    }
    if (stick && (forceBottom || !append)) log.scrollTop = log.scrollHeight;
    else if (stick && added > 0) toBottom();
  }

  function refresh(cs: ClientState, ev: RoomEvent | undefined, forceBottom = false): void {
    latest = cs;
    if (pendingTab && cs.state.tabs.some((t) => t.id === pendingTab)) {
      activeTab = pendingTab;
      pendingTab = undefined;
      rendered = [];
      forceBottom = true;
    }
    if (!activeTab || !cs.state.tabs.some((t) => t.id === activeTab)) {
      activeTab = cs.state.tabs[0]?.id;
      rendered = [];
      forceBottom = true;
    }
    if (ev?.type === 'chat.message' && ev.message.tabId !== activeTab && ev.message.authorId !== cs.self.id) {
      const [vis] = visibleMessages([ev.message], cs.self);
      if (vis) unread.set(ev.message.tabId, (unread.get(ev.message.tabId) ?? 0) + 1);
    }
    unread = new Map([...unread].filter(([id]) => cs.state.tabs.some((t) => t.id === id)));
    renderTabs(cs);
    renderLog(cs, forceBottom);
    renderSpeakers(cs);
    renderWhisper(cs);
    const editable = cs.self.role !== 'spectator';
    for (const el of [speakerSel, colorIn, whisperBtn, secretIn, input, sendBtn]) el.disabled = !editable || (el === sendBtn && sending);
    if (!editable) input.placeholder = '観戦者は発言できません';
    tools.hidden = cs.self.role !== 'gm';
  }

  // ---- 送信（IME 安全な Enter）----
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    // 変換確定の Enter は送らない。Safari は compositionend が先に来て isComposing が false になるため keyCode 229 も見る
    if (e.isComposing || e.keyCode === 229) return;
    form.requestSubmit();
  });

  function showError(msg: string | undefined): void {
    errorEl.hidden = !msg;
    errorEl.textContent = msg ?? '';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cs = latest;
    const text = input.value.trim();
    if (!cs || !activeTab || text === '' || sending) return;
    sending = true;
    sendBtn.disabled = true;
    showError(undefined);
    try {
      await ctx.client.send({
        type: 'chat.send',
        tabId: activeTab,
        speaker: speakerOf(cs),
        text,
        ...(color ? { color } : {}),
        ...(whisperTo.size > 0 ? { to: [...whisperTo] } : {}),
        ...(secretIn.checked ? { secret: true } : {}),
      });
      input.value = '';
      // 秘話・シークレットは送るたびに解除する（うっかり続けて秘匿にしない）
      whisperTo = new Set();
      whisperSig = '';
      secretIn.checked = false;
      renderWhisper(cs);
    } catch (err) {
      showError(err instanceof CommandError ? `送信できませんでした: ${err.message}` : `送信できませんでした: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      sending = false;
      sendBtn.disabled = latest?.self.role === 'spectator';
      input.focus();
    }
  });

  // ---- タブ操作（GM）----
  $('#btn-tab-add').addEventListener('click', async () => {
    const name = await promptDialog({ title: 'タブを追加', label: 'タブの名前', okLabel: '追加' });
    if (!name) return;
    try {
      const { id } = await ctx.client.send({ type: 'tab.add', name });
      if (id) {
        pendingTab = id;
        if (latest) refresh(latest, undefined);
      }
    } catch (e) {
      ctx.report(`タブを追加できませんでした: ${(e as Error).message}`);
    }
  });
  $('#btn-tab-rename').addEventListener('click', async () => {
    const t = latest?.state.tabs.find((x) => x.id === activeTab);
    if (!t) return;
    const name = await promptDialog({ title: 'タブの改名', label: 'タブの名前', value: t.name, okLabel: '改名' });
    if (!name || name === t.name) return;
    try {
      await ctx.client.send({ type: 'tab.update', id: t.id, patch: { name } });
    } catch (e) {
      ctx.report(`改名できませんでした: ${(e as Error).message}`);
    }
  });
  $('#btn-tab-remove').addEventListener('click', async () => {
    const t = latest?.state.tabs.find((x) => x.id === activeTab);
    if (!t) return;
    if (!(await confirmDialog({ title: `タブ「${t.name}」を削除しますか？`, message: 'このタブの発言もすべて消えます。元に戻せません。', okLabel: '削除する' }))) return;
    try {
      await ctx.client.send({ type: 'tab.remove', id: t.id });
    } catch (e) {
      ctx.report(`削除できませんでした: ${(e as Error).message}`);
    }
  });

  const composer: Composer = {
    speakAs(characterId) {
      const opt = [...speakerSel.options].find((o) => o.value === `c:${characterId}`);
      if (!opt) return;
      speakerSel.value = opt.value;
      speakerSel.dispatchEvent(new Event('change'));
    },
    insert(text, characterId) {
      if (characterId) this.speakAs(characterId);
      input.value = text;
      input.focus();
      input.setSelectionRange(text.length, text.length);
    },
  };

  return { composer, update: (cs, ev) => refresh(cs, ev) };
}
