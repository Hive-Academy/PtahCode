/**
 * The Marketplace import of MCP servers from other CLIs (issue #1503, Phase 1).
 *
 * ## What an import is
 *
 * The user ticks servers the scanner found in their CLIs' own config files and
 * presses Import. Each one becomes an ordinary Ptah install intent in
 * `~/.ptah/mcp-installed.json` (global or workspace scope), so the `ptah` MCP
 * gateway serves it to main chat, cron runs and every CLI lane at once. No
 * native CLI config is read for writing, ever: the scanner only opens files
 * for reading and this service writes the Ptah intent store and the secret
 * store.
 *
 * The intent is recorded with `provenance: 'user'`: the click IS the user's
 * approval, so an imported stdio command is served at once instead of waiting
 * in the pending list an agent-recorded one lands in (#1506).
 *
 * ## Secrets
 *
 * A header or environment value that is a literal credential is moved to the
 * encrypted secret store and replaced by a `ptah-secret:<kind>.<name>`
 * reference (`extractMcpSecrets`), so the plaintext intent file never holds it.
 * The gateway resolves the references when it serves that intent.
 *
 * ## Re-scan, not two-way sync
 *
 * A candidate's state is computed against Ptah's own intent records:
 * `imported` (the same server is already recorded), `changed` (the same key is
 * recorded with a different config) or `new`. A second Import therefore reports
 * `imported`/`unchanged`, never a duplicate record: `McpIntentStore.record`
 * merges targets within a scope and keys the entry by server key.
 */

import {
  McpIntentPersistError,
  mcpIntentWorkspaceKey,
  type HarnessMcpIntent,
  type McpIntentStore,
} from '@ptah-extension/harness-sync';
import {
  MCP_DIRECTORY_CALL_FAILURE_COPY,
  MCP_IMPORT_CALL_FAILURE_COPY,
  MCP_IMPORT_ENTRY_CHANGED_COPY,
  MCP_IMPORT_ENTRY_FAILURE_COPY,
  MCP_IMPORT_PROVIDER_TARGETS,
  MCP_IMPORT_UNRESOLVED_SECRET_COPY,
  maskMcpSecretValues,
  type CapabilityScope,
  type McpImportCandidate,
  type McpImportCandidateState,
  type McpImportEntryResult,
  type McpImportProviderId,
  type McpImportScanResult,
  type McpImportServersParams,
  type McpImportServersResult,
  type McpServerConfig,
} from '@ptah-extension/shared';
import { normalizeMcpUrl } from '../gateway/mcp-url-normalize';
import {
  extractMcpSecrets,
  isEmptyEnvelope,
  McpImportSecretStore,
  McpImportSecretUnavailableError,
  mergeMcpImportEnvelopes,
  resolveMcpSecretReferences,
  type McpImportSecretEnvelope,
} from '../mcp-import-secrets';
import {
  cliMcpEntryOfId,
  CliMcpConfigScanner,
  type ScannedCliMcpServer,
} from './cli-mcp-config.scanner';

/**
 * One server Ptah already declares, for the duplicate badge. The installed
 * inventory's shape is wider; only these two fields matter here.
 */
export interface McpImportDeclaration {
  readonly serverKey: string;
  readonly config: McpServerConfig;
}

export interface McpImportServiceOptions {
  /** The same store the gateway reads. */
  readonly intents: McpIntentStore;
  /** Built per call from the open workspace unless a spec supplies one. */
  readonly scannerFor?: (workspaceRoot: string) => CliMcpConfigScanner;
  readonly secrets?: McpImportSecretStore;
  /**
   * Everything Ptah already lists (installed rows), read for the duplicate
   * badge. A failure costs the badge only, never the scan.
   */
  readonly declarations?: () => Promise<readonly McpImportDeclaration[]>;
  /** Called after an intent change, so a running session hears it at once. */
  readonly onIntentsChanged?: () => void;
  readonly warn?: (message: string, detail?: unknown) => void;
}

/** A workspace-scoped import with no open folder. */
export class McpImportWorkspaceError extends Error {
  constructor() {
    super(MCP_IMPORT_CALL_FAILURE_COPY.noWorkspace);
    this.name = 'McpImportWorkspaceError';
  }
}

/** One scan, with the unmasked servers kept backend-side. */
interface DetailedScan {
  readonly result: McpImportScanResult;
  readonly raw: ReadonlyMap<string, ScannedCliMcpServer>;
}

export class McpImportService {
  constructor(private readonly options: McpImportServiceOptions) {}

  /** Read every CLI config and report what could be imported. */
  async scan(workspaceRoot = ''): Promise<McpImportScanResult> {
    return (await this.buildScan(workspaceRoot)).result;
  }

  /**
   * Import the ticked servers as Ptah intents.
   *
   * The ids are re-resolved against a fresh scan, so the renderer can never
   * substitute one server's config for another's. An id is bound to the
   * definition the user reviewed: when the source declares something else by
   * now, the entry is reported as `changed` and nothing is written for it.
   *
   * Entries are independent: whatever fails for one is that entry's `failed`
   * result, and the others go on.
   *
   * @throws {@link McpImportWorkspaceError} for a workspace import with no
   *   open folder, before anything is read or written.
   */
  async import(
    params: McpImportServersParams,
    workspaceRoot = '',
  ): Promise<McpImportServersResult> {
    const scope = params.scope;
    const root = workspaceRoot.trim();
    if (scope === 'workspace' && root === '') {
      throw new McpImportWorkspaceError();
    }
    const { result, raw } = await this.buildScan(root);
    const candidates = new Map(result.servers.map((row) => [row.id, row]));
    const results: McpImportEntryResult[] = [];
    for (const id of new Set(params.ids)) {
      const scanned = raw.get(id);
      const candidate = candidates.get(id);
      if (scanned === undefined || candidate === undefined) {
        results.push({
          id,
          serverKey: currentServerKey(id, raw.values()),
          status: 'changed',
          error: MCP_IMPORT_ENTRY_CHANGED_COPY,
        });
        continue;
      }
      results.push(await this.importOne(id, scanned, candidate, scope, root));
    }
    const count = (status: McpImportEntryResult['status']): number =>
      results.filter((row) => row.status === status).length;
    return {
      results,
      imported: count('imported'),
      updated: count('updated'),
      unchanged: count('unchanged'),
      failed: count('failed'),
      changed: count('changed'),
    };
  }

  private async importOne(
    id: string,
    scanned: ScannedCliMcpServer,
    candidate: McpImportCandidate,
    scope: CapabilityScope,
    workspaceRoot: string,
  ): Promise<McpImportEntryResult> {
    if (candidate.blockers.length > 0) {
      return {
        id,
        serverKey: scanned.serverKey,
        status: 'failed',
        error: candidate.blockers[0].message,
      };
    }
    if (candidate.state === 'imported') {
      return { id, serverKey: scanned.serverKey, status: 'unchanged' };
    }

    let serverKey = scanned.serverKey;
    const workspaceKey =
      scope === 'workspace' ? mcpIntentWorkspaceKey(workspaceRoot) : undefined;
    const { config, secrets } = extractMcpSecrets(scanned.config);
    const store = this.options.secrets;
    // What the slot held before this entry, so a failed intent write can put
    // the previous credentials back: the intent file is unchanged then, and it
    // must keep resolving to the values it names.
    let previous: McpImportSecretEnvelope | undefined;
    let wroteEnvelope = false;
    try {
      // The scan's state is a snapshot: an earlier entry of THIS call may have
      // recorded the same server under another key since. Re-read the store and
      // compare RESOLVED configs (a recorded one holds secret references), so
      // a batch with two copies of one server records it once.
      const identity = endpointIdentity(scanned.config);
      if (identity !== null) {
        for (const intent of this.options.intents.listFor(workspaceRoot)) {
          if (endpointIdentity(intent.config) !== identity) continue;
          if (configsEqual(await this.resolvedConfig(intent), scanned.config)) {
            return { id, serverKey: intent.serverKey, status: 'unchanged' };
          }
        }
      }
      serverKey = this.serverKeyFor(scanned, workspaceRoot);

      let merged: McpImportSecretEnvelope = secrets;
      if (store === undefined) {
        if (!isEmptyEnvelope(secrets)) {
          throw new McpImportSecretUnavailableError();
        }
      } else {
        // The exact slot, not the merged view: the global envelope is not
        // copied into the workspace one.
        previous = await store.readExact(serverKey, scope, workspaceKey);
        merged = mergeMcpImportEnvelopes(previous, secrets);
      }
      // Every reference the intent will carry must resolve from what the
      // gateway will read after this write (global over the new local).
      // Otherwise the gateway skips the server while this reports a success
      // the user cannot use.
      const effective =
        store === undefined
          ? merged
          : mergeMcpImportEnvelopes(
              await store.read(serverKey, scope, workspaceKey),
              secrets,
            );
      if (resolveMcpSecretReferences(config, effective) === null) {
        return {
          id,
          serverKey,
          status: 'failed',
          error: MCP_IMPORT_UNRESOLVED_SECRET_COPY,
        };
      }
      if (store !== undefined) {
        await store.write(serverKey, merged, scope, workspaceKey);
        wroteEnvelope = true;
      }
      this.options.intents.record({
        serverKey,
        registryName: importRegistryName(scanned.provider, scanned.serverKey),
        config,
        targets: [MCP_IMPORT_PROVIDER_TARGETS[scanned.provider]],
        scope,
        ...(scope === 'workspace' ? { workspaceRoot } : {}),
        // The user's click is the consent, so no approval record is written.
        provenance: 'user',
      });
    } catch (error: unknown) {
      if (wroteEnvelope && store !== undefined) {
        try {
          await store.write(serverKey, previous ?? {}, scope, workspaceKey);
        } catch {
          // degradation-audit: reported - logged below; there is no second
          // copy of the old value to try again with.
          this.options.warn?.(
            '[mcp-import] The previous secret envelope could not be restored',
            { serverKey },
          );
        }
      }
      if (error instanceof McpImportSecretUnavailableError) {
        return { id, serverKey, status: 'failed', error: error.message };
      }
      if (error instanceof McpIntentPersistError) {
        this.options.warn?.('[mcp-import] The import was not saved', {
          serverKey,
          code: error.code,
        });
        return {
          id,
          serverKey,
          status: 'failed',
          error: MCP_IMPORT_ENTRY_FAILURE_COPY,
        };
      }
      // One entry's unexpected failure must not discard the entries that
      // already succeeded: the batch reports it and goes on.
      this.options.warn?.('[mcp-import] An import entry failed', {
        serverKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        id,
        serverKey,
        status: 'failed',
        error: MCP_IMPORT_ENTRY_FAILURE_COPY,
      };
    }
    try {
      this.options.onIntentsChanged?.();
    } catch (error: unknown) {
      // degradation-audit: reported - logged here; the record is saved, so the
      // entry did succeed and a new session reads it.
      this.options.warn?.('[mcp-import] The gateway refresh failed', {
        serverKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return {
      id,
      serverKey,
      status: candidate.state === 'changed' ? 'updated' : 'imported',
    };
  }

  /**
   * The key to record under.
   *
   * A source imported before keeps the key that import allocated (found by the
   * registry name it wrote), so a re-scan of a changed config updates the same
   * record instead of allocating a second one. Otherwise the source's own
   * server key when it is free, when it already names the same endpoint, or
   * when the record is this workspace's to change. A key held by a DIFFERENT
   * server (another CLI's `github` is not this one) gets a provider suffix, so
   * the import never overwrites a server the user did not tick.
   */
  private serverKeyFor(
    scanned: ScannedCliMcpServer,
    workspaceRoot: string,
  ): string {
    const intents = this.options.intents.listFor(workspaceRoot);
    const associated = associatedIntents(intents, scanned)[0];
    if (associated !== undefined) return associated.serverKey;
    const identity = recordIdentity(scanned.config);
    const holder = intents.filter(
      (intent) => intent.serverKey === scanned.serverKey,
    );
    if (
      holder.length === 0 ||
      identity === null ||
      holder.some((intent) => recordIdentity(intent.config) === identity)
    ) {
      return scanned.serverKey;
    }
    const base = `${scanned.serverKey}-${scanned.provider}`;
    const taken = new Set(intents.map((intent) => intent.serverKey));
    if (!taken.has(base)) return base;
    for (let index = 2; ; index += 1) {
      const next = `${base}-${index}`;
      if (!taken.has(next)) return next;
    }
  }

  private async buildScan(workspaceRoot: string): Promise<DetailedScan> {
    const scanner = this.scannerFor(workspaceRoot);
    const scanned = await scanner.scan();

    let intents: HarnessMcpIntent[] = [];
    let intentError: string | undefined;
    try {
      intents = this.options.intents.listFor(workspaceRoot);
    } catch (error: unknown) {
      if (!(error instanceof McpIntentPersistError)) throw error;
      intentError = MCP_DIRECTORY_CALL_FAILURE_COPY['intent-unreadable'];
      this.options.warn?.(
        '[mcp-import] The MCP intent store could not be read',
        {
          code: error.code,
        },
      );
    }

    let declarations: readonly McpImportDeclaration[];
    try {
      declarations = (await this.options.declarations?.()) ?? [];
    } catch {
      // degradation-audit: optional-capability - the duplicate badge is a hint
      // on a list that is still useful without it, and the import itself
      // re-checks for duplicates against the intent store.
      declarations = [];
    }

    const servers: McpImportCandidate[] = [];
    for (const server of scanned.servers) {
      servers.push(await this.toCandidate(server, intents, declarations));
    }
    return {
      raw: new Map(scanned.servers.map((server) => [server.id, server])),
      result: {
        sources: scanned.sources,
        servers,
        empty:
          scanned.servers.length === 0 &&
          scanned.sources.every((source) => source.status === 'missing'),
        ...(intentError === undefined ? {} : { error: intentError }),
      },
    };
  }

  private scannerFor(workspaceRoot: string): CliMcpConfigScanner {
    return (
      this.options.scannerFor?.(workspaceRoot) ??
      new CliMcpConfigScanner({ workspaceRoot })
    );
  }

  private async toCandidate(
    server: ScannedCliMcpServer,
    intents: readonly HarnessMcpIntent[],
    declarations: readonly McpImportDeclaration[],
  ): Promise<McpImportCandidate> {
    const identity = endpointIdentity(server.config);
    const recordId = recordIdentity(server.config);
    const associated = associatedIntents(intents, server);
    let state: McpImportCandidateState = 'new';
    if (associated.length > 0) {
      // This exact source was imported before: compare its resolved records,
      // so a rotated secret reads as a change and a new argument list updates
      // the same key instead of allocating another one.
      state = await this.recordedState(associated, server);
    } else {
      const sameKey = intents.filter(
        (intent) => intent.serverKey === server.serverKey,
      );
      const held = sameKey.some(
        (intent) => recordIdentity(intent.config) === recordId,
      );
      if (held) {
        state = await this.recordedState(sameKey, server);
      } else if (
        identity !== null &&
        intents.some((intent) => endpointIdentity(intent.config) === identity)
      ) {
        // Served under another key already: importing a second copy would only
        // create a duplicate the gateway has to dedupe again.
        state = 'imported';
      }
    }

    const duplicatesOf = new Set<string>();
    if (identity !== null) {
      for (const declaration of declarations) {
        if (endpointIdentity(declaration.config) === identity) {
          duplicatesOf.add(declaration.serverKey);
        }
      }
    }
    return {
      id: server.id,
      serverKey: server.serverKey,
      provider: server.provider,
      sourceId: server.sourceId,
      configPath: server.configPath,
      transport: server.transport,
      // SECURITY: names only from here on.
      config: maskMcpSecretValues(server.config),
      state,
      duplicatesOf: [...duplicatesOf].sort(),
      blockers: server.blockers,
      selectable: server.blockers.length === 0 && state !== 'imported',
    };
  }

  /**
   * Whether one of `intents` already records exactly this server.
   *
   * A secret store that cannot be read costs this one row its comparison, not
   * the whole scan: `changed` keeps the row importable, and the import reports
   * its own failure for it when the store is still down.
   */
  private async recordedState(
    intents: readonly HarnessMcpIntent[],
    server: ScannedCliMcpServer,
  ): Promise<McpImportCandidateState> {
    try {
      const resolved = await Promise.all(
        intents.map((intent) => this.resolvedConfig(intent)),
      );
      return resolved.some((config) => configsEqual(config, server.config))
        ? 'imported'
        : 'changed';
    } catch (error: unknown) {
      // degradation-audit: reported - logged here; see the method note.
      this.options.warn?.('[mcp-import] A stored secret could not be read', {
        serverKey: server.serverKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'changed';
    }
  }

  /**
   * The intent's config with its stored secrets resolved. A reference with no
   * stored value leaves the config as recorded.
   *
   * @throws when the secret store itself cannot be read.
   */
  private async resolvedConfig(
    intent: HarnessMcpIntent,
  ): Promise<McpServerConfig> {
    const store = this.options.secrets;
    if (store === undefined) return intent.config;
    const envelope = await store.read(
      intent.serverKey,
      intent.scope,
      intent.workspaceKey,
    );
    return resolveMcpSecretReferences(intent.config, envelope) ?? intent.config;
  }
}

/** The key a refused id's entry has now, or '' when the source lost it. */
function currentServerKey(
  id: string,
  servers: Iterable<ScannedCliMcpServer>,
): string {
  const entry = cliMcpEntryOfId(id);
  for (const server of servers) {
    if (cliMcpEntryOfId(server.id) === entry) return server.serverKey;
  }
  return '';
}

/** The registry name an import writes; it also links a source to its record. */
function importRegistryName(
  provider: McpImportProviderId,
  serverKey: string,
): string {
  return `cli-import/${provider}/${serverKey}`;
}

/** The intents an earlier import of this source recorded. */
function associatedIntents(
  intents: readonly HarnessMcpIntent[],
  server: ScannedCliMcpServer,
): HarnessMcpIntent[] {
  const name = importRegistryName(server.provider, server.serverKey);
  return intents.filter((intent) => intent.registryName === name);
}

/**
 * The endpoint a config names, for duplicate detection: URL, or command+args.
 *
 * This is the issue's own definition of "Ptah already has it", and it is
 * deliberately strict: a stdio server whose arguments changed is a different
 * request to show as a duplicate.
 */
export function endpointIdentity(config: McpServerConfig): string | null {
  if (config.type === 'stdio') {
    const command = config.command.trim();
    if (command === '') return null;
    return `stdio:${JSON.stringify([command, config.args ?? []])}`;
  }
  const url = normalizeMcpUrl(config.url);
  return url === null ? null : `url:${url}`;
}

/**
 * The server a record belongs to, for deciding whether an import UPDATES an
 * intent or needs a key of its own.
 *
 * Looser than {@link endpointIdentity} for stdio: the command, not its
 * arguments. A CLI entry whose args or environment changed is the same server
 * with a new version or setting, so Re-scan must report it `changed` and
 * Import must update it, not create `name-claude-2`. A different command or a
 * different URL is a different server that merely shares the name.
 */
function recordIdentity(config: McpServerConfig): string | null {
  if (config.type === 'stdio') {
    const command = config.command.trim();
    return command === '' ? null : `stdio:${command}`;
  }
  const url = normalizeMcpUrl(config.url);
  return url === null ? null : `url:${url}`;
}

/** Whether two configs ask for exactly the same thing, values included. */
export function configsEqual(a: McpServerConfig, b: McpServerConfig): boolean {
  return (
    JSON.stringify(canonicalConfig(a)) === JSON.stringify(canonicalConfig(b))
  );
}

/** A config with its maps sorted, so key order does not read as a change. */
function canonicalConfig(config: McpServerConfig): unknown {
  const sorted = (
    values: Record<string, string> | undefined,
  ): Array<[string, string]> | undefined =>
    values === undefined
      ? undefined
      : Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const env = sorted(config.env);
  if (config.type === 'stdio') {
    return {
      type: config.type,
      command: config.command,
      args: config.args ?? [],
      env,
    };
  }
  return {
    type: config.type,
    url: config.url,
    headers: sorted(config.headers),
    env,
  };
}
