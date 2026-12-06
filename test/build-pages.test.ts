import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..');
const built = resolve(root, 'dist/pages/app/index.html');
const landing = resolve(root, 'dist/pages/index.html');
const source = resolve(root, 'clients/standalone/index.html');

function build(apiUrl: string | undefined, pagesUrl?: string) {
  const env = { ...process.env };
  delete env.PAGES_API_URL;
  delete env.PAGES_URL;
  if (apiUrl !== undefined) env.PAGES_API_URL = apiUrl;
  if (pagesUrl !== undefined) env.PAGES_URL = pagesUrl;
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

test('PAGES_URL は紹介ページの OGP を絶対 URL にし、無いときは og:url を省く', () => {
  let r = build('https://api.example.com', 'https://owner.github.io/repo');
  assert.equal(r.status, 0, r.stderr);
  let html = readFileSync(landing, 'utf8');
  assert.ok(html.includes('<meta property="og:url" content="https://owner.github.io/repo/">'));
  assert.ok(html.includes('<meta property="og:image" content="https://owner.github.io/repo/assets/og.png">'));
  assert.ok(html.includes('<meta name="twitter:image" content="https://owner.github.io/repo/assets/og.png">'));
  r = build('https://api.example.com');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /PAGES_URL is not set/);
  html = readFileSync(landing, 'utf8');
  assert.doesNotMatch(html, /og:url/);
  assert.doesNotMatch(html, /__PAGES_URL__/);
  assert.ok(html.includes('<meta property="og:image" content="assets/og.png">'));
});

test('https の URL 以外の PAGES_URL は生成を止める', () => {
  for (const value of ['http://owner.github.io/repo', 'https://owner.github.io/repo?x=1', 'https://owner.github.io/#x', 'not a url']) {
    const r = build('https://api.example.com', value);
    assert.equal(r.status, 1, value);
    assert.match(r.stderr, /PAGES_URL/, value);
  }
});

test('画面の複製は app/ に置かれ、規約リンクは ../ で届く', () => {
  const r = build('https://api.example.com');
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(built, 'utf8');
  for (const f of ['terms', 'privacy', 'contact']) assert.ok(html.includes(`href="../${f}.html"`), f);
  assert.ok(!html.includes('iyokan-trpg-session-platform/blob/main/docs/'));
  assert.match(html, /<meta name="robots" content="noindex">/);
});
test('紹介ページの見本リンクと画像を生成物に含める', () => {
  const r = build('https://api.example.com');
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(landing, 'utf8');
  for (const name of ['overlay-subtitle', 'overlay-status', 'overlay-novel']) {
    assert.ok(html.includes(`src="assets/${name}.jpg"`), name);
    assert.ok(html.includes(`href="examples/${name}.html"`), name);
    assert.ok(readFileSync(resolve(root, `dist/pages/assets/${name}.jpg`)).equals(readFileSync(resolve(root, `clients/examples/images/${name}.jpg`))), name);
  }
  assert.ok(html.includes('部屋を作って配信画面を試す'));
  assert.ok(html.includes('MITライセンスの対象外'));
});
test('配信画面リンクの土台は、生成物では同じサイトの ../examples/、元の HTML では公開ページの絶対 URL', () => {
  const r = build('https://api.example.com');
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(built, 'utf8'), /^const OVERLAY_BASE = '\.\.\/examples\/';$/m);
  assert.match(readFileSync(source, 'utf8'), /^const OVERLAY_BASE = 'https:\/\/[^']+\/examples\/';$/m);
});
test('配信オーバーレイの見本が examples/ にそのまま配られる', () => {
  const r = build('https://api.example.com');
  assert.equal(r.status, 0, r.stderr);
  for (const name of ['overlay-subtitle', 'overlay-status', 'overlay-novel']) {
    const copy = readFileSync(resolve(root, `dist/pages/examples/${name}.html`), 'utf8');
    assert.equal(copy, readFileSync(resolve(root, `clients/examples/${name}.html`), 'utf8'), name);
    assert.match(copy, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(copy, /REPLACE-WITH-PUBLIC-API/);
  }
});
