/**
 * Names of the tools the gateway serves through Ptah's `ptah` MCP server.
 *
 * Format: `<alias>__<tool>`, at most {@link GATEWAY_TOOL_NAME_MAX} characters
 * of `[A-Za-z0-9_]`. Claude shows it as `mcp__ptah__<alias>__<tool>`, and
 * Codex/OpenAI cap a tool name at 64 characters, so the gateway name gets
 * 64 minus the 11 characters of `mcp__ptah__`.
 *
 * Names are deterministic for a given set of server keys and upstream names
 * and unique per (server, tool). A contested name is retired, so an allow
 * rule for it stops matching instead of moving to another tool.
 */

import { createHash } from 'node:crypto';
import { PTAH_MCP_TOOL_PREFIX } from '@ptah-extension/platform-core';

/** Longest gateway tool name: 64 minus {@link PTAH_MCP_TOOL_PREFIX} (53). */
export const GATEWAY_TOOL_NAME_MAX = 64 - PTAH_MCP_TOOL_PREFIX.length;

/** Longest base alias, before any collision suffix. */
export const GATEWAY_ALIAS_MAX = 20;

/** Alias that names Ptah itself; a server never gets it bare. */
export const RESERVED_GATEWAY_ALIAS = 'ptah';

/** Separator between the alias and the upstream tool name. */
export const GATEWAY_NAME_SEPARATOR = '__';

/** Alias used when sanitizing leaves nothing. */
const FALLBACK_ALIAS = 'mcp';

const CONNECTOR_KEY_PREFIXES: readonly string[] = ['oauth-', 'smithery-'];

const LEADING_HOST_LABELS: ReadonlySet<string> = new Set(['mcp', 'api', 'www']);

/**
 * Second-level labels that form a public suffix with a two-letter country
 * TLD (`example.co.uk`, `example.com.au`). There is no public suffix list in
 * this repository; this covers the common registrations.
 */
const COUNTRY_SECOND_LEVEL_LABELS: ReadonlySet<string> = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'gov',
  'net',
  'or',
  'org',
]);

const VALID_GATEWAY_TOOL_NAME = /^[A-Za-z0-9_]+$/;
const VALID_GATEWAY_ALIAS = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Salted hash for the unlimited tool candidates. UTF-16LE keeps every code
 * unit, so two distinct tool names (also with lone surrogates, which UTF-8
 * maps to U+FFFD) never share a candidate and the rounds always end.
 */
function saltedHex(tool: string, position: number): string {
  return createHash('sha256')
    .update(Buffer.from(`${tool}\u0000${position}`, 'utf16le'))
    .digest('hex');
}

/**
 * Lowercase `raw` to `[a-z0-9_]`, collapse and trim separators, and cap it at
 * {@link GATEWAY_ALIAS_MAX}. An empty result becomes `mcp`.
 */
export function sanitizeGatewayAlias(raw: string): string {
  const alias = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, GATEWAY_ALIAS_MAX)
    .replace(/_$/, '');
  return alias === '' ? FALLBACK_ALIAS : alias;
}

/**
 * Host of a connector from its key when no URL is at hand. The connector key
 * is the host, then the path with `/` turned into `-`
 * (`deriveMcpOAuthServerKey`), so the host ends at the first `-` after its
 * last `.`. A key with no `.` (e.g. `localhost-8080-mcp`) is used whole.
 */
function hostFromConnectorKey(rest: string): string {
  const lastDot = rest.lastIndexOf('.');
  if (lastDot < 0) return rest;
  const dash = rest.indexOf('-', lastDot);
  return dash < 0 ? rest : rest.slice(0, dash);
}

function isIpv4(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/** Drop a leading `mcp.`/`api.`/`www.` and the public suffix of `host`. */
function hostAliasLabels(host: string): string[] {
  const hostname = host.replace(/:\d+$/, '').toLowerCase();
  if (isIpv4(hostname) || !hostname.includes('.')) return [hostname];
  const labels = hostname.split('.').filter((label) => label !== '');
  while (labels.length > 1 && LEADING_HOST_LABELS.has(labels[0])) {
    labels.shift();
  }
  if (labels.length > 1) {
    const tld = labels[labels.length - 1];
    labels.pop();
    if (
      tld.length === 2 &&
      labels.length > 1 &&
      COUNTRY_SECOND_LEVEL_LABELS.has(labels[labels.length - 1])
    ) {
      labels.pop();
    }
  }
  return labels;
}

/**
 * Base alias of a connector (an OAuth or Smithery server). Strips the
 * `oauth-`/`smithery-` key prefix, takes the host (from `url` when given,
 * else from the key), drops a leading `mcp.`/`api.`/`www.` and the public
 * suffix, and sanitizes: `oauth-mcp.zernio.com-mcp` gives `zernio`.
 */
export function connectorAliasBase(key: string, url?: string): string {
  let host: string | undefined;
  if (url !== undefined && URL.canParse(url)) {
    host = new URL(url).hostname;
  }
  if (host === undefined || host === '') {
    let rest = key;
    for (const prefix of CONNECTOR_KEY_PREFIXES) {
      if (rest.startsWith(prefix)) {
        rest = rest.slice(prefix.length);
        break;
      }
    }
    host = hostFromConnectorKey(rest);
  }
  return sanitizeGatewayAlias(hostAliasLabels(host).join('_'));
}

/** Base alias of a non-connector server: its config key, sanitized. */
export function configAliasBase(serverName: string): string {
  return sanitizeGatewayAlias(serverName);
}

/** One server competing for an alias. */
export interface GatewayAliasCandidate {
  /** Dedup key (normalized URL for HTTP servers). */
  readonly key: string;
  /** Base alias from {@link connectorAliasBase} or {@link configAliasBase}. */
  readonly baseAlias: string;
}

/**
 * Assign candidates in synchronous rounds, permanently retiring every
 * contested or reserved name. Each round visits only the IDs that moved, so
 * the total work is linear in the number of moves, not in rounds x IDs.
 */
function assignUniqueNames(
  ids: Iterable<string>,
  candidateAt: (id: string, position: number) => string | undefined,
  reserved: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const order = [...ids];
  const retired = new Set(reserved);
  const positions = new Map(order.map((id) => [id, 0]));
  const claimants = new Map<string, Set<string>>();
  const claimed = new Map<string, string>();
  let moving = order;
  while (moving.length > 0) {
    const touched = new Set<string>();
    for (const id of moving) {
      const name = candidateAt(id, positions.get(id) ?? 0);
      if (name === undefined) continue;
      const holders = claimants.get(name) ?? new Set<string>();
      holders.add(id);
      claimants.set(name, holders);
      claimed.set(id, name);
      touched.add(name);
    }
    const next: string[] = [];
    for (const name of touched) {
      const holders = claimants.get(name) ?? new Set<string>();
      if (holders.size > 1) retired.add(name);
      if (!retired.has(name)) continue;
      for (const id of holders) {
        positions.set(id, (positions.get(id) ?? 0) + 1);
        claimed.delete(id);
        next.push(id);
      }
      claimants.delete(name);
    }
    moving = next;
  }
  const result = new Map<string, string>();
  for (const id of order) {
    const name = claimed.get(id);
    if (name !== undefined) result.set(id, name);
  }
  return result;
}

/** Fit a suffix without leaving a trailing underscore on the trimmed base. */
function suffixedAlias(baseAlias: string, suffix: string): string {
  const maxLength = GATEWAY_ALIAS_MAX + 5;
  const head = baseAlias.slice(0, maxLength - suffix.length - 1).replace(/_$/, '');
  return head === '' ? suffix : `${head}_${suffix}`;
}

/**
 * Unique alias per server key. The smallest key in a base-alias group tries
 * the bare alias first. All keys can try hash suffixes if their name is
 * reserved or contested.
 */
export function assignGatewayAliases(
  candidates: readonly GatewayAliasCandidate[],
): ReadonlyMap<string, string> {
  const keysByAlias = new Map<string, string[]>();
  for (const { key, baseAlias } of candidates) {
    const alias = sanitizeGatewayAlias(baseAlias);
    const keys = keysByAlias.get(alias) ?? [];
    if (!keys.includes(key)) keys.push(key);
    keysByAlias.set(alias, keys);
  }
  const ladders = new Map<string, string[]>();
  for (const [alias, keys] of keysByAlias) {
    const sorted = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    sorted.forEach((key, index) => {
      const hash = sha256Hex(key);
      const ladder = [4, 8, 16, 24].map((length) =>
        suffixedAlias(alias, hash.slice(0, length)),
      );
      if (index === 0) ladder.unshift(alias);
      ladders.set(key, ladder);
    });
  }
  // Alias candidates stay finite: a literal base alias is at most 20 chars, and the last rung has 24 hex chars.
  return assignUniqueNames(
    ladders.keys(),
    (key, position) => ladders.get(key)?.[position],
    new Set([RESERVED_GATEWAY_ALIAS]),
  );
}

/**
 * `<alias>__<tool>` within {@link GATEWAY_TOOL_NAME_MAX}. Invalid upstream
 * characters become `_`. For an empty, over-budget or colliding tool part,
 * reserve 7 characters for `_` plus 6 hex of `sha256(upstreamTool)`.
 */
export function gatewayToolName(
  alias: string,
  upstreamTool: string,
  collision = false,
): string {
  const prefix = `${alias}${GATEWAY_NAME_SEPARATOR}`;
  const budget = GATEWAY_TOOL_NAME_MAX - prefix.length;
  const sanitized = upstreamTool.replace(/[^A-Za-z0-9_]/g, '_');
  if (!collision && sanitized !== '' && sanitized.length <= budget) {
    return `${prefix}${sanitized}`;
  }
  const hash = sha256Hex(upstreamTool).slice(0, 6);
  return hashedToolName(prefix, sanitized, budget, hash);
}

function hashedToolName(
  prefix: string,
  sanitized: string,
  budget: number,
  hash: string,
): string {
  const head = sanitized.slice(0, Math.max(0, budget - hash.length - 1));
  return `${prefix}${head}_${hash}`;
}

/** `true` when `name` is a well-formed gateway tool name. */
export function isValidGatewayToolName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= GATEWAY_TOOL_NAME_MAX &&
    VALID_GATEWAY_TOOL_NAME.test(name)
  );
}

/**
 * Assign unique names for one server's distinct upstream tools. Reserved and
 * contested names are retired. Salted hashes extend the fixed candidates.
 */
export function assignGatewayToolNames(
  alias: string,
  upstreamTools: readonly string[],
  hostToolNames: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  if (alias.length > GATEWAY_ALIAS_MAX + 5 || !VALID_GATEWAY_ALIAS.test(alias)) {
    return new Map();
  }
  const prefix = `${alias}${GATEWAY_NAME_SEPARATOR}`;
  const budget = GATEWAY_TOOL_NAME_MAX - prefix.length;
  const maxHashLength = budget - 1;
  // Fixed fallback candidates are built only for a tool that needs them.
  const ladders = new Map<string, readonly string[]>();
  const fixedLadder = (tool: string): readonly string[] => {
    let ladder = ladders.get(tool);
    if (ladder === undefined) {
      const sanitized = tool.replace(/[^A-Za-z0-9_]/g, '_');
      const hash = sha256Hex(tool);
      ladder = [
        ...new Set([
          gatewayToolName(alias, tool),
          ...[6, 12, maxHashLength].map((length) =>
            hashedToolName(prefix, sanitized, budget, hash.slice(0, length)),
          ),
        ]),
      ];
      ladders.set(tool, ladder);
    }
    return ladder;
  };
  return assignUniqueNames(
    new Set(upstreamTools),
    (tool, position) =>
      position === 0
        ? gatewayToolName(alias, tool)
        : (fixedLadder(tool)[position] ??
          hashedToolName(
            prefix,
            '',
            budget,
            saltedHex(tool, position).slice(0, maxHashLength),
          )),
    hostToolNames,
  );
}
