import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end suite (npm run e2e). See the "E2E tests" section of the README.
 *
 * The server: `webServer` runs e2e/support/start-server.mjs, which resets the LOCAL database, loads the e2e stores and starts
 * `astro dev` on port 8787 (the port the sample stores' sign-in links assume). Each run starts that server itself.
 *
 * Hosts: store A answers on e2e-a.localhost:8787 and the platform on platform.localhost:8787 (Chromium resolves every
 * *.localhost name to loopback); store B has no hostname and is served at /s/e2e-b on the platform host. Specs therefore use
 * absolute URLs from e2e/support/helpers.ts, and `baseURL` is only the platform origin.
 */
const PORT = 8787;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './e2e-results',
  globalSetup: './e2e/global-setup.ts',
  // Three workers, and desktop and mobile at once. Writer specs do not share rows (one store per spec per project).
  // Smoke is one worker, from E2E_SMOKE set by the e2e:smoke script: a path-mode Vite overlay is broadcast to every open page.
  fullyParallel: true,
  workers: process.env.E2E_SMOKE ? 1 : 3,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    // The report opens by itself after a failing run in a terminal; a non-interactive run (CI, a script) never blocks on it.
    ['html', { outputFolder: 'e2e-report', open: process.stdout.isTTY ? 'on-failure' : 'never' }],
  ],
  use: {
    baseURL: `http://platform.localhost:${PORT}`,
    screenshot: 'on',
    video: 'retain-on-failure',
    trace: 'retain-on-failure',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    {
      name: 'mobile',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    },
  ],
  webServer: {
    command: 'node e2e/support/start-server.mjs',
    port: PORT,
    reuseExistingServer: false,
    // A fresh migration run is slow on Windows, and the first request compiles the app.
    timeout: 15 * 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
