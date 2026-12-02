import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..');
const built = resolve(root, 'dist/pages/index.html');
const source = resolve(root, 'clients/standalone/index.html');

function build(apiUrl: string | undefined) {
  const env = { ...process.env };
  delete env.PAGES_API_URL;
  if (apiUrl !== undefined) env.PAGES_API_URL = apiUrl;
  return spawnSync(process.execPath, ['scripts/build-pages.mjs'], { cwd: root, env, encoding: 'utf8' });
}
const defaultServer = () => readFileSync(built, 'utf8').match(/^const DEFAULT_SERVER = ([^\r\n]+);$/m)?.[1];

test('PAGES_API_URL の https オリジンが Pages 版の既定の接続先になり、元の HTML は変わらない', () => {
  const before = readFileSync(source, 'utf8');
  const r = build('https://API.Example.com:443/');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(defaultServer(), JSON.stringify('https://api.example.com'));
  assert.equal(readFileSync(source, 'utf8'), before);
});

test('PAGES_API_URL が無いときは接続できない仮の URL を入れる', () => {
  for (const value of [undefined, '']) {
    const r = build(value);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(defaultServer(), JSON.stringify('https://REPLACE-WITH-PUBLIC-API.example.invalid'));
  }
});

test('https のオリジン以外の PAGES_API_URL は生成を止める', () => {
  for (const value of ['http://api.example.com', 'https://api.example.com/api', 'https://api.example.com/?x=1', 'https://api.example.com/#x', 'https://u:p@api.example.com', 'not a url']) {
    const r = build(value);
    assert.equal(r.status, 1, value);
    assert.match(r.stderr, /PAGES_API_URL/, value);
  }
});
