/**
 * Network-address policy for browser navigation.
 *
 * A URL host is classified by address range, and a DNS name by every address
 * it resolves to, so a public name that points at a private address (DNS
 * rebinding) is refused like the address itself.
 */

import { promises as dnsPromises } from 'node:dns';
import { isIPv4, isIPv6 } from 'node:net';

export type HostClass =
  'loopback' | 'private' | 'metadata' | 'public' | 'invalid';

export type HostLookup = (
  hostname: string,
  options: { all: true },
) => Promise<ReadonlyArray<{ address: string }>>;

const DNS_LOOKUP_TIMEOUT_MS = 5_000;
const METADATA_NAMES: readonly string[] = [
  'metadata.google.internal',
  'metadata.goog',
];
const METADATA_IPV4: readonly string[] = [
  '169.254.169.254', // AWS, Azure, Google Cloud and others
  '169.254.170.2', // AWS ECS task credentials
  '169.254.170.23', // AWS EKS pod identity
  '100.100.100.200', // Alibaba Cloud
  '168.63.129.16', // Azure host services
];
/** fd00:ec2::254, the IPv6 address of the AWS metadata service. */
const METADATA_IPV6: readonly number[] = [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254];

/** Higher wins when a name resolves to addresses of different classes. */
const RESTRICTIVENESS: Readonly<Record<HostClass, number>> = {
  public: 0,
  private: 1,
  loopback: 2,
  metadata: 3,
  invalid: 4,
};

// Reads the property per call, so a spec can replace `dns.promises.lookup`.
const systemLookup: HostLookup = (hostname, options) =>
  dnsPromises.lookup(hostname, options);

/**
 * Class of an IP literal (IPv6 with or without brackets) or of a reserved
 * name. Any other name is `public` here; use {@link resolveHostClass} to judge
 * it by its addresses.
 */
export function classifyHost(hostname: string): HostClass {
  const host = normalizeHost(hostname);
  if (!host) {
    return 'invalid';
  }
  if (isIPv4(host)) {
    return classifyIPv4(host.split('.').map(Number));
  }
  if (host.includes(':')) {
    return isIPv6(host) ? classifyIPv6(ipv6Groups(host)) : 'invalid';
  }
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return 'loopback';
  }
  return METADATA_NAMES.includes(host) ? 'metadata' : 'public';
}

/**
 * {@link classifyHost}, plus DNS for names: the most restrictive class of all
 * addresses. A name that does not exist is `public` because it cannot reach a
 * private host. Any other lookup failure is `invalid`.
 */
export async function resolveHostClass(
  hostname: string,
  lookup: HostLookup = systemLookup,
): Promise<HostClass> {
  const host = normalizeHost(hostname);
  const literalClass = classifyHost(host);
  if (literalClass !== 'public' || isIPv4(host) || isIPv6(host)) {
    return literalClass;
  }
  try {
    const addresses = await lookupWithTimeout(host, lookup);
    if (addresses.length === 0) {
      return 'invalid';
    }
    return addresses
      .map(({ address }) =>
        isIPv4(address) || address.includes(':')
          ? classifyHost(address)
          : 'invalid',
      )
      .reduce((worst, next) =>
        RESTRICTIVENESS[next] > RESTRICTIVENESS[worst] ? next : worst,
      );
  } catch (error: unknown) {
    // degradation-audit: optional-capability - a failed lookup is refused
    // (fail closed) unless the name does not exist at all.
    return isNotFound(error) ? 'public' : 'invalid';
  }
}

export interface CachedLookupOptions {
  /** Lifetime of a successful answer. */
  readonly ttlMs?: number;
  /** Lifetime of a failed or empty answer. */
  readonly failureTtlMs?: number;
  /** Most names kept. The oldest entry goes first. */
  readonly maxEntries?: number;
  /** Most lookups that run at the same time. Others wait in a queue. */
  readonly maxConcurrent?: number;
  /** Most lookups that wait. A lookup above this limit fails at once. */
  readonly maxQueued?: number;
  readonly lookup?: HostLookup;
  readonly now?: () => number;
}

type Addresses = ReadonlyArray<{ address: string }>;

interface CachedAnswer {
  readonly addresses: Promise<Addresses>;
  expiresAt: number;
}

/**
 * A {@link HostLookup} that keeps each answer for a short time and shares a
 * lookup that is in progress. Callers that use it with {@link urlBlockedReason}
 * still decide on the current allowLocalhost value, because only addresses are
 * kept. Each answer fails after the lookup timeout, also for callers that
 * joined late. Few lookups run at the same time, so system name resolution
 * keeps capacity for other work.
 */
export function createCachedLookup(
  options: CachedLookupOptions = {},
): HostLookup {
  const {
    ttlMs = 1_000,
    failureTtlMs = 1_000,
    lookup = systemLookup,
    now = Date.now,
  } = options;
  const maxEntries = Math.max(1, options.maxEntries ?? 256);
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
  const maxQueued = Math.max(0, options.maxQueued ?? 64);
  const answers = new Map<string, CachedAnswer>();
  let running = 0;
  const queue: Array<() => void> = [];

  const limitedLookup = (
    host: string,
    lookupOptions: { all: true },
    deadline: number,
  ): Promise<Addresses> =>
    new Promise<Addresses>((resolve, reject) => {
      const start = (): void => {
        if (now() >= deadline) {
          reject(new Error('DNS lookup timed out'));
          queue.shift()?.();
          return;
        }
        running++;
        Promise.resolve()
          .then(() => lookup(host, lookupOptions))
          .then(resolve, reject)
          .finally(() => {
            running--;
            queue.shift()?.();
          });
      };
      if (running < maxConcurrent) {
        start();
      } else if (queue.length < maxQueued) {
        queue.push(start);
      } else {
        reject(new Error('Too many DNS lookups are waiting.'));
      }
    });

  return (hostname, lookupOptions) => {
    const host = normalizeHost(hostname);
    const time = now();
    const cached = answers.get(host);
    if (cached !== undefined && cached.expiresAt > time) {
      return cached.addresses;
    }
    answers.delete(host);
    for (const oldest of answers.keys()) {
      if (answers.size < maxEntries) {
        break;
      }
      answers.delete(oldest);
    }
    const deadline = time + DNS_LOOKUP_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('DNS lookup timed out')),
        DNS_LOOKUP_TIMEOUT_MS,
      );
      timer.unref?.();
    });
    const answer: CachedAnswer = {
      addresses: Promise.race([
        limitedLookup(host, lookupOptions, deadline),
        timeout,
      ]).finally(() => clearTimeout(timer)),
      expiresAt: deadline,
    };
    answers.set(host, answer);
    answer.addresses.then(
      (addresses) => {
        if (answers.get(host) === answer) {
          answer.expiresAt =
            now() + (addresses.length > 0 ? ttlMs : failureTtlMs);
        }
      },
      () => {
        if (answers.get(host) === answer) {
          answer.expiresAt = now() + failureTtlMs;
        }
      },
    );
    return answer.addresses;
  };
}

const profileDebugPorts = new Set<number>();

/**
 * Closes the DevTools port of a running real-profile Chrome to every browser
 * that Ptah drives. A page with the origin of that port can control the whole
 * profile, also the pages and cookies that the browser policy protects.
 * The returned function opens the port again.
 */
export function blockProfileDebugPort(port: number): () => void {
  profileDebugPorts.add(port);
  return () => {
    profileDebugPorts.delete(port);
  };
}

/**
 * {@link hostBlockedReason} for a URL, plus the DevTools ports of the real
 * profiles. Such a port is refused on every host, because a DNS name can also
 * lead to this computer. `allowLocalhost` does not open it.
 */
export async function urlBlockedReason(
  url: URL,
  allowLocalhost: boolean,
  lookup?: HostLookup,
): Promise<string | undefined> {
  if (url.port !== '' && profileDebugPorts.has(Number(url.port))) {
    return `Blocked: port ${url.port} controls a real browser profile. It is never allowed.`;
  }
  return hostBlockedReason(url.hostname, allowLocalhost, lookup);
}

/**
 * Why the browser must not open `hostname`, or `undefined` when it may.
 * `allowLocalhost` admits loopback and private addresses, never metadata.
 */
export async function hostBlockedReason(
  hostname: string,
  allowLocalhost: boolean,
  lookup?: HostLookup,
): Promise<string | undefined> {
  switch (await resolveHostClass(hostname, lookup)) {
    case 'public':
      return undefined;
    case 'loopback':
    case 'private':
      return allowLocalhost
        ? undefined
        : `Blocked: ${hostname} is a local or private network address, which is blocked by default. Enable ptah.browser.allowLocalhost in settings to allow local dev server access.`;
    case 'metadata':
      return `Blocked: ${hostname} is a cloud metadata address. Metadata addresses are never allowed.`;
    case 'invalid':
      return `Blocked: the address of ${hostname} could not be checked. Try again when name resolution works.`;
  }
}

function normalizeHost(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/%.*$/, '') // IPv6 zone id, e.g. fe80::1%eth0 from a lookup
    .replace(/\.$/, ''); // fully qualified form, e.g. "localhost."
}

function classifyIPv4(octets: readonly number[]): HostClass {
  const [a, b] = octets;
  if (METADATA_IPV4.includes(octets.join('.'))) {
    return 'metadata';
  }
  if (a === 127) {
    return 'loopback';
  }
  const isPrivate =
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224; // multicast, reserved and broadcast
  return isPrivate ? 'private' : 'public';
}

function classifyIPv6(groups: readonly number[]): HostClass {
  if (groups.every((group, index) => group === METADATA_IPV6[index])) {
    return 'metadata';
  }
  const [first] = groups;
  const upperZero = groups.slice(0, 5).every((group) => group === 0);
  const mapped = upperZero && groups[5] === 0xffff;
  // 64:ff9b::/96 carries an IPv4 address through a NAT64 gateway.
  const nat64 =
    first === 0x64 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((group) => group === 0);
  if (mapped || nat64) {
    return classifyIPv4(
      groups.slice(6).flatMap((group) => [group >> 8, group & 0xff]),
    );
  }
  if (upperZero && groups[5] === 0) {
    // ::1, or the unspecified address and the deprecated ::a.b.c.d form.
    if (groups[6] === 0 && groups[7] === 1) {
      return 'loopback';
    }
    const embedded = classifyIPv4(
      groups.slice(6).flatMap((group) => [group >> 8, group & 0xff]),
    );
    return embedded === 'metadata' ? 'metadata' : 'private';
  }
  // 64:ff9b:1::/48 is the local-use NAT64 prefix.
  if (first === 0x64 && groups[1] === 0xff9b && groups[2] === 1) {
    return 'private';
  }
  const isPrivate =
    (first & 0xfe00) === 0xfc00 || // unique local
    (first & 0xffc0) === 0xfe80 || // link-local
    (first & 0xffc0) === 0xfec0 || // deprecated site-local
    (first & 0xff00) === 0xff00; // multicast
  return isPrivate ? 'private' : 'public';
}

/** The eight 16-bit groups of an address that `isIPv6` already accepted. */
function ipv6Groups(address: string): number[] {
  const [head, tail] = address.split('::');
  const headGroups = parseGroups(head);
  if (tail === undefined) {
    return headGroups;
  }
  const tailGroups = parseGroups(tail);
  const gap = 8 - headGroups.length - tailGroups.length;
  return [...headGroups, ...new Array<number>(gap).fill(0), ...tailGroups];
}

function parseGroups(part: string): number[] {
  if (!part) {
    return [];
  }
  return part.split(':').flatMap((group) => {
    if (!group.includes('.')) {
      return [parseInt(group, 16)];
    }
    const [a, b, c, d] = group.split('.').map(Number);
    return [(a << 8) | b, (c << 8) | d];
  });
}

async function lookupWithTimeout(
  host: string,
  lookup: HostLookup,
): Promise<ReadonlyArray<{ address: string }>> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('DNS lookup timed out')),
      DNS_LOOKUP_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([lookup(host, { all: true }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOTFOUND'
  );
}
