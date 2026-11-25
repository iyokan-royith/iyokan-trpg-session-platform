/**
 * play.html の各部品が共有するもの。部品は `update(cs, ev)` を実装し、main.ts がイベントのたびに呼ぶ。
 */
import type { RoomEvent } from '../../../src/protocol/index.ts';
import type { ApiOptions } from '../lib/api.ts';
import type { RoomClient } from '../lib/client.ts';
import type { ClientState } from '../lib/state.ts';

/** チャット入力欄への差し込み口（chat.ts が実装し、キャラクターのパレットが使う） */
export interface Composer {
  /** 入力欄にテキストを入れてフォーカスする。characterId があれば発言者もそのキャラにする */
  insert(text: string, characterId?: string): void;
  /** 発言者をそのキャラクターにする */
  speakAs(characterId: string): void;
}

export interface PlayContext {
  client: RoomClient;
  api: ApiOptions;
  roomId: string;
  /** 最新の状態（snapshot 前は呼ばない） */
  cs(): ClientState;
  /** GM / PL は true、観戦は false */
  canEdit(): boolean;
  isGm(): boolean;
  composer: Composer;
  /** ページ上部のお知らせ。undefined で消す */
  report(message: string | undefined): void;
}

export interface Component {
  update(cs: ClientState, ev?: RoomEvent): void;
}
