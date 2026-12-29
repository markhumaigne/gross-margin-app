import { test, expect } from '../fixtures';
import { ACCOUNTS, apiToken, navigateInApp, navLinks, signIn, signOut } from '../helpers';

test('unauthenticated deep link goes to sign-in and returns after login', async ({ page }) => {
  await page.goto('/users');
  await expect(page).toHaveURL(/\/login\?returnUrl=%2Fusers$/);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('Admin123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/users$/);
});

test('a signed-out deep link to Accounts returns there after sign-in', async ({ page }) => {
  await page.goto('/accounts');
  await expect(page).toHaveURL(/\/login\?returnUrl=%2Faccounts$/);
  await page.getByLabel('Username').fill(ACCOUNTS.product[0]);
  await page.getByLabel('Password').fill(ACCOUNTS.product[1]);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/accounts$/);
});

test('Escape closes an Accounts dialog', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.product);
  await navigateInApp(page, '/accounts');
  await page.getByRole('button', { name: 'Edit name of productmanager' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit name' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('sign-in errors', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter your username and password.');
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');
});

test('Admin sees every module', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.admin);
  await expect(page).toHaveURL(/\/calculator$/);
  await expect(
    page.getByRole('heading', { name: 'Bank rate deduction calculator', exact: true }),
  ).toBeVisible();
  expect(await navLinks(page)).toEqual([
    'Bank rate calculator',
    'Price books',
    'Archive',
    'Accounts',
    'User accounts',
    'Activity log',
  ]);
  for (const [url, heading] of [
    ['/price-books', 'Price books'],
    ['/archive', 'Archived price books'],
    ['/accounts', 'Accounts'],
    ['/users', 'User accounts'],
  ]) {
    await navigateInApp(page, url);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
});

test('calculator step links stay in the signed-in session', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.admin);
  await page.getByRole('link', { name: /Review rates/ }).click();
  await expect(page).toHaveURL(/\/calculator#configuration$/);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('Accounting Head cannot open Price Books or accounts', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.accounting);
  await expect(page).toHaveURL(/\/calculator$/);
  expect(await navLinks(page)).toEqual(['Bank rate calculator', 'Activity log']);
  await navigateInApp(page, '/sales-report');
  await expect(page).toHaveURL(/\/calculator$/);
  for (const url of ['/price-books', '/archive', '/accounts', '/users']) {
    await navigateInApp(page, url);
    await expect(page).toHaveURL(/\/forbidden$/);
    await expect(
      page.getByText('Your role (Accounting Head) cannot open this page.'),
    ).toBeVisible();
  }
});

test('the Product Head manages accounts but cannot open the calculator', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.product);
  await expect(page).toHaveURL(/\/price-books$/);
  expect(await navLinks(page)).toEqual([
    'Price books',
    'Archive',
    'Accounts',
    'User accounts',
    'Activity log',
  ]);
  await navigateInApp(page, '/users');
  await expect(page.getByRole('heading', { level: 1, name: 'User accounts' })).toBeVisible();
  await navigateInApp(page, '/accounts');
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Accounts' })).toBeVisible();
  for (const url of ['/calculator', '/sales-report']) {
    await navigateInApp(page, url);
    await expect(page).toHaveURL(/\/forbidden$/);
  }
});

test('Product Managers and Product Assistants open only price books and activity', async ({
  page,
}) => {
  for (const account of [ACCOUNTS.manager, ACCOUNTS.assistant]) {
    await signIn(page, ...account);
    await expect(page).toHaveURL(/\/price-books$/);
    expect(await navLinks(page)).toEqual(['Price books', 'Activity log']);
    for (const url of ['/calculator', '/sales-report', '/accounts', '/users', '/archive']) {
      await navigateInApp(page, url);
      await expect(page).toHaveURL(/\/forbidden$/);
    }
    await signOut(page);
  }
});

test('a returnUrl the new user cannot open falls back to their home', async ({ page }) => {
  await page.goto('/login?returnUrl=%2Fsales-report');
  await page.getByLabel('Username').fill('productteam');
  await page.getByLabel('Password').fill('Product123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/price-books$/);
});

test('sign out protects routes again; shell fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, ...ACCOUNTS.admin);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBeTruthy();
  await signOut(page);
  await expect(page).toHaveURL(/\/login/);
  await navigateInApp(page, '/calculator');
  await expect(page).toHaveURL(/\/login\?returnUrl=%2Fcalculator$/);
});

test('a refresh keeps every role signed in on the page they were on', async ({ page }) => {
  const priceBooksOnly = ['Price books', 'Activity log'];
  for (const [account, home, modules] of [
    [
      ACCOUNTS.admin,
      /\/calculator$/,
      [
        'Bank rate calculator',
        'Price books',
        'Archive',
        'Accounts',
        'User accounts',
        'Activity log',
      ],
    ],
    [ACCOUNTS.accounting, /\/calculator$/, ['Bank rate calculator', 'Activity log']],
    [
      ACCOUNTS.product,
      /\/price-books$/,
      ['Price books', 'Archive', 'Accounts', 'User accounts', 'Activity log'],
    ],
    [ACCOUNTS.manager, /\/price-books$/, priceBooksOnly],
    [ACCOUNTS.assistant, /\/price-books$/, priceBooksOnly],
  ] as const) {
    await signIn(page, ...account);
    await expect(page).toHaveURL(home);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page).toHaveURL(home);
    expect(await navLinks(page)).toEqual(modules);
    await signOut(page);
  }

  // A deeper page comes back with its data.
  await signIn(page, ...ACCOUNTS.manager);
  await expect(page.getByRole('link', { name: 'View PL000013' })).toBeVisible();
  await navigateInApp(page, '/price-books/PL000013');
  await expect(page.getByRole('table', { name: 'Price book products' })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/price-books\/PL000013$/);
  await expect(page.getByRole('table', { name: 'Price book products' })).toBeVisible();
});

test('a refresh after signing out stays on the sign-in page', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.manager);
  await signOut(page);
  await page.reload();
  await expect(page.getByLabel('Username', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

test('a refresh after the server ended the session asks to sign in again', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.manager);
  // A password reset ends the sessions started before it.
  const headers = { Authorization: 'Bearer ' + (await apiToken(page, ...ACCOUNTS.product)) };
  const users = (await (await page.request.get('/api/users', { headers })).json()) as {
    id: string;
    username: string;
  }[];
  const manager = users.find((user) => user.username === ACCOUNTS.manager[0])!;
  const reset = await page.request.post(`/api/users/${manager.id}/password`, {
    headers,
    data: { password: 'NewPassword123!' },
  });
  expect(reset.status()).toBe(200);
  await page.reload();
  await expect(page).toHaveURL(/\/login\?returnUrl=%2Fprice-books$/);
  await signIn(page, ACCOUNTS.manager[0], 'NewPassword123!');
  await expect(page).toHaveURL(/\/price-books$/);
});

test('the page a session ended on opens for the same person again, not for the next one', async ({
  page,
}) => {
  const head = { Authorization: 'Bearer ' + (await apiToken(page, ...ACCOUNTS.product)) };
  const latest = async (account: readonly [string, string]) => {
    const headers = { Authorization: 'Bearer ' + (await apiToken(page, ...account)) };
    const log = await (
      await page.request.post('/api/activity/search', { headers, data: {} })
    ).json();
    return log.entries.slice(0, 2).map((e: { action: string }) => e.action);
  };
  const manager = ['productmanager', 'NewPassword123!'] as const;
  await signIn(page, ...ACCOUNTS.manager);
  for (const ended of ['while it was open', 'by the time it was refreshed']) {
    // The Product Manager may open PL000030; the Product Assistant may not.
    await navigateInApp(page, '/price-books/PL000030');
    await expect(page.getByRole('table', { name: 'Price book products' })).toBeVisible();
    // A password reset ends the sessions started before it.
    const reset = await page.request.post('/api/users/u-4/password', {
      headers: head,
      data: { password: manager[1] },
    });
    expect(reset.status()).toBe(200);
    if (ended === 'while it was open')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    else await page.reload();
    await expect(page).toHaveURL(/\/login\?returnUrl=%2Fprice-books%2FPL000030$/);

    await signIn(page, ...ACCOUNTS.assistant);
    await expect(page.getByRole('link', { name: 'View PL000013' })).toBeVisible();
    await expect(page).toHaveURL(/\/price-books$/);
    // Nothing says that the Product Assistant tried PL000030: only this sign-in and the check's own.
    expect(await latest(ACCOUNTS.assistant)).toEqual(['auth.signed-in', 'auth.signed-in']);
    await signOut(page);

    await page.goto('/price-books/PL000030');
    await signIn(page, ...manager);
    await expect(page).toHaveURL(/\/price-books\/PL000030$/);
    await expect(page.getByRole('table', { name: 'Price book products' })).toBeVisible();
  }
  // The same person goes straight back to it.
  await page.evaluate(() => sessionStorage.setItem('ledger.token', 'not a token'));
  await page.reload();
  await expect(page).toHaveURL(/\/login\?returnUrl=%2Fprice-books%2FPL000030$/);
  await signIn(page, ...manager);
  await expect(page).toHaveURL(/\/price-books\/PL000030$/);
});

test('calculator keeps its state between pages until sign-out', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.admin);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await page.getByLabel('Search payment methods').fill('BDO PAY/CASA');
  await page.getByLabel('Rate percentage', { exact: true }).fill('4.00');
  await nav.getByRole('link', { name: 'Price books' }).click();
  await nav.getByRole('link', { name: 'Bank rate calculator' }).click();
  await expect(page.getByLabel('Rate percentage', { exact: true })).toHaveValue('4.00');
  await signOut(page);
  await signIn(page, ...ACCOUNTS.admin);
  await page.getByLabel('Search payment methods').fill('BDO PAY/CASA');
  await expect(page.getByLabel('Rate percentage', { exact: true })).not.toHaveValue('4.00');
});
