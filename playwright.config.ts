import { config } from 'dotenv';
import { defineConfig } from '@playwright/test';

config({ path: 'backend/.env', quiet: true });

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 60000,
  workers: 1,
  fullyParallel: false,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4300',
    browserName: 'chromium',
    channel: 'chrome',
    headless: true,
    timezoneId: 'Asia/Manila',
    viewport: { width: 1440, height: 1100 },
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  // Dedicated test ports keep an open accounting session untouched and ensure fresh API code.
  webServer: [
    {
      command: 'npm run start -w backend',
      url: 'http://127.0.0.1:3100/api/health',
      env: {
        PORT: '3100',
        DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
        AUTH_SECRET: process.env.AUTH_SECRET ?? '',
      },
      reuseExistingServer: false,
      timeout: 60000,
    },
    // The same API with small limits, for calculator/workbook-limits.spec.ts.
    {
      command: 'npm run start:limited -w backend',
      url: 'http://127.0.0.1:3101/api/health',
      env: {
        PORT: '3101',
        DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
        AUTH_SECRET: process.env.AUTH_SECRET ?? '',
      },
      reuseExistingServer: false,
      timeout: 60000,
    },
    {
      command:
        'npm exec -w frontend -- ng serve --host 127.0.0.1 --port 4300 --proxy-config proxy.e2e.json',
      url: 'http://127.0.0.1:4300',
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
});
