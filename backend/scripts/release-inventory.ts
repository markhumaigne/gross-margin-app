// What a release is made of, and what the npm advisories say about it (used by release-review.ts).

interface LockPackage {
  version?: string;
  resolved?: string;
  link?: boolean;
  dev?: boolean;
  dependencies?: Record<string, string>;
}

/** The parts of package-lock.json that are read here. */
export interface Lockfile {
  packages: Record<string, LockPackage>;
}

/** The parts of an image's SPDX component list that are read here. */
export interface Sbom {
  packages: { externalRefs?: { referenceType: string; referenceLocator: string }[] }[];
}

/** The parts of `npm audit --json` that are read here. */
export interface AuditReport {
  vulnerabilities: Record<
    string,
    {
      nodes: string[];
      via: (string | { title: string; url: string; severity: string; range: string })[];
    }
  >;
}

export interface Component {
  /** With its kind first: npm/zod, deb/openssl, apk/nginx. */
  name: string;
  version: string;
  use: 'runtime' | 'build and test';
  /** The images that contain it, and "web bundle" for what the browser app is built from. */
  shippedIn: string[];
  source: string;
}

export interface Advisory {
  component: string;
  installed: string[];
  use: Component['use'];
  shippedIn: string[];
  severity: string;
  advisory: string;
  affected: string;
}

export const WEB_BUNDLE = 'web bundle';
const NPM_REGISTRY = 'registry.npmjs.org';
const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];

const packageName = (path: string) => path.slice(path.lastIndexOf('node_modules/') + 13);
const key = (name: string, version: string) => `${name}@${version}`;

/** Where Node would find `name` from the package at `from`. */
function installedAt(lock: Lockfile, from: string, name: string): string | undefined {
  for (let base = from; ; base = base.slice(0, Math.max(base.lastIndexOf('/node_modules/'), 0))) {
    const path = (base ? base + '/' : '') + 'node_modules/' + name;
    if (lock.packages[path]) return path;
    if (!base) return undefined;
  }
}

/** The frontend's dependencies and theirs: the most the browser app can contain. */
function webBundle(lock: Lockfile): Set<string> {
  const found = new Set<string>();
  const visit = (from: string) => {
    for (const name of Object.keys(lock.packages[from]?.dependencies ?? {})) {
      const path = installedAt(lock, from, name);
      if (!path || found.has(path)) continue;
      found.add(path);
      visit(path);
    }
  };
  visit('frontend');
  return found;
}

/** pkg:npm/%40nestjs/common@11.2.14?x=y → npm/@nestjs/common, 11.2.14 */
function fromPurl(purl: string): { name: string; version: string } | undefined {
  const match = /^pkg:([^/]+)\/([^@?#]+)@([^?#]+)/.exec(purl);
  if (!match) return undefined;
  const [, type, path, version] = match;
  // Debian and Alpine packages carry the distribution's name first: deb/debian/openssl.
  const name = type === 'npm' ? path : path.slice(path.lastIndexOf('/') + 1);
  return { name: `${type}/${decodeURIComponent(name)}`, version: decodeURIComponent(version) };
}

/** Every component of a release, once per version. */
export function inventory(lock: Lockfile, images: Record<string, Sbom>): Component[] {
  const components = new Map<string, Component>();
  const bundle = webBundle(lock);
  for (const [path, item] of Object.entries(lock.packages)) {
    if (!path.includes('node_modules/') || item.link || !item.version) continue;
    const name = 'npm/' + packageName(path);
    const known = components.get(key(name, item.version));
    const component: Component = known ?? {
      name,
      version: item.version,
      use: 'build and test',
      shippedIn: [],
      source: item.resolved ? new URL(item.resolved).host : NPM_REGISTRY,
    };
    if (!item.dev) component.use = 'runtime';
    if (bundle.has(path) && !component.shippedIn.includes(WEB_BUNDLE))
      component.shippedIn.push(WEB_BUNDLE);
    components.set(key(name, item.version), component);
  }
  const own = new Set(['', 'backend', 'frontend'].map((path) => ownName(lock, path)));
  for (const [image, sbom] of Object.entries(images))
    for (const ref of sbom.packages.flatMap((p) => p.externalRefs ?? [])) {
      const found = ref.referenceType === 'purl' ? fromPurl(ref.referenceLocator) : undefined;
      if (!found || own.has(found.name)) continue;
      const component = components.get(key(found.name, found.version)) ?? {
        ...found,
        use: 'runtime' as const,
        shippedIn: [],
        source: 'base image or its package manager',
      };
      if (!component.shippedIn.includes(image)) component.shippedIn.push(image);
      components.set(key(found.name, found.version), component);
    }
  return [...components.values()].sort(
    (a, b) =>
      b.use.localeCompare(a.use) ||
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version),
  );
}

/** This app's own packages are not components to review. */
function ownName(lock: Lockfile, path: string): string {
  const name = (lock.packages[path] as { name?: string } | undefined)?.name;
  return 'npm/' + (name ?? path);
}

/** One row per npm advisory and package, what is shipped and most severe first. */
export function advisories(
  audit: AuditReport,
  lock: Lockfile,
  components: readonly Component[],
): Advisory[] {
  const rows = Object.entries(audit.vulnerabilities).flatMap(([name, found]) => {
    const installed = [...new Set(found.nodes.map((node) => lock.packages[node]?.version ?? '?'))];
    const matches = components.filter(
      (c) => c.name === 'npm/' + name && installed.includes(c.version),
    );
    return found.via
      .filter((via) => typeof via !== 'string')
      .map((via) => ({
        component: 'npm/' + name,
        installed,
        use: matches.some((c) => c.use === 'runtime')
          ? ('runtime' as const)
          : ('build and test' as const),
        shippedIn: [...new Set(matches.flatMap((c) => c.shippedIn))],
        severity: via.severity,
        advisory: `${via.url.slice(via.url.lastIndexOf('/') + 1)}: ${via.title}`,
        affected: via.range,
      }));
  });
  const rank = (row: Advisory) =>
    (row.shippedIn.length ? 0 : 10) + SEVERITIES.indexOf(row.severity);
  return rows.sort((a, b) => rank(a) - rank(b) || a.component.localeCompare(b.component));
}

export function csv(rows: readonly (readonly string[])[]): string {
  const cell = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  return rows.map((row) => row.map(cell).join(',') + '\r\n').join('');
}
