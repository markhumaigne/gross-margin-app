// Reads the released images from the registry (used by release-review.ts and release-verify.ts).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export const ROOT = join(__dirname, '../..');
export const IMAGES = ['migrate', 'api', 'web'] as const;
export const PREFIX = process.env['RELEASE_IMAGES'] || 'ghcr.io/markhumaigne/gross-margin-app';

export function run(command: string, args: string[], input?: string) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    input,
  });
  if (result.error) throw new Error(`Could not run ${command}: ${result.error.message}`);
  return result;
}

export function output(command: string, args: string[], problem: string, input?: string): string {
  const { status, stdout, stderr } = run(command, args, input);
  if (status !== 0) throw new Error(`${problem}\n${stderr.trim()}`);
  return stdout.trim();
}

/** What the registry says about one image of a release, in Docker's template format. */
export function inspectImage(name: string, commit: string, format: string): string {
  const ref = `${PREFIX}-${name}:${commit}`;
  return output(
    'docker',
    ['buildx', 'imagetools', 'inspect', ref, '--format', format],
    `Could not read ${ref}. Is this commit released (its "Test and deploy" run on main finished)?`,
  );
}
