import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { ENDPOINTS } from '../src/protocol/index.ts';
import { SPEC_DIR, buildAll } from '../scripts/gen-spec.ts';

const generated = buildAll();

for (const [name, text] of Object.entries(generated)) {
  test(`spec/${name} は zod からの生成結果と一致する（違えば npm run spec:gen）`, () => {
    const committed = readFileSync(resolve(SPEC_DIR, name), 'utf8');
    assert.equal(committed, text);
  });
}

function refs(node: unknown, out: Set<string>) {
  if (Array.isArray(node)) node.forEach((n) => refs(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.add(v);
      else refs(v, out);
    }
  }
}

test('OpenAPI: 全エンドポイントが載り、$ref が解決できる', () => {
  const api = JSON.parse(generated['openapi.json']!);
  assert.equal(api.openapi, '3.1.0');
  for (const ep of ENDPOINTS) assert.ok(api.paths[ep.path]?.[ep.method]?.operationId === ep.operationId, ep.operationId);
  const found = new Set<string>();
  refs(api, found);
  assert.ok(found.size > 0);
  for (const r of found) assert.ok(api.components.schemas[r.replace('#/components/schemas/', '')], r);
});

test('events: 全コマンド・イベントの type が載り、$ref が解決できる', () => {
  const ev = JSON.parse(generated['events.json']!);
  const text = generated['events.json']!;
  for (const t of ['hello', 'chat.send', 'dice.roll', 'piece.update', 'map.update', 'room.update', 'chat.message', 'state.replaced', 'participant.joined', 'snapshot', 'reply']) {
    assert.ok(text.includes(`"${t}"`), t);
  }
  const found = new Set<string>();
  refs(ev, found);
  for (const r of found) assert.ok(ev.$defs[r.replace('#/$defs/', '')], r);
});
