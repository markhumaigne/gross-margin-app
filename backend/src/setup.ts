/**
 * First-time setup: creates the first Admin account of a new installation, and nothing else (no
 * demo accounts, no price books). A database that has any account is left exactly as it is.
 *
 *   npm run db:setup -w backend -- --username <username> --name "<full name>"
 *   docker compose exec api node dist/backend/src/setup.js --username <username> --name "<full name>"
 *
 * The password is typed at a hidden prompt (or left empty to generate one), or read from standard
 * input with --password-stdin. It is never an argument, so it stays out of the shell history and the
 * process list, and setup never writes it or its hash to its output. The one exception is a
 * generated password, which is shown once, and only when the output is a terminal.
 */
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { config } from 'dotenv';
import { fail, ok, Result } from '../../shared/common/result';
import { checkFirstAdminPassword } from '../../shared/accounts/first-admin';
import { checkName, checkUsername } from '../../shared/accounts/user-accounts';
import { createFirstAdmin, ExistingAccounts, existingAccounts } from './accounts/first-admin';
import { createPrismaClient } from './database/prisma.service';

export const USAGE = [
  'Usage:',
  '  npm run db:setup -w backend -- --username <username> --name "<full name>" [--password-stdin]',
  '  docker compose exec api node dist/backend/src/setup.js --username <username> --name "<full name>"',
  '',
  'Creates the first Admin account in a database that has no accounts. Type its password when',
  'asked, or leave it empty to generate one. With --password-stdin, the first line of standard',
  'input is the password.',
].join('\n');

export interface SetupArgs {
  username: string;
  displayName: string;
  passwordStdin: boolean;
}

/** The streams setup talks through; `isTTY` says whether a person is at a terminal. */
export interface SetupIo {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
  errors: NodeJS.WritableStream;
}

export function parseSetupArgs(argv: readonly string[]): Result<SetupArgs> {
  let username: string | undefined;
  let displayName: string | undefined;
  let passwordStdin = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    switch (flag) {
      case '--username':
      case '--name': {
        const value = inline ?? argv[++i];
        if (value === undefined || (inline === undefined && value.startsWith('--')))
          return fail(`${flag} needs a value.`);
        if (flag === '--username') username = value;
        else displayName = value;
        break;
      }
      case '--password-stdin':
        if (inline !== undefined) return fail('--password-stdin takes no value.');
        passwordStdin = true;
        break;
      case '--password':
        return fail(
          'Setup never takes a password as an argument: it would stay in the shell history. ' +
            'Type it when asked, or pipe it in with --password-stdin.',
        );
      default:
        // Never repeats a value: a mistyped option or a stray argument could be the password.
        return fail(
          arg.startsWith('--')
            ? `Unknown option "${flag}".`
            : 'Setup takes only the options below.',
        );
    }
  }
  if (username === undefined || displayName === undefined)
    return fail("Give the first Admin's --username and --name.");
  return ok({ username, displayName, passwordStdin });
}

const BCRYPT_HASH = /\$2[abxy]?\$\d{2}\$[./A-Za-z0-9]{53}/g;

/** Hides every secret and anything shaped like a bcrypt hash, so an error message can be shown. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text.replace(BCRYPT_HASH, '[hidden]');
  for (const secret of secrets) if (secret) out = out.split(secret).join('[hidden]');
  return out;
}

/** What setup says when it fails: the error with every secret hidden, and a hint if it knows one. */
export function failureMessage(error: unknown, secrets: readonly string[]): string {
  const message = error instanceof Error ? error.message : String(error);
  // Prisma's "table does not exist": the migrations haven't been applied to this database yet.
  const hint =
    (error as { code?: unknown } | null)?.code === 'P2021'
      ? '\nApply the migrations first: npm run db:deploy -w backend (with Docker, ' +
        '"docker compose up" applies them).'
      : '';
  return 'Setup failed: ' + redact(message, secrets) + hint;
}

/** 20 characters from 15 random bytes (120 bits): letters, digits, "-" and "_". */
export function generatePassword(): string {
  return randomBytes(15).toString('base64url');
}

export function skippedMessage({ accounts, demoAccounts }: ExistingAccounts): string {
  const lines = [
    `This database already has ${accounts} ${accounts === 1 ? 'account' : 'accounts'}, so setup ` +
      'changed nothing. To add an Admin, sign in as an Admin and use User accounts.',
  ];
  if (demoAccounts > 0)
    lines.push(
      `${demoAccounts} of them ${demoAccounts === 1 ? 'has' : 'have'} a demo username. Review ` +
        'them as the README describes in "Demo accounts in an existing installation".',
    );
  return lines.join('\n');
}

const NEXT_STEPS = [
  'Created the first Admin account. Sign in with it, then:',
  '  1. on User accounts, add an account for each person;',
  '  2. on User accounts, transfer the Accounting Head and Product Head roles to the right people.',
].join('\n');

/** Asks questions on a terminal without echoing the answers. */
function hiddenPrompt(io: SetupIo): {
  ask(question: string): Promise<string | null>;
  close(): void;
} {
  // readline echoes what is typed to its output: this one shows nothing.
  const discard = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input: io.input, output: discard, terminal: true });
  rl.on('SIGINT', () => rl.close());
  // Created now, so lines that arrive before a question is asked are kept for it.
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(question) {
      io.output.write(question);
      const next = await lines.next();
      io.output.write('\n');
      return next.done ? null : next.value;
    },
    close: () => rl.close(),
  };
}

async function firstLine(input: NodeJS.ReadableStream): Promise<string> {
  let text = '';
  for await (const chunk of input) {
    text += chunk.toString();
    const end = text.search(/\r?\n/);
    if (end >= 0) return text.slice(0, end);
  }
  return text;
}

const CANCELLED = 'Setup cancelled. Nothing was changed.';

async function readPassword(
  args: SetupArgs,
  io: SetupIo,
): Promise<Result<{ password: string; generated: boolean }>> {
  if (args.passwordStdin) {
    const password = await firstLine(io.input);
    const problem = checkFirstAdminPassword(password);
    return problem ? fail(problem) : ok({ password, generated: false });
  }
  const prompt = hiddenPrompt(io);
  try {
    const typed = await prompt.ask(
      'Password for the first Admin (at least 8 characters; leave empty to generate one): ',
    );
    if (typed === null) return fail(CANCELLED);
    if (typed === '') {
      if (!io.output.isTTY)
        return fail(
          'A generated password is shown only on a terminal, so that it never ends up in a log. ' +
            'Run setup without redirecting its output, or type a password.',
        );
      return ok({ password: generatePassword(), generated: true });
    }
    const problem = checkFirstAdminPassword(typed);
    if (problem) return fail(problem);
    const again = await prompt.ask('Type the password again: ');
    if (again === null) return fail(CANCELLED);
    if (again !== typed) return fail('The two passwords are different. Nothing was changed.');
    return ok({ password: typed, generated: false });
  } finally {
    prompt.close();
  }
}

/** Runs setup and returns the exit code. Nothing it writes holds the password or its hash. */
export async function runSetup(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: SetupIo,
): Promise<number> {
  const say = (text: string) => io.output.write(text + '\n');
  const refuse = (text: string) => {
    io.errors.write(text + '\n');
    return 1;
  };

  const args = parseSetupArgs(argv);
  if (!args.ok) return refuse(args.error + '\n\n' + USAGE);
  const problem = checkUsername(args.value.username) ?? checkName(args.value.displayName);
  if (problem) return refuse(problem);
  if (!args.value.passwordStdin && !io.input.isTTY)
    return refuse(
      'There is no terminal to type the password in. Pipe it in with --password-stdin instead.',
    );
  const url = env['DATABASE_URL']?.trim();
  if (!url)
    return refuse('DATABASE_URL is not set. Add it to backend/.env (README, "Database setup").');

  const db = createPrismaClient(url);
  const secrets: string[] = [];
  try {
    // Checked before asking for a password, so a second run asks nothing.
    const found = await existingAccounts(db);
    if (found.accounts > 0) {
      say(skippedMessage(found));
      return 0;
    }
    const password = await readPassword(args.value, io);
    if (!password.ok) return refuse(password.error);
    secrets.push(password.value.password);

    const result = await createFirstAdmin(db, {
      username: args.value.username,
      displayName: args.value.displayName,
      password: password.value.password,
    });
    if (result.outcome === 'skipped') {
      say(skippedMessage(result));
      return 0;
    }
    say(NEXT_STEPS);
    if (password.value.generated)
      // Only on a terminal (readPassword refuses to generate otherwise), and only once it works.
      say(
        '\nIts generated password, shown only this once:\n\n' +
          `    ${password.value.password}\n\n` +
          'Keep it in a password manager now. Change it any time on Accounts (Password).',
      );
    return 0;
  } catch (error) {
    return refuse(failureMessage(error, secrets));
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  config({ quiet: true });
  void runSetup(process.argv.slice(2), process.env, {
    input: process.stdin,
    output: process.stdout,
    errors: process.stderr,
  }).then((code) => {
    process.exitCode = code;
  });
}
