/**
 * Compares the release that runs on the server with its build records and the approved configuration
 * (release-check.ts), for the owner's review. README, "Checking the running release".
 *
 *   npm run release:verify -- <user>@<server> <the clone's deploy folder on the server>
 *   npm run release:verify -- --snapshot <file>       with what release-snapshot.sh printed
 *
 * Run it with the approved commit of main checked out. It changes nothing on the server and reads no
 * secret values. The report is saved in release-reviews/, which is git-ignored: it describes a live
 * server, so keep it private. The exit code is 0 when nothing differs.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  Approved,
  BuildRecord,
  parseSnapshot,
  previousRelease,
  releaseReport,
  reviewRelease,
  ServiceName,
  Snapshot,
} from './release-check';
import { IMAGES, inspectImage, output, ROOT } from './release-images';
import { reviewFolder } from './release-inventory';

const USAGE = [
  'Usage:',
  '  npm run release:verify -- <user>@<server> <deploy folder on the server>',
  '  npm run release:verify -- --snapshot <file>',
].join('\n');

function takeSnapshot([target, place]: string[]): string {
  if (!target || !place) throw new Error(USAGE);
  // npm runs this in backend/; INIT_CWD is where the person is.
  if (target === '--snapshot')
    return readFileSync(resolve(process.env['INIT_CWD'] ?? '', place), 'utf8');
  if (target.startsWith('-')) throw new Error(USAGE);
  const script = readFileSync(join(ROOT, 'deploy/release-snapshot.sh'), 'utf8');
  const quoted = `'${place.replace(/'/g, `'\\''`)}'`;
  return output(
    'ssh',
    [target, 'bash -s'],
    'Could not read the server.',
    `DEPLOY_PATH=${quoted}\n${script}`.replace(/\r\n/g, '\n'),
  );
}

function buildRecord(name: string, commit: string): BuildRecord {
  const text = inspectImage(name, commit, '{{.Manifest.Digest}} {{json .Provenance}}');
  return {
    digest: text.slice(0, text.indexOf(' ')),
    builtFrom: /"vcs:revision": *"([0-9a-f]{40})"/.exec(text)?.[1],
  };
}

/** The release to go back to is only useful while the registry still has the same images. */
function previousProblems(snapshot: Snapshot, commit: string): string[] {
  const previous = previousRelease(snapshot, commit);
  if (!previous) return [];
  return IMAGES.flatMap((name) => {
    try {
      const { digest } = buildRecord(name, previous.commit);
      if (digest === previous.digests[name]) return [];
      return [`${name}: the registry has another image for the release to go back to.`];
    } catch {
      return [`${name}: could not read the image of the release to go back to.`];
    }
  });
}

/** Asks the site itself, as a visitor would. */
async function siteProblems(snapshot: Snapshot): Promise<string[]> {
  const rule = snapshot.containers.find((c) => c.service === 'web')?.rule ?? '';
  const domain = /Host\(`([^`]+)`\)/.exec(rule)?.[1];
  if (!domain) return ['web: has no address on Traefik.'];
  try {
    const response = await fetch(`https://${domain}/api/health`, {
      signal: AbortSignal.timeout(15_000),
    });
    const { status } = (await response.json()) as { status?: string };
    if (response.ok && status === 'ok') return [];
    return [`The site's health check answered ${response.status}.`];
  } catch {
    return ["The site's health check did not answer over HTTPS."];
  }
}

async function main(): Promise<void> {
  const commit = output('git', ['rev-parse', 'HEAD'], 'Could not read the commit.');
  const migrations = output(
    'git',
    ['ls-tree', '-d', '--name-only', 'HEAD', 'backend/prisma/migrations/'],
    'Could not read the migrations.',
  );
  const text = takeSnapshot(process.argv.slice(2));
  const snapshot = parseSnapshot(text);
  const approved: Approved = {
    commit,
    builds: Object.fromEntries(IMAGES.map((name) => [name, buildRecord(name, commit)])) as Record<
      ServiceName,
      BuildRecord
    >,
    migrations: migrations.split('\n').filter(Boolean).length,
  };
  const review = reviewRelease(snapshot, approved);
  review.differences.push(...previousProblems(snapshot, commit), ...(await siteProblems(snapshot)));

  const now = new Date();
  const report = releaseReport(snapshot, approved, review, now.toLocaleDateString('en-CA'));
  const folder = join('release-reviews', reviewFolder(now, commit) + '-running');
  mkdirSync(join(ROOT, 'release-reviews'), { recursive: true });
  // Not recursive, so an earlier review with its approval is never written over.
  mkdirSync(join(ROOT, folder));
  writeFileSync(join(ROOT, folder, 'report.txt'), report);
  writeFileSync(join(ROOT, folder, 'snapshot.txt'), text);
  console.log(report + `\nSaved in ${folder}. Keep it private.`);
  if (review.differences.length > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
