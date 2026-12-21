import assert from 'node:assert/strict';
import { expectFail, expectOk, test } from '../../shared/testing/harness';
import { captureIo } from '../test/helpers';
import { checkFirstAdminPassword } from '../../shared/accounts/first-admin';
import {
  failureMessage,
  generatePassword,
  parseSetupArgs,
  redact,
  runSetup,
  skippedMessage,
} from './setup';

test('setup reads the username and name, with or without "="', () => {
  assert.deepEqual(expectOk(parseSetupArgs(['--username', 'jane.cruz', '--name', 'Jane Cruz'])), {
    username: 'jane.cruz',
    displayName: 'Jane Cruz',
    passwordStdin: false,
  });
  assert.deepEqual(
    expectOk(parseSetupArgs(['--username=jane.cruz', '--name=Jane Cruz', '--password-stdin'])),
    { username: 'jane.cruz', displayName: 'Jane Cruz', passwordStdin: true },
  );
});

test('setup never takes a password argument and never repeats an unknown one', () => {
  assert.match(expectFail(parseSetupArgs(['--password', 'pw123456'])), /never takes a password/);
  assert.match(expectFail(parseSetupArgs(['--password=pw123456'])), /never takes a password/);
  const typo = expectFail(parseSetupArgs(['--username', 'a.b', '--pasword=Secret-123']));
  assert.match(typo, /Unknown option "--pasword"/);
  assert.ok(!typo.includes('Secret-123'));
  const stray = expectFail(parseSetupArgs(['--username', 'a.b', '--name', 'A B', 'Secret-123']));
  assert.ok(!stray.includes('Secret-123'));
});

test('setup needs both the username and the name', () => {
  assert.match(expectFail(parseSetupArgs([])), /--username and --name/);
  assert.match(expectFail(parseSetupArgs(['--username', 'jane.cruz'])), /--username and --name/);
  assert.match(
    expectFail(parseSetupArgs(['--username', '--name', 'Jane'])),
    /--username needs a value/,
  );
  assert.match(expectFail(parseSetupArgs(['--name'])), /--name needs a value/);
});

test('error messages hide the password and anything shaped like a bcrypt hash', () => {
  const hash = '$2b$12$' + 'a'.repeat(53);
  const shown = redact(`Invalid value "Secret-123" for ${hash}`, ['Secret-123']);
  assert.equal(shown, 'Invalid value "[hidden]" for [hidden]');
});

test('a failure hides the password and says to migrate when the tables are missing', () => {
  const missing = Object.assign(new Error('The table `public.users` does not exist (Secret-123)'), {
    code: 'P2021',
  });
  const shown = failureMessage(missing, ['Secret-123']);
  assert.match(shown, /^Setup failed: The table `public.users` does not exist \(\[hidden\]\)/);
  assert.match(shown, /Apply the migrations first: npm run db:deploy -w backend/);
  assert.equal(
    failureMessage(new Error('Connection refused'), []),
    'Setup failed: Connection refused',
  );
});

test('generated passwords are long, random and pass the first Admin rule', () => {
  const a = generatePassword();
  assert.match(a, /^[A-Za-z0-9_-]{20}$/);
  assert.notEqual(a, generatePassword());
  assert.equal(checkFirstAdminPassword(a), null);
});

test('a second run says how many accounts and demo usernames the database already has', () => {
  assert.match(
    skippedMessage({ accounts: 1, demoAccounts: 0 }),
    /already has 1 account, so setup changed nothing/,
  );
  const demo = skippedMessage({ accounts: 5, demoAccounts: 5 });
  assert.match(demo, /already has 5 accounts/);
  assert.match(demo, /5 of them have a demo username/);
  assert.match(demo, /Demo accounts in an existing installation/);
});

test('setup checks its arguments before connecting to the database', async () => {
  const bad = captureIo({ input: true });
  assert.equal(await runSetup(['--username', 'x', '--name', 'X'], {}, bad.io), 1);
  assert.match(bad.written(), /Username must be 3–32/);

  const blankName = captureIo({ input: true });
  assert.equal(await runSetup(['--username', 'jane.cruz', '--name', ' '], {}, blankName.io), 1);
  assert.match(blankName.written(), /Enter the name/);

  const noDatabase = captureIo({ input: true });
  assert.equal(await runSetup(['--username', 'jane.cruz', '--name', 'Jane'], {}, noDatabase.io), 1);
  assert.match(noDatabase.written(), /DATABASE_URL is not set/);
});

test('without a terminal, setup asks for --password-stdin instead of waiting for input', async () => {
  const piped = captureIo();
  const env = { DATABASE_URL: 'postgresql://unused@127.0.0.1:1/unused' };
  assert.equal(await runSetup(['--username', 'jane.cruz', '--name', 'Jane'], env, piped.io), 1);
  assert.match(piped.written(), /Pipe it in with --password-stdin/);
});
