import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
// @ts-ignore The generator's exported JS API is exercised directly by tsx.
import { generateOg } from '../scripts/generate-og.mjs';

const scratchDir = process.env.TMPDIR ?? 'C:/Users/user/AppData/Local/hermes/cache/scratch';

function png1200x630() {
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(1200, 16);
  png.writeUInt32BE(630, 20);
  return png;
}

interface TestContext {
  dir: string;
  outputPath: string;
  original: Buffer;
  browser: { close: () => Promise<void> };
  isClosed: () => boolean;
}

async function withOutput(run: (context: TestContext) => Promise<void>) {
  const dir = await mkdtemp(join(scratchDir, 'generate-og-'));
  const outputPath = join(dir, 'og.png');
  const original = Buffer.from('previous-good-image');
  await writeFile(outputPath, original);
  let closed = false;
  const browser = { close: async () => { closed = true; } };
  try {
    await run({ dir, outputPath, original, browser, isClosed: () => closed });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function assertFailureKeptOutput({ dir, outputPath, original, isClosed }: TestContext) {
  assert.deepEqual(await readFile(outputPath), original);
  assert.deepEqual(await readdir(dir), ['og.png']);
  assert.equal(isClosed(), true);
}

test('OGP capture failure keeps the prior image, leaves no temp file, and closes the browser', async () => {
  await withOutput(async (ctx) => {
    await assert.rejects(generateOg({
      outputPath: ctx.outputPath,
      launchBrowser: async () => ctx.browser,
      capture: async () => { throw new Error('capture failed'); },
    }), /capture failed/);
    await assertFailureKeptOutput(ctx);
  });
});

test('OGP partial temp write failure keeps the prior image, removes temp, and closes the browser', async () => {
  await withOutput(async (ctx) => {
    await assert.rejects(generateOg({
      outputPath: ctx.outputPath,
      launchBrowser: async () => ctx.browser,
      capture: async () => png1200x630(),
      writeTemp: async (path: string, bytes: Buffer) => {
        await writeFile(path, bytes);
        throw new Error('write failed after partial output');
      },
    }), /write failed/);
    await assertFailureKeptOutput(ctx);
  });
});

test('OGP rename failure keeps the prior image, removes temp, and closes the browser', async () => {
  await withOutput(async (ctx) => {
    await assert.rejects(generateOg({
      outputPath: ctx.outputPath,
      launchBrowser: async () => ctx.browser,
      capture: async () => png1200x630(),
      replaceFile: async () => { throw new Error('rename failed'); },
    }), /rename failed/);
    await assertFailureKeptOutput(ctx);
  });
});

test('OGP successful replacement writes the captured 1200x630 PNG and closes the browser', async () => {
  await withOutput(async (ctx) => {
    const expected = png1200x630();
    await generateOg({
      outputPath: ctx.outputPath,
      launchBrowser: async () => ctx.browser,
      capture: async () => expected,
    });
    assert.deepEqual(await readFile(ctx.outputPath), expected);
    assert.deepEqual(await readdir(ctx.dir), ['og.png']);
    assert.equal(ctx.isClosed(), true);
  });
});
