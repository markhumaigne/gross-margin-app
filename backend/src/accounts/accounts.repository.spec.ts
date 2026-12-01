import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { escapeLike } from './accounts.repository';

test('escapeLike makes pattern characters literal and leaves plain names alone', () => {
  assert.equal(escapeLike('a_b%c\\'), 'a\\_b\\%c\\\\');
  assert.equal(escapeLike('pricing.lead-1'), 'pricing.lead-1');
});
