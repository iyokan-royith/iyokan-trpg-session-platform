/**
 * `npm run dev`: サーバ（tsx watch ではなく通常起動 8787）と vite dev（5173）を同時に起動する。
 * どちらかが落ちたら両方止める。Ctrl+C で両方に SIGINT。
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

const run = (label: string, args: string[]): ChildProcess => {
  const p = spawn(process.execPath, args, { stdio: ['inherit', 'pipe', 'pipe'], env: process.env });
  const prefix = (s: Buffer) =>
    s.toString().split(/\r?\n/).filter(Boolean).map((l) => `[${label}] ${l}`).join('\n') + '\n';
  p.stdout?.on('data', (d: Buffer) => process.stdout.write(prefix(d)));
  p.stderr?.on('data', (d: Buffer) => process.stderr.write(prefix(d)));
  return p;
};

const children = [
  run('server', ['--import', 'tsx', 'src/server/main.ts']),
  run('vite', ['node_modules/vite/bin/vite.js', '--config', 'web/vite.config.ts']),
];
let stopping = false;
const stop = (code: number) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGINT');
  setTimeout(() => process.exit(code), 500);
};
for (const c of children) c.on('exit', (code) => stop(code ?? 1));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stop(0));
console.log('dev: server http://localhost:8787 / vite http://localhost:5173 (open the vite one)');
