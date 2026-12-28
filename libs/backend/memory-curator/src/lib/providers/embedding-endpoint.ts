import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const origins = {
  voyage: 'https://api.voyageai.com',
  cohere: 'https://api.cohere.com',
  jina: 'https://api.jina.ai',
} as const;
export type NativeProvider = keyof typeof origins;
const blocked = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
  // Azure platform virtual IP.
  ['168.63.129.16', 32],
] as const)
  blocked.addSubnet(address, bits);
// Accept IPv6 global unicast only, excluding special-use and transition ranges.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('2002::', 16, 'ipv6');
blocked.addSubnet('3fff::', 20, 'ipv6');

function rejectEndpoint(): never {
  throw new Error('Invalid embedding endpoint');
}

function loopback(address: string): boolean {
  return (
    address === '::1' || (isIP(address) === 4 && address.startsWith('127.'))
  );
}

function validateAddress(address: string, local: boolean): void {
  if (local) {
    if (!loopback(address)) rejectEndpoint();
    return;
  }
  if (isIP(address) === 4 && !blocked.check(address)) return;
  if (
    isIP(address) === 6 &&
    !address.includes('%') &&
    globalV6.check(address, 'ipv6') &&
    !blocked.check(address, 'ipv6')
  )
    return;
  rejectEndpoint();
}

function host(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}

export function isLoopbackEndpoint(url: URL): boolean {
  return url.hostname === 'localhost' || loopback(host(url));
}

function parseEndpoint(value: string): URL {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https?:\/\/[^/]/i.test(value) ||
    /[\s\\?#@]/.test(value) ||
    !URL.canParse(value)
  )
    rejectEndpoint();
  const url = new URL(value);
  const name = host(url);
  const local = isLoopbackEndpoint(url);
  if (url.port === '0' || (url.protocol !== 'https:' && !local))
    rejectEndpoint();
  if (isIP(name)) validateAddress(name, local);
  // URL canonicalization accepts alternative numeric forms such as 127.1.
  if (
    local &&
    value
      .split('/')[2]
      .toLowerCase()
      .replace(/:[0-9]*$/, '') !== url.hostname
  )
    rejectEndpoint();
  return url;
}

/** Pure configuration check. Resolve DNS only when dispatch is authorized. */
export function normalizeEmbeddingEndpoint(
  provider: NativeProvider | 'openai-compat',
  endpoint?: string,
): string {
  if (provider !== 'openai-compat') {
    if (!Object.hasOwn(origins, provider)) rejectEndpoint();
    const origin = origins[provider];
    if (endpoint !== undefined && parseEndpoint(endpoint).href !== origin + '/')
      rejectEndpoint();
    return origin;
  }
  const url = parseEndpoint(endpoint ?? '');
  let path = url.pathname.replace(/\/+$/, '');
  while (path.endsWith('/v1') || path.endsWith('/v1/embeddings'))
    path = path.replace(/\/v1(?:\/embeddings)?$/, '').replace(/\/+$/, '');
  const normalized = url.origin + path + '/v1/embeddings';
  if (normalized.length > 2048) rejectEndpoint();
  return normalized;
}

type ResolveHost = (
  hostname: string,
) => Promise<readonly { address: string }[]>;

/** Check every answer. The HTTP client connects to these literals without another lookup. */
export async function pinEmbeddingEndpoint(
  endpoint: string,
  resolve: ResolveHost = (name) => lookup(name, { all: true }),
): Promise<string[]> {
  const url = parseEndpoint(endpoint);
  const name = host(url);
  if (isIP(name)) return [name];
  let answers: readonly { address: string }[];
  try {
    answers = await resolve(name);
  } catch {
    // degradation-audit: reported - discard resolver diagnostics, including host details.
    throw new Error('Embedding DNS failed');
  }
  if (!answers.length) rejectEndpoint();
  for (const { address } of answers)
    validateAddress(address, isLoopbackEndpoint(url));
  return [...new Set(answers.map(({ address }) => address))];
}
