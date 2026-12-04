import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname, resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultOutputPath = resolve(root, 'site/assets/og.png');
const names = ['overlay-subtitle', 'overlay-status', 'overlay-novel'];
const captions = ['字幕風', 'ステータス風', 'ノベル風'];

function checkPng(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.isBuffer(buffer) || buffer.length < 24 || !buffer.subarray(0, 8).equals(signature) || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('OGP capture did not return a valid PNG');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width !== 1200 || height !== 630) {
    throw new Error(`OGP PNG must be 1200x630 (got ${width}x${height})`);
  }
}

async function captureOg(browser) {
  const cards = await Promise.all(names.map(async (name, i) => {
    const bytes = await readFile(resolve(root, `clients/examples/images/${name}.jpg`));
    return `<figure><img src="data:image/jpeg;base64,${bytes.toString('base64')}"><figcaption>${captions[i]}</figcaption></figure>`;
  }));
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html lang="ja"><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;width:1200px;height:630px;padding:38px 54px;background:#101319;color:#f4f5f8;font:24px/1.45 system-ui,"Yu Gothic UI",sans-serif}.tag{color:#a8c6ff;font-size:17px;font-weight:bold;letter-spacing:3px}h1{font-size:45px;margin:8px 0 5px}p{margin:0 0 23px;color:#c2c8d4;font-size:19px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:17px}figure{margin:0;border:1px solid #42495a;border-radius:12px;overflow:hidden;background:#191e28}img{display:block;width:100%;height:260px;object-fit:cover}figcaption{padding:9px 14px;font-size:19px;font-weight:bold}</style><div class="tag">TRPG SESSION PLATFORM</div><h1>配信画面を、自分の卓に合わせて。</h1><p>3つの画面見本と公開仕様から、配信用UIを作る。</p><main>${cards.join('')}</main></html>`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode()));
    if (![...document.images].every((image) => image.complete && image.naturalWidth > 0)) {
      throw new Error('An OGP image did not load completely');
    }
  });
  return page.screenshot({ type: 'png' });
}

/** Capture and validate before writing; atomically replace the prior good image. */
export async function generateOg({
  outputPath = defaultOutputPath,
  launchBrowser = () => chromium.launch({ headless: true }),
  capture = captureOg,
  writeTemp = writeFile,
  replaceFile = rename,
  removeTemp = unlink,
} = {}) {
  let browser;
  let tempPath;
  try {
    browser = await launchBrowser();
    const png = await capture(browser);
    checkPng(png);
    tempPath = join(dirname(outputPath), `.${basename(outputPath)}.${randomUUID()}.tmp`);
    await writeTemp(tempPath, png, { flag: 'wx' });
    await replaceFile(tempPath, outputPath);
    tempPath = undefined;
  } finally {
    try {
      if (tempPath) await removeTemp(tempPath);
    } finally {
      if (browser) await browser.close();
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generateOg();
}

