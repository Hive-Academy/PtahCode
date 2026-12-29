/**
 * Marketplace "Import from your CLIs" (GitHub issue #1503, Phase 1).
 *
 * A user's MCP servers also live in the config files of the CLIs they run
 * (Claude Code, Codex, agy/Gemini, Copilot, Cursor). Since #1500 the `ptah` MCP
 * gateway serves every Ptah install intent to main chat, cron runs and every
 * CLI lane, but a server that exists only in a CLI's own config is not an
 * intent. This contract is the scan of those files and the import of the
 * servers the user ticks:
 *
 * - The scan is READ ONLY. Nothing here writes a native CLI config, and no
 *   native file is ever a target of an import.
 * - The import records ordinary install intents in `~/.ptah/mcp-installed.json`
 *   (global or workspace scope), so the gateway serves them everywhere like
 *   any other Ptah install.
 * - Header and environment values that are literal secrets never cross this
 *   boundary and never reach the intent file: they are stored in Ptah's
 *   encrypted secret store and the intent holds a `ptah-secret:` reference
 *   instead.
 *
 * Every type here is plain data (no zod, no runtime dependency beyond the MCP
 * vocabulary of `mcp-directory.types.ts`), so the shared barrel stays zod-free.
 */

import type {
  CapabilityScope,
  McpInstallTarget,
  McpServerConfig,
} from './mcp-directory.types';

/**
 * A CLI whose own MCP config Ptah can read. Every one of them is a provider
 * Ptah can also spawn, so the mapping to an install target is one to one.
 */
export type McpImportProviderId =
  'claude' | 'codex' | 'antigravity' | 'copilot' | 'cursor';

/** Provider display names, one place so the UI and the copy cannot disagree. */
export const MCP_IMPORT_PROVIDER_LABELS: Readonly<
  Record<McpImportProviderId, string>
> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity (agy)',
  copilot: 'GitHub Copilot',
  cursor: 'Cursor',
};

/**
 * The install target an imported server is recorded against. It is the source
 * provider's own target: the gateway serves the intent to every provider, so
 * the target only says where the server came from.
 */
export const MCP_IMPORT_PROVIDER_TARGETS: Readonly<
  Record<McpImportProviderId, McpInstallTarget>
> = {
  claude: 'claude',
  codex: 'codex',
  antigravity: 'antigravity',
  copilot: 'copilot',
  cursor: 'cursor',
};

/** Why one found server cannot be imported. */
export type McpImportBlockerCode =
  | 'host-variable'
  | 'secret-value'
  | 'unsupported-transport'
  | 'disabled'
  | 'unsupported-setting';

/** One reason a found server is not importable, with fixed copy. */
export interface McpImportBlocker {
  readonly code: McpImportBlockerCode;
  /** Fixed, user-safe copy. Never a caught error's text. */
  readonly message: string;
}

/** The copy of {@link McpImportBlocker.message}, one per code. */
export const MCP_IMPORT_BLOCKER_COPY: Readonly<
  Record<McpImportBlockerCode, string>
> = {
  'host-variable':
    'This entry refers to a variable of the computer it was written on. Add it by hand in Ptah.',
  'secret-value':
    'This entry holds a secret in its command or address. Add it by hand and put the secret in its own field.',
  'unsupported-transport':
    'This entry has no usable transport, so Ptah cannot run it.',
  disabled: 'This server is turned off in the CLI it comes from.',
  'unsupported-setting': 'This entry uses a setting Ptah cannot import yet.',
};

/**
 * How a found server relates to what Ptah already records:
 * `new` (nothing serves it), `changed` (the same key is recorded with a
 * different config) or `imported` (the same key and the same config are
 * already recorded). A second Import therefore reports `imported`, never a
 * duplicate.
 */
export type McpImportCandidateState = 'new' | 'changed' | 'imported';

/** Placeholder for a displayed value that may hold a secret. */
export const MCP_IMPORT_MASK = '••••';

/** The user-visible summary of one found server's definition. */
export interface McpImportDisplay {
  /** stdio: the command, as written (masked when it looks secret-bearing). */
  readonly command?: string;
  /** stdio: the arguments in order (each masked when it looks secret-bearing). */
  readonly args?: readonly string[];
  /** http and sse: the endpoint URL (each part masked when it looks secret-bearing). */
  readonly url?: string;
  /** Names of the environment variables the entry sets; no values. */
  readonly envNames: readonly string[];
  /** Names of the HTTP headers the entry sets; no values. */
  readonly headerNames: readonly string[];
}

/** One MCP server found in a CLI's config file. */
export interface McpImportCandidate {
  /**
   * Opaque, and bound to the entry's content: it stays the same across scans
   * while the source file declares the same definition, and changes with it
   * (command, arguments, URL, environment and header names and values). The
   * import sends ids, never a config, so an entry edited after the user
   * reviewed it no longer matches and is reported as `changed`, not imported.
   * A restart of the host also ends every id.
   */
  readonly id: string;
  /** The key the source file declares. */
  readonly serverKey: string;
  readonly provider: McpImportProviderId;
  /** Which config file this came from; matches {@link McpImportSource.id}. */
  readonly sourceId: string;
  /** Absolute path of that file. */
  readonly configPath: string;
  /** `stdio`, `http` or `sse`, as the file parses. */
  readonly transport: McpServerConfig['type'];
  /**
   * What the row shows so the user sees what would run. Environment and
   * header VALUES never appear here, and a value that looks like a secret is
   * replaced by {@link MCP_IMPORT_MASK}.
   */
  readonly display: McpImportDisplay;
  readonly state: McpImportCandidateState;
  /**
   * Server keys Ptah already serves with the same endpoint URL, or the same
   * command and args. More than one when several sources declare it.
   */
  readonly duplicatesOf: readonly string[];
  readonly blockers: readonly McpImportBlocker[];
  /** No blocker and `new`: a tick can be imported. */
  readonly selectable: boolean;
}

/** How reading one CLI config file went. */
export type McpImportSourceStatus = 'ok' | 'missing' | 'error';

/** One scanned config file. */
export interface McpImportSource {
  readonly id: string;
  readonly provider: McpImportProviderId;
  /** Absolute path of the file. */
  readonly configPath: string;
  readonly status: McpImportSourceStatus;
  /** Fixed copy when the read failed. Never a caught error's text. */
  readonly error?: string;
  /** Servers the file declared (only meaningful when `status` is `ok`). */
  readonly serverCount: number;
}

/** Result of `mcpDirectory:scanImportSources`. */
export interface McpImportScanResult {
  readonly sources: readonly McpImportSource[];
  readonly servers: readonly McpImportCandidate[];
  /** True when no source file was found or readable at all. */
  readonly empty: boolean;
  /** Fixed copy when the whole scan failed. Never a caught error's text. */
  readonly error?: string;
}

/** Params of `mcpDirectory:scanImportSources` (no params needed). */
export type McpImportScanParams = Record<string, never>;

/** Params of `mcpDirectory:importCliServers`. */
export interface McpImportServersParams {
  /** {@link McpImportCandidate.id} values the user ticked. */
  readonly ids: readonly string[];
  /** Where the intents go: this workspace (the default) or every workspace. */
  readonly scope: CapabilityScope;
}

/**
 * What happened to one requested server. `changed` means nothing was written:
 * the source no longer declares the definition the user ticked, so they have
 * to scan and review it again.
 */
export type McpImportEntryStatus =
  'imported' | 'updated' | 'unchanged' | 'failed' | 'changed';

/** One requested server's outcome. */
export interface McpImportEntryResult {
  readonly id: string;
  /** The Ptah key it was recorded under (empty when it failed before that). */
  readonly serverKey: string;
  readonly status: McpImportEntryStatus;
  /** Fixed copy for a failure; never a caught error's text. */
  readonly error?: string;
}

/** Result of `mcpDirectory:importCliServers`. */
export interface McpImportServersResult {
  readonly results: readonly McpImportEntryResult[];
  readonly imported: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly failed: number;
  /**
   * Requested servers refused because their definition changed since the scan.
   * Not part of `failed`. Absent means none.
   */
  readonly changed?: number;
}

/** Fixed copy the import surface shows for a whole-call failure. */
export const MCP_IMPORT_CALL_FAILURE_COPY = {
  scanFailed: 'Could not read the MCP config files of your CLIs.',
  importFailed: 'The servers could not be imported. Nothing was changed.',
  invalidParams: 'The import request was not valid.',
  noWorkspace: 'Open a folder first to import into this workspace.',
} as const;

/** Fixed copy of one server's import failure. */
export const MCP_IMPORT_ENTRY_FAILURE_COPY =
  'Ptah could not import this server.';

/** Fixed copy of a server refused because its source changed after the scan. */
export const MCP_IMPORT_ENTRY_CHANGED_COPY =
  'This server changed after you reviewed it, so it was not imported. Scan again and check it.';

/** Most ids one import request may carry; the RPC schema enforces it too. */
export const MCP_IMPORT_MAX_SERVERS = 200;

/**
 * Longest id: a source file, a server key and a content tag of 64 digits. The
 * scan blocks an entry with a longer one, and the RPC schema refuses it.
 */
export const MCP_IMPORT_MAX_ID_LENGTH = 512;

/**
 * Fixed copy of a server Ptah already records with another definition. The
 * import never replaces a record, so the user removes it first.
 */
export const MCP_IMPORT_ALREADY_RECORDED_COPY =
  'Ptah already has another version of this server. Remove it in Installed first, then import this one.';
