import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '../../shared/testing/harness';
import { differences, policyHeaders, redirectDifferences } from './edge-policy';

const policy = policyHeaders(readFileSync(join(__dirname, '../../deploy/nginx.conf'), 'utf8'));

test('edge policy: nginx adds each approved header to every response', () => {
  assert.deepEqual(Object.keys(policy).sort(), [
    'content-security-policy',
    'referrer-policy',
    'strict-transport-security',
    'x-content-type-options',
    'x-frame-options',
  ]);
  // Other sites share the parent domain, so HTTPS is required for this address only.
  assert.doesNotMatch(policy['strict-transport-security'], /includeSubDomains|preload/i);
});

test('edge policy: scripts run only from our own files, and no site may frame the app', () => {
  const rules = policy['content-security-policy'].split('; ');
  const scripts = rules.find((r) => r.startsWith('script-src')) ?? rules[0];
  assert.match(scripts, /^(script|default)-src 'self'$/);
  assert.ok(rules.includes("frame-ancestors 'none'"));
});

test('edge policy: a header of one location is not part of the policy', () => {
  const conf = `server {\n  add_header A "1" always;\n  location / {\n    add_header B "2" always;\n  }\n}`;
  assert.deepEqual(policyHeaders(conf), { a: '1' });
});

test('edge check: a response that follows the policy has no differences', () => {
  const headers = { ...policy, 'cache-control': 'no-store', server: 'nginx' };
  assert.deepEqual(
    differences(policy, { status: 200, cache: 'no-store' }, { status: 200, headers }),
    [],
  );
});

test('edge check: names a wrong status, and missing, repeated and unexpected headers', () => {
  const { 'x-frame-options': _, ...rest } = policy;
  const headers = {
    ...rest,
    'x-content-type-options': 'nosniff, nosniff',
    'access-control-allow-origin': '*',
    'x-powered-by': 'Express',
    server: 'nginx/1.2.3',
  };
  const found = differences(policy, { status: 401, cache: 'no-store' }, { status: 200, headers });
  assert.deepEqual(found.sort(), [
    'access-control-allow-origin: * (none expected)',
    'cache-control: missing',
    'server names the software: nginx/1.2.3',
    'status 200, not 401',
    'x-content-type-options: nosniff, nosniff',
    'x-frame-options: missing',
    'x-powered-by names the software: Express',
  ]);
});

test('edge check: plain HTTP must redirect to the same page over HTTPS', () => {
  const to = (status: number, location?: string) =>
    redirectDifferences('https://app.example/login', {
      status,
      headers: location ? { location } : {},
    }).length;
  assert.equal(to(301, 'https://app.example/login'), 0);
  assert.equal(to(308, 'https://app.example/login'), 0);
  assert.equal(to(301, 'https://elsewhere.example/login'), 1);
  assert.equal(to(200), 1);
  assert.equal(to(404), 1);
});
