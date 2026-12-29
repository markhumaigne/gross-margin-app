import assert from 'node:assert/strict';
import { test } from '../../shared/testing/harness';
import { listenHost, requireRuntimeEnv, trustedProxies } from './env';

test('the API listens on 127.0.0.1 unless HOST says otherwise', () => {
  assert.equal(listenHost({}), '127.0.0.1');
  assert.equal(listenHost({ HOST: '' }), '127.0.0.1');
  assert.equal(listenHost({ HOST: '   ' }), '127.0.0.1');
});

test('HOST sets the address the API listens on, for example inside a container', () => {
  assert.equal(listenHost({ HOST: '0.0.0.0' }), '0.0.0.0');
  assert.equal(listenHost({ HOST: ' 0.0.0.0 ' }), '0.0.0.0');
});

test('no proxy is trusted unless TRUSTED_PROXIES says how many are in front of the API', () => {
  for (const value of [undefined, '', '  ', '0', 'yes', '-1', '1.5'])
    assert.equal(trustedProxies({ TRUSTED_PROXIES: value }), 0, String(value));
  assert.equal(trustedProxies({ TRUSTED_PROXIES: '1' }), 1);
  assert.equal(trustedProxies({ TRUSTED_PROXIES: ' 2 ' }), 2);
});

test('the API refuses to start with a TRUSTED_PROXIES that is not a number', () => {
  const env = { DATABASE_URL: 'postgresql://x', AUTH_SECRET: 'x'.repeat(32) };
  requireRuntimeEnv(env);
  requireRuntimeEnv({ ...env, TRUSTED_PROXIES: '1' });
  assert.throws(
    () => requireRuntimeEnv({ ...env, TRUSTED_PROXIES: 'nginx' }),
    /TRUSTED_PROXIES must be a whole number/,
  );
});
