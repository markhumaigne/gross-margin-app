import { test, expect, type Page } from '../fixtures';
import { ACCOUNTS, apiToken, navigateInApp, signIn, signOut } from '../helpers';

const row = (page: Page, id: string) =>
  page.getByRole('table', { name: 'Price books' }).getByRole('row').filter({ hasText: id });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/**
 * Every control that would change the book is disabled; View still works. Archive is shown to
 * the Product Head and Admins only (issue #14); Delete is only on the Archive page.
 */
async function expectLockedRow(page: Page, id: string, archives = true) {
  await expect(row(page, id)).toContainText('Locked');
  await expect(row(page, id)).toContainText('by Demo Product Head');
  for (const action of ['Edit', 'Duplicate', 'Deactivate', ...(archives ? ['Archive'] : [])])
    await expect(button(page, `${action} ${id}`)).toBeDisabled();
  await expect(button(page, `Delete ${id}`)).toHaveCount(0);
  await expect(page.getByRole('link', { name: `View ${id}`, exact: true })).toBeVisible();
}

test('the Product Head locks a promo: it stays active and nobody can change it until unlocked', async ({
  page,
}) => {
  await signIn(page, ...ACCOUNTS.product);
  await button(page, 'Lock PL000013').click();
  await expect(page.getByRole('status')).toHaveText(
    'PL000013 locked. Nobody can change it until it is unlocked.',
  );
  await expectLockedRow(page, 'PL000013');
  await expect(row(page, 'PL000013')).toContainText('Active');
  await expect(button(page, 'Unlock PL000013')).toBeEnabled();
  // Other books are untouched.
  await expect(button(page, 'Deactivate PL000030')).toBeEnabled();

  // The editor shows who locked it and offers no way to change it.
  await page.getByRole('link', { name: 'PL000013', exact: true }).click();
  const banner = page.getByRole('note', { name: 'Locked price book' });
  await expect(banner).toContainText('Locked by Demo Product Head on');
  await expect(banner).toContainText('It stays active, and the calculator keeps applying it.');
  await expect(banner).toContainText('Unlock it to make changes.');
  await expect(button(page, 'Edit')).toBeDisabled();
  await expect(button(page, 'Duplicate')).toBeDisabled();
  await expect(button(page, 'Deactivate')).toBeDisabled();
  await expect(button(page, 'Unlock')).toBeEnabled();

  // Even the edit address only shows the book.
  await navigateInApp(page, '/price-books/PL000013/edit');
  await expect(banner).toBeVisible();
  await expect(button(page, 'Save price book')).toHaveCount(0);
  await expect(button(page, 'Add products')).toHaveCount(0);
  await signOut(page);

  // The Product Assistant works on PL000013 but can neither change nor unlock it.
  await signIn(page, ...ACCOUNTS.assistant);
  await expectLockedRow(page, 'PL000013', false);
  await expect(button(page, 'Unlock PL000013')).toHaveCount(0);
  await page.getByRole('link', { name: 'PL000013', exact: true }).click();
  await expect(banner).toContainText('Ask the Product Head or an Admin to unlock it.');
  await expect(button(page, 'Unlock')).toHaveCount(0);

  // The API refuses too, not just the screen.
  const headers = { Authorization: `Bearer ${await apiToken(page, ...ACCOUNTS.assistant)}` };
  const locked =
    'Price book PL000013 is locked by Demo Product Head. Ask the Product Head or an Admin to unlock it first.';
  for (const response of [
    await page.request.patch('/api/price-books/PL000013/active', {
      headers,
      data: { active: false },
    }),
    await page.request.post('/api/price-books/PL000013/duplicate', { headers, data: {} }),
  ]) {
    expect(response.status()).toBe(409);
    expect((await response.json()).message).toBe(locked);
  }
  // Deleting is for the Product Head and Admins only, locked or not.
  expect((await page.request.delete('/api/price-books/PL000013', { headers })).status()).toBe(403);
  const unlock = await page.request.patch('/api/price-books/PL000013/lock', {
    headers,
    data: { locked: false },
  });
  expect(unlock.status()).toBe(403);
  await signOut(page);

  // Unlocked, it can be edited again.
  await signIn(page, ...ACCOUNTS.product);
  await button(page, 'Unlock PL000013').click();
  await expect(page.getByRole('status')).toHaveText('PL000013 unlocked. It can be edited again.');
  await expect(row(page, 'PL000013')).not.toContainText('Locked');
  await expect(button(page, 'Deactivate PL000013')).toBeEnabled();
  await page.getByRole('link', { name: 'Edit PL000013', exact: true }).click();
  await expect(button(page, 'Save price book')).toBeVisible();
});

test('locking and unlocking are in the activity log', async ({ page }) => {
  await signIn(page, ...ACCOUNTS.product);
  await button(page, 'Lock PL000030').click();
  await expect(button(page, 'Unlock PL000030')).toBeVisible();
  await button(page, 'Unlock PL000030').click();
  await expect(button(page, 'Lock PL000030')).toBeVisible();

  await page.getByRole('link', { name: 'Activity log' }).click();
  const rows = page.getByRole('table', { name: 'Activity log' }).locator('tbody tr');
  await expect(rows.first()).toContainText('Unlocked price book');
  await expect(rows.first()).toContainText('PL000030 · November Monitor Sale');
  await expect(rows.nth(1)).toContainText('Locked price book');
  await expect(rows.nth(1)).toContainText('Demo Product Head');

  await rows.nth(1).click();
  const dialog = page.getByRole('dialog', { name: 'Locked price book' });
  await expect(dialog.getByRole('table', { name: 'Changes' }).locator('tbody tr')).toHaveText([
    /Lock.*Unlocked.*Locked/,
    /Locked by.*Demo Product Head/,
  ]);
});
