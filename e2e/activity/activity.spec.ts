import { test, expect } from '../fixtures';
import type { Page } from '../fixtures';
import { ACCOUNTS, apiToken, signIn, signOut } from '../helpers';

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
