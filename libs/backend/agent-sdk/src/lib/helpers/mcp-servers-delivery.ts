/**
 * Keep MCP secrets off the Claude Code command line (TASK_2026_2392).
 *
 * The Claude Agent SDK sends `mcpServers` either in one `--mcp-config <json>`
 * argument (`mcpServersDelivery: 'argv'`, its default) or over stdin in the
 * initialize request (`'initialize'`). Argv is readable by every local user,
 * and the Ptah MCP server entry carries `headers.Authorization: Bearer <token>`.
 *
 * - The Claude Code bundled with the SDK, or a launched one whose version is
 *   known to read MCP servers from the initialize request, gets `'initialize'`.
 * - Any other Claude Code keeps `'argv'`, but every header value on argv is
 *   replaced by a `${PTAH_MCP_HEADER_<n>}` reference and the value moves into
 *   the child env. Claude Code expands `${VAR}` in command-line `--mcp-config`
 *   (dynamic scope), and a process env is readable only by its owner.
 * - A launch whose env must not change (a certified named launch) and that
 *   cannot use `'initialize'` is refused, so it fails closed instead of leaking.
 *
 * Scope: only `http` and `sse` header values move. On the fallback the moved
 * values live in the Claude Code env, which its tools and stdio MCP servers
 * inherit, as any other launch secret does. A stdio server's own `env` stays
 * in its config, as the user wrote it.
 */
import type {
  McpServerConfig,
  Options,
} from '../types/sdk-types/claude-sdk.types';
import { SdkError } from '../errors';
import {
  claudeVersionIdentity,
  compareClaudeVersions,
} from './claude-certified-launch';

/**
 * First Claude Code version this code trusts to read `mcpServers` from the
 * initialize request. The SDK documents the requirement as "the Claude Code
 * bundled with this SDK or newer"; this is the version bundled with SDK
 * 0.3.329. An older Claude Code that knows `--await-initialize` can still end
 * the session with an error, so the threshold is not lowered to that flag's
 * first version. A spec pins it to at most the installed SDK's bundled version.
 */
export const CLAUDE_MCP_INITIALIZE_MIN_VERSION = '2.1.329';

/** Env name prefix for MCP header values moved off argv. */
export const MCP_HEADER_ENV_PREFIX = 'PTAH_MCP_HEADER_';

/**
 * A header value that is only an env reference, optionally after one auth
 * scheme word (`${VAR}`, `Bearer ${VAR}`), names a value instead of carrying
 * one, so it stays as it is: Claude Code expands it only once. Any other text
 * next to a reference (`Bearer abc${x}`) can be a secret, so that value moves.
 */
const ENV_REFERENCE_VALUE =
  /^(?:[A-Za-z][\w-]*\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

function isEnvReference(value: string): boolean {
  return ENV_REFERENCE_VALUE.test(value);
}

/** Why the MCP servers could not leave argv. */
export type McpServersDeliveryRefusalReason = 'version' | 'sdk-url';

/**
 * Thrown when the MCP servers cannot leave argv safely: the launched Claude
 * Code cannot read them over stdin (too old, or `--sdk-url` forces argv) and
 * the launch env is locked.
 */
export class McpServersDeliveryRefusal extends SdkError {
  constructor(readonly reason: McpServersDeliveryRefusalReason = 'version') {
    super(
      reason === 'sdk-url'
        ? 'This Claude launch uses --sdk-url, which puts MCP server secrets on the ' +
            'command line. Remove --sdk-url from the launch arguments.'
        : 'This Claude Code is too old to receive MCP servers off the command line. ' +
            `Update Claude Code to ${CLAUDE_MCP_INITIALIZE_MIN_VERSION} or newer.`,
    );
    this.name = 'McpServersDeliveryRefusal';
  }
}

/**
 * Whether a Claude Code version reads MCP servers from the initialize
 * request. Accepts `"2.1.333"` and `"2.1.333 (Claude Code)"`; an unknown or
 * unparseable version is `false`, and a prerelease of the minimum is older.
 */
export function claudeSupportsMcpInitializeDelivery(
  version: string | undefined,
): boolean {
  const identity = claudeVersionIdentity(version);
  return (
    identity !== null &&
    compareClaudeVersions(identity, CLAUDE_MCP_INITIALIZE_MIN_VERSION) >= 0
  );
}

export interface SecureMcpServersDeliveryInput {
  /** Version of the Claude Code at `pathToClaudeCodeExecutable`, when known. */
  readonly claudeVersion?: string;
  /** The launch env must not change (certified named launch). */
  readonly envLocked?: boolean;
  /**
   * The launch env to compose from (#1715, B12). Required: this function no
   * longer falls back to the live `process.env` when a caller forgets to
   * set `options.env` first. That fallback is how a running Ptah host's own
   * ambient env — including a `PTAH_MCP_HEADER_*` value the host set for
   * itself (D-032) — used to leak into every child this builds, not just
   * the provider names B11's strip set covers.
   */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** A server Claude Code runs or connects to; `sdk` servers stay in-process. */
function isProcessTransport(config: McpServerConfig): boolean {
  return config.type !== 'sdk';
}

function headersOf(config: McpServerConfig): Record<string, string> {
  return (config.type === 'http' || config.type === 'sse') && config.headers
    ? config.headers
    : {};
}

function hasHeaders(config: McpServerConfig): boolean {
  return Object.keys(headersOf(config)).length > 0;
}

/**
 * Choose how `options.mcpServers` reach Claude Code so that no MCP header
 * value is on its argv. Mutates `options` (`mcpServersDelivery`, `env`, and
 * on the fallback `mcpServers`); never mutates the caller's server map or
 * its entries. Safe to call more than once on the same options.
 *
 * `options.env` is always replaced by a sanitized copy of `input.env`
 * before anything else runs (#1715, B12/D-032): any `PTAH_MCP_HEADER_*` name
 * the current `mcpServers` map does not itself reference is dropped, on
 * every return path, not only the one that moves new headers. Without this
 * a name a previous caller (or the host process this launch inherited env
 * from, D-032) happened to leave in `input.env` would reach the child
 * untouched.
 *
 * Throws {@link McpServersDeliveryRefusal} when a header must leave argv but
 * `'initialize'` is not available and `envLocked` is set.
 */
export function secureMcpServersDelivery(
  options: Options,
  input: SecureMcpServersDeliveryInput,
): void {
  const sdkUrl = hasSdkUrl(options);
  const servers = options.mcpServers;
  options.env = withOnlyReferencedMcpHeaders(input.env, servers);

  if (options.mcpServersDelivery === 'initialize' && !sdkUrl) return;
  if (!servers || !Object.values(servers).some(isProcessTransport)) {
    // Nothing goes on argv: keep the delivery the launch had before.
    options.mcpServersDelivery ??= 'argv';
    return;
  }
  if (
    !sdkUrl &&
    (options.pathToClaudeCodeExecutable === undefined ||
      claudeSupportsMcpInitializeDelivery(input.claudeVersion))
  ) {
    options.mcpServersDelivery = 'initialize';
    return;
  }
  options.mcpServersDelivery = 'argv';
  const unresolved = Object.values(servers).some((config) =>
    Object.values(headersOf(config)).some((value) => !isEnvReference(value)),
  );
  if (!unresolved) return;
  if (input.envLocked) {
    throw new McpServersDeliveryRefusal(sdkUrl ? 'sdk-url' : 'version');
  }

  const reserved = reservedEnvNames(options.env, servers);
  const moved: Record<string, string> = {};
  let next = 0;
  const nextName = (): string => {
    while (reserved.has(`${MCP_HEADER_ENV_PREFIX}${next}`)) next += 1;
    const name = `${MCP_HEADER_ENV_PREFIX}${next}`;
    reserved.add(name);
    return name;
  };
  const secured: Record<string, McpServerConfig> = {};
  for (const [name, config] of Object.entries(servers)) {
    if (
      !hasHeaders(config) ||
      (config.type !== 'http' && config.type !== 'sse')
    ) {
      secured[name] = config;
      continue;
    }
    const headers: Record<string, string> = {};
    for (const [header, value] of Object.entries(headersOf(config))) {
      if (isEnvReference(value)) {
        headers[header] = value;
        continue;
      }
      const envName = nextName();
      moved[envName] = value;
      headers[header] = `\${${envName}}`;
    }
    secured[name] = { ...config, headers };
  }
  options.mcpServers = secured;
  options.env = { ...options.env, ...moved };
}

/**
 * Every `PTAH_MCP_HEADER_<n>` name the given server map's headers reference
 * (as a `${NAME}` placeholder), regardless of case.
 */
function mentionedHeaderEnvNames(
  servers: Options['mcpServers'],
): Set<string> {
  const mentioned = new Set<string>();
  if (!servers) return mentioned;
  const text = JSON.stringify(servers);
  for (const [match] of text.matchAll(
    new RegExp(`${MCP_HEADER_ENV_PREFIX}\\d+`, 'gi'),
  )) {
    mentioned.add(match.toUpperCase());
  }
  return mentioned;
}

/**
 * `env` with every `PTAH_MCP_HEADER_*` name dropped except the ones the
 * current `servers` map itself references. A name this call's own servers
 * reference stays — re-running this function on the same options must keep
 * a header it already moved valid — but anything else under that prefix is
 * a stale or ambient leftover (D-032: a running Ptah host's own process env
 * can hold one), never a secret this launch itself placed, so it must not
 * reach the child.
 */
function withOnlyReferencedMcpHeaders(
  env: Readonly<Record<string, string | undefined>>,
  servers: Options['mcpServers'],
): Record<string, string | undefined> {
  const mentioned = mentionedHeaderEnvNames(servers);
  const prefix = MCP_HEADER_ENV_PREFIX.toUpperCase();
  const clean: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase().startsWith(prefix) && !mentioned.has(key.toUpperCase())) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

/**
 * A launch given `--sdk-url` always gets `--mcp-config` from the SDK, whatever
 * `mcpServersDelivery` says. Matched more broadly than the SDK does (any
 * dash count, any case, an inline value), so a near miss takes the safe path.
 */
function hasSdkUrl(options: Options): boolean {
  const isSdkUrl = (flag: string): boolean =>
    flag.replace(/^-+/, '').split('=', 1)[0].toLowerCase() === 'sdk-url';
  return (
    Object.keys(options.extraArgs ?? {}).some(isSdkUrl) ||
    (options.executableArgs ?? []).some(
      (arg) => arg.startsWith('-') && isSdkUrl(arg),
    )
  );
}

/**
 * Env names a new header reference must not take: every name the launch env
 * already holds (compared without case, as Windows does) and every
 * `PTAH_MCP_HEADER_<n>` the server map already mentions.
 */
function reservedEnvNames(
  env: Readonly<Record<string, string | undefined>>,
  servers: Readonly<Record<string, McpServerConfig>>,
): Set<string> {
  const reserved = new Set<string>();
  for (const key of Object.keys(env)) reserved.add(key.toUpperCase());
  for (const name of mentionedHeaderEnvNames(servers)) reserved.add(name);
  return reserved;
}
