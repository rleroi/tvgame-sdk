import { defineConfig } from '@playwright/test'

const PORT = 8788

/**
 * End-to-end tests: a real demo server, one browser page as the TV and several as phones.
 * Needs the web apps built first; `npm run e2e` at the repository root does that.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: 'test-results',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // One room server, real game timers: run the files one after another.
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node --conditions=@tvgame/source ../apps/demo/server/main.ts',
    env: { PORT: String(PORT), LOG_DIR: 'test-results/logs' },
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
