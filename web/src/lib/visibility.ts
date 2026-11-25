/**
 * 秘匿は UI の責任（サーバは secret / to を全員に配る。仕様書に「秘匿性は無い」と明記）。
 * この UI の規則:
 * - 秘話（to が 1 人以上）: 発言者本人と宛先だけが見られる。それ以外は**表示しない**（GM も例外にしない）。
 * - シークレットダイス（secret）: GM と振った本人以外には「シークレットダイス」とだけ出す（中身は出さない）。
 * - 両方付いている場合は秘話の規則を先に適用する。
 */
import type { ChatMessage, Participant } from '../../../src/protocol/index.ts';

export type MessageVisibility = 'full' | 'masked' | 'hidden';

export function visibilityOf(msg: ChatMessage, self: Pick<Participant, 'id' | 'role'>): MessageVisibility {
  const isAuthor = msg.authorId === self.id;
  if (msg.to && msg.to.length > 0 && !isAuthor && !msg.to.includes(self.id)) return 'hidden';
  if (msg.secret && !isAuthor && self.role !== 'gm') return 'masked';
  return 'full';
}

/** 表示してよい（full / masked）メッセージだけに絞る */
export function visibleMessages(messages: readonly ChatMessage[], self: Pick<Participant, 'id' | 'role'>): Array<{ message: ChatMessage; visibility: 'full' | 'masked' }> {
  const out: Array<{ message: ChatMessage; visibility: 'full' | 'masked' }> = [];
  for (const message of messages) {
    const visibility = visibilityOf(message, self);
    if (visibility !== 'hidden') out.push({ message, visibility });
  }
  return out;
}

export type DiceOutcomeKind = 'critical' | 'fumble' | 'success' | 'failure' | 'neutral';

/** ダイス結果の見た目の種別。クリティカル/ファンブルを成功/失敗より優先する */
export function diceOutcome(d: { success?: boolean; failure?: boolean; critical?: boolean; fumble?: boolean }): DiceOutcomeKind {
  if (d.critical) return 'critical';
  if (d.fumble) return 'fumble';
  if (d.success) return 'success';
  if (d.failure) return 'failure';
  return 'neutral';
}

export const DICE_OUTCOME_LABEL: Record<DiceOutcomeKind, string> = {
  critical: 'クリティカル',
  fumble: 'ファンブル',
  success: '成功',
  failure: '失敗',
  neutral: '',
};
