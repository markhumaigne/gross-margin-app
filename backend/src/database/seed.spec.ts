import assert from 'node:assert/strict';
import { test } from '../../../shared/testing/harness';
import { demoSeedRefusal } from './seed';

test('the demo seed refuses to run in production and points to setup', () => {
  for (const NODE_ENV of ['production', ' Production ']) {
    const refusal = demoSeedRefusal({ NODE_ENV });
    assert.match(refusal ?? '', /does not run with NODE_ENV=production/);
    assert.match(refusal ?? '', /npm run db:setup -w backend/);
  }
  assert.equal(demoSeedRefusal({}), null);
  assert.equal(demoSeedRefusal({ NODE_ENV: 'development' }), null);
});
