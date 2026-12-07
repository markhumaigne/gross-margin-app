import { test, expect, type Page } from '../fixtures';
import { ACCOUNTS, apiToken, navigateInApp, signIn, signOut } from '../helpers';

const row = (page: Page, id: string) =>
  page.getByRole('table', { name: 'Price books' }).getByRole('row').filter({ hasText: id });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const statusFilter = (page: Page) => page.getByLabel('Status filter');
const sidebarLink = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name, exact: true });

/** Opens the Archive page from the sidebar. */
async function openArchive(page: Page) {
  await sidebarLink(page, 'Archive').click();
  await expect(page).toHaveURL(/\/archive$/);
  await expect(page.getByRole('heading', { name: 'Archived price books' })).toBeVisible();
}

/** Clicks Archive on a row and accepts the confirmation. */
async function archive(page: Page, id: string, name: string) {
  page.once('dialog', (d) => {
    expect(d.message()).toBe(
      `Archive ${id} (${name})? It will be deactivated and hidden from the list, and the ` +
        'calculator will ignore its prices and Support.',
    );
    void d.accept();
  });
  await button(page, `Archive ${id}`).click();
  await expect(page.getByRole('status')).toHaveText(
    `${id} archived and deactivated. It is hidden from the list and the calculator ignores it. ` +
      'Open Archive in the sidebar to restore it.',
  );
}

test('the Product Head archives a promo, finds it in the Archive and restores it', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.product);
  // Archived books have their own page, so the status filter has no Archived option.
  await expect(statusFilter(page).locator('option')).toHaveText([
    'All statuses',
    'Active',
    'Inactive',
  ]);
  // Delete is only in the Archive: no row of Price books has it.
  await expect(row(page, 'PL000030')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Delete / })).toHaveCount(0);
  // Cancelling the confirmation changes nothing.
  page.once('dialog', (d) => d.dismiss());
  await button(page, 'Archive PL000030').click();
  await expect(row(page, 'PL000030')).toHaveCount(1);

  await archive(page, 'PL000030', 'November Monitor Sale');
  await expect(row(page, 'PL000030')).toHaveCount(0);
  await page.getByLabel('Search price books').fill('november');
  await expect(page.getByText('No price books match your filters.')).toBeVisible();

  // In the Archive, deactivated, with who archived it, and only Restore or Delete.
  await openArchive(page);
  await expect(statusFilter(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'New price book' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Import ZenPOS price book' })).toHaveCount(0);
  await expect(row(page, 'PL000030')).toContainText('Archived');
  await expect(row(page, 'PL000030')).toContainText('by Demo Product Head');
  await expect(row(page, 'PL000030')).toContainText('Inactive');
  await expect(button(page, 'Restore PL000030')).toBeEnabled();
  await expect(button(page, 'Delete PL000030')).toBeEnabled();
  for (const action of ['Edit', 'Duplicate', 'Activate', 'Deactivate', 'Archive', 'Lock'])
    await expect(page.getByRole('button', { name: `${action} PL000030` })).toHaveCount(0);
  await page.getByLabel('Search price books').fill('');
  await expect(page.getByRole('table', { name: 'Price books' }).locator('tbody tr')).toHaveCount(1);

  // The price book shows it is archived and can't be changed.
  await page.getByRole('link', { name: 'PL000030', exact: true }).click();
  const banner = page.getByRole('note', { name: 'Archived price book' });
  await expect(banner).toContainText('Archived by Demo Product Head on');
  await expect(banner).toContainText('Restore it to make changes.');
  for (const action of ['Edit', 'Duplicate', 'Activate'])
    await expect(button(page, action)).toBeDisabled();
  await expect(button(page, 'Lock')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Back to archive' })).toBeVisible();
  await navigateInApp(page, '/price-books/PL000030/edit');
  await expect(banner).toBeVisible();
  await expect(button(page, 'Save price book')).toHaveCount(0);

  // Restored, it is back as it was, but inactive until someone activates it.
  await navigateInApp(page, '/price-books/PL000030');
  await button(page, 'Restore').click();
  await expect(page.getByRole('status')).toHaveText('PL000030 restored as inactive.');
  await expect(banner).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to price books' }).click();
  await expect(row(page, 'PL000030')).toContainText('Inactive');
  await expect(row(page, 'PL000030')).not.toContainText('Archived');
  await button(page, 'Activate PL000030').click();
  await expect(row(page, 'PL000030')).toContainText('Active');
  await expect(button(page, 'Deactivate PL000030')).toBeEnabled();
});

test("an archived Price ID can't be reused; its name can, and a restore then adds the Price ID", async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.product);
  await archive(page, 'PL000030', 'November Monitor Sale');

  await page.getByRole('link', { name: 'New price book' }).click();
  await page.getByLabel('Auto ID').uncheck();
  await page.getByLabel('Price book name').fill('November Monitor Sale');
  await page.getByLabel('Price ID', { exact: true }).fill('pl000030');
  await page.getByRole('button', { name: 'Save price book' }).click();
  await expect(
    page.getByText(
      'Price ID PL000030 is archived. Restore it, or delete it for good, before using it again.',
    ),
  ).toBeVisible();
  // The name is free, so an automatic Price ID saves.
  await page.getByLabel('Auto ID').check();
  await page.getByRole('button', { name: 'Save price book' }).click();
  await expect(page).toHaveURL(/\/price-books\/PL000035$/);

  await page.getByRole('link', { name: 'Back to price books' }).click();
  await openArchive(page);
  await button(page, 'Restore PL000030').click();
  await expect(page.getByRole('status')).toHaveText(
    'PL000030 restored as inactive. Another price book has its old name, so it is now ' +
      '"November Monitor Sale (PL000030)".',
  );
  await expect(row(page, 'PL000030')).toHaveCount(0);
  await expect(page.getByText('No archived price books.')).toBeVisible();
  await sidebarLink(page, 'Price books').click();
  await expect(row(page, 'PL000030')).toContainText('November Monitor Sale (PL000030)');
});

test('Product Managers and Product Assistants see no Archive, Restore or Delete, nor archived books', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.product);
  await archive(page, 'PL000034', 'December Holiday Promo');
  await signOut(page);

  // The manager works on every PL book; the assistant on PL000013.
  for (const account of [ACCOUNTS.manager, ACCOUNTS.assistant]) {
    await signIn(page, ...account);
    await expect(row(page, 'PL000013')).toBeVisible();
    await expect(row(page, 'PL000034')).toHaveCount(0);
    for (const action of ['Archive', 'Delete', 'Restore'])
      await expect(page.getByRole('button', { name: `${action} PL000013` })).toHaveCount(0);
    await expect(statusFilter(page).locator('option')).toHaveText([
      'All statuses',
      'Active',
      'Inactive',
    ]);
    await expect(sidebarLink(page, 'Archive')).toHaveCount(0);
    await navigateInApp(page, '/archive');
    await expect(page).toHaveURL(/\/forbidden$/);
    await navigateInApp(page, '/price-books/PL000034');
    await expect(page.getByRole('heading', { name: 'Price book not found.' })).toBeVisible();

    // The API refuses too, and never sends the archived book.
    const headers = { Authorization: `Bearer ${await apiToken(page, ...account)}` };
    const pricing = await (await page.request.get('/api/pricing', { headers })).json();
    expect(pricing.books.map((b: { id: string }) => b.id)).not.toContain('PL000034');
    for (const response of [
      await page.request.patch('/api/price-books/PL000013/archive', {
        headers,
        data: { archived: true },
      }),
      await page.request.patch('/api/price-books/PL000034/archive', {
        headers,
        data: { archived: false },
      }),
      await page.request.delete('/api/price-books/PL000013', { headers }),
    ]) {
      expect(response.status()).toBe(403);
      expect((await response.json()).message).toBe(
        'Only the Product Head or an Admin can archive, restore or delete price books.',
      );
    }
    await signOut(page);
  }
});

test('an Admin deletes an archived book for good', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.admin);
  await navigateInApp(page, '/price-books');
  await archive(page, 'PL000030', 'November Monitor Sale');
  await openArchive(page);
  page.once('dialog', (d) => {
    expect(d.message()).toBe('Delete PL000030 (November Monitor Sale)? This cannot be undone.');
    void d.accept();
  });
  await button(page, 'Delete PL000030').click();
  await expect(page.getByRole('status')).toHaveText('PL000030 deleted.');
  await expect(row(page, 'PL000030')).toHaveCount(0);
});

test('archiving and restoring are in the activity log', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.product);
  await archive(page, 'PL000030', 'November Monitor Sale');
  await openArchive(page);
  await button(page, 'Restore PL000030').click();
  await expect(page.getByRole('status')).toHaveText('PL000030 restored as inactive.');

  await page.getByRole('link', { name: 'Activity log' }).click();
  const rows = page.getByRole('table', { name: 'Activity log' }).locator('tbody tr');
  await expect(rows.first()).toContainText('Restored price book');
  await expect(rows.first()).toContainText('PL000030 · November Monitor Sale');
  await expect(rows.nth(1)).toContainText('Archived price book');
  await expect(rows.nth(1)).toContainText('Demo Product Head');

  await rows.nth(1).click();
  const dialog = page.getByRole('dialog', { name: 'Archived price book' });
  await expect(dialog.getByRole('table', { name: 'Changes' }).locator('tbody tr')).toHaveText([
    /Archive.*Not archived.*Archived/,
    /Archived by.*Demo Product Head/,
    /Status.*Active.*Inactive/,
  ]);
});
