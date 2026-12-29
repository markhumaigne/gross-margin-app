import { PassThrough } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import * as XLSX from 'xlsx';
import type { UserAccount } from '../../shared/accounts/user-accounts';
import { AccountsRepository } from '../src/accounts/accounts.repository';
import { ActivityDraft, ActivityLogService } from '../src/activity/activity-log.service';
import { TokenService } from '../src/auth/token.service';
import { PricingRepository } from '../src/price-books/pricing.repository';
import type { SetupIo } from '../src/setup';
import { Sale, PaymentPart } from '../../shared/calculator/models';
import { normalizePriceId, PriceBook } from '../../shared/price-books/price-books';
export function sale(values: Partial<Sale> = {}): Sale {
  return {
    source: { file: 'sales.xlsx', sheet: 'Sales Report', row: 2 },
    productId: 'LAPTOP-001',
    date: '2026-10-01',
    branch: 'ASUS',
    invoice: '0001',
    product: 'Laptop',
    priceId: '',
    quantity: '1',
    price: '30000',
    cost: '25000',
    discount: '0',
    lineTotal: '30000',
    payment: 'BDO 3 MOS',
    costBasis: 'unit',
    payments: [],
    paymentScope: 'invoice',
    paymentIssues: [],
    issues: [],
    warnings: [],
    notes: [],
    cells: {},
    original: {},
    ...values,
  };
}
export const part = (method: string, amount: string): PaymentPart => ({
  method,
  amount,
  reference: '',
  description: true,
});
export const upload = (buffer: Buffer, name = 'sales.xlsx') =>
  ({ buffer, originalname: name, size: buffer.length }) as Express.Multer.File;
export function workbook(sheets: Record<string, unknown[][]>): Buffer {
  const b = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets))
    XLSX.utils.book_append_sheet(b, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(b, { type: 'buffer', bookType: 'xlsx' });
}
export function reportFixture(): Buffer {
  return workbook({
    'Sales Report': [
      [
        'Product ID',
        'Date',
        'Branch',
        'TM-INV#',
        'Product Name',
        'Qty',
        'Price',
        'Unit Cost',
        'Discount',
        'Net Total',
        'Payment',
      ],
      ['000123', 46296, 'ASUS', '0001', 'Laptop', 1, 30000, 25000, 0, 30000, 'BDO 3 MOS'],
      ['000124', 46296, 'ASUS', '0002', 'Mouse', 2, 500, 300, 100, 900, 'Cash'],
    ],
  });
}

const ACCOUNTANT: UserAccount = {
  id: 'u-2',
  username: 'accounting',
  displayName: 'Demo Accountant',
  role: 'accounting-head',
  active: true,
  resignedAt: null,
  access: null,
};

/**
 * Lets requests to an app without a database through the sign-in guard: the account lookup is
 * patched to return `account` and the returned header carries a genuine signed token.
 */
export function authorize(app: INestApplication, account: UserAccount = ACCOUNTANT): string {
  process.env['AUTH_SECRET'] ||= 'test-secret-test-secret-test-secret-123';
  captureActivity(app);
  const accounts = app.get(AccountsRepository);
  accounts.findById = async () => account;
  accounts.findForSession = async () => ({ account, passwordChangedAt: null });
  return 'Bearer ' + app.get(TokenService).sign(account.id);
}

/**
 * For an app without a database: activity log entries are collected in the returned list instead
 * of being inserted. Calling it again starts a new list.
 */
export function captureActivity(app: INestApplication): ActivityDraft[] {
  const recorded: ActivityDraft[] = [];
  app.get(ActivityLogService).record = async (drafts) => {
    recorded.push(...(Array.isArray(drafts) ? drafts : [drafts]));
  };
  return recorded;
}

/** For an app without a database: the price books it holds, by Price ID. */
export function storeBooks(app: INestApplication, stored: Record<string, { archived?: boolean }>) {
  const books = Object.entries(stored).map(([id, { archived }]): PriceBook => ({
    id,
    name: 'Book ' + id,
    description: '',
    effectiveDate: '2026-11-01',
    expirationDate: null,
    active: !archived,
    entries: [],
    updatedAt: '2026-11-01T00:00:00.000Z',
    updatedBy: 'Demo Product Head',
    lockedAt: null,
    lockedBy: null,
    archivedAt: archived ? '2026-12-07T02:00:00.000Z' : null,
    archivedBy: archived ? 'Demo Product Head' : null,
  }));
  const repository = app.get(PricingRepository);
  const find = async (id: string) => books.find((b) => b.id === normalizePriceId(id)) ?? null;
  repository.load = async () => ({ books });
  repository.find = find;
  repository.findArchive = find;
}

/**
 * Streams for the setup command that keep everything it writes (output and errors together). No
 * terminal unless asked; a terminal input takes keys like a person typing ("\r" is Enter).
 */
export function captureIo(terminal: { input?: boolean; output?: boolean } = {}) {
  const input = Object.assign(new PassThrough(), { isTTY: terminal.input ?? false });
  const output = Object.assign(new PassThrough(), { isTTY: terminal.output ?? false });
  const errors = new PassThrough();
  let written = '';
  const keep = (chunk: Buffer) => (written += chunk.toString());
  output.on('data', keep);
  errors.on('data', keep);
  const io: SetupIo = { input, output, errors };
  return { io, input, written: () => written };
}
