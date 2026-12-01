import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { planUserWrites } from './user-writes';
import { SEED_USERS } from '../../../shared/accounts/seed';
import {
  addUser,
  transferAccountingHead,
  transferProductHead,
  UserAccount,
} from '../../../shared/accounts/user-accounts';

const accounts = (): UserAccount[] => SEED_USERS.map(({ password: _password, ...u }) => u);

const ADMIN = { id: 'u-1', role: 'admin' as const };

function value<T>(result: { ok: true; value: T } | { ok: false; error: string }): T {
  assert.ok(result.ok);
  return result.value;
}

test('planUserWrites demotes the previous Accounting Head first', () => {
  const before = accounts();
  const transferred = value(transferAccountingHead(before, ADMIN, 'u-4', 'product-manager'));
  const plan = planUserWrites(before, transferred);
  const noAccess = { types: [], priceIds: [] };
  assert.deepEqual(plan.demotions, [{ ...before[1], role: 'product-manager', access: noAccess }]);
  assert.deepEqual(plan.updates, [{ ...before[3], role: 'accounting-head', access: null }]);
  assert.deepEqual(plan.inserts, []);
  assert.deepEqual(
    plan.access.map((u) => u.id),
    ['u-2', 'u-4'],
  );

  const added = value(
    addUser(
      before,
      ADMIN,
      {
        username: 'cashier',
        displayName: 'Cashier',
        password: 'Cashier123!',
        role: 'product-manager',
        access: { types: ['PS'], priceIds: [] },
      },
      [],
    ),
  );
  const addedPlan = planUserWrites(before, added);
  assert.deepEqual(addedPlan.demotions, []);
  assert.deepEqual(addedPlan.updates, []);
  assert.deepEqual(addedPlan.inserts, [added[added.length - 1]]);
  assert.deepEqual(addedPlan.access, [added[added.length - 1]]);
});

test('planUserWrites demotes the previous Product Head first', () => {
  const before = accounts();
  const plan = planUserWrites(
    before,
    value(transferProductHead(before, ADMIN, 'u-5', 'product-manager')),
  );
  assert.deepEqual(
    plan.demotions.map((u) => [u.id, u.role]),
    [['u-3', 'product-manager']],
  );
  assert.deepEqual(
    plan.updates.map((u) => [u.id, u.role]),
    [['u-5', 'product-head']],
  );
});
