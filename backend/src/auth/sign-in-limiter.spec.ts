import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { SIGN_IN_LIMIT, SignInLimiter, signInKey } from './sign-in-limiter';

/** A limiter on a fake clock that starts at 0; move it with `clock.at += ms`. */
function limiterAt() {
  const clock = { at: 0 };
  const limiter = new SignInLimiter();
  limiter.now = () => clock.at;
  const fail = (username: string, times = 1) => {
    for (let i = 0; i < times; i++) limiter.failed(username);
  };
  return { clock, limiter, fail };
}

test('the 5th failed sign-in starts a 15-minute cooldown', () => {
  const { limiter, fail } = limiterAt();
  fail('admin', 4);
  assert.equal(limiter.retryAfter('admin'), 0);
  fail('admin');
  assert.equal(limiter.retryAfter('admin'), 900);
});

test('the cooldown ends on its own and the count starts again', () => {
  const { clock, limiter, fail } = limiterAt();
  fail('admin', 5);
  clock.at += 899_001;
  assert.equal(limiter.retryAfter('admin'), 1);
  clock.at += 999;
  assert.equal(limiter.retryAfter('admin'), 0);
  fail('admin', 4);
  assert.equal(limiter.retryAfter('admin'), 0);
});

test('failures older than 15 minutes are not counted', () => {
  const { clock, limiter, fail } = limiterAt();
  fail('admin', 4);
  clock.at = 900_001;
  fail('admin');
  assert.equal(limiter.retryAfter('admin'), 0);
});

test('attempts during a cooldown do not extend it', () => {
  const { clock, limiter, fail } = limiterAt();
  fail('admin', 5);
  clock.at += 60_000;
  fail('admin');
  assert.equal(limiter.retryAfter('admin'), 840);
});

test('a successful sign-in clears the count', () => {
  const { limiter, fail } = limiterAt();
  fail('admin', 4);
  limiter.succeeded('ADMIN');
  fail('admin', 4);
  assert.equal(limiter.retryAfter('admin'), 0);
});

test('a sign-in attempt counts before its result is known', () => {
  const { limiter, fail } = limiterAt();
  // Five attempts in flight at once: each counted as it starts, none finished yet.
  fail('admin', 5);
  assert.ok(limiter.retryAfter('admin') > 0);
  limiter.succeeded('admin');
  assert.equal(limiter.retryAfter('admin'), 0);
});

test('capitals and surrounding spaces share one sign-in count', () => {
  const { limiter } = limiterAt();
  for (const typed of ['admin', 'Admin', ' ADMIN ', 'aDmIn\t', 'ADMIN']) limiter.failed(typed);
  assert.equal(limiter.retryAfter('admin'), 900);
});

test('unrelated usernames keep their own sign-in counts', () => {
  const { limiter, fail } = limiterAt();
  fail('admin', 5);
  fail('nobody', 4);
  assert.equal(limiter.retryAfter('admin'), 900);
  assert.equal(limiter.retryAfter('nobody'), 0);
  assert.equal(limiter.retryAfter('productteam'), 0);
});

test('sign-in keys are clipped and the count list stays bounded', () => {
  assert.equal(signInKey(' X'.repeat(300)).length, SIGN_IN_LIMIT.keyLength);
  assert.equal(signInKey('  Admin \n'), 'admin');
  const { limiter, fail } = limiterAt();
  fail('first');
  for (let i = 0; i < SIGN_IN_LIMIT.maxKeys; i++) fail('user-' + i);
  assert.equal(limiter.size, SIGN_IN_LIMIT.maxKeys);
  // The oldest username was dropped to make room, so four more failures do not reach five.
  fail('first', 4);
  assert.equal(limiter.retryAfter('first'), 0);
  assert.ok(limiter.size <= SIGN_IN_LIMIT.maxKeys);
});
