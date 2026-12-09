import assert from 'node:assert/strict';
import { test } from '../../shared/testing/harness';
import { listenHost } from './env';

test('the API listens on 127.0.0.1 unless HOST says otherwise', () => {
  assert.equal(listenHost({}), '127.0.0.1');
  assert.equal(listenHost({ HOST: '' }), '127.0.0.1');
  assert.equal(listenHost({ HOST: '   ' }), '127.0.0.1');
});

test('HOST sets the address the API listens on, for example inside a container', () => {
  assert.equal(listenHost({ HOST: '0.0.0.0' }), '0.0.0.0');
  assert.equal(listenHost({ HOST: ' 0.0.0.0 ' }), '0.0.0.0');
});
