import assert from 'node:assert/strict';
import { test } from '../testing/harness';
import {
  hasPermission,
  isProductStaff,
  roleLabel,
  homePath,
  pathPermission,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
} from './roles';

test('role permissions match the access matrix', () => {
  assert.deepEqual([...ROLE_PERMISSIONS.admin].sort(), [
    'calculator',
    'price-book-archive',
    'price-book-import',
    'price-book-lock',
    'price-books',
    'users',
  ]);
  assert.deepEqual([...ROLE_PERMISSIONS['accounting-head']], ['calculator']);
  assert.deepEqual([...ROLE_PERMISSIONS['product-head']].sort(), [
    'price-book-archive',
    'price-book-import',
    'price-book-lock',
    'price-books',
    'users',
  ]);
  assert.deepEqual([...ROLE_PERMISSIONS['product-manager']], ['price-books']);
  assert.deepEqual([...ROLE_PERMISSIONS['product-assistant']], ['price-books']);
  assert.equal(hasPermission(null, 'calculator'), false);
  assert.deepEqual(ROLE_LABELS, {
    admin: 'Admin',
    'accounting-head': 'Accounting Head',
    'product-head': 'Product Head',
    'product-manager': 'Product Manager',
    'product-assistant': 'Product Assistant',
  });
  assert.equal(homePath('accounting-head'), '/calculator');
  for (const role of ['product-head', 'product-manager', 'product-assistant'] as const)
    assert.equal(homePath(role), '/price-books');
  assert.deepEqual(
    (Object.keys(ROLE_LABELS) as (keyof typeof ROLE_LABELS)[]).filter(isProductStaff),
    ['product-manager', 'product-assistant'],
  );
});

test('pathPermission maps URLs to the permission that guards them', () => {
  assert.equal(pathPermission('/sales-report?x=1'), 'calculator');
  assert.equal(pathPermission('/price-books/PL000013/edit'), 'price-books');
  assert.equal(pathPermission('/calculator#results'), 'calculator');
  assert.equal(pathPermission('/archive'), 'price-book-archive');
  assert.equal(pathPermission('/accounts'), 'users');
  assert.equal(pathPermission('/'), null);
  assert.equal(pathPermission('/forbidden'), null);
});

test('roleLabel names current roles and the retired Product Team role', () => {
  assert.equal(roleLabel('product-head'), 'Product Head');
  // Activity entries written before the product roles migration keep their role.
  assert.equal(roleLabel('product-team'), 'Product Team');
  assert.equal(roleLabel(null), '');
  assert.equal(roleLabel('something-else'), 'something-else');
});
