// Compares what runs on the server with the approved release and configuration, without I/O (used by
// release-verify.ts). The approved configuration is deploy/compose.yaml at the release's commit:
// Docker's own hash of it is compared, and COMPONENTS says what a reviewer should find in it.

export type ServiceName = 'migrate' | 'api' | 'web';

interface Component {
  /** The user its main process starts as; '' is root. */
  user: string;
  /** Whether it is on Traefik's network, and so reachable from outside. */
  public: boolean;
  /** The settings it gets from deploy/compose.yaml, most of them filled in from deploy/.env, by name. */
  settings: string[];
  restart: string;
  memoryLimit: boolean;
}

export const COMPONENTS: Record<ServiceName, Component> = {
  migrate: {
    user: 'node',
    public: false,
    settings: ['DIRECT_URL'],
    restart: 'no',
    memoryLimit: false,
  },
  api: {
    user: 'node',
    public: false,
    settings: ['AUTH_SECRET', 'DATABASE_URL', 'TRUSTED_PROXIES'],
    restart: 'unless-stopped',
    memoryLimit: true,
  },
  // nginx starts as root to open port 80, and answers requests as its own user.
  web: { user: '', public: true, settings: [], restart: 'unless-stopped', memoryLimit: false },
};
export const DEFAULT_MEMORY_LIMIT = '768m';
const SERVICES = Object.keys(COMPONENTS) as ServiceName[];

/** One container, as deploy/release-snapshot.sh prints it. */
export interface Container {
  project: string;
  service: string;
  configHash: string;
  image: string;
  user: string;
  env: string[];
  status: string;
  exitCode: number;
  startedAt: string;
  health: string | null;
  oomKilled: boolean;
  restarts: number;
  restart: string;
  memory: number;
  privileged: boolean;
  capAdd: string[] | null;
  pidMode: string;
  networkMode: string;
  devices: unknown[] | null;
  publishedPorts: Record<string, unknown> | null;
  mounts: string[];
  networks: string[];
  rule: string;
  entrypoints: string;
  tls: string;
}

interface Image {
  id: string;
  digests: string[];
  env: string[];
}

/** A line of the server's releases.log. */
export interface ReleaseRecord {
  at: string;
  commit: string;
  digests: Record<string, string>;
}

export interface Snapshot {
  commit: string;
  changedFiles: number;
  envFileMode: string;
  /** API_MEMORY_LIMIT in deploy/.env, or '' when it isn't set. */
  memoryLimit: string;
  configHashes: Record<string, string>;
  releases: ReleaseRecord[];
  containers: Container[];
  images: Image[];
  migrations: string[];
}

/** An image as the registry has it: its digest, and the commit its build record names. */
export interface BuildRecord {
  digest: string;
  builtFrom: string | undefined;
}

export interface Approved {
  commit: string;
  builds: Record<ServiceName, BuildRecord>;
  /** How many migrations the release has. */
  migrations: number;
}

export interface Review {
  differences: string[];
  /** Allowed, but for a person to approve. */
  decisions: string[];
}

function releaseRecord(line: string): ReleaseRecord {
  const [at, commit, ...rest] = line.split(' ');
  const digests = rest.map((part) => part.split('=')).filter(([, v]) => v?.startsWith('sha256:'));
  return { at, commit, digests: Object.fromEntries(digests) as Record<string, string> };
}

/** Reads what deploy/release-snapshot.sh printed. Lines it doesn't know are ignored (a login banner). */
export function parseSnapshot(text: string): Snapshot {
  const lines = text.split(/\r?\n/);
  // The script stops at the first error, so without its last line something is missing.
  if (!lines.includes('end')) throw new Error('The snapshot of the server is not complete.');
  const all = (key: string) =>
    lines.filter((line) => line.startsWith(key + ' ')).map((line) => line.slice(key.length + 1));
  const one = (key: string) => all(key)[0]?.trim() ?? '';
  return {
    commit: one('commit'),
    changedFiles: Number(one('changed-files')),
    envFileMode: one('env-file-mode'),
    memoryLimit: one('memory-limit'),
    configHashes: Object.fromEntries(
      all('config-hash').map((line) => line.trim().split(/\s+/) as [string, string]),
    ),
    releases: all('release').map(releaseRecord),
    containers: all('container').map((json) => JSON.parse(json) as Container),
    images: all('image').map((json) => JSON.parse(json) as Image),
    migrations: all('migrations'),
  };
}

/** The settings a container got from outside its image, by name. */
export function settingsOf(container: Container, images: readonly Image[]): string[] {
  const built = images.find((i) => i.id === container.image)?.env ?? [];
  return container.env.filter((name) => !built.includes(name)).sort();
}

/** The image's digests in the registry, without the image's name. */
export function digestsOf(container: Container, images: readonly Image[]): string[] {
  const found = images.find((i) => i.id === container.image)?.digests ?? [];
  return found.map((ref) => ref.slice(ref.indexOf('@') + 1));
}

/**
 * The release to go back to: the one that ran before this commit was first deployed. A newer one was
 * itself removed by going back to this commit.
 */
export function previousRelease(snapshot: Snapshot, commit: string): ReleaseRecord | undefined {
  const first = snapshot.releases.findIndex((r) => r.commit === commit);
  return first < 0 ? snapshot.releases.at(-1) : snapshot.releases[first - 1];
}

const listed = (names: readonly string[]) => names.join(', ') || 'none';
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/** What gives a container more of the server than this app needs. */
function serverAccess(c: Container): string[] {
  return [
    ...(c.privileged ? ['runs privileged'] : []),
    ...(c.capAdd?.length ? [`has extra capabilities (${c.capAdd.join(', ')})`] : []),
    ...(c.pidMode ? [`shares processes (${c.pidMode})`] : []),
    ...(c.networkMode === 'host' ? ["uses the server's network directly"] : []),
    ...(c.devices?.length ? ['has devices of the server'] : []),
    ...(c.mounts.length ? [`has folders mounted (${c.mounts.join(', ')})`] : []),
    ...(Object.keys(c.publishedPorts ?? {}).length
      ? [`publishes ports on the server (${Object.keys(c.publishedPorts ?? {}).join(', ')})`]
      : []),
  ];
}

function reviewContainer(name: ServiceName, c: Container, s: Snapshot, a: Approved): string[] {
  const expected = COMPONENTS[name];
  const build = a.builds[name];
  const found: string[] = [];
  const check = (ok: boolean, problem: string) => {
    if (!ok) found.push(`${name}: ${problem}`);
  };

  const digests = digestsOf(c, s.images);
  check(
    digests.includes(build.digest),
    `runs ${digests[0] ?? 'an image that is not from the registry'}, not the release's ${build.digest}.`,
  );
  check(
    build.builtFrom === a.commit,
    `the build record names ${build.builtFrom ?? 'no commit'}, not the release's commit.`,
  );
  check(
    !!c.configHash && c.configHash === s.configHashes[name],
    'was started with other settings than compose.yaml and .env have now.',
  );

  check(
    c.user === expected.user,
    `runs as "${c.user || 'root'}", not "${expected.user || 'root'}".`,
  );
  const settings = settingsOf(c, s.images);
  check(
    same(settings, expected.settings),
    `gets the settings ${listed(settings)}; approved: ${listed(expected.settings)}.`,
  );
  const own = `${c.project}_default`;
  const others = c.networks.filter((network) => network !== own);
  check(
    c.networks.includes(own) && others.length === (expected.public ? 1 : 0),
    `is on the networks ${listed(c.networks)}; approved: ${own}${expected.public ? " and Traefik's" : ' only'}.`,
  );
  check(expected.public || !c.rule, 'has an address on Traefik.');
  check(!expected.public || c.tls === 'true', 'is not limited to HTTPS on Traefik.');
  for (const problem of serverAccess(c)) check(false, problem + '.');
  check(!expected.memoryLimit || c.memory > 0, 'has no memory limit.');
  check(
    c.restart === expected.restart,
    `restarts "${c.restart}"; approved: "${expected.restart}".`,
  );

  check(!c.oomKilled, 'was stopped for using too much memory.');
  if (name === 'migrate')
    check(
      c.status === 'exited' && c.exitCode === 0,
      `did not complete (${c.status}, exit code ${c.exitCode}).`,
    );
  else check(c.status === 'running', `is ${c.status}, not running.`);
  if (name === 'api') check(c.health === 'healthy', `health check: ${c.health ?? 'none'}.`);
  return found;
}

/** What differs from the approved release, and what a person needs to approve. */
export function reviewRelease(s: Snapshot, a: Approved): Review {
  const differences: string[] = [];
  const decisions: string[] = [];

  if (s.commit !== a.commit)
    differences.push(`compose.yaml on the server is from ${s.commit}, not the release's commit.`);
  if (s.changedFiles > 0)
    differences.push(`${s.changedFiles} files of the server's clone were changed by hand.`);
  if (!/^[0-7]?[0-7]00$/.test(s.envFileMode))
    differences.push(
      `deploy/.env can be read by other accounts on the server (mode ${s.envFileMode}).`,
    );

  for (const name of SERVICES) {
    const containers = s.containers.filter((c) => c.service === name);
    if (containers.length !== 1)
      differences.push(`${name}: ${containers.length} containers instead of one.`);
    for (const container of containers) {
      differences.push(...reviewContainer(name, container, s, a));
      if (container.restarts > 0)
        decisions.push(`${name} has restarted by itself ${container.restarts} times.`);
    }
  }
  for (const { service } of s.containers)
    if (!SERVICES.includes(service as ServiceName))
      differences.push(`${service}: is not part of the approved configuration.`);

  const count = Number(/^(\d+) migrations? found/.exec(s.migrations[0] ?? '')?.[1]);
  if (count !== a.migrations)
    differences.push(
      `migrate: found ${Number.isNaN(count) ? 'an unknown number of' : count} migrations; the release has ${a.migrations}.`,
    );
  if (!s.migrations.some((line) => /^(No pending migrations|All migrations have been)/.test(line)))
    differences.push('migrate: does not say that every migration is applied.');

  if (s.memoryLimit && s.memoryLimit !== DEFAULT_MEMORY_LIMIT)
    decisions.push(
      `API_MEMORY_LIMIT is ${s.memoryLimit} instead of the default ${DEFAULT_MEMORY_LIMIT}.`,
    );
  const last = s.releases.at(-1);
  if (!last) differences.push('The server has no record of its releases (deploy/releases.log).');
  else if (last.commit !== a.commit)
    differences.push(`The last release the server recorded is ${last.commit}.`);
  if (last && !previousRelease(s, a.commit))
    decisions.push(
      'The server has not recorded an earlier release yet. Note the one to go back to from the ' +
        "repository's production deployments.",
    );
  return { differences, decisions };
}

const list = (items: readonly string[]) =>
  items.length === 0 ? ['  None.'] : items.map((item) => '  - ' + item);

/** The evidence, then what differs and what needs a person's approval. */
export function releaseReport(s: Snapshot, a: Approved, review: Review, date: string): string {
  const previous = previousRelease(s, a.commit);
  const describe = (c: Container) => [
    `  ${c.service}`,
    `    Image       ${digestsOf(c, s.images)[0] ?? c.image}`,
    `    State       ${c.status}${c.health ? `, ${c.health}` : ''}, exit code ${c.exitCode}, started ${c.startedAt}`,
    `    User        ${c.user || 'root (the image default)'}`,
    `    Networks    ${listed(c.networks)}; ports on the server: ${listed(Object.keys(c.publishedPorts ?? {}))}`,
    ...(c.rule ? [`    Address     ${c.rule}, ${c.entrypoints}, TLS ${c.tls || 'off'}`] : []),
    `    Memory      ${c.memory ? `at most ${Math.round(c.memory / 1024 / 1024)} MB` : 'no limit'}`,
    `    Settings    ${listed(settingsOf(c, s.images))} (names only)`,
  ];
  return [
    `Running release review, ${date}. Keep this report private.`,
    `Approved release: ${a.commit}. Read-only: nothing was changed.`,
    '',
    'Build records',
    ...SERVICES.map((n) => `  ${n.padEnd(8)}${a.builds[n].digest}, from ${a.builds[n].builtFrom}`),
    '',
    'Running',
    ...s.containers.flatMap(describe),
    '',
    'Migrations',
    ...list(s.migrations),
    '',
    'Release to go back to',
    ...(previous
      ? [
          `  ${previous.commit}, deployed ${previous.at}`,
          ...Object.entries(previous.digests).map(([n, d]) => `  ${n.padEnd(8)}${d}`),
        ]
      : ['  Not recorded yet.']),
    '',
    `Differences from the approved release: ${review.differences.length}`,
    ...list(review.differences),
    '',
    `To approve: ${review.decisions.length}`,
    ...list(review.decisions),
    '',
    review.differences.length === 0
      ? 'Result: matches the approved release.'
      : 'Result: differs from the approved release. See "Checking the running release" in the README.',
    '',
    'Reviewer:',
    'Approved on:',
    'Exceptions (reason, owner, end date):',
    'Next review:',
    '',
  ].join('\n');
}
