import { defineConfig } from '@playwright/test';

// Opens the production build (npm run test:build). It needs no server or database, so it also runs on
// every pull request. The full browser tests are in playwright.config.ts.
export default defineConfig({
  testDir: './e2e-build',
  timeout: 30000,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
