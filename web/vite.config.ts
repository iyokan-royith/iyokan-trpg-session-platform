import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * お手本 UI（Vite マルチページ）。web/ 直下の *.html が全部エントリになる（P4 は obs.html を置くだけ）。
 * 開発時は /api（WebSocket 含む）をサーバ（既定 8787）へプロキシする。API_TARGET で変更可。
 * ビルド出力は web/dist（`npm start` のサーバが配る）。
 */
const root = import.meta.dirname;
const repoRoot = resolve(root, '..');
const pages = Object.fromEntries(
  readdirSync(root)
    .filter((f) => f.endsWith('.html'))
    .map((f) => [f.slice(0, -'.html'.length), resolve(root, f)]),
);

export default defineConfig({
  root,
  build: {
    outDir: resolve(root, 'dist'),
    emptyOutDir: true,
    target: 'es2023',
    rollupOptions: { input: pages },
  },
  server: {
    port: 5173,
    // src/protocol・src/core を web/src から import するため、リポジトリ全体を許可する
    fs: { allow: [repoRoot] },
    proxy: {
      '/api': { target: process.env.API_TARGET ?? 'http://127.0.0.1:8787', ws: true, changeOrigin: false },
    },
  },
});
