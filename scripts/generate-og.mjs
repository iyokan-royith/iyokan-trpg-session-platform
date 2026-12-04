import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const root = resolve(import.meta.dirname, '..');
const names = ['overlay-subtitle', 'overlay-status', 'overlay-novel'];
const cards = await Promise.all(names.map(async (name, i) => {
  const bytes = await readFile(resolve(root, `clients/examples/images/${name}.jpg`));
  return `<figure><img src="data:image/jpeg;base64,${bytes.toString('base64')}"><figcaption>${['字幕風','ステータス風','ノベル風'][i]}</figcaption></figure>`;
}));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html lang="ja"><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;width:1200px;height:630px;padding:38px 54px;background:#101319;color:#f4f5f8;font:24px/1.45 system-ui,"Yu Gothic UI",sans-serif}.tag{color:#a8c6ff;font-size:17px;font-weight:bold;letter-spacing:3px}h1{font-size:45px;margin:8px 0 5px}p{margin:0 0 23px;color:#c2c8d4;font-size:19px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:17px}figure{margin:0;border:1px solid #42495a;border-radius:12px;overflow:hidden;background:#191e28}img{display:block;width:100%;height:260px;object-fit:cover}figcaption{padding:9px 14px;font-size:19px;font-weight:bold}</style><div class="tag">TRPG SESSION PLATFORM</div><h1>配信画面を、自分の卓に合わせて。</h1><p>3つの画面見本と公開仕様から、配信用UIを作る。</p><main>${cards.join('')}</main></html>`);
  await page.screenshot({ path: resolve(root, 'site/assets/og.png') });
} finally { await browser.close(); }
