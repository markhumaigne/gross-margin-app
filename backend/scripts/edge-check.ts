/**
 * Compares what browsers get from the site, after Traefik and nginx, with the approved policy:
 * HTTPS, security headers, caching and access for other sites. README, "Checking the public edge".
 *
 *   npm run edge:check -- https://<domain>
 *
 * It only reads, without signing in. It shows statuses and header differences, never bodies; keep
 * the output private. The exit code is 0 when nothing differs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  differences,
  EdgeResponse,
  Expected,
  policyHeaders,
  redirectDifferences,
} from './edge-policy';

const POLICY = policyHeaders(readFileSync(join(__dirname, '../../deploy/nginx.conf'), 'utf8'));
// Every request says it comes from another site, which must not be given access.
const OTHER_SITE = { Origin: 'https://other-site.example' };

async function request(url: URL, init: RequestInit = {}): Promise<EdgeResponse & { body: string }> {
  const response = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
    ...init,
    headers: { ...OTHER_SITE, ...init.headers },
  });
  const headers = Object.fromEntries(response.headers);
  return { status: response.status, headers, body: await response.text() };
}

async function main() {
  const address = process.argv[2] ?? '';
  if (!/^https:\/\/[^/]+\/?$/.test(address))
    throw new Error('Give the address of the site: npm run edge:check -- https://<domain>');
  const at = (path: string) => new URL(path, address);

  const page = await request(at('/login'));
  const script = /src="(main-[A-Z0-9]{8}\.js)"/.exec(page.body)?.[1];
  if (!script) throw new Error('The sign-in page did not load, so there is nothing to compare.');

  const results: [string, string[]][] = [];
  const compare = async (
    name: string,
    path: string,
    expected: Expected,
    init?: RequestInit,
  ): Promise<void> => {
    results.push([name, differences(POLICY, expected, await request(at(path), init))]);
  };

  const http = at('/login');
  http.protocol = 'http:';
  const redirect = await request(http).catch(() => null);
  // Nothing listening on port 80 is fine too: nothing is sent in the clear.
  results.push(['Plain HTTP', redirect ? redirectDifferences(at('/login').href, redirect) : []]);
  results.push(['Page', differences(POLICY, { status: 200, cache: 'no-cache' }, page)]);
  await compare('Script', '/' + script, { status: 200, cache: 'max-age=31536000' });
  await compare('Image', '/images/logo.png', { status: 200, cache: 'no-cache' });
  await compare('Missing script', '/main-00000000.js', { status: 404 });
  await compare('API', '/api/health', { status: 200, cache: 'no-store' });
  await compare('API, not signed in', '/api/auth/me', { status: 401, cache: 'no-store' });
  await compare('API, unknown path', '/api/unknown', { status: 404, cache: 'no-store' });
  // What a browser asks before another site's script may send a sign-in or a token. It is refused.
  await compare(
    'API, asked by another site',
    '/api/auth/me',
    { status: 404, cache: 'no-store' },
    {
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization',
      },
    },
  );

  for (const [name, found] of results) {
    console.log(`${found.length ? 'DIFFERS' : 'OK     '}  ${name}`);
    for (const line of found) console.log(`           ${line}`);
  }
  const count = results.filter(([, found]) => found.length).length;
  console.log(count ? `\n${count} of ${results.length} differ.` : '\nNothing differs.');
  if (count) process.exitCode = 1;
}

main().catch((error: Error) => {
  // fetch hides the reason, such as an invalid certificate, in the cause.
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
  console.error(error.message + cause);
  process.exitCode = 1;
});
