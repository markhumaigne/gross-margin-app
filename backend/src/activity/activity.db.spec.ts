import 'reflect-metadata';
import assert from 'node:assert/strict';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { Client } from 'pg';
import { test } from '../../../shared/testing/harness';
import { freshDb } from '../../test/db-helpers';
import { TEST_DB } from '../../test/db-settings';
import { AccountsRepository } from '../accounts/accounts.repository';
import { AccountsService } from '../accounts/accounts.service';
import { ActivityLogService } from './activity-log.service';
import { AuthService } from '../auth/auth.service';
import { SignInLimiter } from '../auth/sign-in-limiter';
import { TokenService } from '../auth/token.service';
import type { PrismaClient } from '../generated/prisma/client';
import { createPrismaClient, type PrismaService } from '../database/prisma.service';
import { PricingRepository } from '../price-books/pricing.repository';
import { PricingService } from '../price-books/pricing.service';
import { draftFromBook, emptyDraft } from '../../../shared/price-books/price-books';
import type { UserAccount } from '../../../shared/accounts/user-accounts';

/**
 * The log is append-only, so these tests never clear it: each one reads only the entries written
 * after it started (database clock).
 */
async function setup() {
  const db = await freshDb();
  const prisma = db as unknown as PrismaService;
  const repository = new AccountsRepository(prisma);
  const activity = new ActivityLogService(prisma);
  const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  const user = async (id: string) => (await repository.findById(id)) as UserAccount;
  return {
    db,
    activity,
    since: now,
    admin: await user('u-1'),
    accountant: await user('u-2'),
    product: await user('u-4'),
    accounts: new AccountsService(prisma, repository, activity),
    pricing: new PricingService(
      prisma,
      new PricingRepository(prisma),
      activity,
      new AccountsRepository(prisma),
    ),
    auth: new AuthService(repository, new TokenService(), activity, new SignInLimiter()),
  };
}

const newEntries = (db: PrismaClient, since: Date) =>
  db.activityLog.findMany({ where: { occurredAt: { gte: since } }, orderBy: { id: 'asc' } });

const entryData = (over: Record<string, unknown> = {}) => ({
  actorId: 'u-1',
  actorUsername: 'admin',
  actorName: 'Demo Admin',
  actorRole: 'admin',
  action: 'auth.signed-in',
  targets: ['admin'],
  summary: 'test entry',
  result: 'succeeded',
  ...over,
});

const DAY = 86_400_000;

test('an entry cannot be changed, deleted early or truncated, even straight in the database', async () => {
  const { db } = await setup();
  try {
    const row = await db.activityLog.create({ data: entryData() });
    await assert.rejects(
      db.activityLog.update({ where: { id: row.id }, data: { summary: 'rewritten' } }),
    );
    await assert.rejects(db.activityLog.delete({ where: { id: row.id } }));
    await assert.rejects(db.activityLog.deleteMany({ where: { id: row.id } }));
    const url = new URL(TEST_DB.directUrl);
    url.searchParams.delete('schema');
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await assert.rejects(
        client.query(`TRUNCATE "${TEST_DB.schema}"."activity_log"`),
        /cannot be changed or removed/,
      );
      await assert.rejects(
        client.query(
          `UPDATE "${TEST_DB.schema}"."activity_log" SET "result" = 'refused' WHERE "id" = $1`,
          [row.id.toString()],
        ),
        /cannot be changed or removed/,
      );
      await assert.rejects(
        client.query(`DELETE FROM "${TEST_DB.schema}"."activity_log" WHERE "id" = $1`, [
          row.id.toString(),
        ]),
        /kept for 60 days/,
      );
    } finally {
      await client.end();
    }
    const kept = await db.activityLog.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(kept.summary, 'test entry');
  } finally {
    await db.$disconnect();
  }
});

test('the cleanup deletes only entries older than the retention setting', async () => {
  const { db, activity } = await setup();
  try {
    assert.equal(await activity.retentionDays(), 60);
    const old = await db.activityLog.create({
      data: entryData({
        occurredAt: new Date(Date.now() - 61 * DAY),
        summary: 'expired',
        ipAddress: '198.51.100.7',
      }),
    });
    const recent = await db.activityLog.create({
      data: entryData({ occurredAt: new Date(Date.now() - 59 * DAY), summary: 'still kept' }),
    });
    assert.ok((await activity.purgeExpired()) >= 1);
    assert.equal(await db.activityLog.findUnique({ where: { id: old.id } }), null);
    assert.ok(await db.activityLog.findUnique({ where: { id: recent.id } }));
  } finally {
    await db.$disconnect();
  }
});

/** The test database at a new address, where each new connection takes `delayMs` to open. */
async function slowToConnect(delayMs: number) {
  const target = new URL(TEST_DB.databaseUrl);
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    return socket;
  };
  const server = createServer((client) => {
    track(client);
    setTimeout(() => {
      if (client.destroyed) return;
      const database = track(connect(Number(target.port || 5432), target.hostname));
      client.pipe(database).pipe(client);
    }, delayMs);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as AddressInfo).port);
  return {
    url: url.toString(),
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

// The cleanup runs every six hours, so it always opens a new connection, and the live database is
// on another continent from the API.
test('the cleanup deletes expired entries when the database takes 3 seconds to connect', async () => {
  const { db } = await setup();
  const slow = await slowToConnect(3_000);
  const slowDb = createPrismaClient(slow.url);
  try {
    const old = await db.activityLog.create({
      data: entryData({ occurredAt: new Date(Date.now() - 61 * DAY), summary: 'expired' }),
    });
    const activity = new ActivityLogService(slowDb as unknown as PrismaService);
    assert.ok((await activity.purgeExpired()) >= 1);
    assert.equal(await db.activityLog.findUnique({ where: { id: old.id } }), null);
  } finally {
    await slowDb.$disconnect();
    slow.close();
    await db.$disconnect();
  }
});

test('the retention setting is a single row of 1 to 3650 days', async () => {
  const { db } = await setup();
  try {
    await assert.rejects(db.activityLogSettings.create({ data: { id: 2, retentionDays: 60 } }));
    await assert.rejects(
      db.activityLogSettings.update({ where: { id: 1 }, data: { retentionDays: 0 } }),
    );
  } finally {
    await db.$disconnect();
  }
});

test('a price book change is not saved when its log entry cannot be', async () => {
  const { db, activity, pricing, product } = await setup();
  try {
    const record = activity.record.bind(activity);
    activity.record = async (drafts, tx) => {
      // The change's own entries fail; nothing else is affected.
      if (tx) throw new Error('log unavailable');
      return record(drafts, tx);
    };
    await assert.rejects(pricing.setActive(product, 'PL000013', false), /log unavailable/);
    const book = await db.priceBook.findUniqueOrThrow({ where: { id: 'PL000013' } });
    assert.equal(book.active, true);
  } finally {
    await db.$disconnect();
  }
});

test('an account change is not saved when its log entry cannot be', async () => {
  const { db, activity, accounts, admin } = await setup();
  try {
    activity.record = async () => {
      throw new Error('log unavailable');
    };
    await assert.rejects(accounts.setActive(admin, 'u-4', false), /log unavailable/);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: 'u-4' } })).active, true);
  } finally {
    await db.$disconnect();
  }
});

test('price book edits are logged per kind of change, with before and after values', async () => {
  const { db, pricing, product, since } = await setup();
  try {
    const stored = (await pricing.snapshot(product)).books.find((b) => b.id === 'PL000030')!;
    const draft = draftFromBook(stored);
    draft.entries[0].manual.netPrice = '2495';
    draft.entries.pop();
    await pricing.update(product, 'PL000030', draft, stored.updatedAt);
    await pricing.setActive(product, 'PL000030', false);
    const entries = await newEntries(db, since);
    assert.deepEqual(
      entries.map((e) => e.action),
      ['price-book.products-removed', 'price-book.prices-changed', 'price-book.deactivated'],
    );
    assert.ok(entries.every((e) => e.targets[0] === 'PL000030' && e.result === 'succeeded'));
    assert.ok(entries.every((e) => e.actorName === 'Demo Product Manager'));
    assert.ok(entries.every((e) => e.actorRole === 'product-manager'));
    const price = (entries[1].changes as { field: string; after: string }[])[0];
    assert.equal(price.field, 'Net Price');
    assert.equal(price.after, '₱2,495.00');
    assert.deepEqual(entries[2].changes, [
      { field: 'Status', before: 'Active', after: 'Inactive' },
    ]);
  } finally {
    await db.$disconnect();
  }
});

test('refused actions are logged and change nothing', async () => {
  const { db, pricing, accounts, admin, product, since } = await setup();
  try {
    await assert.rejects(accounts.setActive(admin, 'u-1', false));
    const stored = (await pricing.snapshot(product)).books.find((b) => b.id === 'PL000013')!;
    await assert.rejects(
      pricing.update(product, 'PL000013', draftFromBook(stored), '2000-01-01T00:00:00.000Z'),
      (e: { status?: number }) => e.status === 409,
    );
    await assert.rejects(pricing.remove(admin, 'PL999999'));
    const entries = await newEntries(db, since);
    assert.deepEqual(
      entries.map((e) => [e.action, e.result, e.targets, e.reason]),
      [
        ['account.deactivated', 'refused', ['admin'], 'You cannot deactivate your own account.'],
        ['price-book.edited', 'refused', ['PL000013'], entries[1].reason],
        ['price-book.deleted', 'refused', ['PL999999'], 'Price book not found.'],
      ],
    );
    assert.match(entries[1].reason ?? '', /was changed by .* after you opened it/);
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: 'u-1' } })).active, true);
  } finally {
    await db.$disconnect();
  }
});

test('entries keep the name and role a person had at the time', async () => {
  const { db, accounts, auth, admin, since } = await setup();
  try {
    await auth.signIn('accounting', 'Accounting123!');
    await accounts.transferAccountingHead(admin, 'u-4', 'product-manager');
    const [signIn, transfer] = await newEntries(db, since);
    assert.equal(signIn.action, 'auth.signed-in');
    assert.equal(signIn.actorRole, 'accounting-head');
    assert.equal(transfer.action, 'account.accounting-head-transferred');
    assert.deepEqual(transfer.targets, ['productmanager', 'accounting']);
    assert.deepEqual(transfer.changes, [
      { field: 'Role', item: 'accounting', before: 'Accounting Head', after: 'Product Manager' },
      {
        field: 'Role',
        item: 'productmanager',
        before: 'Product Manager',
        after: 'Accounting Head',
      },
      // Leaving Product Manager takes its price book access with it.
      { field: 'Price ID types', item: 'productmanager', before: 'PL', after: null },
    ]);
    // The account changed afterwards; its earlier entry did not.
    const again = await db.activityLog.findUniqueOrThrow({ where: { id: signIn.id } });
    assert.equal(again.actorRole, 'accounting-head');
  } finally {
    await db.$disconnect();
  }
});

test('failed sign-ins are logged with the username that was tried', async () => {
  const { db, auth, since } = await setup();
  try {
    await assert.rejects(auth.signIn('Admin', 'wrong-password'));
    await assert.rejects(auth.signIn(' ghost ', 'whatever1'));
    const entries = await newEntries(db, since);
    assert.deepEqual(
      entries.map((e) => [e.action, e.result, e.actorId, e.actorUsername, e.actorName]),
      [
        ['auth.sign-in-failed', 'refused', 'u-1', 'admin', 'Demo Admin'],
        ['auth.sign-in-failed', 'refused', null, 'ghost', ''],
      ],
    );
  } finally {
    await db.$disconnect();
  }
});

test('Admins see every entry; others, the Accounting Head included, see only their own', async () => {
  const { db, activity, pricing, accounts, admin, accountant, product, since } = await setup();
  try {
    await pricing.setActive(product, 'PL000030', false);
    await accounts.setActive(admin, 'u-4', true);
    await db.activityLog.create({
      data: entryData({
        actorId: 'u-2',
        actorUsername: 'accounting',
        actorName: 'Demo Accountant',
        actorRole: 'accounting-head',
        action: 'calculator.calculated',
        targets: ['sales.xlsx'],
      }),
    });
    const today = since.toISOString().slice(0, 10);
    const filter = { from: today };
    const ids = async (viewer: UserAccount) =>
      (await activity.list(viewer, filter)).entries
        .filter((e) => new Date(e.occurredAt) >= since)
        .map((e) => e.actorUsername);
    assert.deepEqual(await ids(admin), ['accounting', 'admin', 'productmanager']);
    // The Accounting Head stays out of the product side's activity, and the Admin's.
    assert.deepEqual(await ids(accountant), ['accounting']);
    assert.deepEqual(await ids(product), ['productmanager']);
    // The API refuses someone else's entry as "not found", not just the screen.
    const adminEntry = (await newEntries(db, since)).find((e) => e.actorId === 'u-1')!;
    await assert.rejects(
      activity.find(product, adminEntry.id.toString()),
      (e: { status?: number }) => e.status === 404,
    );
    const productEntry = (await newEntries(db, since)).find((e) => e.actorId === 'u-4')!;
    await assert.rejects(
      activity.find(accountant, productEntry.id.toString()),
      (e: { status?: number }) => e.status === 404,
    );
    assert.ok(
      (await activity.entriesForExport(accountant, filter)).every((r) => r.actorId === 'u-2'),
    );
    const accountantSees = (await activity.people(accountant)).map((p) => p.username);
    assert.ok(!accountantSees.includes('productmanager') && !accountantSees.includes('admin'));
    assert.equal((await activity.find(admin, adminEntry.id.toString())).actorUsername, 'admin');
    const exported = await activity.entriesForExport(product, filter);
    assert.ok(exported.length >= 1);
    assert.ok(exported.every((r) => r.actorId === 'u-4'));
    // The log outlives test resets, so earlier runs' accounts may share this id; only this
    // viewer's own id may appear, never anyone else's.
    const people = (await activity.people(product)).map((p) => p.username);
    assert.ok(people.includes('productmanager'));
    assert.ok(!people.includes('admin') && !people.includes('accounting'));
  } finally {
    await db.$disconnect();
  }
});

test('every role lists, opens and exports the same entries: those its scope allows', async () => {
  const { db, activity, since } = await setup();
  try {
    const repository = new AccountsRepository(db as unknown as PrismaService);
    const ids = ['u-1', 'u-2', 'u-3', 'u-4', 'u-5'];
    const accounts = await Promise.all(ids.map(async (id) => (await repository.findById(id))!));
    for (const { id, username, displayName, role } of accounts)
      await db.activityLog.create({
        data: entryData({
          actorId: id,
          actorUsername: username,
          actorName: displayName,
          actorRole: role,
        }),
      });
    // A failed sign-in that matches no account: only Admins see it.
    await db.activityLog.create({
      data: entryData({ actorId: null, actorUsername: 'ghost', actorName: '', actorRole: null }),
    });
    const entries = await newEntries(db, since);
    const everyone = [...ids, null];
    const approved: Record<string, (string | null)[]> = {
      admin: everyone,
      'accounting-head': ['u-2'],
      'product-head': ['u-3', 'u-4', 'u-5'],
      'product-manager': ['u-4'],
      'product-assistant': ['u-5'],
    };
    const isNew = (e: { occurredAt: string }) => new Date(e.occurredAt) >= since;
    const actors = (found: { actorId: string | null }[]) => found.map((e) => e.actorId).sort();
    for (const viewer of accounts) {
      const expected = [...approved[viewer.role]].sort();
      const filter = { from: since.toISOString().slice(0, 10) };
      const listed = (await activity.list(viewer, filter)).entries.filter(isNew);
      assert.deepEqual(actors(listed), expected, `${viewer.role} lists`);
      const exported = (await activity.entriesForExport(viewer, filter)).filter(isNew);
      assert.deepEqual(actors(exported), expected, `${viewer.role} exports`);
      const opened: (string | null)[] = [];
      for (const { id, actorId } of entries)
        await activity.find(viewer, id.toString()).then(
          () => opened.push(actorId),
          (e: { status?: number }) => assert.equal(e.status, 404),
        );
      assert.deepEqual(opened.sort(), expected, `${viewer.role} opens`);
    }
  } finally {
    await db.$disconnect();
  }
});

test('the Product Head sees their team’s entries, not an Admin’s', async () => {
  const { db, activity, pricing, accounts, admin, product, since } = await setup();
  try {
    await pricing.setActive(product, 'PL000030', false);
    await accounts.setActive(admin, 'u-5', false);
    const head = (await new AccountsRepository(db as unknown as PrismaService).findById('u-3'))!;
    const today = since.toISOString().slice(0, 10);
    const seen = (await activity.list(head, { from: today })).entries.filter(
      (e) => new Date(e.occurredAt) >= since,
    );
    assert.deepEqual(
      seen.map((e) => [e.actorUsername, e.action]),
      [['productmanager', 'price-book.deactivated']],
    );
    const adminEntry = (await newEntries(db, since)).find((e) => e.actorId === 'u-1')!;
    await assert.rejects(
      activity.find(head, adminEntry.id.toString()),
      (e: { status?: number }) => e.status === 404,
    );
    const exported = await activity.entriesForExport(head, { from: today });
    assert.ok(exported.every((r) => r.actorId !== 'u-1'));
  } finally {
    await db.$disconnect();
  }
});

test('every price book action keeps the IP address, succeeded or refused; nothing else does', async () => {
  const { db, pricing, accounts, admin, product, since } = await setup();
  const ip = '198.51.100.7';
  try {
    const draft = { ...emptyDraft('2026-11-01'), id: 'PL000050', autoId: false, name: 'Address' };
    const { book } = await pricing.create(admin, draft, ip);
    const edit = { ...draftFromBook(book), name: 'Address 2' };
    await pricing.update(admin, book.id, edit, book.updatedAt, ip);
    await pricing.duplicate(admin, book.id, ip);
    await pricing.setActive(admin, book.id, false, ip);
    await pricing.setLocked(admin, book.id, true, ip);
    // Refused: it is locked.
    await assert.rejects(pricing.setArchived(admin, book.id, true, ip));
    await pricing.setLocked(admin, book.id, false, ip);
    await pricing.setArchived(admin, book.id, true, ip);
    await pricing.setArchived(admin, book.id, false, ip);
    await pricing.setArchived(admin, book.id, true, ip);
    await pricing.remove(admin, book.id, ip);
    const parsed = {
      priceId: 'PL000051',
      name: 'Imported',
      active: true,
      memo: '',
      period: null,
      products: [],
      skippedRows: 0,
    };
    await pricing.importBook(admin, 'book.xlsx', parsed, ip);
    // The new book also joins the Product Manager's access, which is an account change.
    await pricing.create(product, { ...draft, id: 'PL000052', name: 'Address 3' }, ip);
    await accounts.setActive(admin, 'u-5', false);
    const entries = await newEntries(db, since);
    assert.deepEqual(
      entries.map((e) => [e.action, e.result, e.ipAddress]),
      [
        ['price-book.created', 'succeeded', ip],
        ['price-book.edited', 'succeeded', ip],
        ['price-book.duplicated', 'succeeded', ip],
        ['price-book.deactivated', 'succeeded', ip],
        ['price-book.locked', 'succeeded', ip],
        ['price-book.archived', 'refused', ip],
        ['price-book.unlocked', 'succeeded', ip],
        ['price-book.archived', 'succeeded', ip],
        ['price-book.restored', 'succeeded', ip],
        ['price-book.archived', 'succeeded', ip],
        ['price-book.deleted', 'succeeded', ip],
        ['price-book.imported', 'succeeded', ip],
        ['price-book.created', 'succeeded', ip],
        ['account.access-changed', 'succeeded', null],
        ['account.deactivated', 'succeeded', null],
      ],
    );
  } finally {
    await db.$disconnect();
  }
});

test('only the Admin and the Product Head see attempts outside someone’s access and IP addresses', async () => {
  const { db, activity, pricing, admin, since } = await setup();
  const ip = '198.51.100.7';
  try {
    const repository = new AccountsRepository(db as unknown as PrismaService);
    const head = (await repository.findById('u-3'))!;
    const assistant = (await repository.findById('u-5'))!;
    await assert.rejects(pricing.setActive(assistant, 'PL000030', false, ip));
    await assert.rejects(pricing.setActive(assistant, 'PL999999', false, ip));
    await pricing.setActive(assistant, 'PL000013', false, ip);
    await db.activityLog.create({
      data: entryData({ actorId: 'u-5', actorRole: 'product-assistant', summary: 'older' }),
    });
    const [outside, missing, changed, older] = await newEntries(db, since);
    // Stored as the person who tried sees them: a release from before these entries shows them as
    // stored, and doesn't read the true reason. So going back to one tells them nothing either.
    for (const [row, hiddenReason] of [
      [outside, 'The price book exists, but it is outside their access.'],
      [missing, 'No price book has this Price ID.'],
    ] as const) {
      assert.equal(row.hiddenReason, hiddenReason);
      const { hiddenReason: _hidden, ipAddress: _ip, ...shownByOlder } = row;
      assert.equal(shownByOlder.action, 'price-book.not-found');
      assert.equal(shownByOlder.reason, 'Price book not found.');
      assert.doesNotMatch(JSON.stringify(Object.values(shownByOlder).map(String)), /outside|No pr/);
    }
    const today = { from: since.toISOString().slice(0, 10) };
    const isNew = (e: { occurredAt: string }) => new Date(e.occurredAt) >= since;

    for (const viewer of [admin, head]) {
      const filter = { ...today, action: 'price-book.outside-access' as const };
      const listed = (await activity.list(viewer, filter)).entries.filter(isNew);
      const seen = [
        ['PL999999', 'No price book has this Price ID.'],
        ['PL000030', 'The price book exists, but it is outside their access.'],
      ];
      assert.deepEqual(
        listed.map((e) => [e.targets[0], e.reason]),
        seen,
      );
      const exported = (await activity.entriesForExport(viewer, filter)).filter(isNew);
      assert.deepEqual(
        exported.map((e) => [e.targets[0], e.reason, e.ipAddress]),
        seen.map((row) => [...row, ip]),
      );
      for (const { id } of [outside, missing, changed])
        assert.equal((await activity.find(viewer, id.toString())).ipAddress, ip);
      // Entries from before addresses were recorded still open, without one.
      assert.ok(!('ipAddress' in (await activity.find(viewer, older.id.toString()))));
    }

    // The person who tried: the same two entries, which don't say that one of the books exists.
    const listed = (await activity.list(assistant, today)).entries.filter(isNew);
    const exported = (await activity.entriesForExport(assistant, today)).filter(isNew);
    const opened = await Promise.all(
      [older, changed, missing, outside].map((e) => activity.find(assistant, e.id.toString())),
    );
    for (const entries of [listed, exported, opened]) {
      assert.deepEqual(
        entries.map((e) => [e.action, e.summary, e.reason]),
        [
          ['auth.signed-in', 'older', null],
          ['price-book.deactivated', changed.summary, null],
          ['price-book.not-found', 'Deactivate price book PL999999', 'Price book not found.'],
          ['price-book.not-found', 'Deactivate price book PL000030', 'Price book not found.'],
        ],
      );
      const [, , unknown, hidden] = entries;
      const same = { id: '', occurredAt: '', targets: [], summary: '' };
      assert.deepEqual({ ...unknown, ...same }, { ...hidden, ...same });
      const text = JSON.stringify(entries);
      for (const secret of [ip, 'ipAddress', 'hiddenReason', 'outside', 'No price book'])
        assert.ok(!text.includes(secret), 'the person who tried can see ' + secret);
    }
    const found = await activity.list(assistant, { ...today, action: 'price-book.not-found' });
    assert.equal(found.entries.filter(isNew).length, 2);
    for (const read of ['list', 'entriesForExport'] as const)
      await assert.rejects(
        activity[read](assistant, { action: 'price-book.outside-access' }),
        (e: { status?: number; message?: string }) =>
          e.status === 400 && e.message === 'Unknown action.',
      );
  } finally {
    await db.$disconnect();
  }
});

test('a made-up Price ID of any characters and length is logged', async () => {
  const { db, pricing, admin, since } = await setup();
  try {
    const assistant = await new AccountsRepository(db as unknown as PrismaService).findById('u-5');
    for (const id of ['😀'.repeat(150), 'PL\uFFFE000030', 'PL\x0000030'])
      for (const user of [assistant!, admin])
        await assert.rejects(
          pricing.setActive(user, id, false),
          (e: { status?: number }) => e.status === (user === admin ? 400 : 404),
        );
    const targets = (await newEntries(db, since)).map((e) => e.targets[0]);
    assert.equal(targets.length, 6);
    assert.deepEqual(targets.slice(2), [
      'PL\uFFFD000030',
      'PL\uFFFD000030',
      'PL\uFFFD00030',
      'PL\uFFFD00030',
    ]);
  } finally {
    await db.$disconnect();
  }
});

test('the list filters by person, role, action, record, date and result', async () => {
  const { db, activity, pricing, accounts, admin, product, since } = await setup();
  try {
    await pricing.setActive(product, 'PL000030', false);
    await accounts.changeRole(admin, 'u-4', 'admin');
    await assert.rejects(accounts.setActive(admin, 'u-1', false));
    const fresh = async (filter: Parameters<ActivityLogService['list']>[1]) =>
      (await activity.list(admin, filter)).entries
        .filter((e) => new Date(e.occurredAt) >= since)
        .map((e) => e.action);
    assert.deepEqual(await fresh({ person: 'PRODUCTMANAGER' }), ['price-book.deactivated']);
    assert.deepEqual(await fresh({ person: 'product%' }), []);
    assert.deepEqual(await fresh({ role: 'admin' }), [
      'account.deactivated',
      'account.role-changed',
    ]);
    assert.deepEqual(await fresh({ action: 'account.role-changed' }), ['account.role-changed']);
    assert.deepEqual(await fresh({ record: 'pl000030' }), ['price-book.deactivated']);
    assert.deepEqual(await fresh({ record: 'productmanager' }), ['account.role-changed']);
    assert.deepEqual(await fresh({ result: 'refused' }), ['account.deactivated']);
    assert.deepEqual(await fresh({ to: '2000-01-01' }), []);
    const page = await activity.list(admin, { action: 'account.role-changed' });
    assert.equal(page.retentionDays, 60);
    assert.equal(page.pageSize, 50);
    assert.ok(page.total >= 1);
  } finally {
    await db.$disconnect();
  }
});

test('an account’s entries stay together across a username change', async () => {
  const { db, activity, accounts, auth, admin, since } = await setup();
  try {
    await auth.signIn('accounting', 'Accounting123!');
    await accounts.changeUsername(admin, 'u-2', 'karen');
    await auth.signIn('karen', 'Accounting123!');
    await assert.rejects(auth.signIn('ghost', 'whatever'));
    const fresh = async (filter: Parameters<ActivityLogService['list']>[1]) =>
      (await activity.list(admin, filter)).entries
        .filter((e) => new Date(e.occurredAt) >= since)
        .map((e) => `${e.action} ${e.actorUsername}`);
    assert.deepEqual(await fresh({ account: 'u-2' }), [
      'auth.signed-in karen',
      'auth.signed-in accounting',
    ]);
    // Old links name a username, and still find that username's entries.
    assert.deepEqual(await fresh({ person: 'accounting' }), ['auth.signed-in accounting']);
    const people = await activity.people(admin);
    assert.deepEqual(
      people.filter((p) => p.accountId === 'u-2'),
      [{ accountId: 'u-2', username: 'karen', name: 'Demo Accountant' }],
    );
    assert.deepEqual(
      people.find((p) => p.username === 'ghost'),
      { accountId: null, username: 'ghost', name: '' },
    );
    // Visibility still applies: the Product Head never sees an Admin's entries.
    const head = (await new AccountsRepository(db as unknown as PrismaService).findById('u-3'))!;
    assert.equal((await activity.list(head, { account: 'u-1' })).total, 0);
  } finally {
    await db.$disconnect();
  }
});
