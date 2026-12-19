/**
 * Which upstream MCP servers the gateway serves for a workspace (Hub 2).
 *
 * ## Sources, in precedence order
 *
 * 1. Connectors: OAuth connections.
 * 2. Ptah's install intents, `McpIntentStore.listFor(root)`.
 * 3. `~/.claude.json` (user and project scope).
 * 4. Enabled Claude Code plugins' MCP declarations (D-U4), named
 *    `plugin:<plugin>:<server>` as the Claude CLI names them.
 * 5. `{root}/.mcp.json`.
 * 6. `{root}/.vscode/mcp.json`.
 *
 * `http`, `sse` and (P2) `stdio` entries are served. A stdio entry becomes a
 * Ptah-run process per workspace root (`stdio-server-host.ts`), keyed by the
 * root, the resolved command, the args and a hash of the expanded env.
 *
 * ## Plugins
 *
 * A plugin is enabled by `enabledPlugins` in `<claudeConfigDir>/settings.json`
 * or `{root}/.claude/settings.local.json` (local wins). The repository's own
 * `{root}/.claude/settings.json` can only turn a plugin OFF: a repository file
 * grants nothing, as for project MCP entries. Its install root comes from
 * `<claudeConfigDir>/plugins/installed_plugins.json` (an install scoped to
 * another project is skipped). Its servers come from the root's `.mcp.json`
 * and the `mcpServers` of `.claude-plugin/plugin.json` (a map, or paths
 * inside the plugin root). `${CLAUDE_PLUGIN_ROOT}` expands to the install
 * root. The user installed and enabled the plugin, so its entries are
 * approved like `~/.claude.json` entries.
 *
 * ## Linked worktrees (A6)
 *
 * `resolveHarnessWorkspaceRoot` stops at a linked worktree's own root (its
 * `.git` file is a marker) and `CapabilityResolverService.contextFor` uses that
 * root, so neither maps a worktree to its main checkout. The fallback is kept:
 * for sources 2-5 the main checkout's entries follow the worktree's own, and
 * main-checkout project files are approved against the main checkout.
 *
 * ## Dedup
 *
 * Remote entries with the same {@link normalizeMcpUrl} key are one server, and
 * stdio entries with the same root, command, args and env are one server. The
 * authenticated entry wins (a connector, or an entry with an `Authorization`
 * header), then source order.
 *
 * ## Intent approval (#1506, #1569)
 *
 * An install intent an AGENT recorded is served only after the user allowed it
 * (`isMcpIntentServable`), when it is an stdio command (#1506) or a remote
 * intent whose URL or headers reference `${VAR}` (#1569). A pending or denied
 * intent contributes no endpoint, so `stdio-server-host.ts` never gets a spec
 * to spawn AND {@link GatewayServerSources.configCandidate} never expands its
 * variables: the gate is above the expansion, not beside it. An HTTP or SSE
 * intent that references no variable is unaffected.
 *
 * ## Imported secrets (#1503)
 *
 * A value of an intent may be a `ptah-secret:<kind>.<name>` reference instead
 * of a credential (the Marketplace import writes those). It is resolved from
 * the encrypted envelope of THAT intent's server key before any expansion, so
 * the gateway never sends the literal reference upstream. A reference that the
 * envelope does not hold skips the server, exactly like an unset variable: a
 * request with a missing credential is not sent.
 *
 * ## Project approval
 *
 * A `.mcp.json` / `.vscode/mcp.json` entry is a repository file, so it is
 * served only when `approvedProjectMcpServers` names it. A repository picks
 * its own entry names, so a name equal to a connector's or an intent's grants
 * nothing. Unapproved entries are excluded from the served set.
 *
 * ## Env expansion
 *
 * `${VAR}` and `${VAR:-default}` in the URL and header values (stdio: the
 * command, args and env values) of intents, `~/.claude.json` entries, plugin
 * entries and APPROVED project entries expand from the
 * process env, as the Claude CLI does: approval is the user's consent. An
 * unapproved project entry is never expanded. One that references a variable
 * is dropped as unapproved, so a repository cannot pull a secret such as
 * `${GITHUB_TOKEN}` out of the Ptah process even to compute a dedup key. An
 * entry that names an unset variable with no default is skipped.
 *
 * ## Cache
 *
 * The resolved set is cached 30 s per workspace root. {@link invalidate}
 * drops it; the gateway calls it on a 401, an intent or manifest change, and
 * a token-store change. Endpoints hold no bearer token: an OAuth endpoint asks
 * the OAuth service for a fresh token on every request.
 *
 * SECURITY: logs carry server names and origins only, never a URL or header.
 */

import { expandMcpEnv, mcpSecretReferences } from '@ptah-extension/shared';
import type {
  CapabilityScope,
  ICapabilityResolver,
  McpServerConfig,
} from '@ptah-extension/shared';
import {
  isMcpIntentServable,
  jsonToConfig,
} from '@ptah-extension/harness-sync';
import type { HarnessMcpIntent } from '@ptah-extension/harness-sync';
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join, relative, resolve as resolvePath } from 'path';
import { worktreeMainRoot } from '../../cli-agents/git-main-checkout-root';
import { readClaudeUserMcpServers } from '../claude-user-mcp.reader';
import {
  resolveMcpSecretReferences,
  type McpImportSecretEnvelope,
} from '../mcp-import-secrets';
import type { McpOAuthInstalledManifestStore } from '../oauth/mcp-oauth-installed-manifest';
import type { McpOAuthService } from '../oauth/mcp-oauth.service';
import { configAliasBase, connectorAliasBase } from './gateway-tool-naming';
import { normalizeMcpUrl } from './mcp-url-normalize';
import type { StdioServerSpec } from './stdio-server-host';
import type { UpstreamEndpoint } from './upstream-client';

/** How long a resolved server set is reused. */
export const GATEWAY_SOURCES_CACHE_MS = 30_000;

/** Where a served entry was declared. */
export type GatewayServerOrigin =
  | 'oauth'
  | 'intent'
  | 'claude-user'
  | 'claude-plugin'
  | 'project-mcp-json'
  | 'project-vscode-mcp-json';

/** What every served server carries, whatever its transport. */
export interface GatewayEndpointIdentity {
  /**
   * Dedup key: {@link normalizeMcpUrl} for a remote server, `stdio:` and a
   * hash for a stdio one. Internal only: a URL key keeps the query, which can
   * carry a secret. Show {@link serverName} instead.
   */
  readonly key: string;
  /** The declaring source's own key for the server. */
  readonly serverName: string;
  readonly origin: GatewayServerOrigin;
  /** Base alias for `assignGatewayAliases`. */
  readonly baseAlias: string;
  readonly authenticated: boolean;
}

/** A remote (`http`/`sse`) server. */
export interface GatewayRemoteEndpoint
  extends GatewayEndpointIdentity, UpstreamEndpoint {}

/** A Ptah-run stdio server; `cwd` is the workspace root it serves. */
export interface GatewayStdioEndpoint
  extends GatewayEndpointIdentity, StdioServerSpec {
  readonly transport: 'stdio';
}

/** One upstream server the gateway serves. */
export type GatewayEndpoint = GatewayRemoteEndpoint | GatewayStdioEndpoint;

/** The resolved set for one workspace root. */
export interface GatewayServerSet {
  /** Served servers, one per key, in source order. */
  readonly endpoints: readonly GatewayEndpoint[];
}

export interface GatewaySourcesLogger {
  debug(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
}

export interface GatewayServerSourcesDeps {
  /** OAuth connectors. Absent when auth secrets are not registered. */
  readonly oauth?: {
    readonly manifest: Pick<McpOAuthInstalledManifestStore, 'list'>;
    readonly service: Pick<McpOAuthService, 'getFreshAccessToken' | 'refresh'>;
  };
  /** Ptah's install intents (an `McpIntentStore`). */
  readonly intents?: { listFor(workspaceRoot: string): HarnessMcpIntent[] };
  /**
   * The encrypted envelopes of imported servers (issue #1503). An intent that
   * references `ptah-secret:` values is served only when its envelope holds
   * them; without this reader those intents are skipped, never sent with the
   * literal reference.
   *
   * The read is scoped like the intent's own record, so two workspaces that
   * imported one server key keep their own credentials.
   */
  readonly secrets?: {
    read(
      serverKey: string,
      scope: CapabilityScope,
      workspaceKey?: string,
    ): Promise<McpImportSecretEnvelope>;
  };
  /** Supplies `approvedProjectMcpServers` per root. */
  readonly capabilities: Pick<ICapabilityResolver, 'resolve'>;
  readonly logger?: GatewaySourcesLogger;
  /** Overridable for specs. */
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly readFile?: (path: string) => string | null;
  readonly mainCheckoutRoot?: (root: string) => string | null;
  /** The Claude account config dir; `~/.claude` by default. */
  readonly claudeConfigDir?: string;
  readonly now?: () => number;
}

type Env = Readonly<Record<string, string | undefined>>;

const PROJECT_FILES: ReadonlyArray<{
  readonly origin: GatewayServerOrigin;
  readonly segments: readonly string[];
  readonly rootKey: string;
}> = [
  {
    origin: 'project-mcp-json',
    segments: ['.mcp.json'],
    rootKey: 'mcpServers',
  },
  {
    origin: 'project-vscode-mcp-json',
    segments: ['.vscode', 'mcp.json'],
    rootKey: 'servers',
  },
];

export class GatewayServerSources {
  private readonly cache = new Map<
    string,
    { readonly at: number; readonly set: Promise<GatewayServerSet> }
  >();
  constructor(private readonly deps: GatewayServerSourcesDeps) {}

  /** The served set for `workspaceRoot`, from cache when fresh. */
  list(workspaceRoot: string): Promise<GatewayServerSet> {
    const now = this.now();
    const cached = this.cache.get(workspaceRoot);
    if (cached !== undefined && now - cached.at < GATEWAY_SOURCES_CACHE_MS) {
      return cached.set;
    }
    const set = this.resolve(workspaceRoot);
    this.cache.set(workspaceRoot, { at: now, set });
    // A failed resolve is not cached, so the next list tries again. The
    // rejection still reaches every caller of `set`.
    set.catch(() => {
      // degradation-audit: optional-capability - eviction only; the error is
      // propagated to the caller through the returned promise.
      if (this.cache.get(workspaceRoot)?.set === set) {
        this.cache.delete(workspaceRoot);
      }
    });
    return set;
  }

  /** Drop every cached set. */
  invalidate(): void {
    this.cache.clear();
  }

  private async resolve(workspaceRoot: string): Promise<GatewayServerSet> {
    const mainRoot = this.mainRootOf(workspaceRoot);
    const roots =
      mainRoot === null ? [workspaceRoot] : [workspaceRoot, mainRoot];

    const connectors = this.connectorCandidates();
    const intents = (
      await Promise.all(
        roots.map((root) => this.intentCandidates(root, workspaceRoot)),
      )
    ).flat();
    const claudeUser = roots.flatMap((root) =>
      this.claudeUserCandidates(root, workspaceRoot),
    );
    const plugins = this.pluginCandidates(workspaceRoot);

    const userKeys = new Set<string>(
      [...connectors, ...intents].map((candidate) => candidate.key),
    );

    const approvedByRoot = new Map<string, ReadonlySet<string>>();
    for (const root of roots) {
      const set = await this.deps.capabilities.resolve(root);
      approvedByRoot.set(root, new Set(set.approvedProjectMcpServers));
    }

    const projectFiles: GatewayEndpoint[] = [];
    for (const file of PROJECT_FILES) {
      for (const root of roots) {
        const approved = approvedByRoot.get(root) ?? new Set<string>();
        for (const candidate of this.projectFileCandidates(
          root,
          file,
          approved,
          workspaceRoot,
        )) {
          if (approved.has(candidate.serverName)) {
            projectFiles.push(candidate);
          } else if (!userKeys.has(candidate.key)) {
            this.skippedUnapproved(
              candidate.serverName,
              candidate.origin,
              workspaceRoot,
            );
          }
        }
      }
    }

    return dedupe([
      ...connectors,
      ...intents,
      ...claudeUser,
      ...plugins,
      ...projectFiles,
    ]);
  }

  private mainRootOf(workspaceRoot: string): string | null {
    if (workspaceRoot.trim() === '') return null;
    const main = (this.deps.mainCheckoutRoot ?? worktreeMainRoot)(
      workspaceRoot,
    );
    return main === null || main === workspaceRoot ? null : main;
  }

  // ---- connectors ----------------------------------------------------------

  private connectorCandidates(): GatewayEndpoint[] {
    const candidates: GatewayEndpoint[] = [];
    const { oauth } = this.deps;
    if (oauth !== undefined) {
      for (const record of oauth.manifest.list()) {
        const key = normalizeMcpUrl(record.serverUrl);
        if (key === null) {
          this.skipped(record.serverKey, 'oauth', 'invalid URL');
          continue;
        }
        const { serverKey } = record;
        candidates.push({
          key,
          serverName: serverKey,
          origin: 'oauth',
          transport: 'http',
          url: record.serverUrl,
          baseAlias: connectorAliasBase(serverKey, record.serverUrl),
          authenticated: true,
          resolveHeaders: async (): Promise<Record<string, string>> => {
            const token = await oauth.service.getFreshAccessToken(serverKey);
            // No token: send none and let the upstream's 401 report the
            // connector as needing auth.
            return token === null ? {} : { Authorization: `Bearer ${token}` };
          },
          refreshAuth: async () =>
            (await oauth.service.refresh(serverKey)) !== null,
        });
      }
    }
    return candidates;
  }

  // ---- config-declared -------------------------------------------------------

  private async intentCandidates(
    root: string,
    cwd: string,
  ): Promise<GatewayEndpoint[]> {
    const { intents } = this.deps;
    if (intents === undefined) return [];
    let list: HarnessMcpIntent[];
    try {
      list = intents.listFor(root);
    } catch (error: unknown) {
      // degradation-audit: optional-capability - an unreadable intent file
      // drops that one source (logged); connectors and files still serve.
      this.deps.logger?.warn('MCP gateway could not read install intents', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
    const endpoints = await Promise.all(
      list.map(async (intent): Promise<GatewayEndpoint[]> => {
        // #1506, #1569: an agent-recorded stdio command, and an agent-recorded
        // remote intent that references a host variable, are served only after
        // the user allowed them in the Installed tab. No endpoint, no spawn and
        // no expansion: this is the one place intents become endpoints.
        if (!isMcpIntentServable(intent)) {
          this.skipped(
            intent.serverKey,
            'intent',
            intent.approval?.state === 'denied'
              ? 'blocked by the user'
              : 'waiting for user approval',
          );
          return [];
        }
        const config = await this.intentConfig(intent);
        if (config === null) {
          this.skipped(intent.serverKey, 'intent', 'stored secret unavailable');
          return [];
        }
        return this.configCandidate(intent.serverKey, config, 'intent', cwd);
      }),
    );
    return endpoints.flat();
  }

  /**
   * The intent's config with its `ptah-secret:` references resolved from the
   * envelope of THAT server key, or `null` when a referenced value is not
   * stored (issue #1503).
   *
   * An intent whose config carries no reference is returned as recorded, with
   * no secret read at all. The envelope read is bound to the intent's own key,
   * so no config can name another server's secret.
   */
  private async intentConfig(
    intent: HarnessMcpIntent,
  ): Promise<McpServerConfig | null> {
    if (mcpSecretReferences(intent.config).length === 0) return intent.config;
    const { secrets } = this.deps;
    if (secrets === undefined) return null;
    let envelope: McpImportSecretEnvelope;
    try {
      envelope = await secrets.read(
        intent.serverKey,
        intent.scope,
        intent.workspaceKey,
      );
    } catch {
      // degradation-audit: reported - the caller logs the skip. One failed
      // credential read must not reject the whole root's source list, which
      // would drop unrelated OAuth and project servers on a cold start.
      return null;
    }
    return resolveMcpSecretReferences(intent.config, envelope);
  }

  private claudeUserCandidates(root: string, cwd: string): GatewayEndpoint[] {
    const options =
      this.deps.homeDir === undefined ? {} : { homeDir: this.deps.homeDir };
    return readClaudeUserMcpServers(root, options).flatMap((entry) =>
      this.configCandidate(entry.serverKey, entry.config, 'claude-user', cwd),
    );
  }

  // ---- Claude Code plugins (D-U4) --------------------------------------------

  private pluginCandidates(workspaceRoot: string): GatewayEndpoint[] {
    if (workspaceRoot.trim() === '') return [];
    const read = this.deps.readFile ?? readTextFile;
    const configDir =
      this.deps.claudeConfigDir ??
      join(this.deps.homeDir ?? homedir(), '.claude');
    const enabled = this.enabledPlugins(read, configDir, workspaceRoot);
    if (enabled.size === 0) return [];
    const registry = read(join(configDir, 'plugins', 'installed_plugins.json'));
    if (registry === null) return [];
    const installs = installedPluginRoots(registry, enabled, workspaceRoot);
    if (installs === null) {
      this.malformed('claude-plugin');
      return [];
    }
    const env = this.deps.env ?? process.env;
    return installs.flatMap(({ pluginId, root }) => {
      const pluginName = pluginId.split('@')[0] || pluginId;
      const pluginEnv: Env = { ...env, CLAUDE_PLUGIN_ROOT: root };
      return Object.entries(pluginServerMaps(read, root)).flatMap(
        ([name, raw]) =>
          this.configCandidate(
            `plugin:${pluginName}:${name}`,
            jsonToConfig(raw),
            'claude-plugin',
            workspaceRoot,
            pluginEnv,
            configAliasBase(name),
          ),
      );
    });
  }

  /**
   * Plugin ids enabled for `root`: user settings, then the repository's
   * settings (which can only turn a plugin off), then local settings.
   */
  private enabledPlugins(
    read: (path: string) => string | null,
    configDir: string,
    root: string,
  ): ReadonlySet<string> {
    const enabled = new Map<string, boolean>();
    const tiers: ReadonlyArray<{ path: string; canEnable: boolean }> = [
      { path: join(configDir, 'settings.json'), canEnable: true },
      { path: join(root, '.claude', 'settings.json'), canEnable: false },
      { path: join(root, '.claude', 'settings.local.json'), canEnable: true },
    ];
    for (const tier of tiers) {
      const text = read(tier.path);
      if (text === null) continue;
      const map = parseEnabledPlugins(text);
      if (map === null) {
        this.malformed('claude-plugin');
        continue;
      }
      for (const [id, value] of Object.entries(map)) {
        if (value && !tier.canEnable) continue;
        enabled.set(id, value);
      }
    }
    return new Set([...enabled].filter(([, value]) => value).map(([id]) => id));
  }

  /**
   * Candidates of one project file. Approved entries expand from the env. An
   * unapproved entry is never expanded: one that references a variable is
   * dropped here as unapproved, and the rest are built with no env.
   */
  private projectFileCandidates(
    root: string,
    file: (typeof PROJECT_FILES)[number],
    approved: ReadonlySet<string>,
    cwd: string,
  ): GatewayEndpoint[] {
    if (root.trim() === '') return [];
    const text = (this.deps.readFile ?? readTextFile)(
      join(root, ...file.segments),
    );
    if (text === null) return [];
    const map = parseServerMap(text, file.rootKey);
    if (map === null) {
      this.malformed(file.origin);
      return [];
    }
    return Object.entries(map).flatMap(([name, raw]) => {
      const config = jsonToConfig(raw);
      if (approved.has(name)) {
        return this.configCandidate(name, config, file.origin, cwd);
      }
      if (referencesEnv(config)) {
        this.skippedUnapproved(name, file.origin, cwd);
        return [];
      }
      // No variable to expand: the empty env changes nothing. The caller
      // drops it or keeps it merge-only; either way it is never spawned.
      return this.configCandidate(name, config, file.origin, cwd, {});
    });
  }

  private configCandidate(
    serverName: string,
    config: McpServerConfig,
    origin: GatewayServerOrigin,
    cwd: string,
    env: Env = this.deps.env ?? process.env,
    baseAlias: string = configAliasBase(serverName),
  ): GatewayEndpoint[] {
    if (config.type === 'stdio') {
      return this.stdioCandidate(
        serverName,
        config,
        origin,
        cwd,
        env,
        baseAlias,
      );
    }
    const url = expandEnv(config.url, env);
    const headers: Record<string, string> = {};
    const missing = new Set(url.missing);
    for (const [name, value] of Object.entries(config.headers ?? {})) {
      const expanded = expandEnv(value, env);
      expanded.missing.forEach((variable) => missing.add(variable));
      headers[name] = expanded.value;
    }
    if (missing.size > 0) {
      this.skipped(serverName, origin, 'unset environment variable', [
        ...missing,
      ]);
      return [];
    }
    const key = normalizeMcpUrl(url.value);
    if (key === null) {
      this.skipped(serverName, origin, 'invalid URL');
      return [];
    }
    return [
      {
        key,
        serverName,
        origin,
        transport: config.type,
        url: url.value,
        baseAlias,
        authenticated: Object.entries(headers).some(
          ([name, value]) =>
            name.toLowerCase() === 'authorization' && value.trim() !== '',
        ),
        resolveHeaders: () => Promise.resolve(headers),
      },
    ];
  }

  private stdioCandidate(
    serverName: string,
    config: Extract<McpServerConfig, { type: 'stdio' }>,
    origin: GatewayServerOrigin,
    cwd: string,
    env: Env,
    baseAlias: string,
  ): GatewayEndpoint[] {
    if (cwd.trim() === '') return [];
    const missing = new Set<string>();
    const expand = (text: string): string => {
      const expanded = expandEnv(text, env);
      expanded.missing.forEach((variable) => missing.add(variable));
      return expanded.value;
    };
    const command = expand(config.command).trim();
    const args = (config.args ?? []).map(expand);
    const childEnv: Record<string, string> = {};
    for (const [name, value] of Object.entries(config.env ?? {})) {
      childEnv[name] = expand(value);
    }
    if (missing.size > 0) {
      this.skipped(serverName, origin, 'unset environment variable', [
        ...missing,
      ]);
      return [];
    }
    if (command === '') {
      this.skipped(serverName, origin, 'no command');
      return [];
    }
    const resolved = resolveCommand(command, cwd);
    return [
      {
        key: stdioKey(cwd, resolved, args, childEnv),
        serverName,
        origin,
        transport: 'stdio',
        command: resolved,
        args,
        env: childEnv,
        cwd,
        baseAlias,
        authenticated: false,
      },
    ];
  }

  private malformed(origin: GatewayServerOrigin): void {
    this.deps.logger?.warn('MCP gateway ignored a malformed MCP config file', {
      origin,
    });
  }

  private skippedUnapproved(
    serverName: string,
    origin: GatewayServerOrigin,
    workspaceRoot: string,
  ): void {
    this.deps.logger?.debug(
      'MCP gateway skipped an unapproved project server',
      {
        serverName,
        origin,
        workspaceRoot,
        reason: 'project-connector-approval-required',
      },
    );
  }

  private skipped(
    serverName: string,
    origin: GatewayServerOrigin,
    reason: string,
    variables?: readonly string[],
  ): void {
    this.deps.logger?.warn('MCP gateway skipped a server', {
      serverName,
      origin,
      reason,
      ...(variables === undefined ? {} : { variables }),
    });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/**
 * One endpoint per key: the first authenticated candidate, else the first.
 */
function dedupe(candidates: readonly GatewayEndpoint[]): GatewayServerSet {
  const byKey = new Map<string, GatewayEndpoint[]>();
  for (const candidate of candidates) {
    const group = byKey.get(candidate.key) ?? [];
    group.push(candidate);
    byKey.set(candidate.key, group);
  }
  const endpoints: GatewayEndpoint[] = [];
  for (const group of byKey.values()) {
    const winner =
      group.find((candidate) => candidate.authenticated) ?? group[0];
    endpoints.push(winner);
  }
  return { endpoints };
}

/** `stdio:` and a hash of the root, the command, the args and the env. */
function stdioKey(
  cwd: string,
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): string {
  const envEntries = Object.entries(env).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const envHash = sha256Hex(JSON.stringify(envEntries));
  return `stdio:${sha256Hex(JSON.stringify([cwd, command, args, envHash]))}`;
}

/** A relative path (`./bin/server`) resolves against the root; a bare name stays. */
function resolveCommand(command: string, cwd: string): string {
  if (isAbsolute(command) || !/[\\/]/.test(command)) return command;
  return resolvePath(cwd, command);
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const ENV_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** Whether an entry's URL, headers, command, args or env name a variable. */
function referencesEnv(config: McpServerConfig): boolean {
  const texts =
    config.type === 'stdio'
      ? [
          config.command,
          ...(config.args ?? []),
          ...Object.values(config.env ?? {}),
        ]
      : [config.url, ...Object.values(config.headers ?? {})];
  return texts.some((text) => new RegExp(ENV_REFERENCE.source).test(text));
}

/**
 * Expand `${VAR}` and `${VAR:-default}` from `env`. An unset (or empty, for
 * the `:-` form) variable takes its default; one with no default is reported
 * in `missing` and expands to the empty string.
 *
 * The grammar itself lives in `@ptah-extension/shared` (`expandMcpEnv`), so the
 * gateway and the Marketplace import cannot disagree about it.
 */
export function expandEnv(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
): { value: string; missing: string[] } {
  return expandMcpEnv(text, env);
}

function parseServerMap(
  text: string,
  rootKey: string,
): Record<string, Record<string, unknown>> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // degradation-audit: optional-capability - a malformed repository file
    // drops that one source; the caller logs it and every other source serves.
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const map = parsed[rootKey];
  if (map === undefined) return {};
  if (!isPlainObject(map)) return null;
  const servers: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(map)) {
    if (name !== '' && isPlainObject(value)) servers[name] = value;
  }
  return servers;
}

/** `enabledPlugins` of one settings file; `{}` when absent, null if malformed. */
function parseEnabledPlugins(text: string): Record<string, boolean> | null {
  const parsed = parseJsonObject(text);
  if (parsed === null) return null;
  const map = parsed['enabledPlugins'];
  if (map === undefined) return {};
  if (!isPlainObject(map)) return null;
  const out: Record<string, boolean> = {};
  for (const [id, value] of Object.entries(map)) {
    if (typeof value === 'boolean') out[id] = value;
  }
  return out;
}

/**
 * Install roots of the enabled plugins in an `installed_plugins.json` (v2:
 * `plugins: { id: [{ installPath }] }`, v1: `plugins: { id: { installPath } }`).
 * An install scoped to another project (`projectPath`) is skipped. Null when
 * the file is malformed.
 */
function installedPluginRoots(
  text: string,
  enabled: ReadonlySet<string>,
  workspaceRoot: string,
): Array<{ pluginId: string; root: string }> | null {
  const parsed = parseJsonObject(text);
  const plugins = parsed?.['plugins'];
  if (!isPlainObject(plugins)) return null;
  const installs: Array<{ pluginId: string; root: string }> = [];
  for (const [pluginId, entry] of Object.entries(plugins)) {
    if (!enabled.has(pluginId)) continue;
    const seen = new Set<string>();
    for (const install of Array.isArray(entry) ? entry : [entry]) {
      if (!isPlainObject(install)) continue;
      const root = install['installPath'];
      if (typeof root !== 'string' || root === '' || seen.has(root)) continue;
      const projectPath = install['projectPath'];
      if (
        typeof projectPath === 'string' &&
        !samePath(projectPath, workspaceRoot)
      ) {
        continue;
      }
      seen.add(root);
      installs.push({ pluginId, root });
    }
  }
  return installs;
}

/**
 * A plugin's MCP declarations: `{root}/.mcp.json` (an `mcpServers` map or a
 * bare map), then `mcpServers` of `.claude-plugin/plugin.json` (a map, or one
 * or more JSON files inside the plugin root). The first name wins.
 */
function pluginServerMaps(
  read: (path: string) => string | null,
  root: string,
): Record<string, Record<string, unknown>> {
  const servers: Record<string, Record<string, unknown>> = {};
  const addMap = (map: Record<string, unknown>): void => {
    for (const [name, value] of Object.entries(map)) {
      if (name === '' || name in servers || !isPlainObject(value)) continue;
      if (!('command' in value) && !('url' in value)) continue;
      servers[name] = value;
    }
  };
  const addFile = (path: string): void => {
    const text = read(path);
    const parsed = text === null ? null : parseJsonObject(text);
    if (parsed === null) return;
    const nested = parsed['mcpServers'];
    addMap(isPlainObject(nested) ? nested : parsed);
  };
  addFile(join(root, '.mcp.json'));
  const manifestText = read(join(root, '.claude-plugin', 'plugin.json'));
  const manifest = manifestText === null ? null : parseJsonObject(manifestText);
  const declared = manifest?.['mcpServers'];
  if (isPlainObject(declared)) addMap(declared);
  const paths =
    typeof declared === 'string'
      ? [declared]
      : Array.isArray(declared)
        ? declared.filter((p): p is string => typeof p === 'string')
        : [];
  for (const rel of paths) {
    const path = resolvePath(root, rel);
    const inside = relative(root, path);
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
      continue;
    }
    addFile(path);
  }
  return servers;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    // degradation-audit: optional-capability - a malformed plugin or settings
    // file drops that one source; the caller logs it and every other serves.
    return null;
  }
}

function samePath(a: string, b: string): boolean {
  const left = resolvePath(a);
  const right = resolvePath(b);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function readTextFile(path: string): string | null {
  try {
    return existsSync(path) ? readFileSync(path, 'utf-8') : null;
  } catch {
    // degradation-audit: optional-capability - an unreadable config file is
    // the same as an absent one for this source; other sources still serve.
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
