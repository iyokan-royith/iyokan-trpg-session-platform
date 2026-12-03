// Pages 配布物（dist/pages）の E2E で共有する補助: 生成・静的サーバ・公開向け API。
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';

export const root = process.cwd();
export const PAGES_URL = 'https://pages.example.test/demo/';

export function buildPages() {
  const build = spawnSync(process.execPath, ['scripts/build-pages.mjs'], { cwd: root, encoding: 'utf8', env: { ...process.env, PAGES_API_URL: '', PAGES_URL } });
  if (build.status !== 0) throw new Error(`Pages build failed: ${build.stderr}`);
}

export async function freePort() {
  const s = net.createServer();
  await new Promise((r, j) => s.listen(0, '127.0.0.1', r).once('error', j));
  const p = s.address().port;
  await new Promise((r, j) => s.close((e) => (e ? j(e) : r())));
  return p;
}

export async function startApi() {
  const port = await freePort();
  const child = spawn(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), 'src/server/main.ts'], { cwd: root, env: { ...process.env, SERVER_PROFILE: 'public', HOST: '127.0.0.1', PORT: String(port), SERVE_CLIENT: 'false' }, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw new Error('public API exited before startup');
    try { if ((await fetch(url)).status < 500) return { child, url }; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error('API startup timeout');
}

const types = { '.html': 'text/html; charset=utf-8', '.png': 'image/png' };
// GitHub Pages と同じく、ディレクトリ URL（/app/）は index.html を返す。末尾のスラッシュ無しの /app は 404 にする。
export async function startPages() {
  const port = await freePort();
  const dir = join(root, 'dist/pages');
  const server = http.createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = join(dir, path.replace(/^\/+/, ''));
    if (!file.startsWith(dir)) { res.writeHead(404); res.end('not found'); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end('not found'); }
  });
  await new Promise((r, j) => server.listen(port, '127.0.0.1', r).once('error', j));
  return { server, url: `http://127.0.0.1:${port}` };
}

export function pngSize(buffer) {
  if (buffer.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error('not a PNG');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}
