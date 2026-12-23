import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './harness';

// Two copies of Angular build without an error, but the app then stops at a blank page (NG0203).
test('The lockfile installs one copy of each Angular package', () => {
  const lock = JSON.parse(readFileSync(join(__dirname, '../../package-lock.json'), 'utf8')) as {
    packages: Record<string, { version?: string }>;
  };
  const copies = new Map<string, string[]>();
  for (const [path, { version }] of Object.entries(lock.packages)) {
    const name = /node_modules\/(@angular\/[^/]+)$/.exec(path)?.[1];
    if (name) copies.set(name, [...(copies.get(name) ?? []), `${path} ${version}`]);
  }
  assert.ok(copies.has('@angular/core'));
  assert.deepEqual(
    [...copies.values()].filter((paths) => paths.length > 1),
    [],
  );
});
