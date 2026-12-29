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
 * blocker: a `${VAR}` reference (written for the CLI's own environment, and
 * never read from this process's), a secret in the command line or URL, an
 * entry with no usable transport, one its CLI has turned off, or one with a
 * setting the parsed config cannot express (importing it would run something
 * else than the file says). Comparing against Ptah's own records (duplicate
 * badge, new/changed/imported state) is the import service's job, not this
 * reader's.
 */

import { createHmac, randomBytes } from 'crypto';
import { statSync, type Stats } from 'fs';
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
  MCP_IMPORT_BLOCKER_COPY,
  MCP_IMPORT_MAX_ID_LENGTH,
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
  jsonEntryIssues,
  readJsonEntryIssues,
  rootServerMaps,
  type CliMcpEntryIssues,
} from './json-entry-issues';
import { holdsVisibleSecret } from './secret-shapes';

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
   * Backend only: what crosses the RPC boundary is the masked display built
   * from it (`displayOf`), and the import records the values in the secret
   * store.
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

/** Fixed copy for a config file over the limit of its source. */
const SOURCE_TOO_LARGE_COPY = 'This file is too large to read.';

/** Largest config file the scan reads. A list of servers is a few KB. */
export const CLI_MCP_CONFIG_MAX_BYTES = 1024 * 1024;

/**
 * The one exception: `.claude.json`, in the home or a Claude config dir, also
 * holds the CLI's own state and grows to some MB. Only its server maps are
 * built (`extractClaudeServerMaps`).
 */
export const CLAUDE_STATE_FILE_MAX_BYTES = 8 * 1024 * 1024;

/** One config file to read. */
interface CliConfigSource {
  readonly id: string;
  readonly provider: McpImportProviderId;
  readonly configPath: string;
  /** Limit of this file when it is not {@link CLI_MCP_CONFIG_MAX_BYTES}. */
  readonly maxBytes?: number;
  inspect(): Promise<SourceInspection>;
}

/** What a source declares, plus why single entries cannot be imported. */
type SourceInspection = Pick<McpFacetInspection, 'status' | 'servers'> & {
  readonly issues?: CliMcpEntryIssues;
  /** Fixed copy of a refusal more precise than {@link SOURCE_ERROR_COPY}. */
  readonly refusal?: string;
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
        inspection: refusedFile(source) ?? (await source.inspect()),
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
        ...(inspection.status === 'error'
          ? { error: inspection.refusal ?? SOURCE_ERROR_COPY }
          : {}),
        serverCount: inspection.servers.size,
      });
      if (inspection.status !== 'ok') continue;
      for (const [serverKey, config] of inspection.servers) {
        if (serverKey === '') continue;
        const id = cliMcpServerId(source.id, serverKey, config);
        const issues = new Set(entryIssues(serverKey, inspection.issues));
        // The import request refuses a longer id as a whole, so an entry that
        // has one must not be selectable next to the others.
        if (id.length > MCP_IMPORT_MAX_ID_LENGTH) {
          issues.add('unsupported-setting');
        }
        servers.push({
          id,
          serverKey,
          provider: source.provider,
          sourceId: source.id,
          configPath: source.configPath,
          transport: config.type,
          config,
          blockers: [...[...issues].map(blockerFor), ...blockersOf(config)],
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
        maxBytes: CLAUDE_STATE_FILE_MAX_BYTES,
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
            issues: jsonEntryIssues(
              servers,
              claudeServerMaps(
                result.root,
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

/** Keys that mean something else than an entry on a plain object. */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * What the file reader found wrong with an entry. A reserved key cannot be
 * recorded: the intent file is keyed by server name in a plain object.
 */
function entryIssues(
  serverKey: string,
  issues: CliMcpEntryIssues | undefined,
): readonly McpImportBlockerCode[] {
  const found = issues?.get(serverKey) ?? [];
  return RESERVED_KEYS.has(serverKey) && !found.includes('unsupported-setting')
    ? [...found, 'unsupported-setting']
    : found;
}

/** A blocker with its fixed copy. */
function blockerFor(code: McpImportBlockerCode): McpImportBlocker {
  return { code, message: MCP_IMPORT_BLOCKER_COPY[code] };
}

/** Why one config cannot be imported, if it cannot. */
function blockersOf(config: McpServerConfig): McpImportBlocker[] {
  const blockers: McpImportBlocker[] = [];
  if (configTexts(config).some((text) => text.includes('${'))) {
    // Every form, also Cursor's `${env:NAME}` and one with a default: the
    // entry was written for another program's environment, and expanding it
    // here would hand a value of this process to a foreign config.
    blockers.push(blockerFor('host-variable'));
  } else if (!hasUsableTransport(config)) {
    blockers.push(blockerFor('unsupported-transport'));
  }
  if (holdsVisibleSecret(config)) blockers.push(blockerFor('secret-value'));
  return blockers;
}

/** The strings a config could name a variable in. */
function configTexts(config: McpServerConfig): string[] {
  const env = Object.values(config.env ?? {});
  return config.type === 'stdio'
    ? [config.command, ...(config.args ?? []), ...env]
    : [config.url, ...Object.values(config.headers ?? {}), ...env];
}

/** Whether the entry names something Ptah could actually connect to. */
function hasUsableTransport(config: McpServerConfig): boolean {
  return config.type === 'stdio'
    ? config.command.trim() !== ''
    : normalizeMcpUrl(config.url) !== null;
}

/**
 * The answer for a path the scan must not open, or `null` to read it: a file
 * over the limit, or something that is no regular file (a device or a pipe
 * reports no size and could be read without end). A path that cannot be
 * checked goes to the reader, which reports missing and unreadable files.
 */
function refusedFile({
  configPath,
  maxBytes = CLI_MCP_CONFIG_MAX_BYTES,
}: CliConfigSource): SourceInspection | null {
  let stats: Stats;
  try {
    stats = statSync(configPath);
  } catch {
    // degradation-audit: reported - the reader reports this path's status.
    return null;
  }
  if (!stats.isFile()) return { status: 'error', servers: new Map() };
  if (stats.size <= maxBytes) return null;
  return {
    status: 'error',
    servers: new Map(),
    refusal: SOURCE_TOO_LARGE_COPY,
  };
}

/** Resolve + fold a path, so two spellings of one file are read once. */
export function foldPath(path: string): string {
  const resolved = resolve(path);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
}
