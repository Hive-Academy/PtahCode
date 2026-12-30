/**
 * MCP Install Service — the public install surface. It records intent only.
 *
 * The RPC surface is unchanged: `install`, `makeGlobal`, `uninstall`,
 * `listInstalled` and `getConfigPath` keep their signatures for the
 * marketplace, `ptah mcp`, the harness apply path and the
 * `ptah_harness_install_mcp_server` tool.
 *
 * ## Install records intent, and the gateway serves it
 *
 * An install, a make-global and an uninstall change the intent store
 * (`~/.ptah/mcp-installed.json`) and nothing else. Ptah no longer writes,
 * updates or deletes a native provider MCP config file (decision row 10,
 * TASK_2026_979): the MCP gateway reads the same store through
 * `GatewayServerSources` (`McpIntentStore.listFor(root)`, source 2 in
 * `gateway/server-sources.ts`) and serves every recorded server to every
 * session and CLI lane through Ptah's own `ptah` MCP server. A server
 * recorded here is therefore served on the gateway's next resolve of the
 * workspace, and a forgotten one stops being served.
 *
 * Consequences worth stating:
 *
 * - A successful result names no config file: `configPath` is empty, because
 *   no file was written. The targets are still recorded on the intent.
 * - A global install with no folder open is a success, not a deferral: the
 *   gateway serves a global intent in every workspace. A workspace install
 *   with no root still throws `McpIntentScopeError` before anything is saved.
 * - A linked git worktree needs no special case for writes: nothing is
 *   written there either way. The gateway serves a worktree's intents with
 *   its main checkout's (#1469), so `listInstalled` lists the main checkout's
 *   workspace intents too, resolved by the same `worktreeMainRoot`. Those
 *   rows are removed from the main checkout, not from the worktree.
 * - A key Ptah never recorded is the user's own entry in a file Ptah does not
 *   edit. Uninstalling it reports that, and the Installed tab gives the
 *   removal instruction instead of a delete button (decision D2).
 *
 * ## Stdio approval (#1506)
 *
 * Ptah runs stdio servers itself, so an stdio command recorded by an AGENT is
 * saved as PENDING and the gateway does not spawn it. Each instance declares
 * who it installs for through `options.provenance`, which the host sets and no
 * install argument can reach; the default is `agent`. A pending or denied
 * intent still shows on the Installed tab, carrying its `approval`, and
 * {@link McpInstallService.setStdioApproval} records the user's decision.
 *
 * ## `listInstalled` reads FOUR sources, not one
 *
 * The intent store (servers installed through Ptah, which no file carries
 * since decision row 10), the harness MCP config files (read-only, through the
 * facets' `inspect`), `~/.claude.json` and the OAuth manifest. Every row carries its {@link McpServerOrigin}, a display label,
 * and the {@link McpRemovalKind} that says how — or whether — it can be
 * removed. Rows are deduplicated by (`serverKey`, `origin`, `configPath`,
 * `scope`, `target`) and NOT by key alone: the same key legitimately lives in
 * several config files, and each of those is its own row.
 *
 * claude.ai ACCOUNT connectors (Gmail, Calendar, Drive, Canva) are deliberately
 * absent. They exist nowhere on disk; the frontend derives those rows from live
 * session status, and this service stops at disk and manifest stores.
 */

import {
  createAllMcpFacets,
  McpIntentPersistError,
  McpIntentStore,
  mcpIntentWorkspaceKey,
  type HarnessMcpIntent,
  type HarnessReconcilerService,
  type IHarnessMcpFacet,
  type McpIntentApprovalInput,
  type McpSourceStatus,
} from '@ptah-extension/harness-sync';
import {
  classifyMcpScope,
  mcpApprovalFingerprint,
  mcpApprovalVariables,
  maskMcpSecretValues,
  mcpSecretReferences,
  MCP_INSTALL_RESULT_COPY,
  type CapabilityScope,
  type InstalledMcpServer,
  type McpInstallProvenance,
  type McpInstallResult,
  type McpInstallTarget,
  type McpOAuthConnectedRecord,
  type McpServerConfig,
  type McpServerOrigin,
  type McpStdioApproval,
  type McpStdioApprovalState,
} from '@ptah-extension/shared';
import { worktreeMainRoot } from '../cli-agents/git-main-checkout-root';
import type { McpImportSecretStore } from './mcp-import-secrets';
import {
  readClaudeUserMcpServers,
  type ClaudeUserMcpScope,
} from './claude-user-mcp.reader';

/** Every target the install surface offers, for a bare `uninstall` sweep. */
const ALL_TARGETS: McpInstallTarget[] = [
  'vscode',
  'claude',
  'cursor',
  'copilot',
  'codex',
  'antigravity',
];

/** Display label per origin. One place, so the four readers cannot disagree. */
const ORIGIN_LABELS: Record<McpServerOrigin, string> = {
  'harness-config': 'Config file',
  'ptah-intent': 'Ptah',
  'claude-user': 'Claude CLI',
  oauth: 'OAuth',
  'claude-connector': 'Claude account',
};

/**
 * The OAuth half of `listInstalled`, narrowed to the one method it needs.
 *
 * Structural rather than a class import so the caller passes the store it
 * ALREADY owns — the manifest store re-reads its file per call, and a second
 * instance built here would be a parallel reader of the same manifest with its
 * own staleness.
 */
export interface McpOAuthInstalledReader {
  readonly filePath: string;
  list(): McpOAuthConnectedRecord[];
}

export interface McpInstallServiceOptions {
  /** Overridable so a spec never reaches the developer's real home. */
  homeDir?: string;
  /** The handler's own OAuth manifest store. Omitted = no OAuth rows. */
  oauth?: McpOAuthInstalledReader;
  /**
   * Where diagnostics go (the host logger). Intent-store failures report only
   * safe details, and results carry fixed copy.
   */
  warn?: (message: string, detail?: unknown) => void;
  /**
   * Called after an install, a make-global or an uninstall saved its intent
   * change. The host passes `refreshBoundMcpGateway`, so a running session
   * hears the change at once instead of at the gateway's next poll.
   */
  onIntentsChanged?: () => void;
  /**
   * The main checkout of a linked git worktree, or `null`. Defaults to the
   * resolver `GatewayServerSources` uses, so the Installed tab lists the same
   * workspace intents the gateway serves. Overridable for specs.
   */
  mainCheckoutRoot?: (root: string) => string | null;
  /**
   * Which surface this instance installs for (#1506). The HOST sets it when it
   * builds the service — the marketplace RPC and the plugin installer pass
   * `user`, the `ptah_harness_install_mcp_server` tool and `harness:apply`
   * pass `agent` — so no install argument can change it.
   *
   * DEFAULT `agent`: a stdio command then waits for the user instead of being
   * spawned, which is the safe answer for a surface that did not say.
   */
  provenance?: McpInstallProvenance;
  /**
   * The encrypted values of imported servers (#1503). They follow their
   * record: an uninstall deletes them and a make-global moves them. Set by
   * every host surface that uninstalls or promotes; one that only installs or
   * lists needs none.
   */
  secrets?: McpImportSecretStore;
}

/** The detail logged for a caught cause: never sent to the UI. */
function causeDetail(error: unknown): { error: string } {
  return { error: error instanceof Error ? error.message : String(error) };
}

/** How reading one harness MCP config file went. */
export interface McpDeclarationSourceStatus {
  target: McpInstallTarget;
  /** Absolute path of the config file. */
  path: string;
  status: McpSourceStatus;
  /** Why the read failed. Present only when `status` is `error`. */
  error?: string;
}

/** The result of {@link McpInstallService.listDeclarations}. */
export interface McpDeclarationInventory {
  /** Every declaration from every source, each with its `scope` set. */
  declarations: InstalledMcpServer[];
  /** One entry per resolvable harness config file. */
  sourceStatus: McpDeclarationSourceStatus[];
}

/** Options for {@link McpInstallService.uninstall}. */
export interface McpUninstallOptions {
  /**
   * Which record to drop targets from. Omitted = every record this workspace
   * sees: the global one and this workspace's own.
   */
  scope?: CapabilityScope;
}

export class McpInstallService {
  private readonly facets: Map<McpInstallTarget, IHarnessMcpFacet>;
  private readonly options: McpInstallServiceOptions;

  constructor(
    /**
     * Unused since TASK_2026_979 B18: an install no longer reconciles, so the
     * reconciler is not called. The parameter keeps its position only so the
     * callers outside this batch (`mcp-directory-rpc.handlers.ts`,
     * `plugin-rpc.handlers.ts`, `harness-mcp-install.service.ts`,
     * `ptah-api-builder.service.ts`, `cli-agent-runtime` `di/register.ts`)
     * compile unchanged; the P2 fix reserve (B23) drops it with them.
     */
    _reconciler: HarnessReconcilerService | null = null,
    private readonly intents: McpIntentStore = new McpIntentStore(),
    options: McpInstallServiceOptions = {},
  ) {
    this.options = options;
    this.facets = createAllMcpFacets(
      options.homeDir === undefined ? {} : { homeDir: options.homeDir },
    );
  }

  /**
   * Record an MCP server for one or more targets, in one scope.
   *
   * `workspace` (the default) records the install against this workspace only,
   * so the gateway serves it in this workspace alone; it needs a workspace
   * root and throws `McpIntentScopeError` before saving anything without one.
   * `global` is the explicit opt-in that applies in every workspace. Which
   * targets a scope may name is the caller's policy (the RPC rejects home
   * targets for a workspace install); the store records what it is given.
   *
   * No config file is written. Every target succeeds once the intent is saved,
   * and every target reports the read or write failure when it cannot be saved.
   *
   * A config with a `ptah-secret:` reference is refused and nothing is saved.
   * Only the import creates references, and it records its servers itself: one
   * that arrives here would name the stored values of an imported server with
   * the same key.
   *
   * @param serverName - Registry name for tracking (e.g. `io.github.user/server`)
   * @param serverKey - Config key (e.g. `github`, `filesystem`)
   * @param config - Transport configuration
   * @param targets - Which targets to record
   * @param workspaceRoot - The workspace the install belongs to
   * @param scope - Where the intent is recorded
   */
  async install(
    serverName: string,
    serverKey: string,
    config: McpServerConfig,
    targets: McpInstallTarget[],
    workspaceRoot?: string,
    scope: CapabilityScope = 'workspace',
  ): Promise<McpInstallResult[]> {
    if (mcpSecretReferences(config).length > 0) {
      this.options.warn?.(
        '[mcp-install] An MCP server that names a stored secret was refused',
        { serverKey, scope },
      );
      return targets.map((target) => notSaved(target, 'intent-not-saved'));
    }
    try {
      this.intents.record({
        serverKey,
        registryName: serverName,
        config,
        targets,
        scope,
        workspaceRoot,
        // Never from an argument: the host's own declaration (#1506).
        provenance: this.options.provenance ?? 'agent',
      });
    } catch (error: unknown) {
      if (!(error instanceof McpIntentPersistError)) throw error;
      const failure = this.intentFailure(serverKey, error);
      return targets.map((target) => notSaved(target, failure));
    }
    this.options.onIntentsChanged?.();
    // #1506, #1569: an agent-recorded install is saved but not always served,
    // so the caller can say so instead of implying the server is running. Every
    // agent install re-reads the record, not only one that needs approval: a
    // request that needs none can still hold a DENY the user decided earlier,
    // which `nextApproval` keeps so the agent cannot clear it. Reporting plain
    // success there would tell the agent the opposite of what the gateway does.
    // A `user` install carries no record at all, so it never re-reads.
    if ((this.options.provenance ?? 'agent') === 'user') {
      return targets.map((target) => recorded(target));
    }
    return targets.map((target) =>
      recorded(target, this.approvalStateOf(serverKey, scope, workspaceRoot)),
    );
  }

  /**
   * The stored decision's state right after a write, or `pending` when the
   * record cannot be read (#1506).
   *
   * The intent IS saved at this point, so a read failure must not throw over
   * a successful install. It must also not report a ready server: without the
   * record there is no proof of an approval, and the gateway serves nothing it
   * cannot read either.
   */
  private approvalStateOf(
    serverKey: string,
    scope: CapabilityScope,
    workspaceRoot?: string,
  ): McpStdioApprovalState | undefined {
    try {
      return this.intents.approvalOf(serverKey, scope, workspaceRoot)?.state;
    } catch (error: unknown) {
      if (!(error instanceof McpIntentPersistError)) throw error;
      this.options.warn?.(
        'MCP install: the saved approval record could not be read',
        { serverKey, scope },
      );
      return 'pending';
    }
  }

  /**
   * Allow or block one agent-recorded stdio command (#1506) and return the
   * stored decision. A running session hears it at once, so an approved
   * server is served without a restart and a denied one stops being served.
   *
   * Throws `McpIntentScopeError` for an unknown record, a remote config or a
   * command that changed since the user saw it, and `McpIntentPersistError`
   * when the decision could not be saved.
   */
  setStdioApproval(
    serverKey: string,
    input: McpIntentApprovalInput,
  ): McpStdioApproval {
    const approval = this.intents.setStdioApproval(serverKey, input);
    this.options.onIntentsChanged?.();
    return approval;
  }

  /**
   * Promote this workspace's install of `serverKey` to global, adding the
   * opt-in home targets. Throws `McpIntentScopeError` when there is no
   * workspace root or this workspace never recorded the server, and
   * `McpIntentPersistError` when the change could not be saved. No config
   * file is written in any case.
   *
   * The stored values of an imported server are copied to the global record
   * first, so a copy that fails promotes nothing (the error is thrown).
   */
  async makeGlobal(
    serverKey: string,
    workspaceRoot: string,
    homeTargets: readonly McpInstallTarget[],
  ): Promise<McpInstallResult[]> {
    const { secrets } = this.options;
    const promotesRecord =
      this.intents.targetsIn(serverKey, 'workspace', workspaceRoot).length > 0;
    const undoCopy =
      secrets !== undefined &&
      promotesRecord &&
      this.usesStoredSecrets(serverKey, workspaceRoot)
        ? await secrets.copyToGlobal(
            serverKey,
            mcpIntentWorkspaceKey(workspaceRoot),
          )
        : undefined;
    let targets: McpInstallTarget[];
    try {
      targets = this.intents.makeGlobal(serverKey, workspaceRoot, homeTargets);
    } catch (error: unknown) {
      await this.undoSecretChange(serverKey, undoCopy);
      throw error;
    }
    if (promotesRecord) {
      try {
        await secrets?.delete(
          serverKey,
          'workspace',
          mcpIntentWorkspaceKey(workspaceRoot),
        );
      } catch (error: unknown) {
        // degradation-audit: reported - logged here. The promotion is saved
        // and served; only an encrypted copy no record names is left behind.
        this.options.warn?.(
          '[mcp-install] The stored secret of a promoted MCP server was not removed from its workspace',
          { serverKey, errorName: errorName(error) },
        );
      }
    }
    this.options.onIntentsChanged?.();
    return targets.map((target) => recorded(target));
  }

  /**
   * The scope this workspace sees `serverKey` in: `global`, `workspace`, or
   * `undefined` when Ptah never recorded it for this workspace.
   */
  intentScopeOf(
    serverKey: string,
    workspaceRoot: string,
  ): CapabilityScope | undefined {
    return this.intents.scopeOf(serverKey, workspaceRoot);
  }

  /**
   * Forget an MCP server for one or more targets. With no targets given, every
   * target the server was recorded against in that scope is visited.
   *
   * The scope is `options.scope` when given. Otherwise every record this
   * workspace sees is dropped — the global one and this workspace's own — so a
   * bare uninstall leaves nothing that would make the gateway serve the server
   * here. An explicit workspace scope with no root throws
   * `McpIntentScopeError` before anything is saved.
   *
   * No config file is edited. A target this workspace never recorded the key
   * for fails with copy that says so: the entry, if any, is the user's own,
   * in a file Ptah does not edit (decision D2).
   *
   * The stored values of an imported server are deleted with its record, and
   * before it: when they cannot be deleted the record stays, so the user can
   * try again instead of leaving a credential nothing lists any more.
   *
   * The records are dropped one by one, and the first failure stops the rest.
   * A target only a dropped record held then succeeds; a target that a record
   * still holds reports the failure.
   */
  async uninstall(
    serverKey: string,
    targets?: McpInstallTarget[],
    workspaceRoot?: string,
    options: McpUninstallOptions = {},
  ): Promise<McpInstallResult[]> {
    const scopes = this.uninstallScopes(serverKey, workspaceRoot, options);
    const held = scopes.map((scope) =>
      this.intents.targetsIn(serverKey, scope, workspaceRoot),
    );
    const recordedTargets = new Set(held.flat());
    const requested =
      targets !== undefined && targets.length > 0
        ? targets
        : [...recordedTargets];
    const visited = requested.length > 0 ? requested : ALL_TARGETS;

    const { dropped, failure } = await this.dropRecords(
      serverKey,
      scopes,
      targets,
      workspaceRoot,
    );
    // Nothing dropped: the whole request failed. Otherwise only the targets
    // of the records that are still there did.
    const kept = new Set(dropped === 0 ? visited : held.slice(dropped).flat());
    return visited.map((target) => {
      if (failure !== undefined && kept.has(target)) {
        return notSaved(target, failure);
      }
      return recordedTargets.has(target)
        ? recorded(target)
        : notRecorded(target, serverKey);
    });
  }

  /**
   * Drop the records of `scopes` in order, up to the first one that fails.
   * Whatever ends the loop, a running session hears about a dropped record.
   */
  private async dropRecords(
    serverKey: string,
    scopes: readonly CapabilityScope[],
    targets: McpInstallTarget[] | undefined,
    workspaceRoot: string | undefined,
  ): Promise<{ dropped: number; failure?: IntentFailureCode }> {
    let dropped = 0;
    try {
      for (const scope of scopes) {
        let undoRelease: (() => Promise<void>) | undefined;
        try {
          undoRelease = await this.releaseSecrets(
            serverKey,
            scope,
            targets,
            workspaceRoot,
          );
        } catch (error: unknown) {
          // degradation-audit: reported - logged here, and every target of the
          // record reports that the change was not saved.
          this.options.warn?.(
            '[mcp-install] The stored secret of an MCP server was not deleted',
            { serverKey, scope, errorName: errorName(error) },
          );
          return { dropped, failure: 'intent-not-saved' };
        }
        try {
          this.intents.forget(serverKey, { scope, workspaceRoot, targets });
        } catch (error: unknown) {
          await this.undoSecretChange(serverKey, undoRelease);
          if (!(error instanceof McpIntentPersistError)) throw error;
          return { dropped, failure: this.intentFailure(serverKey, error) };
        }
        dropped += 1;
      }
      return { dropped };
    } finally {
      if (dropped > 0) this.options.onIntentsChanged?.();
    }
  }

  /**
   * Delete the stored secrets of one record when the uninstall removes the
   * whole record; a record that keeps a target keeps them. Returns the undo.
   *
   * @throws when the secrets of a server that uses them cannot be deleted. A
   *   server that names no stored secret is not held back by a broken store.
   */
  private async releaseSecrets(
    serverKey: string,
    scope: CapabilityScope,
    targets: readonly McpInstallTarget[] | undefined,
    workspaceRoot: string | undefined,
  ): Promise<(() => Promise<void>) | undefined> {
    const { secrets } = this.options;
    if (secrets === undefined) return undefined;
    const held = this.intents.targetsIn(serverKey, scope, workspaceRoot);
    const dropsRecord =
      held.length > 0 &&
      (targets === undefined ||
        targets.length === 0 ||
        held.every((target) => targets.includes(target)));
    if (!dropsRecord) return undefined;
    try {
      return await secrets.release(
        serverKey,
        scope,
        scope === 'workspace' && workspaceRoot !== undefined
          ? mcpIntentWorkspaceKey(workspaceRoot)
          : undefined,
      );
    } catch (error: unknown) {
      if (this.usesStoredSecrets(serverKey, workspaceRoot)) throw error;
      // This server names no stored secret, so its uninstall goes on.
      this.options.warn?.(
        '[mcp-install] The secret slot of an MCP server could not be cleared',
        { serverKey, scope, errorName: errorName(error) },
      );
      return undefined;
    }
  }

  /** Whether a record of this key names a stored secret. */
  private usesStoredSecrets(
    serverKey: string,
    workspaceRoot: string | undefined,
  ): boolean {
    return this.intents
      .listFor(workspaceRoot ?? '')
      .some(
        (intent) =>
          intent.serverKey === serverKey &&
          mcpSecretReferences(intent.config).length > 0,
      );
  }

  /** Put stored secrets back after the record change they belong to failed. */
  private async undoSecretChange(
    serverKey: string,
    undo: (() => Promise<void>) | undefined,
  ): Promise<void> {
    try {
      await undo?.();
    } catch (error: unknown) {
      // degradation-audit: reported - logged here. The record then names a
      // value that is gone, so the gateway does not serve it (fails closed).
      this.options.warn?.(
        '[mcp-install] The stored secret of an MCP server could not be restored',
        { serverKey, errorName: errorName(error) },
      );
    }
  }

  /** The records an uninstall drops; see {@link uninstall}. */
  private uninstallScopes(
    serverKey: string,
    workspaceRoot: string | undefined,
    options: McpUninstallOptions,
  ): CapabilityScope[] {
    if (options.scope !== undefined) return [options.scope];
    const scopes: CapabilityScope[] = [];
    if (this.intents.targetsIn(serverKey, 'global').length > 0) {
      scopes.push('global');
    }
    if (
      this.intents.targetsIn(serverKey, 'workspace', workspaceRoot).length > 0
    ) {
      scopes.push('workspace');
    }
    return scopes;
  }

  /**
   * Every MCP server this machine has, from all four disk/manifest sources,
   * each row flagged with where it came from, which scope declared it and how
   * it can be removed.
   *
   * A display list: a config file that cannot be read contributes no rows
   * here. The capability resolver reads the same inventory through
   * {@link listDeclarations}, where that failure is reported instead.
   */
  async listInstalled(workspaceRoot?: string): Promise<InstalledMcpServer[]> {
    const { inventory } = await this.readInventory(workspaceRoot);
    return this.dedupeDeclarations(inventory.declarations);
  }

  /**
   * {@link listInstalled} for a caller that must not mistake an unreadable
   * intent file for "no Ptah servers": the answer comes from the reads that
   * built this inventory, so a file that breaks midway is still reported.
   *
   * @throws `McpIntentPersistError` when an intent read of this call failed.
   */
  async listInstalledStrict(
    workspaceRoot?: string,
  ): Promise<InstalledMcpServer[]> {
    const { inventory, intentFailure } =
      await this.readInventory(workspaceRoot);
    if (intentFailure !== undefined) throw intentFailure;
    return this.dedupeDeclarations(inventory.declarations);
  }

  private dedupeDeclarations(
    declarations: readonly InstalledMcpServer[],
  ): InstalledMcpServer[] {
    // Identity is (origin, configPath, serverKey, scope, target). NOT the key
    // alone: one server installed to five targets is five real rows in five
    // real files, and that is exactly how the Installed tab groups them
    // today. The target matters for intent rows, which share one store file.
    const seen = new Set<string>();
    const deduped: InstalledMcpServer[] = [];
    for (const row of declarations) {
      const identity = JSON.stringify([
        row.origin,
        row.configPath,
        row.serverKey,
        row.scope,
        row.target ?? null,
      ]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      deduped.push(row);
    }
    return deduped;
  }

  /**
   * The ONE declaration inventory (TASK_2026_560, C4): every row from the four
   * sources with its `scope`, plus the read status of every harness config
   * file.
   *
   * Both `listInstalled` and the capability resolver read it, so the
   * Installed tab and the session policy can never disagree about what is
   * declared. The harness files are read through the facets' status-bearing
   * `inspect`, so a file that exists but cannot be read is `error` in
   * `sourceStatus` rather than silently "declares nothing"; the resolver turns
   * that into an unverified policy. Never rejects.
   */
  async listDeclarations(
    workspaceRoot?: string,
  ): Promise<McpDeclarationInventory> {
    return (await this.readInventory(workspaceRoot)).inventory;
  }

  /** The inventory, plus the intent read failure it degraded around. */
  private async readInventory(workspaceRoot?: string): Promise<{
    inventory: McpDeclarationInventory;
    intentFailure?: McpIntentPersistError;
  }> {
    let intentFailure: McpIntentPersistError | undefined;
    const onIntentFailure = (error: McpIntentPersistError): void => {
      intentFailure = error;
    };
    const harness = await this.harnessConfigRows(
      onIntentFailure,
      workspaceRoot,
    );
    const declarations = [
      ...this.intentRows(onIntentFailure, workspaceRoot),
      ...harness.rows,
      ...this.claudeUserRows(workspaceRoot),
      ...this.oauthRows(),
    ].map((row) => ({
      ...row,
      // An intent row carries the scope it was recorded in; every other
      // source is classified by where it was read from.
      scope:
        row.scope ??
        classifyMcpScope({
          origin: row.origin,
          ...(row.target === undefined ? {} : { target: row.target }),
        }),
    }));
    return {
      inventory: { declarations, sourceStatus: harness.sourceStatus },
      ...(intentFailure === undefined ? {} : { intentFailure }),
    };
  }

  /** Absolute config path for a target, or `null` when it cannot be resolved. */
  getConfigPath(
    target: McpInstallTarget,
    workspaceRoot?: string,
  ): string | null {
    const facet = this.facets.get(target);
    if (facet === undefined) return null;
    try {
      return facet.configPath(workspaceRoot ?? '');
      // degradation-audit: optional-capability - per the doc comment on this
      // method, an unresolvable config path is the documented null return, not
      // a hidden failure.
    } catch {
      return null;
    }
  }

  /**
   * The harness MCP config files, read (never written) in parallel through
   * `inspect`, with each file's read status.
   */
  private async harnessConfigRows(
    onIntentFailure: (error: McpIntentPersistError) => void,
    workspaceRoot?: string,
  ): Promise<{
    rows: InstalledMcpServer[];
    sourceStatus: McpDeclarationSourceStatus[];
  }> {
    const root = workspaceRoot ?? '';
    const reads = await Promise.all(
      [...this.facets].map(async ([target, facet]) => ({
        target,
        configPath: facet.configPath(root),
        inspection: await facet.inspect(root),
      })),
    );

    const rows: InstalledMcpServer[] = [];
    const sourceStatus: McpDeclarationSourceStatus[] = [];
    const hasIntent = this.intentOwnership(onIntentFailure);
    for (const { target, configPath, inspection } of reads) {
      // No resolvable file (a workspace-scoped target with no workspace)
      // declares nothing, and that is a fact, not a failure.
      if (configPath === null) continue;
      sourceStatus.push({
        target,
        path: configPath,
        status: inspection.status,
        ...(inspection.error === undefined ? {} : { error: inspection.error }),
      });

      for (const [serverKey, config] of inspection.servers) {
        const managedByPtah = hasIntent(serverKey);
        rows.push({
          serverKey,
          target,
          configPath,
          config,
          managedByPtah,
          origin: 'harness-config',
          originLabel: ORIGIN_LABELS['harness-config'],
          // An active intent lets Ptah remove the server by forgetting its
          // intent. Without one, the row shows how to edit the file by hand.
          ...(managedByPtah
            ? { removal: 'ptah-managed' as const }
            : {
                removal: 'none' as const,
                removalBlockedReason: unownedConfigRemovalReason(
                  serverKey,
                  configPath,
                ),
              }),
        });
      }
    }
    return { rows, sourceStatus };
  }

  /**
   * Whether Ptah holds an intent for a key. An unreadable intent file answers
   * `false` for every key and is logged once, so the harness declarations and
   * the capability policy built on them do not depend on Ptah's own record.
   */
  private intentOwnership(
    onIntentFailure: (error: McpIntentPersistError) => void,
  ): (serverKey: string) => boolean {
    let unreadable = false;
    return (serverKey) => {
      if (unreadable) return false;
      try {
        return this.intents.has(serverKey);
      } catch (error: unknown) {
        if (!(error instanceof McpIntentPersistError)) throw error;
        // Logged here; `listInstalledStrict` rethrows it to its caller.
        unreadable = true;
        onIntentFailure(error);
        this.options.warn?.(
          '[mcp-install] The MCP intent store could not be read',
          causeDetail(error),
        );
        return false;
      }
    };
  }

  /**
   * The servers installed through Ptah (`~/.ptah/mcp-installed.json`) that
   * apply here: the global record, this workspace's own and, in a linked git
   * worktree, the main checkout's workspace record, one row per recorded
   * target. No config file carries them; the gateway serves them all, so
   * without these rows an install would never show on the Installed tab.
   * A global or own-workspace row is removed by forgetting its intent
   * (`ptah-managed`); a main-checkout row is removed from the main checkout.
   */
  private intentRows(
    onIntentFailure: (error: McpIntentPersistError) => void,
    workspaceRoot?: string,
  ): InstalledMcpServer[] {
    try {
      return this.readIntentRows(workspaceRoot ?? '');
    } catch (error: unknown) {
      // degradation-audit: optional-capability - an unreadable intent file
      // costs the Ptah rows (logged); the inventory keeps every other source,
      // and the gateway reports the same file as unreadable on its own path.
      if (error instanceof McpIntentPersistError) onIntentFailure(error);
      this.options.warn?.(
        '[mcp-install] The MCP intent store could not be read',
        causeDetail(error),
      );
      return [];
    }
  }

  /** {@link intentRows} without the read guard. Throws what the store throws. */
  private readIntentRows(root: string): InstalledMcpServer[] {
    // `listFor('')` is the global record alone.
    const rows = this.intents
      .listFor('')
      .flatMap((intent) =>
        this.intentRowsFor(intent, intent.targets, { scope: 'global' }),
      );
    if (root.trim() === '') return rows;
    rows.push(...this.workspaceIntentRows(root));

    // A linked worktree also gets its main checkout's workspace intents, as
    // in `GatewayServerSources.resolve`. They are not this workspace's own
    // record, so an uninstall here cannot drop them.
    const main = this.mainCheckoutOf(root);
    if (main !== null) rows.push(...this.workspaceIntentRows(root, main));
    return rows;
  }

  /**
   * One row per target of each server `recordRoot`'s workspace record lists.
   * `recordRoot` differs from `root` only for a worktree's main checkout.
   */
  private workspaceIntentRows(
    root: string,
    recordRoot: string = root,
  ): InstalledMcpServer[] {
    // `listFor(recordRoot)` merges in that workspace's record, whose config
    // is the one that lists the workspace record's targets.
    const applying = this.intents.listFor(recordRoot);
    const rows: InstalledMcpServer[] = [];
    for (const serverKey of new Set(applying.map((i) => i.serverKey))) {
      const local = this.intents.targetsIn(serverKey, 'workspace', recordRoot);
      if (local.length === 0) continue;
      const intent = applying.find(
        (candidate) =>
          candidate.serverKey === serverKey &&
          candidate.targets.some((target) => local.includes(target)),
      );
      if (intent === undefined) continue;
      rows.push(
        ...this.intentRowsFor(intent, local, {
          scope: 'workspace',
          ...(recordRoot === root ? {} : { mainCheckout: recordRoot }),
        }),
      );
    }
    return rows;
  }

  private intentRowsFor(
    intent: HarnessMcpIntent,
    targets: readonly McpInstallTarget[],
    where: { scope: CapabilityScope; mainCheckout?: string },
  ): InstalledMcpServer[] {
    const { serverKey, config } = intent;
    const removal =
      where.mainCheckout === undefined
        ? { removal: 'ptah-managed' as const }
        : {
            removal: 'none' as const,
            removalBlockedReason: mainCheckoutRemovalReason(
              serverKey,
              where.mainCheckout,
            ),
          };
    // #1506, #1569: a row that carries a decision record feeds the approval
    // prompt, which shows environment NAMES, header NAMES and referenced
    // variable NAMES. Keep the keys, drop the values, so no value crosses the
    // RPC boundary. The fingerprint and the variable names are computed HERE,
    // because the renderer no longer holds the values they read.
    const approvalRow =
      intent.approval === undefined
        ? {}
        : {
            approval: intent.approval,
            approvalFingerprint: mcpApprovalFingerprint(config),
            ...(config.type === 'stdio'
              ? {}
              : { approvalVariables: mcpApprovalVariables(config) }),
            ...(where.mainCheckout === undefined
              ? {}
              : {
                  approvalBlockedReason: mainCheckoutApprovalReason(
                    serverKey,
                    where.mainCheckout,
                  ),
                }),
          };
    const rowConfig =
      intent.approval === undefined ? config : withoutSecretValues(config);
    return targets.map((target) => ({
      serverKey,
      target,
      configPath: this.intents.filePath,
      config: rowConfig,
      managedByPtah: true,
      origin: 'ptah-intent' as const,
      originLabel: ORIGIN_LABELS['ptah-intent'],
      ...removal,
      scope: where.scope,
      // #1506: present only while the stdio command waits for the user or is
      // blocked, so the Installed tab can prompt for it.
      ...approvalRow,
    }));
  }

  /** The main checkout of a linked worktree `root`, or `null`. */
  private mainCheckoutOf(root: string): string | null {
    const main = (this.options.mainCheckoutRoot ?? worktreeMainRoot)(root);
    return main === null || main === root ? null : main;
  }

  /** `~/.claude.json`, user scope and this workspace's project scope. */
  private claudeUserRows(workspaceRoot?: string): InstalledMcpServer[] {
    return readClaudeUserMcpServers(
      workspaceRoot,
      this.options.homeDir === undefined
        ? {}
        : { homeDir: this.options.homeDir },
    ).map((entry) => {
      const fixCommand = claudeUserRemovalCommand(entry.serverKey, entry.scope);
      return {
        serverKey: entry.serverKey,
        configPath: entry.configPath,
        config: entry.config,
        managedByPtah: false,
        origin: 'claude-user' as const,
        originLabel: ORIGIN_LABELS['claude-user'],
        // Read-only by design: this file belongs to the `claude` CLI and
        // carries far more than MCP servers, so Ptah never writes it.
        removal: 'none' as const,
        removalBlockedReason: claudeUserRemovalReason(
          entry.serverKey,
          entry.scope,
          entry.configPath,
        ),
        // Absent, not empty, when the key cannot be written safely: the UI
        // then shows the reason with no copy button.
        ...(fixCommand === null ? {} : { removalFixCommand: fixCommand }),
      };
    });
  }

  /** `~/.ptah/mcp-oauth-installed.json`, when the caller supplied its store. */
  private oauthRows(): InstalledMcpServer[] {
    const reader = this.options.oauth;
    if (reader === undefined) return [];

    let records: McpOAuthConnectedRecord[];
    try {
      records = reader.list();
    } catch {
      // degradation-audit: optional-capability - the OAuth rows are one of
      // several sources the Installed tab concatenates, so an unreadable
      // store costs that section and leaves every other source rendered.
      return [];
    }

    return records.map((record) => ({
      serverKey: record.serverKey,
      configPath: reader.filePath,
      // SECURITY: the server URL is non-secret; the tokens are in the
      // encrypted store and never cross this boundary.
      config: { type: 'http' as const, url: record.serverUrl },
      managedByPtah: true,
      origin: 'oauth' as const,
      originLabel: ORIGIN_LABELS.oauth,
      removal: 'oauth' as const,
    }));
  }

  /** Log an intent change that was not saved, and the code its targets report. */
  private intentFailure(
    serverKey: string,
    error: McpIntentPersistError,
  ): IntentFailureCode {
    this.options.warn?.('[mcp-install] The MCP intent change was not saved', {
      serverKey,
      ...causeDetail(error),
      code: error.code,
    });
    return error.code === 'read-failed'
      ? 'intent-unreadable'
      : 'intent-not-saved';
  }
}

/** Why an intent change was not saved. */
type IntentFailureCode = 'intent-unreadable' | 'intent-not-saved';

/** A target whose intent change was not saved, in fixed copy. */
function notSaved(
  target: McpInstallTarget,
  code: IntentFailureCode,
): McpInstallResult {
  return {
    target,
    configPath: '',
    success: false,
    code,
    error: MCP_INSTALL_RESULT_COPY[code],
  };
}

/** The class of a caught value: all a secret store failure may log. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * A target whose intent change was saved. `configPath` is empty: no config
 * file was written, the gateway serves the intent — unless the stdio command
 * waits for the user or the user blocked it (#1506), which `awaitingApproval`
 * and `approvalBlocked` report separately. A blocked command must not tell the
 * user again to allow it: the user already refused this exact command.
 */
function recorded(
  target: McpInstallTarget,
  approvalState?: McpStdioApprovalState,
): McpInstallResult {
  const flag =
    approvalState === 'pending'
      ? { awaitingApproval: true as const }
      : approvalState === 'denied'
        ? { approvalBlocked: true as const }
        : {};
  return {
    target,
    configPath: '',
    success: true,
    ...flag,
  };
}

/**
 * A target this workspace never recorded `serverKey` for. Whatever entry
 * carries the key is the user's own, and Ptah does not edit config files.
 */
function notRecorded(
  target: McpInstallTarget,
  serverKey: string,
): McpInstallResult {
  return {
    target,
    configPath: '',
    success: false,
    error: notRecordedCopy(serverKey),
  };
}

/** Why an unrecorded key cannot be uninstalled here, and what removes it. */
function notRecordedCopy(serverKey: string): string {
  return (
    `"${serverKey}" was not installed by Ptah for this workspace, so there ` +
    'is nothing to uninstall. Ptah does not edit MCP config files: remove ' +
    'an entry you added yourself from the file that declares it.'
  );
}

/**
 * Why a harness config row Ptah never recorded has no removal path here
 * (decision D2): the file is the user's, and Ptah no longer edits it.
 */
function unownedConfigRemovalReason(
  serverKey: string,
  configPath: string,
): string {
  return (
    `"${serverKey}" is declared in ${configPath}, which Ptah did not write. ` +
    'Ptah does not edit MCP config files: remove the entry from that file ' +
    'by hand.'
  );
}

/** Why a main-checkout intent row has no removal path in a linked worktree. */
function mainCheckoutRemovalReason(
  serverKey: string,
  mainCheckout: string,
): string {
  return (
    `"${serverKey}" was installed through Ptah for the main checkout ` +
    `${mainCheckout}, and this worktree uses it from there. Open that folder ` +
    'in Ptah to remove it.'
  );
}

/**
 * Why a main-checkout intent row takes no decision in a linked worktree
 * (#1506). `setStdioApproval` addresses the bucket of the OPEN workspace, so a
 * decision made here would not find the main checkout's record.
 */
function mainCheckoutApprovalReason(
  serverKey: string,
  mainCheckout: string,
): string {
  return (
    `"${serverKey}" was recorded for the main checkout ${mainCheckout}. ` +
    'Open that folder in Ptah to allow or block it.'
  );
}

/**
 * The same config with every environment VALUE (#1506) and header VALUE
 * (#1569) emptied, keys in place.
 *
 * A value decides what the command does as surely as an argument does, and a
 * header value decides what the recipient receives. The approval prompt shows
 * names only. Dropping the values here means no value reaches the RPC result,
 * the renderer, or a renderer log. The URL stays as recorded: the prompt has
 * to show the address, and it holds `${VAR}` references, never their values.
 *
 * The rule itself lives in `@ptah-extension/shared` (`maskMcpSecretValues`),
 * because the Marketplace import reports the same configs under the same
 * contract.
 */
function withoutSecretValues(config: McpServerConfig): McpServerConfig {
  return maskMcpSecretValues(config);
}

/**
 * The `claude mcp remove` scope flag for a `~/.claude.json` entry. One place,
 * so the prose reason and the copyable command cannot disagree about scope.
 */
function claudeUserScopeFlag(scope: ClaudeUserMcpScope): string {
  return scope === 'user' ? ' --scope user' : '';
}

/** Why a `~/.claude.json` row has no removal path here, and what does. */
function claudeUserRemovalReason(
  serverKey: string,
  scope: ClaudeUserMcpScope,
  configPath: string,
): string {
  return (
    `"${serverKey}" is declared in ${configPath}, which belongs to the Claude ` +
    `CLI — Ptah reads it and never writes it. Remove it with ` +
    `\`claude mcp remove ${serverKey}${claudeUserScopeFlag(scope)}\`.`
  );
}

/**
 * The copyable command that removes a `~/.claude.json` entry, or `null` when
 * the key cannot be put on a command line safely.
 */
function claudeUserRemovalCommand(
  serverKey: string,
  scope: ClaudeUserMcpScope,
): string | null {
  const arg = shellSafeArgument(serverKey);
  return arg === null
    ? null
    : `claude mcp remove ${arg}${claudeUserScopeFlag(scope)}`;
}

/** Characters that need no quoting in bash, zsh, PowerShell or cmd. */
const SHELL_BARE_ARGUMENT = /^[A-Za-z0-9_][A-Za-z0-9_./:+=-]*$/;

/**
 * Characters double quotes do NOT neutralise in at least one shell the user
 * may paste into: `"` ends the quote everywhere; `$` and `` ` `` expand inside
 * double quotes in bash, zsh and PowerShell; `\` escapes in bash and zsh; `!`
 * is history expansion in interactive bash; `%` expands `%VAR%` in cmd.
 */
const SHELL_UNQUOTABLE_PRINTABLE = new Set(['"', '$', '`', '\\', '!', '%']);

/**
 * Whether double quotes cannot make `value` safe. Besides the printable set
 * above, C0 and C1 control characters (newline, tab, escape…) and the Unicode
 * line and paragraph separators would split the pasted line, trigger shell
 * completion or hide what is actually being run.
 */
function hasUnquotableCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
    if (code === 0x2028 || code === 0x2029) return true;
    if (SHELL_UNQUOTABLE_PRINTABLE.has(char)) return true;
  }
  return false;
}

/**
 * A server key as one shell argument that means the same thing in every shell
 * the user is likely to paste it into, or `null` when no such spelling exists.
 *
 * Keys come from JSON object keys in a file another tool writes, so they can
 * hold anything. A plain key is passed bare; whitespace or any other shell
 * metacharacter (`;`, `&`, `|`, `<`, `(`, `*`, `#`, `~`, `,`, `@`…) is wrapped
 * in double quotes, inside which all of those are literal. A key double quotes
 * cannot protect gets no command at all, because a copy button that pastes
 * something other than what it shows is worse than no button. So does a key
 * starting with `-`: quoting does not stop `claude` reading it as an option.
 */
function shellSafeArgument(value: string): string | null {
  if (value === '' || value.startsWith('-')) return null;
  if (SHELL_BARE_ARGUMENT.test(value)) return value;
  if (hasUnquotableCharacter(value)) return null;
  return `"${value}"`;
}
