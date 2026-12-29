import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '../../shared/testing/harness';
import {
  Approved,
  COMPONENTS,
  Container,
  DEFAULT_MEMORY_LIMIT,
  parseSnapshot,
  previousRelease,
  releaseReport,
  reviewRelease,
  ServiceName,
} from './release-check';

const RELEASE = 'a'.repeat(40);
const EARLIER = 'b'.repeat(40);
const digest = (name: string, commit = RELEASE) =>
  'sha256:' +
  Buffer.from(name + commit)
    .toString('hex')
    .slice(0, 64);
const NAMES: ServiceName[] = ['migrate', 'api', 'web'];

const approved: Approved = {
  commit: RELEASE,
  builds: {
    migrate: { digest: digest('migrate'), builtFrom: RELEASE },
    api: { digest: digest('api'), builtFrom: RELEASE },
    web: { digest: digest('web'), builtFrom: RELEASE },
  },
  migrations: 9,
};

const base = {
  project: 'app',
  exitCode: 0,
  startedAt: '2027-01-05T02:00:00Z',
  health: null,
  oomKilled: false,
  restarts: 0,
  memory: 0,
  privileged: false,
  capAdd: null,
  pidMode: '',
  networkMode: 'app_default',
  devices: null,
  publishedPorts: {},
  mounts: [],
  networks: ['app_default'],
  rule: '',
  entrypoints: '',
  tls: '',
};
const containers: Record<ServiceName, Container> = {
  migrate: {
    ...base,
    service: 'migrate',
    configHash: 'hash-migrate',
    image: 'id-migrate',
    user: 'node',
    env: ['DIRECT_URL', 'PATH'],
    status: 'exited',
    restart: 'no',
  },
  api: {
    ...base,
    service: 'api',
    configHash: 'hash-api',
    image: 'id-api',
    user: 'node',
    env: ['DATABASE_URL', 'AUTH_SECRET', 'TRUSTED_PROXIES', 'PATH'],
    status: 'running',
    health: 'healthy',
    restart: 'unless-stopped',
    memory: 805306368,
  },
  web: {
    ...base,
    service: 'web',
    configHash: 'hash-web',
    image: 'id-web',
    user: '',
    env: ['PATH'],
    status: 'running',
    restart: 'unless-stopped',
    networks: ['app_default', 'n8n_default'],
    rule: 'Host(`app.example.com`)',
    entrypoints: 'websecure',
    tls: 'true',
  },
};
const record = (at: string, commit: string) =>
  `release ${at} ${commit} ${NAMES.map((n) => `${n}=${digest(n, commit)}`).join(' ')} by=someone`;

/** What the server prints, with some containers or lines changed. */
function server(
  changes: Partial<Record<ServiceName, Partial<Container>>> = {},
  lines: Record<string, string> = {},
  extra: string[] = [],
): string {
  const line = (key: string, value: string) => `${key} ${lines[key] ?? value}`;
  return [
    'Welcome to the server',
    line('commit', RELEASE),
    line('changed-files', '0'),
    line('env-file-mode', '600'),
    line('memory-limit', ''),
    ...NAMES.map((n) => `config-hash ${n} hash-${n}`),
    record('2027-01-04T02:00:00Z', EARLIER),
    record('2027-01-05T02:00:00Z', RELEASE),
    ...NAMES.flatMap((n) => [
      'container ' + JSON.stringify({ ...containers[n], ...changes[n] }),
      'image ' +
        JSON.stringify({
          id: 'id-' + n,
          digests: [`registry/app-${n}@${digest(n)}`],
          env: ['PATH'],
        }),
    ]),
    line('migrations', '9 migrations found in prisma/migrations'),
    'migrations No pending migrations to apply.',
    ...extra,
    'end',
  ].join('\n');
}
const review = (text: string, release = approved) => reviewRelease(parseSnapshot(text), release);
const differences = (...args: Parameters<typeof server>) => review(server(...args)).differences;

test('A server that runs the approved release has no differences', () => {
  assert.deepEqual(review(server()), { differences: [], decisions: [] });
  assert.deepEqual(review(server().replace(/\n/g, '\r\n')).differences, []);
});

test('A release check finds an image that is not the release or not built from its commit', () => {
  const other = server().replace('@' + digest('api'), '@' + digest('api', EARLIER));
  assert.deepEqual(review(other).differences, [
    `api: runs ${digest('api', EARLIER)}, not the release's ${digest('api')}.`,
  ]);
  assert.match(differences({ web: { image: 'built-here' } })[0], /^web: runs an image that is not/);
  const builds = { ...approved.builds, web: { digest: digest('web'), builtFrom: EARLIER } };
  assert.match(review(server(), { ...approved, builds }).differences.join(), /web: the build rec/);
});

test('A release check finds settings that differ from compose.yaml, .env or the commit', () => {
  assert.match(
    differences({ api: { configHash: 'older' } }).join(),
    /^api: was started with other/,
  );
  assert.match(
    differences({}, { commit: EARLIER }).join(),
    /^compose\.yaml on the server is from b/,
  );
  assert.match(differences({}, { 'changed-files': '2' }).join(), /^2 files .* changed by hand/);
  assert.match(differences({}, { 'env-file-mode': '644' }).join(), /read by other accounts/);
  assert.deepEqual(differences({}, { 'env-file-mode': '400' }), []);
});

test('A release check finds each kind of extra access', () => {
  const cases: [ServiceName, Partial<Container>, RegExp][] = [
    ['api', { user: '' }, /^api: runs as "root", not "node"/],
    ['api', { env: ['AUTH_SECRET', 'DATABASE_URL', 'DIRECT_URL', 'PATH'] }, /DIRECT_URL; approved/],
    [
      'web',
      { env: ['AUTH_SECRET', 'PATH'] },
      /^web: gets the settings AUTH_SECRET; approved: none/,
    ],
    ['api', { networks: ['app_default', 'n8n_default'] }, /^api: is on the networks .* only\.$/],
    ['web', { networks: ['app_default', 'n8n_default', 'x'] }, /^web: is on the networks/],
    ['api', { rule: 'Host(`x`)' }, /^api: has an address on Traefik/],
    ['web', { tls: '' }, /^web: is not limited to HTTPS/],
    ['api', { publishedPorts: { '3000/tcp': [] } }, /^api: publishes ports .*3000\/tcp/],
    ['web', { mounts: ['/var/run/docker.sock'] }, /^web: has folders mounted \(\/var\/run\/docker/],
    ['web', { privileged: true }, /^web: runs privileged/],
    ['web', { capAdd: ['NET_ADMIN'] }, /^web: has extra capabilities \(NET_ADMIN\)/],
    ['web', { pidMode: 'host' }, /^web: shares processes/],
    ['web', { networkMode: 'host' }, /^web: uses the server's network directly/],
    ['web', { devices: [{}] }, /^web: has devices/],
    ['api', { memory: 0 }, /^api: has no memory limit/],
    ['web', { restart: 'no' }, /^web: restarts "no"; approved/],
  ];
  for (const [name, change, expected] of cases) {
    const found = differences({ [name]: change });
    assert.equal(found.length, 1, `${name} ${JSON.stringify(change)}: ${found.join(' ')}`);
    assert.match(found[0], expected);
  }
});

test('A release check finds a failed migration, an unhealthy API and a missing container', () => {
  assert.match(differences({ migrate: { exitCode: 1 } }).join(), /did not complete .*exit code 1/);
  assert.match(differences({ migrate: { status: 'running' } }).join(), /did not complete/);
  assert.match(
    differences({}, { migrations: '8 migrations found in prisma/migrations' }).join(),
    /found 8 migrations; the release has 9/,
  );
  const pending = server().replace('No pending migrations to apply.', '');
  assert.match(review(pending).differences.join(), /does not say that every migration is applied/);
  assert.match(differences({ api: { health: 'unhealthy' } }).join(), /health check: unhealthy/);
  assert.match(differences({ web: { status: 'restarting' } }).join(), /web: is restarting/);
  assert.match(differences({ api: { oomKilled: true } }).join(), /too much memory/);
  const noWeb = server().replace(/^container .*"service":"web".*\n/m, '');
  assert.deepEqual(review(noWeb).differences, ['web: 0 containers instead of one.']);
  const extra = 'container ' + JSON.stringify({ ...containers.web, service: 'debug' });
  assert.deepEqual(differences({}, {}, [extra]), [
    'debug: is not part of the approved configuration.',
  ]);
});

test('A release check leaves a raised memory limit and restarts to a person', () => {
  const found = review(server({ api: { restarts: 2 } }, { 'memory-limit': '1g' }));
  assert.deepEqual(found.differences, []);
  assert.deepEqual(found.decisions, [
    'api has restarted by itself 2 times.',
    'API_MEMORY_LIMIT is 1g instead of the default 768m.',
  ]);
});

test('A release check knows the release to go back to', () => {
  const previous = previousRelease(parseSnapshot(server()), RELEASE);
  assert.equal(previous?.commit, EARLIER);
  assert.equal(previous?.digests['web'], digest('web', EARLIER));
  // Deployed again: the one before it, not the same release.
  const again = server({}, {}, [record('2027-01-06T02:00:00Z', RELEASE)]);
  assert.equal(previousRelease(parseSnapshot(again), RELEASE)?.commit, EARLIER);

  const first = server().replace(/^release .* b{40} .*\n/m, '');
  assert.deepEqual(review(first).differences, []);
  assert.match(review(first).decisions.join(), /has not recorded an earlier release yet/);
  const none = server().replace(/^release .*\n/gm, '');
  assert.match(review(none).differences.join(), /no record of its releases/);
  const back = server({}, {}, [record('2027-01-06T02:00:00Z', EARLIER)]);
  assert.match(review(back).differences.join(), /The last release the server recorded is b/);
});

test('After going back, the release to go back to is the one before, not the one that was removed', () => {
  const BAD = 'c'.repeat(40);
  const log = (...commits: string[]) => ({
    ...parseSnapshot(server()),
    releases: commits.map((commit, i) => ({ at: `2027-01-0${i + 1}`, commit, digests: {} })),
  });
  assert.equal(previousRelease(log(EARLIER, RELEASE, BAD, RELEASE), RELEASE)?.commit, EARLIER);
  // Nothing ran before it that is known to work.
  assert.equal(previousRelease(log(RELEASE, BAD, RELEASE), RELEASE), undefined);
  // The next release goes back to the one that ran just before it.
  assert.equal(previousRelease(log(EARLIER, BAD, EARLIER, RELEASE), RELEASE)?.commit, EARLIER);
});

test('A release check refuses an incomplete snapshot, and its report says what it found', () => {
  assert.throws(() => parseSnapshot(server().replace(/\nend$/, '')), /not complete/);
  const snapshot = parseSnapshot(server({ api: { user: '' } }));
  const report = releaseReport(snapshot, approved, reviewRelease(snapshot, approved), '2027-01-05');
  assert.match(report, /Differences from the approved release: 1\n {2}- api: runs as "root"/);
  assert.match(report, /Settings {4}AUTH_SECRET, DATABASE_URL, TRUSTED_PROXIES \(names only\)/);
  assert.match(report, new RegExp(`Release to go back to\n {2}${EARLIER}`));
});

test('The approved components match deploy/compose.yaml, and the snapshot prints no values', () => {
  const file = (name: string) =>
    readFileSync(join(__dirname, '../../deploy', name), 'utf8').replace(/\r\n/g, '\n');
  const compose = file('compose.yaml');
  const services = compose.slice(compose.indexOf('\nservices:'), compose.indexOf('\nnetworks:'));
  const parts = services.split(/^ {2}(\w+):$/m).slice(1);
  const names = parts.filter((_, i) => i % 2 === 0);
  assert.deepEqual(names, NAMES);
  names.forEach((name, i) => {
    const text = parts[i * 2 + 1];
    const expected = COMPONENTS[name as ServiceName];
    const settings = /^ {4}environment:\n((?: {6}.*\n)+)/m.exec(text)?.[1] ?? '';
    const found = [...settings.matchAll(/^ {6}([A-Z_]+):/gm)].map((m) => m[1]).sort();
    assert.deepEqual(found, expected.settings, name);
    assert.equal(/^ {4}restart: "?([\w-]+)"?$/m.exec(text)?.[1], expected.restart, name);
    assert.equal(/^ {4}mem_limit:/m.test(text), expected.memoryLimit, name);
    assert.equal(/^ {4}networks: \[default, traefik\]$/m.test(text), expected.public, name);
    assert.doesNotMatch(text, /^ {4}(ports|volumes|privileged|cap_add|devices|pid|network_mode):/m);
  });
  assert.ok(compose.includes(`\${API_MEMORY_LIMIT:-${DEFAULT_MEMORY_LIMIT}}`));

  const snapshot = file('release-snapshot.sh');
  // Every recorded release: the first time one was deployed says which came before it.
  assert.match(snapshot, /sed 's\/\^\/release \/' releases\.log/);
  // Docker prints whole variables with these, and compose fills the values in.
  assert.doesNotMatch(snapshot, /json \.Config\.Env|json \.Config\}|json \.}|config --format/);
  assert.deepEqual(
    snapshot
      .match(/docker (compose )?\w+/g)
      ?.map((c) => c.split(' ').pop())
      .filter((command) => !['config', 'ps', 'inspect', 'image', 'logs'].includes(command ?? '')),
    [],
  );
});

test('A commit is built and pushed once, so its tag always has the images that ran', () => {
  const workflow = readFileSync(join(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
  const builds = workflow.split(/^ {6}- /m).filter((s) => s.includes('docker/build-push-action'));
  assert.equal(builds.length, NAMES.length);
  for (const step of builds)
    assert.match(step, /^ {8}if: steps\.released\.outputs\.already != 'true'$/m);
  assert.match(workflow, /^ {8}id: released$/m);
});
