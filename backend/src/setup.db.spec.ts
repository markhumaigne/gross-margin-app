import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { test } from '../../shared/testing/harness';
import { emptyDb, freshDb } from '../test/db-helpers';
import { TEST_DB } from '../test/db-settings';
import { captureIo } from '../test/helpers';
import { runSetup } from './setup';

const ENV = { DATABASE_URL: TEST_DB.databaseUrl };
const ARGS = ['--username', 'jane.cruz', '--name', 'Jane Cruz'];
const PASSWORD = 'Setup-check-passphrase-41';

/** Empties the test schema and returns the stored accounts after `run`. */
async function onEmptyDatabase(run: () => Promise<void>) {
  const db = await emptyDb();
  try {
    await run();
    return await db.user.findMany();
  } finally {
    await db.$disconnect();
  }
}

test('setup from standard input creates the Admin, and its output holds no credentials', async () => {
  const cli = captureIo();
  let code = -1;
  const users = await onEmptyDatabase(async () => {
    cli.input.end(PASSWORD + '\n');
    code = await runSetup([...ARGS, '--password-stdin'], ENV, cli.io);
  });

  assert.equal(code, 0, cli.written());
  assert.equal(users.length, 1);
  assert.ok(await bcrypt.compare(PASSWORD, users[0].passwordHash));
  const log = cli.written();
  assert.match(log, /Created the first Admin account/);
  assert.match(log, /transfer the Accounting Head and Product Head roles/);
  assert.ok(!log.includes(PASSWORD), 'the password is never written');
  assert.ok(!log.includes(users[0].passwordHash), 'the hash is never written');
  assert.ok(!log.includes('jane.cruz'), 'the username is never written');
});

test('running setup again changes nothing and asks for no password', async () => {
  const db = await emptyDb();
  try {
    const first = captureIo();
    first.input.end(PASSWORD + '\n');
    assert.equal(await runSetup([...ARGS, '--password-stdin'], ENV, first.io), 0);
    const before = await db.user.findMany({ orderBy: { id: 'asc' } });

    // Nothing on standard input: a second run must not wait for a password.
    const again = captureIo();
    const code = await runSetup(
      ['--username', 'someone.else', '--name', 'Someone Else', '--password-stdin'],
      ENV,
      again.io,
    );
    assert.equal(code, 0);
    assert.match(again.written(), /already has 1 account, so setup changed nothing/);
    assert.ok(!again.written().includes(PASSWORD));
    assert.deepEqual(await db.user.findMany({ orderBy: { id: 'asc' } }), before);
  } finally {
    await db.$disconnect();
  }
});

test('setup on a demo database changes nothing and points to the review steps', async () => {
  const db = await freshDb();
  try {
    const before = await db.user.findMany({ orderBy: { id: 'asc' } });
    const cli = captureIo();
    assert.equal(await runSetup([...ARGS, '--password-stdin'], ENV, cli.io), 0);
    assert.match(cli.written(), /already has 5 accounts/);
    assert.match(cli.written(), /5 of them have a demo username/);
    assert.ok(!cli.written().includes('Admin123!'));
    assert.deepEqual(await db.user.findMany({ orderBy: { id: 'asc' } }), before);
  } finally {
    await db.$disconnect();
  }
});

test('a password typed at the prompt is asked twice and never echoed', async () => {
  const cli = captureIo({ input: true, output: true });
  let code = -1;
  const users = await onEmptyDatabase(async () => {
    cli.input.write(`${PASSWORD}\r${PASSWORD}\r`);
    code = await runSetup(ARGS, ENV, cli.io);
  });
  assert.equal(code, 0, cli.written());
  assert.ok(await bcrypt.compare(PASSWORD, users[0].passwordHash));
  assert.match(cli.written(), /Password for the first Admin/);
  assert.match(cli.written(), /Type the password again/);
  assert.ok(!cli.written().includes(PASSWORD), 'typed keys are not echoed');
});

test('setup refuses two different typed passwords, a demo password and a short one', async () => {
  for (const [keys, why] of [
    [`${PASSWORD}\rSomething-else-42\r`, /two passwords are different/],
    ['Admin123!\r', /published for the demo accounts/],
    ['short\r', /at least 8 characters/],
  ] as const) {
    const cli = captureIo({ input: true, output: true });
    let code = -1;
    const users = await onEmptyDatabase(async () => {
      cli.input.write(keys);
      code = await runSetup(ARGS, ENV, cli.io);
    });
    assert.equal(code, 1);
    assert.match(cli.written(), why);
    assert.equal(users.length, 0);
  }
});

test('a generated password is shown once on a terminal, and it signs in', async () => {
  const cli = captureIo({ input: true, output: true });
  let code = -1;
  const users = await onEmptyDatabase(async () => {
    cli.input.write('\r');
    code = await runSetup(ARGS, ENV, cli.io);
  });
  assert.equal(code, 0, cli.written());
  const shown = /shown only this once:\s+(\S+)/.exec(cli.written())?.[1] ?? '';
  assert.match(shown, /^[A-Za-z0-9_-]{20}$/);
  assert.ok(await bcrypt.compare(shown, users[0].passwordHash));
  assert.ok(!cli.written().includes(users[0].passwordHash));
});

test('a generated password is refused when the output is not a terminal (a log)', async () => {
  const cli = captureIo({ input: true, output: false });
  let code = -1;
  const users = await onEmptyDatabase(async () => {
    cli.input.write('\r');
    code = await runSetup(ARGS, ENV, cli.io);
  });
  assert.equal(code, 1);
  assert.match(cli.written(), /shown only on a terminal/);
  assert.equal(users.length, 0);
});
