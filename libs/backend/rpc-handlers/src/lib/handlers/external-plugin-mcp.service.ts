/**
 * Installing (and uninstalling) the MCP servers an external marketplace plugin
 * DECLARES.
 *
 * The defect this closes: `MarketplaceManifestSchema` has accepted `mcpServers`
 * since the marketplace shipped, the installer renders them in the consent
 * dialog and persists them in the consent record — and nothing ever installed
 * them. The user was told "this plugin will install these MCP servers", said
 * yes, and no intent was ever recorded for them.
 *
 * ## Why this lives in `rpc-handlers` and not in `plugin-marketplace`
 *
 * `McpInstallService` lives in `cli-agent-runtime`, and `plugin-marketplace`
 * depends on neither it nor `harness-sync` — its whole dependency set is
 * `shared` + `vscode-core`. Adding that edge to buy one call would put the
 * consent flow downstream of the CLI runtime. `PluginRpcHandlers` already sits
 * downstream of both, so the seam was already here.
 *
 * ## Install records intent, and the gateway serves it
 *
 * The same step `mcp:install` takes: record an intent in
 * `~/.ptah/mcp-installed.json` through `McpInstallService`. Nothing here, and
 * nothing behind it, writes a config file (TASK_2026_979 B18): Ptah's MCP
 * gateway serves every recorded server to each session and CLI lane through
 * its own `ptah` MCP server.
 *
 * ## Collisions are REPORTED
 *
 * A `serverKey` an unowned entry already occupies in a config file stays the
 * user's: Ptah does not edit that file. So this service probes the config
 * files before recording anything and turns each occupied key into a warning
 * on the install result. The probe answers "should I warn", never "should I
 * record".
 */

import { z } from 'zod';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  McpIntentPersistError,
  type IHarnessCliDetector,
} from '@ptah-extension/harness-sync';
import { MCP_DIRECTORY_CALL_FAILURE_COPY } from '@ptah-extension/shared';
import type {
  CapabilityScope,
  ExternalPluginMcpServer,
  InstalledMcpServer,
  McpInstallResult,
  McpInstallTarget,
  McpServerConfig,
} from '@ptah-extension/shared';

/**
 * The slice of `McpInstallService` this service uses.
 *
 * A structural port rather than the concrete class so the service is
 * constructible — and therefore testable — without a container and without
 * `McpIntentStore`'s default path, which is the developer's real
 * `~/.ptah/mcp-installed.json`. `McpInstallService` satisfies it as-is.
 */
export interface ExternalMcpInstaller {
  install(
    serverName: string,
    serverKey: string,
    config: McpServerConfig,
    targets: McpInstallTarget[],
    workspaceRoot: string | undefined,
    scope: CapabilityScope,
  ): Promise<McpInstallResult[]>;
  uninstall(
    serverKey: string,
    targets: McpInstallTarget[] | undefined,
    workspaceRoot: string | undefined,
    options: { scope: CapabilityScope },
  ): Promise<McpInstallResult[]>;
  /** The scope this workspace sees `serverKey` recorded in, if any. */
  intentScopeOf(
    serverKey: string,
    workspaceRoot: string,
  ): CapabilityScope | undefined;
  /** @throws when Ptah's record of installed servers cannot be read. */
  listInstalledStrict(workspaceRoot?: string): Promise<InstalledMcpServer[]>;
}

/**
 * Optional container override for {@link ExternalPluginMcpService}.
 *
 * Unregistered in every shipping host — `PluginRpcHandlers` builds the service
 * from the reconciler and the CLI detector it can already resolve, so no host
 * has to remember a registration line. A host (or a spec) that registers this
 * token gets its instance used instead, which is the only way to substitute the
 * installer: `McpInstallService`'s default `McpIntentStore` points at the real
 * `~/.ptah/mcp-installed.json`, and no spec may write there.
 */
export const EXTERNAL_PLUGIN_MCP_TOKEN = Symbol.for('ExternalPluginMcpService');

/** What one install or uninstall sweep did, and what the user should know. */
export interface ExternalMcpOutcome {
  /** Server keys whose intent was recorded (install) or dropped (uninstall). */
  serverKeys: string[];
  /** Collisions, per-target failures and skipped declarations. */
  warnings: string[];
}

/**
 * Targets every install reaches regardless of what is installed on the machine,
 * in either scope.
 *
 * Claude Code is always present (the SDK adapter is Ptah's own), and VS Code
 * is a host, not a binary to probe.
 */
const ALWAYS_INSTALLED_TARGETS: readonly McpInstallTarget[] = [
  'claude',
  'vscode',
];

/**
 * Targets that only make sense when the CLI is actually on this machine. A
 * global install reaches every detected one.
 */
const DETECTED_TARGETS: readonly McpInstallTarget[] = [
  'codex',
  'copilot',
  'cursor',
  'antigravity',
  'opencode',
];

/**
 * The detected targets a WORKSPACE install may reach: the ones whose config
 * lives in the workspace folder (`.cursor/mcp.json`, `opencode.json`). Codex,
 * Copilot and Antigravity read only home-folder files that every workspace
 * shares, so naming them is a global install by another name — the same rule
 * the MCP directory applies to its workspace preselection.
 */
const WORKSPACE_DETECTED_TARGETS: readonly McpInstallTarget[] = [
  'cursor',
  'opencode',
];

/** The non-fatal warning for a workspace choice made with no folder open. */
export const NO_WORKSPACE_MCP_WARNING =
  "No workspace is open. The plugin's MCP servers were not installed. Choose All workspaces to install them for every workspace.";

/**
 * The consent record is a FILE, and a file another process can edit, so its
 * MCP entries are re-validated here rather than trusted because they were valid
 * when written. Mirrors `McpServerSchema` in `marketplace-manifest.schema.ts`:
 * a declaration that would not pass the manifest gate must not pass this one.
 */
const DeclaredMcpServerSchema = z.object({
  name: z.string().min(1).max(128),
  command: z.string().min(1).max(512),
  args: z.array(z.string().max(512)).max(64).optional(),
  env: z.record(z.string(), z.string().max(2048)).optional(),
});

type DeclaredMcpServer = z.infer<typeof DeclaredMcpServerSchema>;

export class ExternalPluginMcpService {
  constructor(
    private readonly logger: Logger,
    private readonly installer: ExternalMcpInstaller,
    private readonly detector: IHarnessCliDetector,
  ) {}

  /**
   * Record an intent for every server the plugin declared. No config file is
   * written; the gateway serves the recorded servers.
   *
   * @param pluginId Carried into the intent store as the entry's registry name,
   *   so `~/.ptah/mcp-installed.json` says WHERE a server came from. Everything
   *   else in that file is a directory install named after a registry.
   * @param scope `workspace` records the servers for the open workspace only
   *   and needs one; with no folder open it records nothing and warns. `global`
   *   is the user's explicit "All workspaces" choice and records without one;
   *   the gateway serves it in every workspace.
   */
  async install(
    pluginId: string,
    servers: readonly ExternalPluginMcpServer[],
    workspaceRoot: string | undefined,
    scope: CapabilityScope,
  ): Promise<ExternalMcpOutcome> {
    const outcome: ExternalMcpOutcome = { serverKeys: [], warnings: [] };
    const declared = this.validate(servers, outcome.warnings);
    if (declared.length === 0) return outcome;

    const hasWorkspace = workspaceRoot !== undefined && workspaceRoot !== '';
    if (scope === 'workspace' && !hasWorkspace) {
      outcome.warnings.push(NO_WORKSPACE_MCP_WARNING);
      return outcome;
    }
    const root = hasWorkspace ? workspaceRoot : undefined;

    // BEFORE any intent is recorded: recording flips `managedByPtah` to true
    // for the very key we are asking about, which would hide the collision.
    const occupied = await this.findOccupiedKeys(declared, root);
    const targets = await this.resolveTargets(scope);

    for (const server of declared) {
      const conflicts = occupied.get(server.name);
      if (conflicts !== undefined && conflicts.length > 0) {
        outcome.warnings.push(
          `MCP server "${server.name}" is already defined by you in ${conflicts.join(', ')}. Ptah does not own that entry and does not edit the file, so your version stays. Rename or remove it if you want the plugin’s server instead.`,
        );
      }

      try {
        const results = await this.installer.install(
          pluginId,
          server.name,
          toServerConfig(server),
          [...targets],
          root,
          scope,
        );
        this.collectFailures(server.name, results, outcome.warnings);
        if (intentSaved(results)) outcome.serverKeys.push(server.name);
      } catch (error: unknown) {
        // Fixed copy for the UI (L6); the raw cause stays in the log.
        outcome.warnings.push(
          `MCP server "${server.name}" could not be installed. See the Ptah log for details.`,
        );
        this.logger.warn('External plugin MCP install failed', {
          pluginId,
          serverKey: server.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return outcome;
  }

  /**
   * Drop the intent for every server the plugin declared, so its servers do not
   * outlive it.
   *
   * Called with the servers read from the consent record BEFORE the record is
   * deleted — after that there is nothing left to say which keys were the
   * plugin's, and the gateway would serve its servers forever.
   *
   * Each key is forgotten in the scope it was recorded in, as this workspace
   * sees it (`intentScopeOf`): the global record, this workspace's own, or
   * both when a workspace install was later repeated for all workspaces. A key
   * recorded for neither — a workspace install made in ANOTHER folder — is not
   * touched and is reported, because forgetting it needs that folder's root.
   *
   * Runs even with no workspace open: a global record is user-wide, so
   * forgetting it always lands, and no config file is involved.
   */
  async uninstall(
    pluginId: string,
    servers: readonly ExternalPluginMcpServer[],
    workspaceRoot: string | undefined,
  ): Promise<ExternalMcpOutcome> {
    const outcome: ExternalMcpOutcome = { serverKeys: [], warnings: [] };
    const declared = this.validate(servers, outcome.warnings);
    const hasWorkspace = workspaceRoot !== undefined && workspaceRoot !== '';
    const root = hasWorkspace ? workspaceRoot : '';

    for (const server of declared) {
      try {
        const forgotten: CapabilityScope[] = [];
        // The last pass's result per target wins: a target recorded only in
        // the workspace record fails the global pass as "not recorded" and
        // succeeds in the workspace pass that follows.
        const latest = new Map<McpInstallTarget, McpInstallResult>();
        // At most two passes (global, then this workspace's own); the guard on
        // `forgotten` stops a store that keeps reporting the same scope.
        for (
          let scope = this.installer.intentScopeOf(server.name, root);
          scope !== undefined && !forgotten.includes(scope);
          scope = this.installer.intentScopeOf(server.name, root)
        ) {
          const passResults = await this.installer.uninstall(
            server.name,
            undefined,
            hasWorkspace ? workspaceRoot : undefined,
            { scope },
          );
          for (const result of passResults) latest.set(result.target, result);
          forgotten.push(scope);
        }
        const results = [...latest.values()];
        if (forgotten.length === 0) {
          outcome.warnings.push(
            `MCP server "${server.name}" is not installed for this workspace or for all workspaces, so it was left as is. If it was installed for another workspace, remove it from that workspace's MCP servers.`,
          );
          continue;
        }
        this.collectFailures(server.name, results, outcome.warnings);
        if (intentSaved(results)) outcome.serverKeys.push(server.name);
      } catch (error: unknown) {
        const detail =
          error instanceof McpIntentPersistError && error.code === 'read-failed'
            ? MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable']
            : 'See the Ptah log for details.';
        outcome.warnings.push(
          `MCP server "${server.name}" could not be removed. ${detail}`,
        );
        this.logger.warn('External plugin MCP uninstall failed', {
          pluginId,
          serverKey: server.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return outcome;
  }

  /**
   * `claude` + `vscode` + whichever rival CLIs are actually installed — all of
   * them for a global install, only the workspace-file ones
   * ({@link WORKSPACE_DETECTED_TARGETS}) for a workspace install. The targets
   * are recorded on the intent; no config file is written for any of them.
   *
   * Deliberately NOT `HARNESS_DEFAULT_MCP_TARGETS` (`['claude','vscode']`) and
   * not "all six": the recorded targets name the tools on this machine, as
   * the CLI detector sees them.
   */
  private async resolveTargets(
    scope: CapabilityScope,
  ): Promise<readonly McpInstallTarget[]> {
    const candidates =
      scope === 'global' ? DETECTED_TARGETS : WORKSPACE_DETECTED_TARGETS;
    const detected: McpInstallTarget[] = [];
    for (const target of candidates) {
      try {
        if (await this.detector.isInstalled(target)) detected.push(target);
      } catch (error: unknown) {
        // A detector that throws means "unknown", which is not "installed".
        this.logger.debug('CLI detection failed while resolving MCP targets', {
          target,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return [...ALWAYS_INSTALLED_TARGETS, ...detected];
  }

  /**
   * Config files that already carry one of these keys under an entry Ptah does
   * not manage — keyed by server key, valued by config path.
   *
   * `managedByPtah` is "an intent exists for this key", which is exactly the
   * question: with no intent, whatever is in the file is the user's, and Ptah
   * does not edit it.
   */
  private async findOccupiedKeys(
    declared: readonly DeclaredMcpServer[],
    workspaceRoot: string | undefined,
  ): Promise<Map<string, string[]>> {
    const occupied = new Map<string, string[]>();
    const wanted = new Set(declared.map((server) => server.name));

    let installed: InstalledMcpServer[];
    try {
      // Strict: without the record, no row can be told apart from the user's
      // own.
      installed = await this.installer.listInstalledStrict(workspaceRoot);
    } catch (error: unknown) {
      // A probe that fails costs a warning nobody sees; it must never cost the
      // install itself, which only records an intent.
      this.logger.debug('Could not probe MCP configs for key collisions', {
        error: error instanceof Error ? error.message : String(error),
      });
      return occupied;
    }

    for (const entry of installed) {
      if (entry.managedByPtah) continue;
      if (!wanted.has(entry.serverKey)) continue;
      const paths = occupied.get(entry.serverKey) ?? [];
      if (!paths.includes(entry.configPath)) paths.push(entry.configPath);
      occupied.set(entry.serverKey, paths);
    }
    return occupied;
  }

  /** Zod at the record boundary; a malformed declaration is skipped, not thrown. */
  private validate(
    servers: readonly ExternalPluginMcpServer[],
    warnings: string[],
  ): DeclaredMcpServer[] {
    const declared: DeclaredMcpServer[] = [];
    for (const server of servers) {
      const parsed = DeclaredMcpServerSchema.safeParse(server);
      if (!parsed.success) {
        warnings.push(
          `A declared MCP server was skipped because its definition is not usable: ${parsed.error.issues[0]?.message ?? 'invalid definition'}.`,
        );
        continue;
      }
      declared.push(parsed.data);
    }
    return declared;
  }

  /** Per-target failures for ONE key, phrased for a user reading a dialog. */
  private collectFailures(
    serverKey: string,
    results: readonly McpInstallResult[],
    warnings: string[],
  ): void {
    for (const result of results) {
      // A deferred result saved the request, so it is not a failure. The port
      // keeps the shared `deferred` contract (decision row 31), though
      // `McpInstallService` no longer defers: it records intent only.
      if (result.success || result.deferred === true) continue;
      warnings.push(
        `MCP server "${serverKey}" could not be recorded for ${result.target}: ${result.error ?? 'unknown error'}`,
      );
    }
  }
}

/**
 * A key counts as recorded or forgotten only if no result reports an
 * intent-store read or write failure.
 */
function intentSaved(results: readonly McpInstallResult[]): boolean {
  return !results.some(
    (result) =>
      result.code === 'intent-unreadable' || result.code === 'intent-not-saved',
  );
}

/**
 * A marketplace declaration is always a stdio server — the manifest schema has
 * `command`/`args`/`env` and no URL form, because a plugin describes a process
 * it ships instructions for, not a remote endpoint.
 */
function toServerConfig(server: DeclaredMcpServer): McpServerConfig {
  return {
    type: 'stdio',
    command: server.command,
    args: server.args ?? [],
    ...(server.env === undefined ? {} : { env: server.env }),
  };
}
