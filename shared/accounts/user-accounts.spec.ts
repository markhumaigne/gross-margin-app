import assert from 'node:assert/strict';
import { expectFail, expectOk, test } from '../testing/harness';
import {
  accountStatus,
  addUser,
  assignableRoles,
  canChangeOwnPassword,
  changeRole,
  changeUsername,
  checkPasswordReset,
  loggableUsername,
  NewUserDraft,
  NOT_A_USERNAME,
  renameUser,
  resignUser,
  setAccess,
  setUserActive,
  transferAccountingHead,
  transferProductHead,
  UserAccount,
  visibleAccounts,
} from './user-accounts';
import { SEED_USERS } from './seed';

const USERS: readonly UserAccount[] = SEED_USERS.map(({ password: _password, ...u }) => u);
const ADMIN = { id: 'u-1', role: 'admin' as const };
const HEAD = { id: 'u-3', role: 'product-head' as const };
const PRICE_IDS = ['PL000013', 'PL000030', 'PL000034'];
const NOW = new Date('2026-12-01T02:00:00.000Z');

const heads = (u: readonly UserAccount[], role: UserAccount['role']) =>
  u.filter((x) => x.role === role).length;
const find = (u: readonly UserAccount[], id: string) => u.find((x) => x.id === id)!;
const draft = (over: Partial<NewUserDraft> = {}): NewUserDraft => ({
  username: 'pricing.lead',
  displayName: 'Pricing Lead',
  password: 'Password1',
  role: 'product-manager',
  ...over,
});

test('seed accounts match the development credentials', () => {
  assert.deepEqual(
    SEED_USERS.map((u) => [u.username, u.password, u.role]),
    [
      ['admin', 'Admin123!', 'admin'],
      ['accounting', 'Accounting123!', 'accounting-head'],
      ['productteam', 'Product123!', 'product-head'],
      ['productmanager', 'ProductManager123!', 'product-manager'],
      ['productassistant', 'ProductAssistant123!', 'product-assistant'],
    ],
  );
  assert.equal(heads(SEED_USERS, 'accounting-head'), 1);
  assert.equal(heads(SEED_USERS, 'product-head'), 1);
  assert.deepEqual(
    SEED_USERS.map((u) => [u.displayName, u.access]),
    [
      ['Demo Admin', null],
      ['Demo Accountant', null],
      ['Demo Product Head', null],
      ['Demo Product Manager', { types: ['PL'], priceIds: [] }],
      ['Demo Product Assistant', { types: [], priceIds: ['PL000013'] }],
    ],
  );
  assert.ok(SEED_USERS.every((u) => u.resignedAt === null && u.active));
});

test('the Product Head sees and manages only Product Managers and Product Assistants', () => {
  assert.deepEqual(
    visibleAccounts(HEAD, USERS).map((u) => u.username),
    ['productmanager', 'productassistant'],
  );
  assert.equal(visibleAccounts(ADMIN, USERS).length, USERS.length);
  assert.deepEqual(assignableRoles('product-head'), ['product-manager', 'product-assistant']);
  assert.deepEqual(assignableRoles('admin'), ['admin', 'product-manager', 'product-assistant']);
  assert.deepEqual(assignableRoles('product-manager'), []);
  for (const id of ['u-1', 'u-2', 'u-3']) {
    assert.equal(expectFail(setUserActive(USERS, HEAD, id, false)), 'Account not found.');
    assert.equal(expectFail(renameUser(USERS, HEAD, id, 'Someone')), 'Account not found.');
    assert.equal(
      expectFail(checkPasswordReset(USERS, HEAD, id, 'Password123!')),
      'Account not found.',
    );
  }
});

test('the Product Head creates Product Managers and Product Assistants only', () => {
  const withAccess = draft({ access: { types: ['PS'], priceIds: ['pl000030'] } });
  assert.deepEqual(find(expectOk(addUser(USERS, HEAD, withAccess, PRICE_IDS)), 'u-6'), {
    id: 'u-6',
    username: 'pricing.lead',
    displayName: 'Pricing Lead',
    role: 'product-manager',
    active: true,
    resignedAt: null,
    access: { types: ['PS'], priceIds: ['PL000030'] },
  });
  const assistant = expectOk(addUser(USERS, HEAD, draft({ role: 'product-assistant' }), PRICE_IDS));
  assert.deepEqual(find(assistant, 'u-6').access, { types: [], priceIds: [] });
  assert.equal(
    expectFail(addUser(USERS, HEAD, draft({ role: 'admin' }), PRICE_IDS)),
    'You cannot create Admin accounts.',
  );
  assert.match(
    expectFail(addUser(USERS, HEAD, draft({ role: 'accounting-head' }), PRICE_IDS)),
    /Transfer Accounting Head/,
  );
  assert.match(
    expectFail(addUser(USERS, ADMIN, draft({ role: 'product-head' }), PRICE_IDS)),
    /Transfer Product Head/,
  );
  const unknown = draft({ access: { types: [], priceIds: ['PS000099'] } });
  assert.equal(
    expectFail(addUser(USERS, HEAD, unknown, PRICE_IDS)),
    'Price ID PS000099 does not exist.',
  );
  const admin = expectOk(addUser(USERS, ADMIN, draft({ role: 'admin' }), PRICE_IDS));
  assert.equal(find(admin, 'u-6').access, null);
});

test('addUser validates username, the person’s name and password', () => {
  assert.equal(
    expectFail(addUser(USERS, ADMIN, draft({ username: 'ADMIN' }), PRICE_IDS)),
    'Username "ADMIN" is already taken.',
  );
  assert.match(
    expectFail(addUser(USERS, ADMIN, draft({ username: 'a b' }), PRICE_IDS)),
    /3–32 letters/,
  );
  assert.equal(
    expectFail(addUser(USERS, ADMIN, draft({ password: 'short' }), PRICE_IDS)),
    'Password must be at least 8 characters.',
  );
  assert.equal(
    expectFail(addUser(USERS, HEAD, draft({ displayName: ' ' }), PRICE_IDS)),
    'Enter the name of the person who will use this account.',
  );
});

test('a typed username may be logged only when it could be one, so not a password typed there', () => {
  assert.equal(loggableUsername(' Maria.Cruz '), 'Maria.Cruz');
  for (const typed of ['S3cret! phrase', 'ab', 'x'.repeat(33), ''])
    assert.equal(loggableUsername(typed), NOT_A_USERNAME);
});

test('transferring Accounting Head keeps exactly one holder and reassigns the previous one', () => {
  const next = expectOk(transferAccountingHead(USERS, ADMIN, 'u-4', 'product-manager'));
  assert.equal(find(next, 'u-4').role, 'accounting-head');
  assert.equal(find(next, 'u-4').access, null);
  assert.equal(find(next, 'u-2').role, 'product-manager');
  assert.deepEqual(find(next, 'u-2').access, { types: [], priceIds: [] });
  assert.equal(heads(next, 'accounting-head'), 1);
  assert.equal(
    expectFail(transferAccountingHead(USERS, ADMIN, 'u-3', 'admin')),
    'Transfer the Product Head role before making this account Accounting Head.',
  );
  assert.equal(
    expectFail(transferAccountingHead(USERS, HEAD, 'u-4', 'admin')),
    'Only an Admin can transfer the Accounting Head role.',
  );
});

test('transferring Product Head keeps exactly one holder and reassigns the previous one', () => {
  const next = expectOk(transferProductHead(USERS, ADMIN, 'u-4', 'product-assistant'));
  assert.equal(find(next, 'u-4').role, 'product-head');
  assert.equal(find(next, 'u-4').access, null);
  assert.equal(find(next, 'u-3').role, 'product-assistant');
  assert.deepEqual(find(next, 'u-3').access, { types: [], priceIds: [] });
  assert.equal(heads(next, 'product-head'), 1);
  assert.equal(
    expectFail(transferProductHead(USERS, ADMIN, 'u-3', 'admin')),
    'Demo Product Head is already the Product Head.',
  );
  assert.equal(
    expectFail(transferProductHead(USERS, ADMIN, 'u-2', 'admin')),
    'Transfer the Accounting Head role before making this account Product Head.',
  );
  assert.equal(
    expectFail(transferProductHead(USERS, ADMIN, 'u-1', 'admin')),
    'You cannot remove your own Admin role.',
  );
  assert.equal(
    expectFail(transferProductHead(USERS, HEAD, 'u-4', 'admin')),
    'Only an Admin can transfer the Product Head role.',
  );
  const inactive = expectOk(setUserActive(USERS, ADMIN, 'u-4', false));
  assert.equal(
    expectFail(transferProductHead(inactive, ADMIN, 'u-4', 'admin')),
    'Inactive accounts cannot become Product Head.',
  );
});

test('the heads cannot be created, assigned or deactivated directly', () => {
  assert.match(
    expectFail(changeRole(USERS, ADMIN, 'u-4', 'accounting-head')),
    /Transfer Accounting Head/,
  );
  assert.match(
    expectFail(changeRole(USERS, ADMIN, 'u-4', 'product-head')),
    /Transfer Product Head/,
  );
  assert.match(
    expectFail(changeRole(USERS, ADMIN, 'u-2', 'product-manager')),
    /Transfer the Accounting Head role/,
  );
  assert.equal(
    expectFail(changeRole(USERS, ADMIN, 'u-3', 'product-manager')),
    'Transfer the Product Head role to another account before changing this role.',
  );
  assert.match(expectFail(setUserActive(USERS, ADMIN, 'u-2', false)), /before deactivating/);
  assert.equal(
    expectFail(setUserActive(USERS, ADMIN, 'u-3', false)),
    'Transfer the Product Head role before deactivating this account.',
  );
  assert.match(
    expectFail(transferAccountingHead(USERS, ADMIN, 'u-2', 'admin')),
    /already the Accounting Head/,
  );
});

test('the Product Head switches staff between Manager and Assistant; leaving staff clears access', () => {
  const switched = expectOk(changeRole(USERS, HEAD, 'u-4', 'product-assistant'));
  assert.equal(find(switched, 'u-4').role, 'product-assistant');
  assert.deepEqual(find(switched, 'u-4').access, { types: ['PL'], priceIds: [] });
  assert.equal(
    expectFail(changeRole(USERS, HEAD, 'u-4', 'admin')),
    'You cannot assign the Admin role.',
  );
  const promoted = expectOk(changeRole(USERS, ADMIN, 'u-4', 'admin'));
  assert.equal(find(promoted, 'u-4').access, null);
  const demoted = expectOk(changeRole(promoted, ADMIN, 'u-4', 'product-manager'));
  assert.deepEqual(find(demoted, 'u-4').access, { types: [], priceIds: [] });
});

test('the last active Admin is protected', () => {
  assert.equal(
    expectFail(changeRole(USERS, ADMIN, 'u-1', 'product-manager')),
    'You cannot remove your own Admin role.',
  );
  assert.equal(
    expectFail(setUserActive(USERS, ADMIN, 'u-1', false)),
    'You cannot deactivate your own account.',
  );
  // An Admin that isn't in the list (e.g. another session) can't remove the last Admin either.
  const elsewhere = { id: 'u-9', role: 'admin' as const };
  assert.equal(
    expectFail(transferAccountingHead(USERS, elsewhere, 'u-1', 'product-manager')),
    'At least one active Admin account is required.',
  );
  const two = expectOk(addUser(USERS, ADMIN, draft({ username: 'admin2', role: 'admin' }), []));
  const second = { id: 'u-6', role: 'admin' as const };
  assert.equal(
    find(expectOk(changeRole(two, second, 'u-1', 'product-manager')), 'u-1').role,
    'product-manager',
  );
  assert.equal(
    expectFail(transferAccountingHead(two, ADMIN, 'u-1', 'product-manager')),
    'You cannot remove your own Admin role.',
  );
  assert.equal(
    find(expectOk(transferAccountingHead(two, second, 'u-1', 'product-manager')), 'u-1').role,
    'accounting-head',
  );
});

test('resigning is permanent and removes access; history stays', () => {
  const resigned = expectOk(resignUser(USERS, HEAD, 'u-4', NOW));
  const account = find(resigned, 'u-4');
  assert.deepEqual(
    [account.active, account.resignedAt, account.access, account.displayName],
    [false, '2026-12-01T02:00:00.000Z', { types: [], priceIds: [] }, 'Demo Product Manager'],
  );
  assert.equal(accountStatus(account), 'resigned');
  assert.equal(accountStatus(find(USERS, 'u-4')), 'active');
  assert.equal(
    expectFail(setUserActive(resigned, HEAD, 'u-4', true)),
    'Resigned accounts cannot be reactivated. Create a new account for this person.',
  );
  assert.equal(
    expectFail(resignUser(resigned, HEAD, 'u-4', NOW)),
    'Demo Product Manager has already resigned.',
  );
  for (const result of [
    renameUser(resigned, HEAD, 'u-4', 'New Name'),
    checkPasswordReset(resigned, HEAD, 'u-4', 'Password123!'),
    setAccess(resigned, HEAD, 'u-4', { types: ['PS'], priceIds: [] }, PRICE_IDS),
    changeRole(resigned, HEAD, 'u-4', 'product-assistant'),
  ])
    assert.equal(expectFail(result), 'Resigned accounts cannot be changed.');
  assert.equal(
    expectFail(resignUser(USERS, ADMIN, 'u-1', NOW)),
    'Only Product Manager and Product Assistant accounts can be marked Resigned.',
  );
  assert.equal(expectOk(resignUser(USERS, ADMIN, 'u-5', NOW)).length, USERS.length);
});

test('usernames are changed by whoever manages the account', () => {
  assert.equal(
    find(expectOk(changeUsername(USERS, ADMIN, 'u-2', '  karen ')), 'u-2').username,
    'karen',
  );
  assert.equal(
    find(expectOk(changeUsername(USERS, ADMIN, 'u-1', 'mark0101')), 'u-1').username,
    'mark0101',
  );
  assert.equal(
    find(expectOk(changeUsername(USERS, HEAD, 'u-4', 'maria')), 'u-4').username,
    'maria',
  );
  assert.equal(expectFail(changeUsername(USERS, HEAD, 'u-1', 'boss')), 'Account not found.');
  assert.equal(
    expectFail(changeUsername(USERS, { id: 'u-4', role: 'product-manager' }, 'u-5', 'x1x')),
    'Account not found.',
  );
  assert.equal(
    expectFail(changeUsername(USERS, ADMIN, 'u-4', 'Accounting')),
    'Username "Accounting" is already taken.',
  );
  assert.equal(
    find(expectOk(changeUsername(USERS, ADMIN, 'u-2', 'Accounting')), 'u-2').username,
    'Accounting',
  );
  assert.equal(
    expectFail(changeUsername(USERS, ADMIN, 'u-2', 'accounting')),
    'That is already the username.',
  );
  assert.equal(
    expectFail(changeUsername(USERS, ADMIN, 'u-2', 'a b')),
    'Username must be 3–32 letters, numbers, dots, dashes or underscores.',
  );
  const resigned = expectOk(resignUser(USERS, ADMIN, 'u-4', NOW));
  assert.equal(
    expectFail(changeUsername(resigned, ADMIN, 'u-4', 'maria')),
    'Resigned accounts cannot be changed.',
  );
});

test('only an Admin may change their own password here', () => {
  assert.equal(canChangeOwnPassword({ role: 'admin' }), true);
  for (const role of [
    'accounting-head',
    'product-head',
    'product-manager',
    'product-assistant',
  ] as const)
    assert.equal(canChangeOwnPassword({ role }), false);
});

test('names, passwords and access are changed by whoever manages the account', () => {
  assert.equal(
    find(expectOk(renameUser(USERS, HEAD, 'u-4', '  Maria Santos ')), 'u-4').displayName,
    'Maria Santos',
  );
  assert.equal(
    expectFail(renameUser(USERS, HEAD, 'u-4', ' ')),
    'Enter the name of the person who will use this account.',
  );
  assert.equal(
    find(expectOk(renameUser(USERS, ADMIN, 'u-3', 'Real Head')), 'u-3').displayName,
    'Real Head',
  );
  assert.deepEqual(expectOk(checkPasswordReset(USERS, ADMIN, 'u-2', 'Password123!')), USERS);
  assert.equal(
    expectFail(checkPasswordReset(USERS, HEAD, 'u-4', 'short')),
    'Password must be at least 8 characters.',
  );
  const access = { types: ['PI' as const, 'PS' as const], priceIds: ['PL000030'] };
  assert.deepEqual(find(expectOk(setAccess(USERS, HEAD, 'u-5', access, PRICE_IDS)), 'u-5').access, {
    types: ['PS', 'PI'],
    priceIds: ['PL000030'],
  });
  assert.equal(
    expectFail(setAccess(USERS, ADMIN, 'u-2', { types: ['PS'], priceIds: [] }, PRICE_IDS)),
    'Only Product Manager and Product Assistant accounts have price book access.',
  );
  assert.equal(
    expectFail(setAccess(USERS, HEAD, 'u-5', { types: [], priceIds: ['PS000099'] }, PRICE_IDS)),
    'Price ID PS000099 does not exist.',
  );
});
