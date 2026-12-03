/**
 * MCP Server Directory Types
 *
 * Shared type definitions for MCP server discovery, installation, and management.
 * Provider: Official MCP Registry (registry.modelcontextprotocol.io)
 *
 * Design: Pure TypeScript types, no runtime dependencies (shared library boundary).
 */

/**
 * Which scope a declaration or a capability toggle belongs to: `global` for a
 * user-scope source, `workspace` for a repository file (TASK_2026_560).
 *
 * Defined here, the lower layer, because it first of all describes where an
 * MCP declaration came from ({@link InstalledMcpServer.scope});
 * `capability-toggle.types.ts` imports it one-way.
 */
export type CapabilityScope = 'global' | 'workspace';

/**
 * Targets where MCP server configs can be installed.
 *
 * Config file locations:
 *  - vscode:      .vscode/mcp.json              (workspace, root key: "servers")
 *  - claude:      .mcp.json                      (workspace, root key: "mcpServers") — shared with ptah-cli
 *  - cursor:      .cursor/mcp.json               (workspace, root key: "mcpServers")
 *  - copilot:     ~/.copilot/mcp-config.json     (user-global, root key: "mcpServers")
 *  - codex:       ~/.codex/config.toml           (user-global, TOML `[mcp_servers.<name>]`)
 *  - antigravity: ~/.gemini/config/mcp_config.json (user-global, root key: "mcpServers",
 *                 remote servers keyed `serverUrl` rather than `url`)
 *  - opencode:    opencode.json                   (workspace, root key: "mcp",
 *                 entries carry a REQUIRED `type` of "remote"/"local", a local
 *                 server's command is one array, and the environment is
 *                 `environment` — see `mcp-json-format.ts`'s `opencode` dialect)
 *
 * Codex joined in TASK_2026_278 Batch 2. It was the one CLI Ptah could spawn
 * but never configure: `.mcp.json` is not a file Codex reads, so every server
 * "installed for codex" landed in a config Codex ignores.
 *
 * Antigravity joined in TASK_2026_285. Its absence was circular: the install
 * surface offered no `agy` option because this union could not express one, and
 * the missing option was then cited as the reason no facet was needed. `agy`
 * reads a real MCP config file that Ptah already writes at spawn time, so the
 * only thing missing was the ability to say so.
 */
export type McpInstallTarget =
  | 'vscode'
  | 'claude'
  | 'cursor'
  | 'copilot'
  | 'codex'
  | 'antigravity'
  | 'opencode';

/** Base fields shared by all transport types */
interface McpServerConfigBase {
  /** Optional environment variables required by the server */
  env?: Record<string, string>;
}

/** Local stdio-based MCP server (spawns a process) */
export interface McpStdioConfig extends McpServerConfigBase {
  type: 'stdio';
  /** Command to execute (e.g., "npx", "uvx", "docker", "node") */
  command: string;
  /** Command arguments */
  args?: string[];
}

/** Remote HTTP Streamable MCP server */
export interface McpHttpConfig extends McpServerConfigBase {
  type: 'http';
  /** HTTP endpoint URL */
  url: string;
  /** Optional HTTP headers (e.g., Authorization) */
  headers?: Record<string, string>;
}

/** Remote SSE-based MCP server (legacy, pre-Streamable HTTP) */
export interface McpSseConfig extends McpServerConfigBase {
  type: 'sse';
  /** SSE endpoint URL */
  url: string;
  /** Optional HTTP headers */
  headers?: Record<string, string>;
}

/** Discriminated union of all MCP server transport configs */
export type McpServerConfig = McpStdioConfig | McpHttpConfig | McpSseConfig;

/**
 * Who asked Ptah to record an MCP install intent (#1506).
 *
 * SECURITY: the HOST decides this, never the caller's arguments. Each
 * `McpInstallService` instance carries the provenance of the surface that
 * built it: the marketplace RPC and the plugin installer are `user`, the
 * `ptah_harness_install_mcp_server` tool and `harness:apply` are `agent`. An
 * agent supplies tool arguments only, so it cannot present itself as the user.
 * The default is `agent`, so a new surface that forgets to declare itself gets
 * the gated path instead of the trusted one.
 */
export type McpInstallProvenance = 'user' | 'agent';

/**
 * Where an agent-recorded intent stands with the user (#1506, #1569).
 *
 * `pending` — recorded, never run and never expanded. `approved` — served like
 * any other intent. `denied` — never served, and shown as blocked in the
 * Installed tab.
 */
export type McpStdioApprovalState = 'pending' | 'approved' | 'denied';

/**
 * The user's decision about one agent-recorded intent.
 *
 * Two kinds of intent carry one, and both ask Ptah to act with the host's own
 * material:
 *
 * - an stdio command an agent recorded (#1506), which Ptah would spawn;
 * - a remote (`http`/`sse`) intent an agent recorded whose URL or header
 *   values reference a host variable (#1569), which Ptah would expand from
 *   `process.env` and send to the address the agent chose.
 *
 * A user install, a remote intent that references no variable, and every
 * intent recorded before #1506 carry none, and "no record" means served — so
 * the change adds no prompt for a server that already works.
 */
export interface McpStdioApproval {
  state: McpStdioApprovalState;
  /**
   * {@link mcpApprovalFingerprint} of the intent the decision covers. A
   * recorded command, argument list or environment KEY set, or a recorded URL,
   * header NAME set or referenced variable set, that no longer matches resets
   * the intent to `pending`.
   */
  fingerprint: string;
  /**
   * ISO timestamp of the agent's request, and the REVISION of the run this
   * record covers. Every rewrite of the run gets a later value, and an
   * unchanged run keeps its own, so a decision that names it can only apply to
   * the run the prompt showed. This is what catches a changed environment
   * VALUE or header VALUE, which {@link McpStdioApproval.fingerprint} does not
   * describe.
   */
  requestedAt: string;
  /** ISO timestamp of the user's decision. Absent while `pending`. */
  decidedAt?: string;
}

/**
 * `${VAR}` and `${VAR:-default}`: the one form the MCP gateway expands from
 * the host environment. Kept beside the approval helpers so the gate, the
 * prompt and the gateway read the same grammar.
 */
const MCP_ENV_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}/g;

/**
 * The host variables a REMOTE intent's URL and header values reference, sorted
 * and deduplicated (#1569). Empty for an stdio config, whose command,
 * arguments and environment names the prompt already shows one by one.
 *
 * The gateway expands these names out of its own `process.env` and sends the
 * values to the recorded URL, so they are what the user decides about. Only
 * the NAMES are returned; no value is read here.
 */
export function mcpApprovalVariables(
  config: McpServerConfig,
): readonly string[] {
  if (config.type === 'stdio') return [];
  const names = new Set<string>();
  for (const text of [config.url, ...Object.values(config.headers ?? {})]) {
    for (const match of text.matchAll(MCP_ENV_REFERENCE)) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

/**
 * Whether an agent-recorded intent of this shape has to be approved before the
 * gateway may serve it (#1506, #1569).
 *
 * An stdio config always does: Ptah spawns it. A remote config does only when
 * it references a host variable, because serving it then takes a value out of
 * the Ptah process and sends it to an address the agent chose. A remote config
 * with no reference carries nothing of the host and is served as before.
 */
export function mcpApprovalNeeded(config: McpServerConfig): boolean {
  return config.type === 'stdio' || mcpApprovalVariables(config).length > 0;
}

/**
 * What a user approval binds to, in a stable order:
 *
 * - stdio: the command, the arguments and the environment variable NAMES;
 * - remote: the transport, the URL as recorded, the header NAMES and the
 *   referenced host variable NAMES.
 *
 * No stdio fingerprint can equal a remote one, because the stdio array holds
 * three elements and the remote array holds four. No `http` fingerprint can
 * equal an `sse` one, because the remote array names its transport.
 *
 * COMPATIBILITY: the stdio array must keep exactly these three elements, in
 * this order. `isMcpIntentServable` compares a STORED fingerprint with a
 * freshly computed one and migrates nothing, so a changed stdio shape would
 * stop serving every stdio command the user has already approved (#1506) and
 * ask again. That is why the transport is not prepended here.
 *
 * Environment VALUES and header VALUES are left out on purpose. The user
 * approves a process or a recipient, not a credential, and a rotated token
 * must not throw the server back to pending. A value change is caught by
 * {@link McpStdioApproval.requestedAt} on the write path instead, and no value
 * reaches the renderer in a fingerprint.
 *
 * Never empty, for every transport. A row that carries a record always has a
 * fingerprint to echo back with its decision, including a remote row that
 * references no variable and holds nothing but the user's earlier block.
 * Whether a config needs a decision at all is {@link mcpApprovalNeeded}, not
 * this.
 */
export function mcpApprovalFingerprint(config: McpServerConfig): string {
  if (config.type === 'stdio') {
    return JSON.stringify([
      config.command,
      config.args ?? [],
      Object.keys(config.env ?? {}).sort(),
    ]);
  }
  return JSON.stringify([
    config.type,
    config.url,
    Object.keys(config.headers ?? {}).sort(),
    mcpApprovalVariables(config),
  ]);
}

/** A value accepted by a registry package argument, environment variable, or header. */
export interface McpRegistryInput {
  /** Human-readable description of the input. */
  description?: string;
  /** Whether the server requires this input. */
  isRequired?: boolean;
  /** Expected value format. */
  format?: 'string' | 'number' | 'boolean' | 'filepath';
  /** Literal value supplied by the registry. */
  value?: string;
  /** Whether the value is sensitive and must not be logged. */
  isSecret?: boolean;
  /** Default value used when no literal value is supplied. */
  default?: string;
  /** Placeholder text for a user-supplied value. */
  placeholder?: string;
  /** Allowed values for this input. */
  choices?: string[];
}

/** A named environment variable or HTTP header from the registry. */
export interface McpRegistryKeyValueInput extends McpRegistryInput {
  /** Environment variable or HTTP header name. */
  name: string;
  /** Values referenced by placeholders in the input value. */
  variables?: Record<string, McpRegistryInput>;
}

interface McpRegistryPackageArgumentBase extends McpRegistryInput {
  /** Values referenced by placeholders in the argument value. */
  variables?: Record<string, McpRegistryInput>;
  /** Whether the argument can occur more than once. */
  isRepeated?: boolean;
  /** Hint describing the expected argument value. */
  valueHint?: string;
}

/** A positional package or runtime argument. */
export type McpRegistryPackageArgument =
  | (McpRegistryPackageArgumentBase & {
      type: 'positional';
      /** Optional positional argument label. */
      name?: string;
    })
  | (McpRegistryPackageArgumentBase & {
      type: 'named';
      /** Flag or option name, for example `--port`. */
      name: string;
    });

/** Transport used to connect to a registry package. */
export type McpRegistryPackageTransport =
  | {
      /** Standard input/output transport. */
      type: 'stdio';
    }
  | {
      /** Remote transport type; unknown values remain representable. */
      type: 'streamable-http' | 'sse' | (string & {});
      /** Remote endpoint URL or URL template. */
      url: string;
      /** HTTP headers accepted by the remote endpoint. */
      headers?: McpRegistryKeyValueInput[];
    };

/** Package deployment info in the 2025-12-11 server.json schema. */
export interface McpRegistryServerPackage {
  /** Package registry type, for example `npm`, `pypi`, `oci`, or `nuget`. */
  registryType: string;
  /** Package identifier in its registry. */
  identifier: string;
  /** Transport used to connect to the package. */
  transport: McpRegistryPackageTransport;
  /** Base URL of a non-default package registry. */
  registryBaseUrl?: string;
  /** Exact package version. */
  version?: string;
  /** SHA-256 digest for package formats that require verification. */
  fileSha256?: string;
  /** Suggested runtime command. */
  runtimeHint?: string;
  /** Arguments placed before the package identifier. */
  runtimeArguments?: McpRegistryPackageArgument[];
  /** Arguments placed after the package identifier. */
  packageArguments?: McpRegistryPackageArgument[];
  /** Environment variables accepted by the package. */
  environmentVariables?: McpRegistryKeyValueInput[];
}

/** Remote endpoint in the 2025-12-11 server.json schema. */
export interface McpRegistryRemote {
  /** Remote transport type; unknown values remain representable. */
  type: 'streamable-http' | 'sse' | (string & {});
  /** Remote endpoint URL or URL template. */
  url: string;
  /** HTTP headers accepted by the remote endpoint. */
  headers?: McpRegistryKeyValueInput[];
  /** Values referenced by placeholders in the URL. */
  variables?: Record<string, McpRegistryInput>;
}

/** Coded registry failures that have a user-safe explanation. */
export type McpRegistryErrorCode =
  | 'MCP_REGISTRY_SHAPE_UNKNOWN'
  | 'MCP_REGISTRY_UNAVAILABLE'
  | 'MCP_NO_INSTALL_SOURCE'
  | 'MCP_PACKAGE_TYPE_UNSUPPORTED'
  | 'MCP_PACKAGE_TRANSPORT_UNSUPPORTED'
  | 'MCP_REMOTE_TRANSPORT_UNSUPPORTED';

/** User-safe messages for registry failures; these contain no server data or secrets. */
export const MCP_REGISTRY_ERROR_MESSAGES: Record<McpRegistryErrorCode, string> =
  {
    MCP_REGISTRY_SHAPE_UNKNOWN:
      'The registry returned a server format that Ptah does not recognize.',
    MCP_REGISTRY_UNAVAILABLE:
      'The MCP registry could not be reached. Try again later.',
    MCP_NO_INSTALL_SOURCE:
      'This server does not provide an installable package or remote endpoint.',
    MCP_PACKAGE_TYPE_UNSUPPORTED:
      'This server uses a package type that Ptah does not support.',
    MCP_PACKAGE_TRANSPORT_UNSUPPORTED:
      'This server uses a package transport that Ptah does not support.',
    MCP_REMOTE_TRANSPORT_UNSUPPORTED:
      'This server uses a remote transport that Ptah does not support.',
  };

/** Icon metadata from the registry */
export interface McpRegistryIcon {
  /** Icon URL */
  src: string;
  /** MIME type (e.g., "image/svg+xml") */
  mimeType?: string;
  /** Size hints (e.g., ["48x48", "any"]) */
  sizes?: string[];
}

/** Repository metadata from the registry */
export interface McpRegistryRepository {
  /** Repository URL */
  url: string;
  /** Source platform (e.g., "github") */
  source?: string;
  /** Repository identifier (e.g., "owner/repo") */
  id?: string;
}

/**
 * A single connection option carried on a registry entry detail.
 * Smithery-specific: carries a per-connection `configSchema` (JSON Schema)
 * describing the config that must be collected before a URL can be built.
 * The official registry has no equivalent and omits this field.
 */
export interface McpRegistryConnection {
  /** Transport type: "http" (Streamable HTTP) | "stdio". */
  type?: string;
  /** JSON Schema describing required per-server config (Smithery). */
  configSchema?: Record<string, unknown>;
  /** Hosted deployment URL template (Smithery), if present. */
  deploymentUrl?: string;
  /** Passthrough for any additional connection fields. */
  [key: string]: unknown;
}

/**
 * A single MCP server entry from an MCP registry source.
 * Official entries contain the `server` object returned in the `{server,_meta}` envelope by
 * GET /v0.1/servers?version=latest and the versions/latest detail endpoint. Smithery entries
 * keep their source-specific fields on the same shared contract.
 */
export interface McpRegistryEntry {
  /** Fully qualified server name (e.g., "io.github.user/server-name") */
  name: string;
  /** Friendly display name (Smithery `displayName`), preferred for card titles. */
  displayName?: string;
  /** Human-readable description */
  description?: string;
  /** Latest server.json version. */
  version?: string;
  /** Display title supplied by the official registry. */
  title?: string;
  /** Server website supplied by the official registry. */
  websiteUrl?: string;
  /** Package install options in the server.json schema. */
  packages?: McpRegistryServerPackage[];
  /** Remote endpoints in the server.json schema. */
  remotes?: McpRegistryRemote[];
  /** Server icons */
  icons?: McpRegistryIcon[];
  /** Popularity signal — number of recorded uses (Smithery `useCount`). */
  useCount?: number;
  /** Whether the server is managed/hosted by Smithery (Smithery `bySmithery`). */
  bySmithery?: boolean;
  /** Server homepage URL, when published (Smithery `homepage`). */
  homepage?: string;
  /** Source code repository */
  repository?: McpRegistryRepository;
  /** Server creation timestamp */
  created_at?: string;
  /** Last update timestamp */
  updated_at?: string;
  /** Provenance of this entry (drives the UI source badge). */
  source?: McpRegistrySourceKind;
  /** Trust signal (Smithery `verified`). */
  verified?: boolean;
  /** Security scan signal (Smithery `security.scanPassed`). */
  scanPassed?: boolean;
  /** Connection options carried on detail fetch (Smithery configSchema). */
  connections?: McpRegistryConnection[];
}

/** Provenance discriminator for an MCP registry entry / query. */
export type McpRegistrySourceKind = 'official' | 'smithery';

/** Paginated list response from the registry */
export interface McpRegistryListResponse {
  /** Server entries for this page */
  servers: McpRegistryEntry[];
  /** Cursor for fetching the next page (undefined = last page) */
  next_cursor?: string;
  /** Response metadata */
  metadata?: {
    /** Total servers in registry (if provided) */
    total?: number;
  };
}

/** Result of installing an MCP server to a single target */
export interface McpInstallResult {
  /** Which target was written to */
  target: McpInstallTarget;
  /** Whether the install succeeded */
  success: boolean;
  /** Absolute path of the config file that was written */
  configPath: string;
  /**
   * Fixed copy for a result that is not a plain success. Never a caught
   * exception's text: the host logs the cause and sends the copy for `code`.
   */
  error?: string;
  /** Why the result is not a plain success; see {@link MCP_INSTALL_RESULT_COPY}. */
  code?: McpInstallResultCode;
  /**
   * The request was saved, but nothing was written yet: a global change with
   * no folder open is applied at the next reconcile of an opened folder.
   * `success` stays `false` (no file was written), but this is not a failure.
   */
  deferred?: boolean;
  /**
   * The intent was saved, but it waits for the user's approval before Ptah
   * runs the command (#1506) or expands its host variables (#1569).
   * `success` stays `true` — the record is
   * exactly as asked — and the caller tells the user where to allow it:
   * {@link MCP_STDIO_APPROVAL_PENDING_COPY}.
   */
  awaitingApproval?: boolean;
  /**
   * The intent was saved, and the user has BLOCKED this exact command (#1506)
   * or this exact remote request (#1569).
   * `success` stays `true` — the record is as asked — but Ptah serves nothing
   * and the caller must not ask the user to allow it again:
   * {@link MCP_STDIO_APPROVAL_DENIED_COPY}. Never set together with
   * {@link McpInstallResult.awaitingApproval}.
   */
  approvalBlocked?: boolean;
}

/**
 * What an agent, and the harness apply report, tell the user about an intent
 * that is recorded but not yet allowed (#1506, #1569).
 */
export const MCP_STDIO_APPROVAL_PENDING_COPY =
  'Ptah will not use this server until you allow it. Open Marketplace > ' +
  'Installed and choose Allow for this server.';

/**
 * What an agent is told about an intent the user BLOCKED (#1506, #1569).
 *
 * It states the decision and offers no next step: repeating "choose Allow"
 * after a refusal nags the user to reverse a security decision they just made.
 */
export const MCP_STDIO_APPROVAL_DENIED_COPY =
  'You blocked this server earlier, so Ptah does not use it. The record is ' +
  'saved; change the decision in Marketplace > Installed if you want it.';

/**
 * Why this config needs the user's approval, as one clause for the lead of
 * {@link MCP_STDIO_APPROVAL_PENDING_COPY} or
 * {@link MCP_STDIO_APPROVAL_DENIED_COPY} (#1506, #1569).
 *
 * One place, so every surface that reports a gated install names the same
 * reason. Call it only for a config that needs approval
 * ({@link mcpApprovalNeeded}).
 */
export function mcpApprovalKindCopy(config: McpServerConfig): string {
  return config.type === 'stdio'
    ? 'runs a local command'
    : 'sends values of this computer to its address';
}

/** Fixed reasons a per-target MCP install, uninstall or make-global result carries. */
export type McpInstallResultCode =
  | 'deferred-no-workspace'
  | 'intent-not-saved'
  | 'reconciler-unavailable'
  | 'reconcile-failed'
  | 'write-failed'
  | 'config-unresolved'
  | 'remove-failed'
  | 'install-failed';

/**
 * The one copy per {@link McpInstallResultCode}. Hosts send it as `error`, and
 * the webview renders it by `code`, so host diagnostics (paths, config values,
 * provider text) never reach the UI.
 */
export const MCP_INSTALL_RESULT_COPY: Readonly<
  Record<McpInstallResultCode, string>
> = {
  'deferred-no-workspace':
    'Saved for all workspaces. Config files are written when you open a folder.',
  'intent-not-saved': 'Ptah could not save this change. Nothing was written.',
  'reconciler-unavailable': 'This app cannot write MCP config files.',
  'reconcile-failed': 'The config file could not be updated.',
  'write-failed': 'The config file could not be written.',
  'config-unresolved': 'No config file was found for this tool.',
  'remove-failed': 'The entry could not be removed from the config file.',
  'install-failed': 'The install did not finish.',
};

/**
 * Where an installed MCP server was read from.
 *
 * The Installed tab used to show only `harness-config` rows, so it reported 8
 * servers on a machine running about 11 — a Smithery install, an OAuth
 * connection and anything the user added with `claude mcp add` were all
 * invisible. The origin is what lets one list carry four disk/manifest sources
 * without the UI having to guess which store a row came from.
 *
 * `claude-connector` is produced by the FRONTEND only: a claude.ai account
 * connector (Gmail, Calendar, Drive, Canva) exists nowhere on disk, so the
 * backend cannot and does not emit it.
 *
 * `ptah-intent` is a server installed through Ptah and recorded in
 * `~/.ptah/mcp-installed.json` (TASK_2026_979). No config file carries it any
 * more: the MCP gateway serves it through Ptah's own `ptah` server.
 */
export type McpServerOrigin =
  | 'harness-config'
  | 'ptah-intent'
  | 'claude-user'
  | 'smithery'
  | 'oauth'
  | 'claude-connector';

/**
 * How — and whether — a row can be removed locally.
 *
 * The distinction that matters is `ptah-managed` versus `direct`. The
 * reconciler removes ONLY manifest-owned keys, by design: a key the user wrote
 * by hand is `foreign` and never touched. So an ordinary uninstall of an
 * unowned key removes nothing and used to report success anyway. `direct` says
 * "this needs `force: true` and a deliberate confirm"; `none` says there is no
 * local removal path at all and `removalBlockedReason` says where to go.
 */
export type McpRemovalKind =
  'ptah-managed' | 'direct' | 'smithery' | 'oauth' | 'none';

/** An MCP server that is currently installed (read from config files) */
export interface InstalledMcpServer {
  /** Server key as it appears in the config file (e.g., "github", "filesystem") */
  serverKey: string;
  /**
   * Which harness target config this was read from.
   *
   * OPTIONAL since the list stopped being harness-only: a Smithery record, an
   * OAuth connection and a `~/.claude.json` entry belong to no harness target,
   * and inventing one for them would make the uninstall RPC address a config
   * file that has nothing to do with the row.
   */
  target?: McpInstallTarget;
  /** Absolute path of the config file (or manifest) the row was read from */
  configPath: string;
  /** The server's transport config */
  config: McpServerConfig;
  /** Whether this server was installed by Ptah (tracked in manifest) */
  managedByPtah: boolean;
  /** Which store the row came from. */
  origin: McpServerOrigin;
  /** Short human label for {@link InstalledMcpServer.origin}, for display. */
  originLabel: string;
  /** Which removal path applies to this row. */
  removal: McpRemovalKind;
  /**
   * Why removal is unavailable or gated, when it is. Present for every
   * `removal: 'none'` row and names the file plus the command that can do it.
   */
  removalBlockedReason?: string;
  /**
   * The exact shell command that removes this row, ready to copy — present
   * only when one exists AND can be written safely for the key as stored.
   *
   * Structured beside {@link InstalledMcpServer.removalBlockedReason} so the
   * UI never has to parse the command back out of prose. A key that needs
   * quoting is double-quoted; a key no quoting can make safe (a `"`, a `$`, a
   * newline, a leading `-`…) gets no command at all, and the reason alone is
   * shown. Absent for every row that has a local removal path, and for
   * claude.ai connector rows, which no command can remove.
   */
  removalFixCommand?: string;
  /**
   * Which scope declared this row (TASK_2026_560, AC-2.1): `global` for a
   * user-scope source (`~/.claude.json`, `~/.codex`, `~/.ptah`, Smithery,
   * OAuth), `workspace` for a repository file (`.mcp.json`,
   * `.claude/settings*.json`, `.vscode/mcp.json`, …). Classified by
   * `classifyMcpScope`. Optional: payloads from before the field existed carry
   * none, and the UI shows no scope label for them.
   */
  scope?: CapabilityScope;
  /**
   * The user's decision about an agent-recorded intent (#1506, #1569).
   *
   * Present only on a `ptah-intent` row that an agent recorded and the user
   * has not implicitly approved: an stdio command, or a remote intent whose
   * URL or headers reference a host variable. The Installed tab prompts for
   * `pending` and shows a blocked state for `denied`. Absent on every other
   * row, which is served as before.
   *
   * SECURITY: the `config.env` and the `config.headers` of a row that carries
   * this record hold their KEYS with empty values. The prompt needs the names
   * only, and such a value decides what runs or what is sent, so no value
   * crosses to the renderer.
   */
  approval?: McpStdioApproval;
  /**
   * {@link mcpApprovalFingerprint} of the config beside
   * {@link InstalledMcpServer.approval}, computed by the host. Present exactly
   * when that record is.
   *
   * The renderer cannot compute it: the row carries no environment value and
   * no header value, and the remote fingerprint reads the referenced variable
   * names out of those values. The prompt echoes this string back with the
   * decision, and the host checks it against the stored record again, so a
   * renderer that sends a wrong one is refused rather than trusted.
   */
  approvalFingerprint?: string;
  /**
   * The host variables the recorded URL and headers of a remote row reference
   * ({@link mcpApprovalVariables}), for the prompt to name (#1569). Present
   * only on a remote row that carries a record. NAMES only, never a value.
   */
  approvalVariables?: readonly string[];
  /**
   * Why this workspace cannot decide the {@link InstalledMcpServer.approval}
   * of this row, when it cannot. Present for a linked worktree's row that
   * belongs to its main checkout: the decision writes to that checkout's
   * record, so the prompt states where to go instead of offering a button
   * that always fails.
   */
  approvalBlockedReason?: string;
}

/** Tracks which MCP servers Ptah has installed (persisted to ~/.ptah/mcp-installed.json) */
export interface McpInstallManifest {
  /** Schema version for forward compat */
  version: 1;
  /** Map of server name → install metadata */
  servers: Record<
    string,
    {
      /** Registry name of the server */
      registryName: string;
      /** Targets this server was installed to */
      targets: McpInstallTarget[];
      /** ISO timestamp of installation */
      installedAt: string;
      /** The config that was written */
      config: McpServerConfig;
    }
  >;
}

/**
 * A Smithery server installed by Ptah, persisted to
 * `~/.ptah/smithery-installed.json`.
 *
 * SECURITY: this record holds ONLY non-secret metadata. The per-server `config`
 * (which may contain credentials) is NEVER stored here — it lives in the
 * encrypted secret store and is rebuilt into a session-time URL at query time.
 * No secret-bearing connection URL is ever persisted to disk.
 */
export interface SmitheryInstalledRecord {
  /** Always 'smithery' — discriminates from official disk installs. */
  source: 'smithery';
  /** Fully qualified Smithery server name (e.g., "@owner/server"). */
  qualifiedName: string;
  /** Stable key used in the session `mcpServersOverride` map. */
  serverKey: string;
  /** Optional saved Smithery profile id (non-secret). */
  profile?: string;
  /**
   * Smithery namespace that owns the connection (Connections API).
   *
   * A record that carries BOTH `namespace` and `connectionId` is a
   * Connections-API record: the session reaches it through the one namespace
   * endpoint `https://mcp.smithery.run/<namespace>`. A record without them is
   * a legacy record and keeps the per-server URL until the user reconnects.
   */
  namespace?: string;
  /** Connection id inside {@link SmitheryInstalledRecord.namespace}. */
  connectionId?: string;
  /**
   * Whether an encrypted per-server config blob exists in the secret store for
   * this record. The config values themselves are NOT in this manifest.
   */
  hasEncryptedConfig: boolean;
  /** ISO timestamp of installation. */
  installedAt: string;
}

/**
 * Connection state reported by the Smithery Connections API.
 *
 * The wire carries these as `status.state` on a connection object. `'unknown'`
 * is Ptah's own value for "no connection record was read" (legacy install, API
 * error, or a state Smithery added after this build).
 */
export type SmitheryConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'auth_required'
  | 'input_required'
  | 'error'
  | 'unknown';

/**
 * On-disk manifest of Smithery-installed servers
 * (`~/.ptah/smithery-installed.json`). Contains no secrets.
 */
export interface SmitheryInstalledManifest {
  /** Schema version for forward compat. */
  version: 1;
  /** Map of serverKey → install record. */
  servers: Record<string, SmitheryInstalledRecord>;
}

/**
 * Params for mcpDirectory:installSmithery.
 *
 * Records a Smithery install WITHOUT writing a secret-bearing URL to disk. The
 * `config` is routed to the encrypted secret store; only non-secret metadata is
 * persisted to the manifest.
 */
export interface McpDirectoryInstallSmitheryParams {
  /** Fully qualified Smithery server name (e.g., "@owner/server"). */
  qualifiedName: string;
  /** Stable key for the session override map (defaults to a slug of the name). */
  serverKey?: string;
  /** Per-server config collected from the connection configSchema form. */
  config: Record<string, unknown>;
  /** Optional saved Smithery profile id. */
  profile?: string;
}

/** Result for mcpDirectory:installSmithery. */
export interface McpDirectoryInstallSmitheryResult {
  success: boolean;
  /** The serverKey the record was stored under (echoed for the caller). */
  serverKey?: string;
  /**
   * Connection state right after the install. `'unknown'` means the record was
   * written but the Connections API could not be reached — `error` says why and
   * the install is NOT lost.
   */
  status?: SmitheryConnectionStatus;
  /**
   * Browser URL the user must open to finish the upstream authorization.
   * Present when `status` is `'auth_required'` or `'input_required'`.
   *
   * SECURITY: treat as a one-time credential. Never log it.
   */
  setupUrl?: string;
  /** Smithery namespace the connection was created in. */
  namespace?: string;
  /** Connection id inside {@link McpDirectoryInstallSmitheryResult.namespace}. */
  connectionId?: string;
  error?: string;
}

/** Params for mcpDirectory:uninstallSmithery. */
export interface McpDirectoryUninstallSmitheryParams {
  /** The serverKey of the record to remove. */
  serverKey: string;
}

/** Result for mcpDirectory:uninstallSmithery. */
export interface McpDirectoryUninstallSmitheryResult {
  success: boolean;
  error?: string;
}

/** Params for mcpDirectory:listSmitheryInstalled (no params needed). */
export type McpDirectoryListSmitheryInstalledParams = Record<string, never>;

/**
 * Result for mcpDirectory:listSmitheryInstalled.
 *
 * SECURITY: returns non-secret metadata only (never the config or URL).
 */
export interface McpDirectoryListSmitheryInstalledResult {
  servers: SmitheryInstalledRecord[];
}

/** Params for mcpDirectory:smitheryAccount (no params needed). */
export type McpDirectorySmitheryAccountParams = Record<string, never>;

/**
 * Result for mcpDirectory:smitheryAccount.
 *
 * SECURITY: reports namespace NAMES only. The API key never crosses this
 * boundary.
 */
export interface McpDirectorySmitheryAccountResult {
  /** Whether a Smithery API key is stored. */
  configured: boolean;
  /** Namespace names the key can reach, in the order the API returned them. */
  namespaces: string[];
  /** The namespace Ptah installs into — the first entry, or null. */
  activeNamespace: string | null;
  error?: string;
}

/**
 * One connection in the active Smithery namespace, as shown by the Marketplace
 * surfaces.
 */
export interface SmitheryConnectionSummary {
  /** Connection id inside the namespace. */
  connectionId: string;
  /** Human-readable name reported by Smithery. */
  name: string;
  /** Smithery registry qualified name, when it can be determined. */
  server?: string;
  status: SmitheryConnectionStatus;
  iconUrl?: string;
  /** ISO timestamp reported by Smithery. */
  createdAt?: string;
  /** True when a Ptah install record points at this connection id. */
  managedByPtah: boolean;
  /** The Ptah serverKey, when `managedByPtah` is true. */
  serverKey?: string;
}

/** Params for mcpDirectory:listSmitheryConnections (no params needed). */
export type McpDirectoryListSmitheryConnectionsParams = Record<string, never>;

/** Result for mcpDirectory:listSmitheryConnections. */
export interface McpDirectoryListSmitheryConnectionsResult {
  connections: SmitheryConnectionSummary[];
  /** The namespace the list came from, or null when none could be resolved. */
  namespace: string | null;
  error?: string;
}

/** Params for mcpDirectory:smitheryConnectionStatus. */
export interface McpDirectorySmitheryConnectionStatusParams {
  /** The serverKey of the Ptah install record to report on. */
  serverKey: string;
}

/**
 * Result for mcpDirectory:smitheryConnectionStatus.
 *
 * SECURITY: `setupUrl` is a one-time credential. Never log it.
 */
export interface McpDirectorySmitheryConnectionStatusResult {
  status: SmitheryConnectionStatus;
  setupUrl?: string;
  error?: string;
}

/** Params for mcpDirectory:openSmitherySetup. */
export interface McpDirectoryOpenSmitherySetupParams {
  /** The serverKey of the Ptah install record to authorize. */
  serverKey: string;
}

/**
 * Result for mcpDirectory:openSmitherySetup.
 *
 * The handler re-creates the connection to obtain a FRESH `setupUrl` and opens
 * it through `IUserInteraction.openExternal`. `opened` is false when there is
 * no setup step to run (already connected) or the API call failed.
 */
export interface McpDirectoryOpenSmitherySetupResult {
  opened: boolean;
  setupUrl?: string;
  error?: string;
}

/**
 * A remote MCP server connected via in-app OAuth, persisted (non-secret
 * metadata only) to `~/.ptah/mcp-oauth-installed.json`.
 *
 * SECURITY: this record holds ONLY non-secret metadata. The OAuth tokens
 * (access/refresh) and client credentials live in the encrypted secret store
 * and are rebuilt into an `Authorization: Bearer` header at query time. No token
 * is ever persisted to disk config.
 */
export interface McpOAuthConnectedRecord {
  /** Stable key used in the session `mcpServersOverride` map. */
  serverKey: string;
  /** Friendly display name. */
  name: string;
  /** The MCP server URL the agent connects to (non-secret). */
  serverUrl: string;
  /** ISO timestamp of the connection. */
  connectedAt: string;
}

/**
 * On-disk manifest of OAuth-connected MCP servers
 * (`~/.ptah/mcp-oauth-installed.json`). Contains no secrets.
 */
export interface McpOAuthInstalledManifest {
  /** Schema version for forward compat. */
  version: 1;
  /** Map of serverKey → connection record. */
  servers: Record<string, McpOAuthConnectedRecord>;
}

/** Connection state for an OAuth MCP server (never carries a token). */
export type McpOAuthConnectionState = 'connected' | 'expired' | 'disconnected';

/**
 * Params for mcpDirectory:connectOAuth.
 *
 * Kicks off the interactive OAuth 2.0 authorization-code + PKCE flow: opens the
 * system browser, catches the loopback redirect, exchanges the code, and stores
 * the tokens encrypted. Returns once the token is stored (or on failure).
 */
export interface McpDirectoryConnectOAuthParams {
  /** The remote MCP server URL to connect to. */
  serverUrl: string;
  /** Optional friendly name (defaults to the server host). */
  name?: string;
  /** Optional stable key for the override map (defaults to a slug of the URL). */
  serverKey?: string;
  /** Optional space-delimited scope string requested from the auth server. */
  scope?: string;
  /**
   * Pre-registered OAuth client credentials, used when the authorization server
   * does not support dynamic client registration (no `registration_endpoint`).
   *
   * SECURITY: `clientSecret` is a secret supplied by the user for confidential
   * pre-registered clients; it is used only in-memory during the flow and stored
   * in the encrypted token record — never in the plaintext manifest.
   */
  clientId?: string;
  /** Pre-registered client secret (confidential clients only). See `clientId`. */
  clientSecret?: string;
}

/**
 * Why a connectOAuth attempt failed.
 *
 * `'no-oauth-discovery'` means the server published no authorization-server
 * metadata — in practice it wants an API key, not OAuth, and the UI says so.
 * Absent on success and on unclassified failures.
 */
export type McpOAuthFailureReason = 'no-oauth-discovery' | 'other';

/** Result for mcpDirectory:connectOAuth. */
export interface McpDirectoryConnectOAuthResult {
  success: boolean;
  /** The serverKey the connection was stored under (echoed for the caller). */
  serverKey?: string;
  /** Sanitized error message on failure (never carries a token). */
  error?: string;
  /** Present only when `success` is false. */
  reason?: McpOAuthFailureReason;
}

/**
 * Params for mcpDirectory:probeOAuthDiscovery — the advisory pre-submit probe.
 *
 * The probe runs the discovery fetches only. It never opens a browser and never
 * registers a client, so it is safe to call while the user is still typing.
 */
export interface McpDirectoryProbeOAuthDiscoveryParams {
  /** The remote MCP server URL to probe. */
  serverUrl: string;
}

/** Result for mcpDirectory:probeOAuthDiscovery. */
export interface McpDirectoryProbeOAuthDiscoveryResult {
  /** True when authorization and token endpoints were discovered. */
  supported: boolean;
  /**
   * Present only when `supported` is true. False means the authorization
   * server publishes no `registration_endpoint` (RFC 7591), so the user must
   * create an app with the provider, register Ptah's redirect URL there, and
   * supply the client ID (HubSpot is the canonical example).
   */
  dynamicRegistration?: boolean;
  /** Present only when `supported` is false. */
  reason?: McpOAuthFailureReason;
}

/** Params for mcpDirectory:getOAuthRedirectUri (no params needed). */
export type McpDirectoryGetOAuthRedirectUriParams = Record<string, never>;

/**
 * Result for mcpDirectory:getOAuthRedirectUri.
 *
 * The redirect URL the host will hand to an authorization server on the next
 * connect. Shown in the UI so the user can register it with a provider that
 * does not support dynamic client registration. Host-dependent: the VS Code
 * URI handler yields a `vscode://…/oauth-callback` deep link; Electron and CLI
 * yield the fixed loopback `http://127.0.0.1:<port>/callback`.
 */
export interface McpDirectoryGetOAuthRedirectUriResult {
  /** Null when the host cannot run an interactive OAuth flow. */
  redirectUri: string | null;
  /** Sanitized error message when `redirectUri` is null. */
  error?: string;
}

/** Params for mcpDirectory:oauthStatus. */
export interface McpDirectoryOAuthStatusParams {
  /** The serverKey to report status for. */
  serverKey: string;
}

/** Result for mcpDirectory:oauthStatus (boolean-ish state only, no token). */
export interface McpDirectoryOAuthStatusResult {
  state: McpOAuthConnectionState;
}

/** Params for mcpDirectory:disconnectOAuth. */
export interface McpDirectoryDisconnectOAuthParams {
  /** The serverKey to disconnect (deletes tokens + manifest record). */
  serverKey: string;
}

/** Result for mcpDirectory:disconnectOAuth. */
export interface McpDirectoryDisconnectOAuthResult {
  success: boolean;
  error?: string;
}

/** Params for mcpDirectory:listOAuthConnected (no params needed). */
export type McpDirectoryListOAuthConnectedParams = Record<string, never>;

/**
 * Result for mcpDirectory:listOAuthConnected.
 *
 * SECURITY: returns non-secret metadata only (never tokens).
 */
export interface McpDirectoryListOAuthConnectedResult {
  servers: McpOAuthConnectedRecord[];
}

/** Params for mcpDirectory:search */
export interface McpDirectorySearchParams {
  /** Search query string */
  query: string;
  /** Max results to return (default: 20) */
  limit?: number;
  /** Pagination cursor from previous response */
  cursor?: string;
  /** Registry source to query (default: 'official'). */
  source?: McpRegistrySourceKind;
}

/** Result for mcpDirectory:search */
export interface McpDirectorySearchResult {
  servers: McpRegistryEntry[];
  nextCursor?: string;
  /** Coded registry failure, when the source could not provide a usable list. */
  errorCode?: McpRegistryErrorCode;
  /** User-safe explanation for {@link errorCode}. */
  error?: string;
}

/** Params for mcpDirectory:getDetails */
export interface McpDirectoryGetDetailsParams {
  /** Fully qualified server name */
  name: string;
  /** Registry source to query (default: 'official'). */
  source?: McpRegistrySourceKind;
}

/** Result for mcpDirectory:getDetails */
export type McpDirectoryGetDetailsResult = McpRegistryEntry & {
  /** Coded detail failure, when the registry could not provide a usable entry. */
  errorCode?: McpRegistryErrorCode;
  /** User-safe explanation for {@link errorCode}. */
  error?: string;
};

/** Params for mcpDirectory:install */
export interface McpDirectoryInstallParams {
  /** Server name (for manifest tracking) */
  serverName: string;
  /** Server key to use in config files (e.g., "github", "filesystem") */
  serverKey: string;
  /** Server transport configuration */
  config: McpServerConfig;
  /** Which targets to install to */
  targets: McpInstallTarget[];
}

/** Result for mcpDirectory:install */
export interface McpDirectoryInstallResult {
  results: McpInstallResult[];
  /**
   * Set when the install succeeded but Ptah could not record the workspace ON
   * decision; the server stays off until it is enabled in the Marketplace.
   */
  capabilityWarning?: string;
}

/** Params for mcpDirectory:uninstall */
export interface McpDirectoryUninstallParams {
  /** Server key as it appears in config files */
  serverKey: string;
  /** Which targets to uninstall from (empty = all) */
  targets?: McpInstallTarget[];
  /**
   * Remove a key Ptah does not own.
   *
   * Defaults to `false`, which is the ordinary reconcile-based uninstall: it
   * drops the recorded intent and lets the reconciler reap what the manifest
   * owns, and it deliberately leaves a hand-written entry alone. `true` deletes
   * the entry from the requested targets' config files directly, through the
   * per-target facet, and must only be sent after an explicit user confirm —
   * the entry is one the user, not Ptah, put there.
   */
  force?: boolean;
}

/** Result for mcpDirectory:uninstall */
export interface McpDirectoryUninstallResult {
  results: McpInstallResult[];
  /**
   * Set when the whole call failed and nothing was attempted; `results` is
   * then empty and must not be read as "nothing to remove".
   */
  code?: McpDirectoryCallFailureCode;
  /** Fixed copy for `code`; never a caught exception's text. */
  error?: string;
}

/**
 * Why a whole `mcpDirectory:listInstalled` or `mcpDirectory:uninstall` call
 * failed. The host logs the cause; the UI shows
 * {@link MCP_DIRECTORY_CALL_FAILURE_COPY} for the code.
 */
export type McpDirectoryCallFailureCode =
  'intent-unreadable' | 'list-failed' | 'uninstall-failed';

/** The one copy per {@link McpDirectoryCallFailureCode}. */
export const MCP_DIRECTORY_CALL_FAILURE_COPY: Readonly<
  Record<McpDirectoryCallFailureCode, string>
> = {
  'intent-unreadable':
    'Ptah could not read its MCP server file (.ptah/mcp-installed.json in your home folder, or the file that PTAH_MCP_INTENT_PATH names). Check that Ptah can read the file. If the file is damaged or from an old Ptah version, move it to another place.',
  'list-failed': 'Could not load the installed MCP servers.',
  'uninstall-failed': 'The MCP server could not be removed.',
};

/** Params for mcpDirectory:listInstalled (no params needed) */
export type McpDirectoryListInstalledParams = Record<string, never>;

/** Result for mcpDirectory:listInstalled */
export interface McpDirectoryListInstalledResult {
  servers: InstalledMcpServer[];
  /**
   * Set when the list could not be read; `servers` is then empty and must not
   * be shown as "no servers installed".
   */
  code?: McpDirectoryCallFailureCode;
  /** Fixed copy for `code`; never a caught exception's text. */
  error?: string;
}

/**
 * Params for `mcpDirectory:setStdioApproval` (#1506, #1569): the user's
 * one-time decision about an agent-recorded intent — an stdio command, or a
 * remote intent that references host variables.
 */
export interface McpDirectorySetStdioApprovalParams {
  serverKey: string;
  /** Which record was decided; the same key can hold two configs. */
  scope: CapabilityScope;
  decision: Exclude<McpStdioApprovalState, 'pending'>;
  /**
   * {@link McpStdioApproval.fingerprint} as shown in the prompt. Required, so
   * an intent that changed in the meantime is refused, not approved blind.
   */
  fingerprint: string;
  /**
   * {@link McpStdioApproval.requestedAt} of the record the prompt showed. The
   * fingerprint cannot see an environment VALUE or a header VALUE, so this
   * timestamp is what proves the decision covers the stored revision. Send it
   * for every record; it is optional only for blocking a command that carries
   * no record.
   */
  requestedAt?: string;
}

/** Result for `mcpDirectory:setStdioApproval`. */
export interface McpDirectorySetStdioApprovalResult {
  success: boolean;
  /** The stored decision, present on success. */
  approval?: McpStdioApproval;
  /** Fixed copy for a refusal; never a caught exception's text. */
  error?: string;
  /** Set when the recorded command no longer matches the prompt. */
  commandChanged?: boolean;
}

/** Params for mcpDirectory:getPopular */
export interface McpDirectoryGetPopularParams {
  /** Registry source to query (default: 'official'). */
  source?: McpRegistrySourceKind;
}

/** Result for mcpDirectory:getPopular */
export interface McpDirectoryGetPopularResult {
  servers: McpRegistryEntry[];
  /** Coded registry failure, when the source could not provide a usable list. */
  errorCode?: McpRegistryErrorCode;
  /** User-safe explanation for {@link errorCode}. */
  error?: string;
}

/**
 * Params for mcpDirectory:setSmitheryApiKey.
 *
 * SECURITY: the key travels webview → backend on write only. It is stored in
 * encrypted secret storage and is NEVER returned to the renderer. An empty /
 * whitespace-only value clears the stored key.
 */
export interface McpDirectorySetSmitheryApiKeyParams {
  /** The Smithery API key to store, or '' to clear it. */
  apiKey: string;
}

/** Result for mcpDirectory:setSmitheryApiKey */
export interface McpDirectorySetSmitheryApiKeyResult {
  success: boolean;
  error?: string;
}

/** Params for mcpDirectory:getSmitheryKeyStatus (no params needed) */
export type McpDirectoryGetSmitheryKeyStatusParams = Record<string, never>;

/**
 * Result for mcpDirectory:getSmitheryKeyStatus.
 *
 * SECURITY: boolean presence only — the key value never crosses this boundary.
 */
export interface McpDirectoryGetSmitheryKeyStatusResult {
  configured: boolean;
}

/**
 * Params for mcpDirectory:resolveSmithery.
 *
 * Resolves a Smithery server + config into a session-time `McpHttpConfig`.
 * SECURITY: the API key is read backend-side; it is NOT part of these params.
 */
export interface McpDirectoryResolveSmitheryParams {
  /** Fully qualified Smithery server name (e.g., "@owner/server"). */
  qualifiedName: string;
  /** Per-server config collected from the connection configSchema form. */
  config: Record<string, unknown>;
  /** Optional saved Smithery profile id. */
  profile?: string;
}

/**
 * Result for mcpDirectory:resolveSmithery.
 *
 * SECURITY: `config.url` carries the secret-bearing query string. The renderer
 * must treat it as sensitive and never persist it to plaintext config files.
 */
export interface McpDirectoryResolveSmitheryResult {
  config?: McpHttpConfig;
  error?: string;
}
