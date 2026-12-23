import assert from 'node:assert/strict';
import { test } from '../../shared/testing/harness';
import {
  advisories,
  AuditReport,
  csv,
  inventory,
  Lockfile,
  reviewFolder,
  Sbom,
} from './release-inventory';

const registry = (file: string) => 'https://registry.npmjs.org/' + file;
const lock = {
  packages: {
    '': { name: 'the-app' },
    backend: { name: 'backend', version: '1.0.0', dependencies: { server: '^1.0.0' } },
    frontend: { name: 'frontend', version: '1.0.0', dependencies: { '@ui/core': '^3.0.0' } },
    'node_modules/backend': { resolved: 'backend', link: true },
    'node_modules/server': { version: '1.2.0', resolved: registry('server') },
    'node_modules/@ui/core': {
      version: '3.0.0',
      resolved: registry('ui'),
      dependencies: { sheets: '*', shared: '*' },
    },
    'node_modules/@ui/core/node_modules/shared': { version: '2.0.0', resolved: registry('s2') },
    'node_modules/shared': { version: '1.0.0', resolved: registry('s1'), dev: true },
    'node_modules/sheets': { version: '0.20.3', resolved: 'https://cdn.example.com/sheets.tgz' },
    'node_modules/compiler': { version: '5.0.0', resolved: registry('compiler'), dev: true },
    // A development tool that is also an optional peer of a runtime package.
    'node_modules/orm-cli': { version: '7.0.0', resolved: registry('orm'), devOptional: true },
  },
} as Lockfile;

const sbom = (...purls: string[]): Sbom => ({
  packages: purls.map((referenceLocator) => ({
    externalRefs: [
      { referenceType: 'cpe23Type', referenceLocator: 'cpe:2.3:a:ignored' },
      { referenceType: 'purl', referenceLocator },
    ],
  })),
});
const images = {
  migrate: sbom('pkg:npm/server@1.2.0', 'pkg:npm/compiler@5.0.0'),
  api: sbom(
    'pkg:npm/server@1.2.0',
    'pkg:npm/backend@1.0.0',
    'pkg:deb/debian/libssl3@3.0.17-1~deb12u2?arch=amd64&distro=debian-12',
    'pkg:generic/node@24.24.0',
  ),
  web: sbom('pkg:apk/alpine/nginx@1.30.9-r1?arch=x86_64'),
};
const components = inventory(lock, images);
const find = (name: string, version?: string) =>
  components.find((c) => c.name === name && (!version || c.version === version));

test('A release inventory separates runtime packages from build and test tools', () => {
  assert.equal(find('npm/server')?.use, 'runtime');
  assert.equal(find('npm/@ui/core')?.use, 'runtime');
  assert.equal(find('npm/compiler')?.use, 'build and test');
  assert.equal(find('npm/orm-cli')?.use, 'build and test', 'also an optional peer');
  assert.equal(find('npm/shared', '1.0.0')?.use, 'build and test');
  assert.equal(find('npm/shared', '2.0.0')?.use, 'runtime', 'the copy the frontend uses');
});

test('A release inventory says where each component ships and where it comes from', () => {
  assert.deepEqual(find('npm/server')?.shippedIn, ['migrate', 'api']);
  assert.deepEqual(find('npm/compiler')?.shippedIn, ['migrate'], 'a build tool inside an image');
  assert.deepEqual(find('npm/shared', '2.0.0')?.shippedIn, ['web bundle']);
  assert.deepEqual(find('npm/shared', '1.0.0')?.shippedIn, []);
  assert.equal(find('npm/server')?.source, 'registry.npmjs.org');
  assert.equal(find('npm/sheets')?.source, 'cdn.example.com', 'outside the npm registry');
});

test('A release inventory includes the operating system, Node and nginx, not the app itself', () => {
  assert.equal(find('deb/libssl3')?.version, '3.0.17-1~deb12u2');
  assert.deepEqual(find('generic/node')?.shippedIn, ['api']);
  assert.deepEqual(find('apk/nginx')?.shippedIn, ['web']);
  assert.equal(find('npm/backend'), undefined);
});

test('Advisories list each finding once, what is shipped and most severe first', () => {
  const via = (id: string, severity: string) => ({
    title: 'Title ' + id,
    url: 'https://github.com/advisories/' + id,
    severity,
    range: '<9',
  });
  const report: AuditReport = {
    vulnerabilities: {
      shared: { nodes: ['node_modules/shared'], via: [via('GHSA-dev', 'critical')] },
      server: {
        nodes: ['node_modules/server'],
        via: ['sheets', via('GHSA-low', 'low'), via('GHSA-high', 'high')],
      },
    },
  };
  assert.deepEqual(
    advisories(report, lock, components).map((a) => [a.advisory, a.use, a.shippedIn, a.installed]),
    [
      ['GHSA-high: Title GHSA-high', 'runtime', ['migrate', 'api'], ['1.2.0']],
      ['GHSA-low: Title GHSA-low', 'runtime', ['migrate', 'api'], ['1.2.0']],
      ['GHSA-dev: Title GHSA-dev', 'build and test', [], ['1.0.0']],
    ],
  );
});

test('An advisory lists only the installed versions it affects', () => {
  const via = (id: string, range: string) => ({
    title: 'Title ' + id,
    url: 'https://github.com/advisories/' + id,
    severity: 'high',
    range,
  });
  const report: AuditReport = {
    vulnerabilities: {
      shared: {
        nodes: ['node_modules/shared', 'node_modules/@ui/core/node_modules/shared'],
        via: [
          via('GHSA-old', '<1.5.0'),
          via('GHSA-new', '>=2.0.0 <2.0.1'),
          via('GHSA-both', '<1.5.0 || >=2.0.0 <2.0.1'),
          via('GHSA-unclear', 'not a range'),
        ],
      },
    },
  };
  const rows = Object.fromEntries(
    advisories(report, lock, components).map((a) => [
      a.advisory.split(':')[0],
      [a.use, a.shippedIn, a.installed],
    ]),
  );
  assert.deepEqual(rows, {
    'GHSA-old': ['build and test', [], ['1.0.0']],
    'GHSA-new': ['runtime', ['web bundle'], ['2.0.0']],
    'GHSA-both': ['runtime', ['web bundle'], ['1.0.0', '2.0.0']],
    // Never hidden: a range that can't be read counts for every installed version.
    'GHSA-unclear': ['runtime', ['web bundle'], ['1.0.0', '2.0.0']],
  });
});

test('Two reviews of one release on the same day get their own folders', () => {
  const commit = 'f0b0975942333f106d1b61832ae6f94647d32756';
  assert.equal(reviewFolder(new Date(2026, 11, 3, 9, 5, 7), commit), '2026-12-03-090507-f0b0975');
  assert.notEqual(
    reviewFolder(new Date(2026, 11, 3, 9, 5, 7), commit),
    reviewFolder(new Date(2026, 11, 3, 16, 40, 0), commit),
  );
});

test('Review tables quote cells that hold commas, quotes or line breaks', () => {
  assert.equal(csv([['a', 'b,c', 'say "hi"', 'x\ny']]), 'a,"b,c","say ""hi""","x\ny"\r\n');
});
