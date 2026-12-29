/**
 * The CLI MCP config scanner (GitHub issue #1503, Phase 1).
 *
 * Reads, and only reads, the MCP config files of the CLIs a user runs:
 *
 * - Claude Code: `~/.claude.json` (user and project scope) and the
 *   `.claude.json` of every named config dir (`$CLAUDE_CONFIG_DIR` and any dir
 *   the caller passes);
 * - Codex: `~/.codex/config.toml` `[mcp_servers]`;
 * - agy / Gemini: `~/.gemini/config/mcp_config.json`;
 * - Copilot: `~/.copilot/mcp-config.json`;
 * - Cursor: `~/.cursor/mcp.json`.
 *
 * The JSON and TOML files go through the same harness facets the Installed tab
 * reads, so a hand-written entry parses exactly as it would from any other
 * source. Nothing here opens a file for writing: import never edits a native
 * CLI config (that was removed on purpose in #1500), and the acceptance spec
 * asserts the files are byte-identical afterwards.
 *
 * For each server it reports what the file says, the transport, and any
 * blocker: an unset `${VAR}` the gateway would fail to expand, an entry with no
 * usable transport, one its CLI has turned off, or one with a setting the
 * parsed config cannot express (importing it would run something else than the
 * file says). Comparing against Ptah's own records (duplicate
 * badge, new/changed/imported state) is the import service's job, not this
 * reader's.
 */

import { createHmac, randomBytes } from 'crypto';
import { homedir } from 'os';
import { resolve } from 'path';
import {
  CodexTomlMcpFacet,
  createMcpFacet,
  hashMcpConfig,
  JsonMcpFacet,
  type McpFacetInspection,
} from '@ptah-extension/harness-sync';
import {
  expandMcpEnv,
  MCP_IMPORT_BLOCKER_COPY,
  type McpImportBlocker,
  type McpImportBlockerCode,
  type McpImportProviderId,
  type McpImportSource,
  type McpServerConfig,
} from '@ptah-extension/shared';
import {
  claudeUserConfigPath,
  inspectClaudeUserMcpServers,
} from '../claude-user-mcp.reader';
import { normalizeMcpUrl } from '../gateway/mcp-url-normalize';
import {
  claudeServerMaps,
  readJsonEntryIssues,
  rootServerMaps,
  type CliMcpEntryIssues,
} from './json-entry-issues';

/** One server found in a CLI's config, before Ptah's own records are compared. */
export interface ScannedCliMcpServer {
  /**
   * `<sourceId>#<serverKey>#<content tag>`, see {@link cliMcpServerId}: the
   * same while the file declares the same definition, another one after an edit.
   */
  readonly id: string;
  readonly serverKey: string;
  readonly provider: McpImportProviderId;
  readonly sourceId: string;
  readonly configPath: string;
  readonly transport: McpServerConfig['type'];
  /**
   * SECURITY: the config as the source file declares it, values included.
   * Backend only: the RPC masks it (`maskMcpSecretValues`) before it crosses
   * the boundary, and the import records the values in the secret store.
   */
  readonly config: McpServerConfig;
  readonly blockers: readonly McpImportBlocker[];
}

/** Everything one scan read. */
export interface CliMcpScanResult {
  readonly sources: readonly McpImportSource[];
  readonly servers: readonly ScannedCliMcpServer[];
}

/** Options of {@link CliMcpConfigScanner}. Overridable so a spec never reads the real home. */
export interface CliMcpScannerOptions {
  workspaceRoot?: string;
  homeDir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * Claude config dirs to read besides the default `~/.claude.json`. Defaults
   * to `CLAUDE_CONFIG_DIR` from `env` when it is set.
   */
  claudeConfigDirs?: readonly string[];
}

/** Fixed copy for a config file that exists but could not be read. */
const SOURCE_ERROR_COPY = 'This file could not be read.';

/** One config file to read. */
interface CliConfigSource {
  readonly id: string;
  readonly provider: McpImportProviderId;
  readonly configPath: string;
  inspect(): Promise<SourceInspection>;
}

/** What a source declares, plus why single entries cannot be imported. */
type SourceInspection = Pick<McpFacetInspection, 'status' | 'servers'> & {
  readonly issues?: CliMcpEntryIssues;
};

/**
 * Key of the content tag in a server id. The definition includes secret values
 * and the id reaches the renderer, where a plain hash would let a short secret
 * be guessed offline. Per process, because an id only has to survive from a
 * scan to the import of what that scan listed.
 */
const ID_TAG_KEY = randomBytes(32);

/** The id of one found server, bound to the definition the file declares. */
function cliMcpServerId(
  sourceId: string,
  serverKey: string,
  config: McpServerConfig,
): string {
  const tag = createHmac('sha256', ID_TAG_KEY)
    .update(hashMcpConfig(config))
    .digest('hex');
  return `${sourceId}#${serverKey}#${tag}`;
}

/** An id without its content tag: which entry of which file it names. */
export function cliMcpEntryOfId(id: string): string {
  return id.slice(0, Math.max(0, id.lastIndexOf('#')));
}

export class CliMcpConfigScanner {
  constructor(private readonly options: CliMcpScannerOptions = {}) {}

  private get homeDir(): string {
    return this.options.homeDir ?? homedir();
  }

  private get env(): Readonly<Record<string, string | undefined>> {
    return this.options.env ?? process.env;
  }

  /**
   * Read every source. Never throws: one unreadable file is reported in its
   * own source entry and the others still list their servers.
   */
  async scan(): Promise<CliMcpScanResult> {
    const sources = this.sources();
    const reads = await Promise.all(
      sources.map(async (source) => ({
        source,
        inspection: await source.inspect(),
      })),
    );
    const sourceRows: McpImportSource[] = [];
    const servers: ScannedCliMcpServer[] = [];
    for (const { source, inspection } of reads) {
      sourceRows.push({
        id: source.id,
        provider: source.provider,
        configPath: source.configPath,
        status: inspection.status,
        ...(inspection.status === 'error' ? { error: SOURCE_ERROR_COPY } : {}),
        serverCount: inspection.servers.size,
      });
      if (inspection.status !== 'ok') continue;
      for (const [serverKey, config] of inspection.servers) {
        if (serverKey === '') continue;
        servers.push({
          id: cliMcpServerId(source.id, serverKey, config),
          serverKey,
          provider: source.provider,
          sourceId: source.id,
          configPath: source.configPath,
          transport: config.type,
          config,
          blockers: [
            ...(inspection.issues?.get(serverKey) ?? []).map(blockerFor),
            ...blockersOf(config, this.env),
          ],
        });
      }
    }
    return { sources: sourceRows, servers };
  }

  /** Every config file this machine could have, in a stable order. */
  private sources(): CliConfigSource[] {
    const sources: CliConfigSource[] = [];
    const seen = new Set<string>();
    const add = (source: CliConfigSource): void => {
      const key = foldPath(source.configPath);
      if (seen.has(key)) return;
      seen.add(key);
      sources.push(source);
    };

    for (const dir of this.claudeConfigDirs()) {
      const configPath = claudeUserConfigPath(this.homeDir, dir);
      add({
        id: `claude:${configPath}`,
        provider: 'claude',
        configPath,
        inspect: async () => {
          const result = inspectClaudeUserMcpServers(this.workspaceRoot(), {
            configPath,
          });
          const servers = new Map(
            result.entries.map((entry) => [entry.serverKey, entry.config]),
          );
          return {
            status: result.status,
            servers,
            issues: readJsonEntryIssues(configPath, servers, (root) =>
              claudeServerMaps(
                root,
                (folder) =>
                  this.workspaceRoot() !== '' &&
                  foldPath(folder) === foldPath(this.workspaceRoot()),
              ),
            ),
          };
        },
      });
    }

    const facetSource = (
      provider: McpImportProviderId,
      facet: ReturnType<typeof createMcpFacet>,
    ): CliConfigSource => {
      const configPath = facet.configPath(this.workspaceRoot()) ?? '';
      return {
        id: `${provider}:${configPath}`,
        provider,
        configPath,
        inspect: async () => {
          const { status, servers } = await facet.inspect(this.workspaceRoot());
          return {
            status,
            servers,
            issues: readJsonEntryIssues(configPath, servers, rootServerMaps),
          };
        },
      };
    };

    const home = { homeDir: this.homeDir };
    const codex = new CodexTomlMcpFacet(home);
    const codexPath = codex.configPath() ?? '';
    add({
      id: `codex:${codexPath}`,
      provider: 'codex',
      configPath: codexPath,
      inspect: () => codex.inspect(),
    });
    add(facetSource('antigravity', createMcpFacet('antigravity', home)));
    add(facetSource('copilot', createMcpFacet('copilot', home)));
    add(
      facetSource(
        'cursor',
        new JsonMcpFacet({
          target: 'cursor',
          mcpTarget: 'cursor',
          scope: 'home',
          segments: ['.cursor', 'mcp.json'],
          rootKey: 'mcpServers',
          includeType: false,
          ...home,
        }),
      ),
    );
    return sources;
  }

  private workspaceRoot(): string {
    return this.options.workspaceRoot ?? '';
  }

  /**
   * The default `~/.claude.json` plus one entry per named config dir: the
   * `CLAUDE_CONFIG_DIR` of the environment, then any the caller passed.
   */
  private claudeConfigDirs(): string[] {
    const explicit = [...(this.options.claudeConfigDirs ?? [])];
    const fromEnv = this.env['CLAUDE_CONFIG_DIR']?.trim();
    if (fromEnv !== undefined && fromEnv !== '') explicit.push(fromEnv);
    const dirs: string[] = [];
    const seen = new Set<string>();
    for (const dir of explicit) {
      const trimmed = dir.trim();
      if (trimmed === '') continue;
      const key = foldPath(trimmed);
      if (seen.has(key)) continue;
      seen.add(key);
      dirs.push(trimmed);
    }
    // The default file is read even when a named dir is set: a user who ran
    // both the default and a named account has servers in both.
    dirs.unshift('');
    return dirs;
  }
}

/** A blocker with its fixed copy. */
function blockerFor(code: McpImportBlockerCode): McpImportBlocker {
  return { code, message: MCP_IMPORT_BLOCKER_COPY[code] };
}

/** Why one config cannot be imported, if it cannot. */
export function blockersOf(
  config: McpServerConfig,
  env: Readonly<Record<string, string | undefined>>,
): McpImportBlocker[] {
  const blockers: McpImportBlocker[] = [];
  const missing = missingEnvVariables(config, env);
  if (missing.length > 0) {
    blockers.push({ ...blockerFor('unset-env'), variables: missing });
  } else if (!hasUsableTransport(config, env)) {
    blockers.push(blockerFor('unsupported-transport'));
  }
  return blockers;
}

/** Every `${VAR}` without a default that `env` does not set, sorted. */
function missingEnvVariables(
  config: McpServerConfig,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const missing = new Set<string>();
  for (const text of configTexts(config)) {
    for (const ref of expandMcpEnv(text, env).missing) missing.add(ref);
  }
  return [...missing].sort();
}

/** The strings a config could expand a variable in. */
function configTexts(config: McpServerConfig): string[] {
  if (config.type === 'stdio') {
    return [
      config.command,
      ...(config.args ?? []),
      ...Object.values(config.env ?? {}),
    ];
  }
  return [
    config.url,
    ...Object.values(config.headers ?? {}),
    ...Object.values(config.env ?? {}),
  ];
}

/** Whether the entry names something Ptah could actually connect to. */
function hasUsableTransport(
  config: McpServerConfig,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  // Expanded, not raw: `${BIN:-}` has a default, so it is no missing-variable
  // blocker, but it expands to nothing and the gateway would skip the server.
  if (config.type === 'stdio') {
    return expandMcpEnv(config.command, env).value.trim() !== '';
  }
  const expanded = expandMcpEnv(config.url, env).value;
  return normalizeMcpUrl(expanded) !== null;
}

/** Resolve + fold a path, so two spellings of one file are read once. */
function foldPath(path: string): string {
  const resolved = resolve(path);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
}
