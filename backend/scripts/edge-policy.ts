// What browsers should get from the site's public address, without I/O (used by edge-check.ts).
// The approved headers are the ones deploy/nginx.conf adds to every response, so there is one copy.

/** The headers nginx adds to every response, by lower-case name. */
export function policyHeaders(nginxConf: string): Record<string, string> {
  // Indented by two spaces: the server level. Deeper ones belong to a single location.
  const lines = nginxConf.matchAll(/^ {2}add_header (\S+) "([^"]+)" always;/gm);
  return Object.fromEntries([...lines].map(([, name, value]) => [name.toLowerCase(), value]));
}

/** One response, without its body. A header sent twice has both values, separated by a comma. */
export interface EdgeResponse {
  status: number;
  headers: Record<string, string>;
}

export interface Expected {
  status: number;
  /** Cache-Control, where it matters for this response. */
  cache?: string;
}

/** What differs from the approved policy, a line each. */
export function differences(
  policy: Record<string, string>,
  expected: Expected,
  { status, headers }: EdgeResponse,
): string[] {
  const found: string[] = [];
  if (status !== expected.status) found.push(`status ${status}, not ${expected.status}`);
  const wanted = expected.cache ? { ...policy, 'cache-control': expected.cache } : policy;
  for (const [name, value] of Object.entries(wanted)) {
    if (headers[name] !== value) found.push(`${name}: ${headers[name] ?? 'missing'}`);
  }
  for (const [name, value] of Object.entries(headers)) {
    // The app and its API share one address, so no other site is ever given access.
    if (name.startsWith('access-control-')) found.push(`${name}: ${value} (none expected)`);
    if (name === 'x-powered-by' || (name === 'server' && /\d/.test(value)))
      found.push(`${name} names the software: ${value}`);
  }
  return found;
}

/** Plain HTTP must only send the browser to the same page over HTTPS. */
export function redirectDifferences(httpsUrl: string, { status, headers }: EdgeResponse): string[] {
  if (status >= 300 && status < 400 && headers['location'] === httpsUrl) return [];
  return [
    `status ${status}, location ${headers['location'] ?? 'missing'}, not a redirect to HTTPS`,
  ];
}
