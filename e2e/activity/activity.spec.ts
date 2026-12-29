import { test, expect } from '../fixtures';
import type { Page } from '../fixtures';
import { ACCOUNTS, apiToken, navigateInApp, signIn, signOut } from '../helpers';

// The activity log is append-only, so it is never reset between tests: each test looks at the
// newest entries, which are its own.

const rows = (page: Page) => page.getByRole('table', { name: 'Activity log' }).locator('tbody tr');

async function openActivity(page: Page) {
  await page.getByRole('link', { name: 'Activity log' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Activity log' })).toBeVisible();
  await expect(rows(page).first()).not.toContainText('Loading activity');
}

test('a price book change is logged with who, what, which record and before/after values', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.product);
  await page.getByRole('button', { name: 'Deactivate PL000030', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Activate PL000030', exact: true })).toBeVisible();

  await openActivity(page);
  const newest = rows(page).first();
  await expect(newest).toContainText('Deactivated price book');
  await expect(newest).toContainText('Demo Product Head');
  await expect(newest).toContainText('Product Head');
  await expect(newest).toContainText('PL000030 · November Monitor Sale');
  await expect(newest).toContainText('Succeeded');

  await newest.click();
  const dialog = page.getByRole('dialog', { name: 'Deactivated price book' });
  await expect(dialog).toContainText('Demo Product Head (productteam)');
  await expect(dialog.getByRole('table', { name: 'Changes' }).locator('tbody tr')).toHaveText([
    /Status.*Active.*Inactive/,
  ]);
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await expect(dialog).toHaveCount(0);
});

test('the Accounting Head sees only their own activity, and only their kinds of action', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.product);
  await signOut(page);
  await signIn(page, ...ACCOUNTS.accounting);
  await openActivity(page);
  await expect(page.getByText('You see your own activity.')).toBeVisible();
  await expect(page.getByLabel('Person')).toHaveCount(0);
  await expect(page.getByLabel('Role')).toHaveCount(0);
  const groups = await page
    .getByLabel('Action')
    .locator('optgroup')
    .evaluateAll((els) => els.map((el) => el.getAttribute('label')));
  expect(groups).toEqual(['Sign-in', 'Calculator', 'Activity log']);
  const people = await rows(page).locator('td:nth-child(2)').allTextContents();
  expect(people[0]).toContain('accounting');
  // Earlier test runs may have used this account id for other test accounts; never these.
  expect(people.some((p) => /Demo (Admin|Product Head|Product Manager)/.test(p))).toBe(false);
});

test('product staff see only their own activity; Admin sees everyone and filters by person', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.admin);
  await signOut(page);
  await signIn(page, ...ACCOUNTS.manager);
  await openActivity(page);
  await expect(page.getByText('You see your own activity.')).toBeVisible();
  await expect(page.getByLabel('Person')).toHaveCount(0);
  const people = await rows(page).locator('td:nth-child(2)').allTextContents();
  expect(people.length).toBeGreaterThan(0);
  expect(people[0]).toContain('productmanager');
  // Earlier test runs may have used this account id for other test accounts; never these.
  expect(people.some((p) => /Demo (Admin|Accountant|Product Head)/.test(p))).toBe(false);
  await signOut(page);

  await signIn(page, ...ACCOUNTS.product);
  await openActivity(page);
  await expect(page.getByText('You see your own activity and your team’s.')).toBeVisible();
  await signOut(page);

  await signIn(page, ...ACCOUNTS.admin);
  await openActivity(page);
  await expect(page.getByText("You see every account's activity.")).toBeVisible();
  await page.getByLabel('Person').selectOption({ label: 'Demo Product Manager (productmanager)' });
  await page.getByLabel('Action').selectOption('auth.signed-out');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rows(page).first()).toContainText('Signed out');
  await expect(rows(page).first()).toContainText('Demo Product Manager');
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(rows(page).first()).toContainText('Demo Admin');
});

test('a failed sign-in is logged as refused with the username that was tried', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill('ghost.user');
  await page.getByLabel('Password', { exact: true }).fill('not-a-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid username or password.')).toBeVisible();

  // Only Admins see entries that belong to no account.
  await signIn(page, ...ACCOUNTS.admin);
  await openActivity(page);
  await page.getByLabel('Record').fill('ghost.user');
  await page.getByLabel('Result').selectOption('refused');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  const newest = rows(page).first();
  await expect(newest).toContainText('Failed sign-in');
  await expect(newest).toContainText('No matching account');
  await expect(newest).toContainText('Refused');
  await newest.click();
  await expect(page.getByRole('dialog')).toContainText('Invalid username or password.');
});

test('the filtered list exports to Excel, and the export is logged', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.admin);
  await openActivity(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export to Excel' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^Activity_Log_\d{8}_\d{6}\.xlsx$/);
  await expect(page.getByRole('status')).toHaveText('Exported the filtered activity log to Excel.');
  await expect(rows(page).first()).toContainText('Exported activity log');
});

test('the Person filter shows one entry per account after a username change', async ({ page }) => {
  await apiToken(page, ...ACCOUNTS.manager);
  const admin = await apiToken(page, ...ACCOUNTS.admin);
  const changed = await page.request.patch('/api/users/u-4/username', {
    headers: { Authorization: `Bearer ${admin}` },
    data: { username: 'maria' },
  });
  expect(changed.status()).toBe(200);
  await apiToken(page, 'maria', ACCOUNTS.manager[1]);

  await signIn(page, ...ACCOUNTS.admin);
  await openActivity(page);
  const person = page.getByLabel('Person');
  await expect(person.locator('option', { hasText: 'Demo Product Manager (maria)' })).toHaveCount(
    1,
  );
  await person.selectOption({ label: 'Demo Product Manager (maria)' });
  await page.getByLabel('Action').selectOption('auth.signed-in');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rows(page).nth(0)).toContainText('Signed in as maria');
  await expect(rows(page).nth(1)).toContainText('Signed in as productmanager');

  // An old link names a username, and finds only what was done under it.
  await page.goto('/activity?person=productmanager');
  await expect(rows(page).first()).toContainText('productmanager');
  const people = await rows(page).locator('td:nth-child(2)').allTextContents();
  expect(people.some((p) => p.includes('maria'))).toBe(false);
});

const OUTSIDE = 'Tried a price book outside their access';

/** Shows only the entries with this action. */
async function filterByAction(page: Page, label: string) {
  await page.getByLabel('Action').selectOption({ label });
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rows(page).first()).toContainText(label);
}

test('an attempt at a price book outside their access shows the Admin and the Product Head who, what and from where', async ({
  page,
}) => {
  // The Product Assistant may open PL000013 only. A direct link, as pasted into the address bar.
  await signIn(page, ...ACCOUNTS.assistant);
  const notFound = page.getByRole('heading', { name: 'Price book not found.' });
  for (const id of ['PL999999', 'PL000030']) {
    const asked = page.waitForResponse((r) => r.url().endsWith('/api/price-books/' + id));
    await page.goto('/price-books/' + id);
    await expect(notFound).toBeVisible();
    expect((await asked).status()).toBe(404);
  }
  // From the browser's console, with a made-up address and nothing to save.
  const answers = await page.evaluate(async () => {
    const token = Object.values(sessionStorage)
      .join(' ')
      .match(/[\w-]+\.[\w-]+\.[\w-]+/)![0];
    const send = async (id: string) => {
      const response = await fetch('/api/price-books/' + id, {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + token, 'X-Forwarded-For': '203.0.113.9' },
      });
      return [response.status, await response.text()];
    };
    return [await send('PL000030'), await send('PL999999')];
  });
  expect(answers[0][0]).toBe(404);
  expect(answers[0]).toEqual(answers[1]);
  // Their own price book: opening it adds no entry, changing it does.
  await page.goto('/price-books/PL000013');
  await expect(page.getByRole('button', { name: 'Deactivate', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Activate', exact: true })).toBeVisible();

  // Their own log doesn't say that one of the two Price IDs exists, or that an address is kept.
  await openActivity(page);
  const own = rows(page);
  await expect(own.nth(0)).toContainText('Deactivated price book');
  for (const [n, record] of [
    [1, 'Edit price book PL999999'],
    [2, 'Edit price book PL000030'],
    [3, 'Open price book PL000030'],
    [4, 'Open price book PL999999'],
  ] as const) {
    await expect(own.nth(n)).toContainText('Price book not found');
    await expect(own.nth(n)).toContainText(record);
  }
  await own.nth(2).click();
  const mine = page.getByRole('dialog', { name: 'Price book not found' });
  await expect(mine).toContainText('Price book not found.');
  await expect(mine).not.toContainText('IP address');
  await expect(mine).not.toContainText('outside');
  await mine.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByLabel('Action').locator('option', { hasText: OUTSIDE })).toHaveCount(0);
  await filterByAction(page, 'Price book not found');
  await signOut(page);

  for (const viewer of [ACCOUNTS.admin, ACCOUNTS.product]) {
    await signIn(page, ...viewer);
    await openActivity(page);
    await filterByAction(page, OUTSIDE);
    for (const [n, record, reason] of [
      [0, 'Edit price book PL999999', 'No price book has this Price ID.'],
      [1, 'Edit price book PL000030', 'The price book exists, but it is outside their access.'],
      [2, 'Open price book PL000030', 'The price book exists, but it is outside their access.'],
      [3, 'Open price book PL999999', 'No price book has this Price ID.'],
    ] as const) {
      await expect(rows(page).nth(n)).toContainText('Demo Product Assistant');
      await expect(rows(page).nth(n)).toContainText(record);
      await rows(page).nth(n).click();
      const dialog = page.getByRole('dialog', { name: OUTSIDE });
      await expect(dialog).toContainText(reason);
      await expect(dialog).toContainText('IP address127.0.0.1');
      await expect(dialog).not.toContainText('203.0.113.9');
      await dialog.getByRole('button', { name: 'Close' }).last().click();
    }
    await filterByAction(page, 'Deactivated price book');
    await rows(page).first().click();
    const changed = page.getByRole('dialog', { name: 'Deactivated price book' });
    await expect(changed).toContainText('Demo Product Assistant');
    await expect(changed).toContainText('IP address127.0.0.1');
    await changed.getByRole('button', { name: 'Close' }).last().click();
    await signOut(page);
  }
});

test('a price book taken away while the app is open no longer opens, and the attempt is logged', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.assistant);
  const view = page.getByRole('link', { name: 'View PL000013' });
  await expect(view).toBeVisible();
  const headers = { Authorization: `Bearer ${await apiToken(page, ...ACCOUNTS.product)}` };
  const taken = await page.request.put('/api/users/u-5/access', {
    headers,
    data: { types: [], priceIds: [] },
  });
  expect(taken.status()).toBe(200);
  // The list still shows it, from before.
  await view.click();
  await expect(page.getByRole('heading', { name: 'Price book not found.' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Price book products' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to price books' }).click();
  await expect(page).toHaveURL(/\/price-books$/);
  await expect(view).toHaveCount(0);

  const log = await (await page.request.post('/api/activity/search', { headers, data: {} })).json();
  const [attempt] = log.entries.filter((e: { actorId: string }) => e.actorId === 'u-5');
  expect([attempt.action, attempt.summary, attempt.reason]).toEqual([
    'price-book.outside-access',
    'Open price book PL000013',
    'The price book exists, but it is outside their access.',
  ]);
});

test('a price book given since the page was loaded opens from its direct link', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.assistant);
  await expect(page.getByRole('link', { name: 'PL000013', exact: true })).toBeVisible();
  const head = await apiToken(page, ...ACCOUNTS.product);
  const given = await page.request.put('/api/users/u-5/access', {
    headers: { Authorization: `Bearer ${head}` },
    data: { types: [], priceIds: ['PL000013', 'PL000030'] },
  });
  expect(given.status()).toBe(200);
  await navigateInApp(page, '/price-books/PL000030');
  await expect(page.getByRole('heading', { name: 'November Monitor Sale' })).toBeVisible();
  await expect(page.locator('tr[data-product]').first()).toBeVisible();
});
