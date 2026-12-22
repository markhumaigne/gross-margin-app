import assert from 'node:assert/strict';
import { test } from '../../shared/testing/harness';
import { captureIo } from '../test/helpers';
import { accessReport, runAccessCheck } from './access-check';
import { AccessSnapshot, reviewAccess } from './database/access-model';

test('the access report shows the evidence, the differences and the exceptions', () => {
  const db: AccessSnapshot = {
    version: '17.0',
    schema: 'public',
    apiLogin: 'postgres',
    migrationLogin: null,
    tables: [{ name: 'users', owner: 'postgres', rls: false }],
    policies: [
      { table: 'users', name: 'read', command: 'SELECT', permissive: true, roles: ['anon'] },
    ],
    functions: [],
    access: [{ role: 'anon', object: 'users', kind: 'table', privileges: ['SELECT', 'INSERT'] }],
    roles: [],
    apiCanCreate: false,
    defaults: [],
  };
  const report = accessReport(db, reviewAccess(db), '2026-12-22');
  for (const line of [
    /^Database access review, 2026-12-22\. Keep this report private\.$/m,
    /^ {2}API \(DATABASE_URL\): postgres$/m,
    /^ {2}Migrations \(DIRECT_URL\): not set here$/m,
    /^ {2}users +postgres +OFF +read \(SELECT to anon\)$/m,
    /^ {2}- anon: SELECT, INSERT on users$/m,
    /^ {2}- Row level security is off on users\.$/m,
    /^Platform access to approve as exceptions: 0$/m,
    /^Result: differs from the approved access\./m,
  ])
    assert.match(report, line);
});

test('the access check needs DATABASE_URL and never shows its password', async () => {
  const unset = captureIo();
  assert.equal(await runAccessCheck({}, unset.io), 1);
  assert.match(unset.written(), /DATABASE_URL is not set/);

  // Nothing listens on port 1.
  const DATABASE_URL = 'postgresql://someone:Secret-41@127.0.0.1:1/postgres';
  const failed = captureIo();
  assert.equal(await runAccessCheck({ DATABASE_URL }, failed.io), 1);
  assert.match(failed.written(), /^Access check failed: /);
  assert.ok(!failed.written().includes('Secret-41'));

  const invalid = captureIo();
  assert.equal(await runAccessCheck({ DATABASE_URL: 'not a url Secret-41' }, invalid.io), 1);
  assert.ok(!invalid.written().includes('Secret-41'));
});
