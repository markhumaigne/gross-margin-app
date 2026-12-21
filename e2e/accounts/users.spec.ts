import { test, expect } from '../fixtures';
import { ACCOUNTS, navigateInApp, signIn, signOut } from '../helpers';

test('Admin transfers the Accounting Head role; exactly one holder remains', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.admin);
  await navigateInApp(page, '/users');
  await page
    .getByLabel('New Accounting Head')
    .selectOption({ label: 'Demo Product Manager (productmanager)' });
  await page
    .getByLabel('Role for previous Accounting Head')
    .selectOption({ label: 'Product Manager' });
  await page.getByRole('button', { name: 'Transfer role' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Demo Product Manager is now the Accounting Head. Demo Accountant is now Product Manager.',
  );
  await navigateInApp(page, '/accounts');
  const table = page.getByRole('table', { name: 'Accounts' });
  await expect(table.getByText('Accounting Head', { exact: true })).toHaveCount(1);
  await expect(page.getByLabel('Role for accounting')).toHaveValue('product-manager');
  await signOut(page);
  await signIn(page, ...ACCOUNTS.manager);
  await expect(page).toHaveURL(/\/calculator$/);
  await signOut(page);
  await signIn(page, ...ACCOUNTS.accounting);
  await expect(page).toHaveURL(/\/price-books$/);
});

test('Accounting Head cannot be assigned through the role select', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await expect(page.getByLabel('Role for productmanager').locator('option')).toHaveText([
    'Admin',
    'Product Manager',
    'Product Assistant',
  ]);
  await expect(page.getByLabel('Role for accounting')).toHaveCount(0);
  await expect(page.getByLabel('Role for productteam')).toHaveCount(0);
  // Resetting your own password would sign you out; it is offered on other accounts only.
  await expect(page.getByRole('button', { name: 'Reset password of admin' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reset password of accounting' })).toHaveCount(1);
  // Head roles change through the transfers, which are on User accounts.
  const transfer = page.getByRole('row', { name: /Demo Accountant/ }).getByRole('link', {
    name: 'Transfer on User accounts',
  });
  await transfer.click();
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByRole('button', { name: 'Transfer role' })).toBeVisible();
});

test('Admin adds an account that can sign in', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/users');
  await page.getByLabel('New username').fill('pricing.lead');
  await page.getByLabel('Name', { exact: true }).fill('Pricing Lead');
  await page.getByLabel('Password', { exact: true }).fill('Password1');
  await page.getByLabel('New account role').selectOption({ label: 'Product Manager' });
  await page.getByRole('button', { name: 'Add account' }).click();
  await expect(page.getByRole('status')).toHaveText('Account pricing.lead added for Pricing Lead.');
  // The notice and its link read as two sentences, not "Lead.Open Accounts".
  await expect(
    page.getByText('Account pricing.lead added for Pricing Lead. Open Accounts'),
  ).toBeVisible();
  await signOut(page);
  await signIn(page, 'pricing.lead', 'Password1');
  await expect(page).toHaveURL(/\/price-books$/);
});

test('double-clicking Add account creates one account', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/users');
  await page.getByLabel('New username').fill('double.click');
  await page.getByLabel('Name', { exact: true }).fill('Double Click');
  await page.getByLabel('Password', { exact: true }).fill('Password1');
  let posts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/users')) posts++;
  });
  await page.route('**/api/users', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 500));
    await route.continue();
  });
  await page.getByRole('button', { name: 'Add account' }).dblclick();
  await expect(page.getByRole('status')).toHaveText('Account double.click added for Double Click.');
  await page.waitForTimeout(1500);
  expect(posts).toBe(1);
});

test('self-deactivation is refused; deactivated accounts cannot sign in', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await page.getByRole('button', { name: 'Deactivate admin' }).click();
  await expect(page.getByRole('alert')).toHaveText(/You cannot deactivate your own account\./);
  await page.getByRole('button', { name: 'Deactivate productteam' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    /Transfer the Product Head role before deactivating this account\./,
  );
  await page.getByRole('button', { name: 'Deactivate productmanager' }).click();
  await expect(page.getByRole('status')).toHaveText('Demo Product Manager deactivated.');
  await signOut(page);
  await page.getByLabel('Username').fill('productmanager');
  await page.getByLabel('Password').fill('ProductManager123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('This account is inactive. Contact an Admin.');
});

test('a failed role change keeps the stored role', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await page.getByLabel('Role for admin').selectOption({ label: 'Product Manager' });
  await expect(page.getByRole('alert')).toHaveText(/You cannot remove your own Admin role\./);
  await expect(page.getByLabel('Role for admin')).toHaveValue('admin');
});

test('a deactivated user is signed out on their next request', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const pageA = await context.newPage();
    await signIn(pageA, ...ACCOUNTS.manager);
    await expect(pageA).toHaveURL(/\/price-books$/);
    const pageB = await context.newPage();
    await signIn(pageB);
    await navigateInApp(pageB, '/accounts');
    await pageB.getByRole('button', { name: 'Deactivate productmanager' }).click();
    await expect(pageB.getByRole('status')).toHaveText('Demo Product Manager deactivated.');
    await pageA.getByRole('link', { name: 'Price books' }).click();
    await expect(pageA).toHaveURL(/\/login/);
  } finally {
    await context.close();
  }
});

test('Admin changes a username; the person signs in with the new one', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await page.getByRole('button', { name: 'Edit username of productmanager' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit username' });
  await dialog.getByLabel('New username').fill('maria');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Demo Product Manager now signs in as maria.');
  await signOut(page);
  await page.getByLabel('Username', { exact: true }).fill('productmanager');
  await page.getByLabel('Password', { exact: true }).fill(ACCOUNTS.manager[1]);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');
  await signIn(page, 'maria', ACCOUNTS.manager[1]);
});

test('an account change on Accounts does not reload the price books', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await expect(page.getByRole('table', { name: 'Accounts' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const reloads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/pricing')
      reloads.push(request.url());
  });
  await page.getByRole('button', { name: 'Edit username of productmanager' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit username' });
  await dialog.getByLabel('New username').fill('maria');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Demo Product Manager now signs in as maria.');
  await page.waitForLoadState('networkidle');
  expect(reloads).toEqual([]);
});

test('Admin changes their own username and name and stays signed in', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await page.getByRole('button', { name: 'Edit username of admin' }).click();
  await page
    .getByRole('dialog', { name: 'Edit username' })
    .getByLabel('New username')
    .fill('chief');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Demo Admin now signs in as chief.');
  await expect(page.getByRole('row', { name: /chief/ })).toContainText('You');
  await page.getByRole('button', { name: 'Edit name of chief' }).click();
  await page.getByRole('dialog', { name: 'Edit name' }).getByLabel('Name').fill('Mark Humain');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.session-user')).toHaveText('Mark Humain');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Accounts' })).toBeVisible();
  await navigateInApp(page, '/price-books');
  await expect(page).toHaveURL(/\/price-books$/);
});

test('Admin changes their own password and stays signed in', async ({ page }) => {
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await page.getByRole('button', { name: 'Change your password' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change your password' });
  await dialog.getByLabel('Current password').fill('Admin123!');
  await dialog.getByLabel('New password', { exact: true }).fill('NewPass123!');
  await dialog.getByLabel('New password again').fill('Different1!');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The new passwords do not match.');
  await dialog.getByLabel('New password again').fill('NewPass123!');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Your password is changed. Other sessions are signed out.',
  );
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Accounts' })).toBeVisible();
  await signOut(page);
  await page.getByLabel('Username', { exact: true }).fill('admin');
  await page.getByLabel('Password', { exact: true }).fill('Admin123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');
  await signIn(page, 'admin', 'NewPass123!');
});

test('Activity on Accounts follows the account after a username change', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.accounting);
  await signOut(page);
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await page.getByRole('button', { name: 'Edit username of accounting' }).click();
  await page
    .getByRole('dialog', { name: 'Edit username' })
    .getByLabel('New username')
    .fill('karen');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Demo Accountant now signs in as karen.');
  await signOut(page);
  await signIn(page, 'karen', ACCOUNTS.accounting[1]);
  await signOut(page);
  await signIn(page);
  await navigateInApp(page, '/accounts');
  await page.getByRole('link', { name: 'Activity of karen' }).click();
  await expect(page).toHaveURL(/\/activity\?account=u-2$/);
  const entries = page.getByRole('table', { name: 'Activity log' }).locator('tbody tr');
  await expect(entries.filter({ hasText: 'Signed in as karen' }).first()).toBeVisible();
  await expect(entries.filter({ hasText: 'Signed in as accounting' }).first()).toBeVisible();
});
