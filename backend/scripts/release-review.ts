/**
 * Collects what the security review of a release needs, in release-reviews/<date>-<time>-<commit>/:
 * every component with where it ships, the npm advisories to decide on, and the image digests.
 * README, "Security review of a release".
 *
 *   npm run release:review        with the released commit of main checked out
 *
 * It only reads the registries. The folder is git-ignored: it says which components have open
 * advisories, so keep it private.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  advisories,
  AuditReport,
  csv,
  inventory,
  Lockfile,
  reviewFolder,
  Sbom,
} from './release-inventory';

const ROOT = join(__dirname, '../..');
const IMAGES = ['migrate', 'api', 'web'];
const PREFIX = process.env['RELEASE_IMAGES'] || 'ghcr.io/markhumaigne/gross-margin-app';
const PACKAGE_FILES = [
  'package-lock.json',
  'package.json',
  'backend/package.json',
  'frontend/package.json',
];

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new Error(`Could not run ${command}: ${result.error.message}`);
  return result;
}

function output(command: string, args: string[], problem: string): string {
  const { status, stdout, stderr } = run(command, args);
  if (status !== 0) throw new Error(`${problem}\n${stderr.trim()}`);
  return stdout.trim();
}

function image(name: string, commit: string) {
  const ref = `${PREFIX}-${name}:${commit}`;
  const inspect = (format: string) =>
    output(
      'docker',
      ['buildx', 'imagetools', 'inspect', ref, '--format', format],
      `Could not read ${ref}. Is this commit released (its "Test and deploy" run on main finished)?`,
    );
  const { digest } = JSON.parse(inspect('{{json .Manifest}}')) as { digest: string };
  const sbom = (JSON.parse(inspect('{{json .SBOM}}')) as { SPDX?: Sbom } | null)?.SPDX;
  if (!sbom) throw new Error(`${ref} has no component list: it was built before this review.`);
  return { name, ref: `${PREFIX}-${name}@${digest}`, sbom };
}

/** npm audit exits with 1 when it finds something, so only its answer says whether it worked. */
function audit(): AuditReport {
  // One fixed command line: on Windows npm is a script, which only a shell can start.
  const { stdout, stderr } = spawnSync('npm audit --package-lock-only --json', {
    cwd: ROOT,
    encoding: 'utf8',
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  try {
    const report = JSON.parse(stdout) as AuditReport;
    if (report.vulnerabilities) return report;
  } catch {
    // Reported below.
  }
  throw new Error('npm audit gave no report.\n' + (stderr || stdout).trim());
}

function main(): void {
  const commit = output('git', ['rev-parse', 'HEAD'], 'Could not read the commit.');
  if (run('git', ['diff', '--quiet', 'HEAD', '--', ...PACKAGE_FILES]).status !== 0)
    throw new Error('The package files have changes. Check out the released commit first.');

  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as Lockfile;
  const images = IMAGES.map((name) => image(name, commit));
  const report = audit();
  const components = inventory(lock, Object.fromEntries(images.map((i) => [i.name, i.sbom])));
  const found = advisories(report, lock, components);

  const now = new Date();
  const date = now.toLocaleDateString('en-CA');
  const folder = join('release-reviews', reviewFolder(now, commit));
  const save = (name: string, text: string) => writeFileSync(join(ROOT, folder, name), text);
  mkdirSync(join(ROOT, 'release-reviews'), { recursive: true });
  // Not recursive, so this stops if the folder exists: it may hold decisions that git has no copy of.
  mkdirSync(join(ROOT, folder));
  save(
    'components.csv',
    csv([
      ['Component', 'Version', 'Use', 'Shipped in', 'Source'],
      ...components.map((c) => [c.name, c.version, c.use, c.shippedIn.join('; '), c.source]),
    ]),
  );
  save(
    'advisories.csv',
    csv([
      [
        ...['Component', 'Installed', 'Use', 'Shipped in', 'Severity', 'Advisory', 'Affected'],
        ...['Decision', 'Owner', 'Target date or exception until'],
      ],
      ...found.map((a) => [
        ...[a.component, a.installed.join('; '), a.use, a.shippedIn.join('; '), a.severity],
        ...[a.advisory, a.affected, '', '', ''],
      ]),
    ]),
  );
  save(
    'release.json',
    JSON.stringify({ date, commit, images: images.map((i) => i.ref) }, null, 2) + '\n',
  );
  save('npm-audit.json', JSON.stringify(report, null, 2) + '\n');
  for (const { name, sbom } of images) save(`sbom-${name}.spdx.json`, JSON.stringify(sbom) + '\n');

  const runtime = components.filter((c) => c.use === 'runtime').length;
  const shipped = found.filter((a) => a.shippedIn.length > 0).length;
  console.log(
    [
      `Saved in ${folder}. Keep it private.`,
      `  Components: ${runtime} runtime, ${components.length - runtime} build and test.`,
      `  npm advisories: ${shipped} in what is shipped, ${found.length - shipped} in build and test tools.`,
      'npm does not cover the images. Scan these for the operating system, Node and nginx:',
      ...images.map((i) => `  docker scout cves registry://${i.ref}`),
    ].join('\n'),
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
