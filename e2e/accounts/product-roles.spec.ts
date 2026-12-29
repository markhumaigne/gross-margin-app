import { test, expect, type Page } from '../fixtures';
import { ACCOUNTS, apiToken, navigateInApp, signIn, signOut } from '../helpers';

/** Price IDs in the price book list, in order. */
const listedIds = async (page: Page) =>
  (
    await page
      .getByRole('table', { name: 'Price books' })
      .locator('tbody tr td:first-child a')
      .allTextContents()
  ).map((id) => id.trim());

test('the Product Head gives a new Product Manager one promo; screens and API hide the rest', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.product);
  await navigateInApp(page, '/accounts');
  const table = page.getByRole('table', { name: 'Accounts' });
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table).not.toContainText('Demo Admin');

  // User accounts only creates accounts; the list is on Accounts.
  await navigateInApp(page, '/users');
  await expect(page.getByRole('heading', { level: 1, name: 'User accounts' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('Maria Santos');
  await page.getByLabel('New username').fill('maria');
  await page.getByLabel('Password', { exact: true }).fill('Password123!');
  await expect(page.getByLabel('New account role').locator('option')).toHaveText([
    'Product Manager',
    'Product Assistant',
  ]);
  await page.getByLabel('Grant PL000013').check();
  await page.getByRole('button', { name: 'Add account' }).click();
  await expect(page.getByRole('status')).toHaveText('Account maria added for Maria Santos.');
  await page.getByRole('link', { name: 'Open Accounts' }).click();
  await expect(page).toHaveURL(/\/accounts$/);
  await expect(table.getByRole('row', { name: /Maria Santos/ })).toContainText('1 Price ID');
  await signOut(page);

  await signIn(page, 'maria', 'Password123!');
  await expect(page).toHaveURL(/\/price-books$/);
  await expect.poll(() => listedIds(page)).toEqual(['PL000013']);
  await expect(page.getByRole('button', { name: 'Import ZenPOS price book' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'New price book' })).toHaveCount(0);
  await navigateInApp(page, '/price-books/PL000030');
  await expect(page.getByRole('heading', { name: 'Price book not found.' })).toBeVisible();

  const token = await apiToken(page, 'maria', 'Password123!');
  const headers = { Authorization: `Bearer ${token}` };
  const pricing = await (await page.request.get('/api/pricing', { headers })).json();
  expect(pricing.books.map((b: { id: string }) => b.id)).toEqual(['PL000013']);
  const refused = await page.request.patch('/api/price-books/PL000030/active', {
    headers,
    data: { active: false },
  });
  expect(refused.status()).toBe(404);
  const imported = await page.request.post('/api/price-books/import', { headers, data: {} });
  expect(imported.status()).toBe(403);
});

test('the Product Head changes access; the person sees it on their next load', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.assistant);
  await expect.poll(() => listedIds(page)).toEqual(['PL000013']);
  await signOut(page);

  await signIn(page, ...ACCOUNTS.product);
  await navigateInApp(page, '/accounts');
  await page.getByRole('button', { name: 'Edit access of productassistant' }).click();
  const dialog = page.getByRole('dialog', { name: 'Price book access' });
  await dialog.getByLabel('PL · Managed price').check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Access for Demo Product Assistant: PL + 1 Price ID.',
  );
  await signOut(page);

  await signIn(page, ...ACCOUNTS.assistant);
  await expect.poll(() => listedIds(page)).toEqual(['PL000013', 'PL000030', 'PL000034']);
  await expect(page.getByRole('link', { name: 'New price book' })).toBeVisible();
});

test('a resigned Product Manager cannot sign in; their account and activity stay', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.manager);
  await page.getByRole('button', { name: 'Deactivate PL000030', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Activate PL000030', exact: true })).toBeVisible();
  await signOut(page);

  await signIn(page, ...ACCOUNTS.product);
  await navigateInApp(page, '/accounts');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Mark productmanager as Resigned' }).click();
  await expect(page.getByRole('status')).toHaveText('Demo Product Manager is marked Resigned.');
  const row = page.getByRole('row', { name: /Demo Product Manager/ });
  await expect(row).toContainText('Resigned');
  await expect(row.getByRole('button', { name: 'Activate productmanager' })).toHaveCount(0);

  await row.getByRole('link', { name: 'Activity of productmanager' }).click();
  await expect(page).toHaveURL(/\/activity\?account=u-4$/);
  // Their own entries, newest first: the sign-out, then the price book they deactivated.
  const entries = page.getByRole('table', { name: 'Activity log' }).locator('tbody tr');
  await expect(entries.nth(0)).toContainText('Signed out');
  await expect(entries.nth(1)).toContainText('Deactivated price book');
  await expect(entries.nth(1)).toContainText('Demo Product Manager');
  await signOut(page);

  await page.getByLabel('Username').fill('productmanager');
  await page.getByLabel('Password').fill('ProductManager123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'This account is closed because its owner resigned.',
  );
});

test('an Admin transfers the Product Head role', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.admin);
  await navigateInApp(page, '/users');
  await page
    .getByLabel('New Product Head')
    .selectOption({ label: 'Demo Product Manager (productmanager)' });
  await page
    .getByLabel('Role for previous Product Head')
    .selectOption({ label: 'Product Assistant' });
  await page.getByRole('button', { name: 'Transfer Product Head' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Demo Product Manager is now the Product Head. Demo Product Head is now Product Assistant.',
  );
  await signOut(page);
  await signIn(page, ...ACCOUNTS.manager);
  await expect(page.getByRole('link', { name: 'User accounts' })).toBeVisible();
});

test('a price book opens as it is now, and says so when the server can’t be asked', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.assistant);
  const view = page.getByRole('link', { name: 'View PL000013' });
  await expect(view).toBeVisible();
  const products = page.getByRole('table', { name: 'Price book products' });

  await page.route('**/api/price-books/PL000013', (route) => route.abort());
  await view.click();
  await expect(
    page.getByRole('heading', { name: 'The price book could not be opened.' }),
  ).toBeVisible();
  await expect(products).toHaveCount(0);
  await page.unroute('**/api/price-books/PL000013');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(products).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deactivate', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to price books' }).click();
  await expect(view).toBeVisible();

  // Someone else changes it while the list is showing.
  const headers = { Authorization: `Bearer ${await apiToken(page, ...ACCOUNTS.product)}` };
  const changed = await page.request.patch('/api/price-books/PL000013/active', {
    headers,
    data: { active: false },
  });
  expect(changed.status()).toBe(200);
  await view.click();
  await expect(page.getByRole('button', { name: 'Activate', exact: true })).toBeVisible();
});
