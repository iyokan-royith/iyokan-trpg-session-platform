import { defineConfig } from '@playwright/test';
const port = Number(process.env.E2E_PORT);
if (!Number.isInteger(port) || port < 1) throw new Error('E2E_PORT must be assigned by scripts/test-e2e.mjs');
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  reporter: 'list',
  use: { trace: 'retain-on-failure', baseURL: `http://127.0.0.1:${port}`, browserName: 'chromium', headless: true },
  webServer: {
    command: 'npm run build:web && npm start',
    url: `http://127.0.0.1:${port}`,
    env: { PORT: String(port), HOST: '127.0.0.1' },
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 60_000,
  },
});
