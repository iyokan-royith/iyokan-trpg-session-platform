import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CcfoliaImportError, Room, importCcfoliaPiece } from '../src/core/index.ts';
import { setup } from './helpers.ts';

// 推定形（実物未採取。要検証）
const sample = {
  kind: 'character',
  data: {
    name: '探索者 太郎',
    memo: 'メモ',
    initiative: 12,
    externalUrl: 'https://example.com/sheet',
    status: [{ label: 'HP', value: 10, max: 12 }, { label: 'SAN', value: '55', max: '60' }],
    params: [{ label: 'STR', value: '13' }],
    iconUrl: 'https://example.com/icon.png',
    faces: [{ iconUrl: 'https://example.com/f.png', label: '怒り' }],
    x: 3, y: 4, angle: 0, width: 4, height: 4,
    active: true, secret: false, invisible: false, hideStatus: false,
    color: '#ff0000',
    commands: '1D100<=50 STR\nCC<=60 SAN',
    owner: 'uid-123',
    futureKey: { a: 1 },
  },
};

test('公式 Clipboard API の最小使用例を取り込む（実コピー出力ではない）', () => {
  // Source example: https://docs.ccfolia.com/developer-api/clipboard-api.md
  const officialExample = { kind: 'character', data: { name: 'Chicken' } };
  const result = importCcfoliaPiece(officialExample);
  assert.equal(result.character.name, 'Chicken');
  assert.equal(result.character.memo, '');
  assert.deepEqual(result.character.status, []);
  assert.deepEqual(result.character.params, []);
  assert.equal((result.character.ext!.ccfolia as Record<string, unknown>).kind, 'character');
});

test('推定形（合成fixture）を取り込む: 既知キーは写し、残りは ext.ccfolia、iconUrl は image に入れない', () => {
  const r = importCcfoliaPiece(sample);
  const c = r.character;
  assert.equal(c.name, '探索者 太郎');
  assert.equal(c.initiative, 12);
  assert.equal(c.color, '#ff0000');
  assert.equal(c.commands, '1D100<=50 STR\nCC<=60 SAN');
  assert.deepEqual(c.status, [{ label: 'HP', value: 10, max: 12 }, { label: 'SAN', value: 55, max: 60 }]);
  assert.deepEqual(c.params, [{ label: 'STR', value: '13' }]);
  assert.equal(c.image, undefined);
  const ext = c.ext!.ccfolia as Record<string, unknown>;
  assert.equal(ext.iconUrl, 'https://example.com/icon.png');
  assert.equal(ext.owner, 'uid-123');
  assert.deepEqual(ext.futureKey, { a: 1 });
  assert.equal(ext.kind, 'character');
  assert.equal(ext.name, undefined);
  assert.deepEqual(r.placement, { x: 3, y: 4, width: 4, height: 4 });
});

test('JSON 文字列・data だけ・最小形も読める', () => {
  assert.equal(importCcfoliaPiece(JSON.stringify(sample)).character.name, '探索者 太郎');
  const bare = importCcfoliaPiece({ name: 'X' });
  assert.deepEqual(bare.character, { name: 'X', status: [], params: [], memo: '', commands: '', ext: { ccfolia: {} } });
  assert.equal(bare.placement, undefined);
});

test('エラーは分かりやすい', () => {
  assert.throws(() => importCcfoliaPiece('{oops'), (e: Error) => e instanceof CcfoliaImportError && /JSON 構文/.test(e.message));
  assert.throws(() => importCcfoliaPiece([]), CcfoliaImportError);
  assert.throws(() => importCcfoliaPiece({ kind: 'character', data: { memo: 'x' } }), /data\.name/);
  assert.throws(() => importCcfoliaPiece({ kind: 'room', data: { name: 'x' } }), /kind="room"/);
  assert.throws(() => importCcfoliaPiece({ name: 'x', status: [{ label: 'a', value: 'abc' }] }), /status\[0\]\.value/);
  assert.throws(() => importCcfoliaPiece({ name: 'x', params: 'no' }), /params/);
});

test('取り込み結果は character.add でそのまま追加できる', async () => {
  const { room, gm } = setup();
  const { character, placement } = importCcfoliaPiece(sample);
  const r = await room.handle(gm.id, { type: 'character.add', character });
  assert.equal(r.reply.ok, true, JSON.stringify(r.reply));
  const p = await room.handle(gm.id, { type: 'piece.add', piece: { characterId: r.reply.result!.id!, ...placement! } });
  assert.equal(p.reply.ok, true);
  assert.ok(room instanceof Room);
});
