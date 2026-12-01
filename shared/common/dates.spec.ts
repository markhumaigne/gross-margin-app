import assert from 'node:assert/strict';
import { test } from '../testing/harness';
import { isIsoDate, todayInManila } from './dates';

test('todayInManila uses the Manila calendar date', () => {
  assert.equal(todayInManila(new Date('2026-11-16T16:30:00Z')), '2026-11-17');
  assert.equal(todayInManila(new Date('2026-11-17T15:59:00Z')), '2026-11-17');
});

test('isIsoDate accepts only real YYYY-MM-DD dates', () => {
  assert.equal(isIsoDate('2026-02-28'), true);
  for (const v of ['2026-02-30', '11/17/2026', '', '2026-1-01']) assert.equal(isIsoDate(v), false);
});
