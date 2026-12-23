import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { policyHeaders } from '../backend/scripts/edge-policy';

const BUILD = join(__dirname, '../frontend/dist/browser');
const SITE = 'http://localhost:4300';
const POLICY = policyHeaders(readFileSync(join(__dirname, '../deploy/nginx.conf'), 'utf8'));

// A build can succeed and still stop at a blank page, for example with two copies of Angular.
test('the production build opens at the sign-in page', async ({ page }) => {
  expect(existsSync(join(BUILD, 'index.html')), 'run "npm run build -w frontend" first').toBe(true);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // What the content security policy blocks, such as an inline script, says so on the console.
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) errors.push(message.text());
  });

  // Answers from the build folder as deploy/nginx.conf does: unknown paths get index.html, and
  // every answer has its security headers.
  await page.route(SITE + '/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: {} });
    const file = join(BUILD, decodeURIComponent(pathname));
    const found = existsSync(file) && statSync(file).isFile();
    return route.fulfill({ path: found ? file : join(BUILD, 'index.html'), headers: POLICY });
  });

  await page.goto(SITE + '/');
  // Soft, so when the app doesn't start, the next line still shows its own error.
  await expect.soft(page).toHaveURL(/\/login(\?|$)/);
  expect(errors, 'errors on the page').toEqual([]);
  await expect(page.getByLabel('Username', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(errors, 'errors on the page').toEqual([]);
});
