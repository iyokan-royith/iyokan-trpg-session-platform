/**
 * クライアント側の状態と、サーバのイベントを適用する純粋関数。
 * DOM にも通信にも依存しない（node:test でテストする）。更新は常に新しいオブジェクトを返す。
 *
 * サーバ仕様（PROGRESS.md）:
 * - 更新系イベントは更新後の完全なオブジェクトを運ぶ → id で差し替えるだけ。
 * - event.seq は snapshot.seq + 1 から連番。欠番は `gap`（呼び出し側が再接続して snapshot を取り直す）。
 * - メッセージ上限（既定 5000）を超えたら古い順に捨てる。サーバはその旨を配らないので同じ規則で捨てる。
 * - tab.removed はそのタブの発言も消す。character.removed に続く piece.removed はサーバが別イベントで配る。
 */
import type { EventMessage, Participant, RoomEvent, RoomState, SnapshotMessage } from '../../../src/protocol/index.ts';

export const MAX_MESSAGES = 5000;

export interface ClientState {
  /** 部屋の完全状態（snapshot / state.replaced でそのまま採用） */
  state: RoomState;
  self: Participant;
  participants: Participant[];
  /** 最後に適用した seq */
  seq: number;
}

export function fromSnapshot(snap: SnapshotMessage): ClientState {
  return { state: snap.state, self: snap.self, participants: snap.participants, seq: snap.seq };
}

export type ApplyResult =
  | { kind: 'applied'; state: ClientState }
  /** 既に適用済みの seq（重複）。状態は変えない */
  | { kind: 'stale' }
  /** 欠番。再接続して snapshot を取り直す必要がある */
  | { kind: 'gap'; expected: number; got: number };

function upsert<T extends { id: string }>(list: readonly T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}
const without = <T extends { id: string }>(list: readonly T[], id: string): T[] => list.filter((x) => x.id !== id);

/** 1 イベントを状態に反映する（seq の検査はしない） */
export function reduceEvent(cs: ClientState, ev: RoomEvent): ClientState {
  const st = cs.state;
  const withState = (patch: Partial<RoomState>): ClientState => ({ ...cs, state: { ...st, ...patch } });
  switch (ev.type) {
    case 'chat.message': {
      const messages = [...st.messages, ev.message];
      return withState({ messages: messages.length > MAX_MESSAGES ? messages.slice(-MAX_MESSAGES) : messages });
    }
    case 'character.added':
    case 'character.updated':
      return withState({ characters: upsert(st.characters, ev.character) });
    case 'character.removed':
      return withState({ characters: without(st.characters, ev.id) });
    case 'piece.added':
    case 'piece.updated':
      return withState({ pieces: upsert(st.pieces, ev.piece) });
    case 'piece.removed':
      return withState({ pieces: without(st.pieces, ev.id) });
    case 'panel.added':
    case 'panel.updated':
      return withState({ panels: upsert(st.panels, ev.panel) });
    case 'panel.removed':
      return withState({ panels: without(st.panels, ev.id) });
    case 'map.updated':
      return withState({ map: ev.map });
    case 'tab.added':
    case 'tab.updated':
      return withState({ tabs: upsert(st.tabs, ev.tab) });
    case 'tab.removed':
      return withState({ tabs: without(st.tabs, ev.id), messages: st.messages.filter((m) => m.tabId !== ev.id) });
    case 'room.updated':
      return withState({ room: ev.room });
    case 'participant.joined':
    case 'participant.updated': {
      const participants = upsert(cs.participants, ev.participant);
      return { ...cs, participants, self: ev.participant.id === cs.self.id ? ev.participant : cs.self };
    }
    case 'participant.left': {
      const participants = cs.participants.map((p) => (p.id === ev.id ? { ...p, connected: false } : p));
      return { ...cs, participants, self: ev.id === cs.self.id ? { ...cs.self, connected: false } : cs.self };
    }
    case 'state.replaced':
      // 参加者は state に含まれない（参加者イベントで別管理）ので保持する
      return { ...cs, state: ev.state };
  }
}

export function applyEvent(cs: ClientState, msg: EventMessage): ApplyResult {
  if (msg.seq <= cs.seq) return { kind: 'stale' };
  if (msg.seq !== cs.seq + 1) return { kind: 'gap', expected: cs.seq + 1, got: msg.seq };
  return { kind: 'applied', state: { ...reduceEvent(cs, msg.event), seq: msg.seq } };
}
