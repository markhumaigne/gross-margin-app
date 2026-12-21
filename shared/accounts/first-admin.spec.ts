import assert from 'node:assert/strict';
import { expectFail, expectOk, test } from '../testing/harness';
import {
  checkFirstAdminPassword,
  DEMO_USERNAMES,
  firstAdmin,
  FirstAdminDraft,
} from './first-admin';
import { SEED_USERS } from './seed';

const draft = (over: Partial<FirstAdminDraft> = {}): FirstAdminDraft => ({
  username: 'jane.cruz',
  displayName: 'Jane Cruz',
  password: 'a-long-unique-passphrase',
  ...over,
});

test('the first account is an active Admin with no price book access', () => {
  assert.deepEqual(
    expectOk(firstAdmin(draft({ username: ' jane.cruz ', displayName: ' Jane Cruz ' }))),
    {
      id: 'u-1',
      username: 'jane.cruz',
      displayName: 'Jane Cruz',
      role: 'admin',
      active: true,
      resignedAt: null,
      access: null,
    },
  );
});

test('the first Admin follows the username, name and password rules of every account', () => {
  assert.match(expectFail(firstAdmin(draft({ username: 'jc' }))), /Username must be 3–32/);
  assert.match(expectFail(firstAdmin(draft({ username: 'jane cruz' }))), /Username must be 3–32/);
  assert.match(expectFail(firstAdmin(draft({ displayName: '  ' }))), /Enter the name/);
  assert.match(expectFail(firstAdmin(draft({ password: 'short' }))), /at least 8 characters/);
});

test('the first Admin cannot use a published demo password', () => {
  for (const { password } of SEED_USERS) {
    assert.match(checkFirstAdminPassword(password) ?? '', /published for the demo accounts/);
    assert.match(expectFail(firstAdmin(draft({ password }))), /published for the demo accounts/);
  }
  assert.equal(checkFirstAdminPassword('a-long-unique-passphrase'), null);
});

test('demo usernames are the seeded ones', () => {
  assert.deepEqual(
    DEMO_USERNAMES,
    SEED_USERS.map((u) => u.username),
  );
});
