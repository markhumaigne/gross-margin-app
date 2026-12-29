import assert from 'node:assert/strict';
import { test } from '../testing/harness';
import {
  ACTIVITY_ACTIONS,
  actionLabel,
  activitySearch,
  activityVisibility,
  canSeeActivity,
  filterableActions,
  filterableRoles,
  formatManilaTime,
  manilaDateRange,
  validateActivityFilter,
} from './activity';
import { manilaFileStamp } from '../common/dates';
import { activityScope, ROLE_LABELS, seesAccessAttempts } from '../accounts/roles';

test('Admins see every entry; the Accounting Head and product staff only their own', () => {
  assert.equal(activityScope('admin'), 'all');
  assert.equal(activityScope('accounting-head'), 'own');
  assert.equal(activityScope('product-head'), 'team');
  assert.equal(activityScope('product-manager'), 'own');
  assert.equal(activityScope('product-assistant'), 'own');
  for (const role of Object.keys(ROLE_LABELS) as (keyof typeof ROLE_LABELS)[])
    assert.ok(['all', 'team', 'own'].includes(activityScope(role)));
  const own = activityVisibility({ id: 'u-4', role: 'product-manager' });
  assert.deepEqual(own, { kind: 'own', actorId: 'u-4' });
  assert.ok(canSeeActivity(own, { actorId: 'u-4', actorRole: 'product-manager' }));
  assert.ok(!canSeeActivity(own, { actorId: 'u-1', actorRole: 'admin' }));
  assert.ok(!canSeeActivity(own, { actorId: null, actorRole: null }));
  // The Accounting Head stays out of the product side's entries, and an Admin's.
  const accounting = activityVisibility({ id: 'u-2', role: 'accounting-head' });
  assert.deepEqual(accounting, { kind: 'own', actorId: 'u-2' });
  assert.ok(canSeeActivity(accounting, { actorId: 'u-2', actorRole: 'accounting-head' }));
  assert.ok(!canSeeActivity(accounting, { actorId: 'u-3', actorRole: 'product-head' }));
  assert.ok(!canSeeActivity(accounting, { actorId: 'u-4', actorRole: 'product-manager' }));
  assert.ok(!canSeeActivity(accounting, { actorId: 'u-1', actorRole: 'admin' }));
  assert.ok(
    canSeeActivity(activityVisibility({ id: 'u-1', role: 'admin' }), {
      actorId: null,
      actorRole: null,
    }),
  );
});

test('a team viewer sees their own entries and those of the roles they manage', () => {
  const team = { kind: 'team' as const, actorId: 'u-9', roles: ['product-manager' as const] };
  assert.ok(canSeeActivity(team, { actorId: 'u-9', actorRole: 'admin' }));
  assert.ok(canSeeActivity(team, { actorId: 'u-4', actorRole: 'product-manager' }));
  assert.ok(!canSeeActivity(team, { actorId: 'u-1', actorRole: 'admin' }));
});

test('the Product Head sees their team and earlier Product Heads, not Admins', () => {
  const head = activityVisibility({ id: 'u-3', role: 'product-head' });
  assert.deepEqual(head, {
    kind: 'team',
    actorId: 'u-3',
    roles: ['product-head', 'product-manager', 'product-assistant', 'product-team'],
  });
  // Entries written before the migration keep the retired Product Team role.
  assert.ok(canSeeActivity(head, { actorId: 'u-8', actorRole: 'product-team' as never }));
  assert.ok(canSeeActivity(head, { actorId: 'u-4', actorRole: 'product-manager' }));
  assert.ok(canSeeActivity(head, { actorId: 'u-5', actorRole: 'product-assistant' }));
  assert.ok(canSeeActivity(head, { actorId: 'u-8', actorRole: 'product-head' }));
  assert.ok(!canSeeActivity(head, { actorId: 'u-1', actorRole: 'admin' }));
  assert.ok(!canSeeActivity(head, { actorId: 'u-2', actorRole: 'accounting-head' }));
});

test('the action filter offers only the groups of actions the viewer can see', () => {
  const groups = (role: keyof typeof ROLE_LABELS) => [
    ...new Set(filterableActions(role).map((action) => ACTIVITY_ACTIONS[action].group)),
  ];
  assert.deepEqual(
    filterableActions('admin'),
    Object.keys(ACTIVITY_ACTIONS).filter((action) => action !== 'price-book.not-found'),
  );
  assert.deepEqual(groups('accounting-head'), ['Sign-in', 'Calculator', 'Activity log']);
  assert.deepEqual(groups('product-head'), ['Sign-in', 'Accounts', 'Price books', 'Activity log']);
  for (const role of ['product-manager', 'product-assistant'] as const)
    assert.deepEqual(groups(role), ['Sign-in', 'Price books', 'Activity log'], role);
  // A whole group goes or stays: the Accounting Head still gets every calculator action.
  assert.ok(filterableActions('accounting-head').includes('calculator.config-exported'));
});

test('only the Admin and the Product Head are offered attempts outside someone’s access', () => {
  assert.deepEqual(ACTIVITY_ACTIONS['price-book.outside-access'], {
    label: 'Tried a price book outside their access',
    group: 'Price books',
  });
  const offered = (role: keyof typeof ROLE_LABELS) =>
    filterableActions(role).filter((action) =>
      ['price-book.outside-access', 'price-book.not-found'].includes(action),
    );
  for (const role of ['admin', 'product-head'] as const) {
    assert.ok(seesAccessAttempts(role), role);
    assert.deepEqual(offered(role), ['price-book.outside-access'], role);
  }
  // The person who tried finds the same entries as "Price book not found".
  for (const role of ['product-manager', 'product-assistant'] as const) {
    assert.ok(!seesAccessAttempts(role), role);
    assert.deepEqual(offered(role), ['price-book.not-found'], role);
  }
  assert.ok(!seesAccessAttempts('accounting-head'));
  assert.deepEqual(offered('accounting-head'), []);
});

test('the role filter offers only roles whose entries the viewer can see', () => {
  assert.deepEqual(filterableRoles('admin'), Object.keys(ROLE_LABELS));
  assert.deepEqual(filterableRoles('accounting-head'), ['accounting-head']);
  assert.deepEqual(filterableRoles('product-head'), [
    'product-head',
    'product-manager',
    'product-assistant',
  ]);
  assert.deepEqual(filterableRoles('product-manager'), ['product-manager']);
  assert.deepEqual(filterableRoles('product-assistant'), ['product-assistant']);
});

test('dates are Philippine calendar days: from local midnight to the next one', () => {
  assert.deepEqual(manilaDateRange('2026-12-01', '2026-12-01'), {
    gte: new Date('2026-11-30T16:00:00.000Z'),
    lt: new Date('2026-12-01T16:00:00.000Z'),
  });
  assert.deepEqual(manilaDateRange(), {});
  assert.equal(
    formatManilaTime('2026-11-30T16:30:05.000Z').replace(/\s/g, ' '),
    'Dec 01, 2026, 12:30:05 AM',
  );
  assert.equal(manilaFileStamp(new Date('2026-11-30T16:30:05.000Z')), '20261201_003005');
});

test('filters from the browser are checked and trimmed', () => {
  assert.deepEqual(
    validateActivityFilter({
      person: ' admin ',
      role: 'product-manager',
      action: 'price-book.deleted',
      record: ' PS000015 ',
      from: '2026-11-01',
      to: '2026-11-30',
      result: 'refused',
      page: '2',
    }),
    {
      person: 'admin',
      role: 'product-manager',
      action: 'price-book.deleted',
      record: 'PS000015',
      from: '2026-11-01',
      to: '2026-11-30',
      result: 'refused',
    },
  );
  assert.deepEqual(validateActivityFilter({ person: '', role: ['admin'] }), {});
  assert.deepEqual(validateActivityFilter({ account: ' u-2 ' }), { account: 'u-2' });
  assert.equal(validateActivityFilter({ role: 'owner' }), 'Unknown role.');
  assert.equal(validateActivityFilter({ action: 'toString' }), 'Unknown action.');
  assert.equal(
    validateActivityFilter({ to: '2026-02-30' }),
    'Dates must be written as YYYY-MM-DD.',
  );
  assert.equal(validateActivityFilter({ result: 'maybe' }), 'Unknown result.');
  assert.equal(
    validateActivityFilter({ from: '2026-12-02', to: '2026-12-01' }),
    'The start date must be on or before the end date.',
  );
});

test('a search leaves out blank values and the first page', () => {
  assert.deepEqual(activitySearch({ person: 'admin', record: ' ' }, 1), { person: 'admin' });
  assert.deepEqual(activitySearch({ action: 'auth.signed-in' }, 3), {
    action: 'auth.signed-in',
    page: '3',
  });
});

test('every action has a label and a group', () => {
  for (const [action, { label, group }] of Object.entries(ACTIVITY_ACTIONS)) {
    assert.ok(label && group, action);
    assert.equal(actionLabel(action), label);
  }
  assert.equal(actionLabel('something.new'), 'something.new');
  for (const action of [
    'auth.signed-in',
    'auth.signed-out',
    'auth.sign-in-failed',
    'account.created',
    'account.role-changed',
    'account.accounting-head-transferred',
    'account.activated',
    'account.deactivated',
    'calculator.file-uploaded',
    'calculator.calculated',
    'calculator.report-downloaded',
    'calculator.config-imported',
    'calculator.config-exported',
    'price-book.created',
    'price-book.edited',
    'price-book.duplicated',
    'price-book.imported',
    'price-book.activated',
    'price-book.deactivated',
    'price-book.deleted',
    'price-book.locked',
    'price-book.unlocked',
    'price-book.archived',
    'price-book.restored',
    'price-book.products-added',
    'price-book.products-removed',
    'price-book.prices-changed',
    'price-book.support-changed',
    'price-book.outside-access',
    'price-book.not-found',
  ])
    assert.ok(action in ACTIVITY_ACTIONS, action);
});
