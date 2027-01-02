import { piCodexRequiredTool, type PiCodexGate } from './pi-codex-commands';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { BrowserWindow, dialog, utilityProcess } from 'electron';
import type { DependencyContainer } from 'tsyringe';
import { z } from 'zod';
import { createPiBranches } from './pi-branch';
import { registerPiChildConsent } from './pi-child-consent-registration';
import {
  PAGE_QUESTION_DENY_MESSAGE,
  SDK_TOKENS,
  ProviderSessionChatAdapterError,
  type PluginLoaderService,
  type ProviderSessionChatAdapter,
  type SdkPermissionHandler,
  type SessionMetadataStore,
  type UnattendedSessionPolicy,
  type UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  PI_CHILD_SAVED_ONLY,
  type AgentProcessManager,
  type SessionSpawnerService,
} from '@ptah-extension/cli-agent-runtime';
import {
  defaultOrphanCleanupDependencies,
  PLATFORM_TOKENS,
  scheduleWindowsOrphanCleanup,
  type IMcpGateway,
  type IWindowsJobAssigner,
  type IWorkspaceProvider,
  type OrphanCleanupDependencies,
  type PtahFileSettingsManager,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import type {
  PiChatRuntimePort,
  PiProviderSessionOpenRequest as Request,
  ProviderSession,
  ProviderSessionPermission as Mode,
} from '@ptah-extension/provider-session-contracts';
import type { ProviderSessionChatHostPorts } from '@ptah-extension/rpc-handlers';
import { CUSTOM_PROVIDER_ENTRIES_KEY } from '@ptah-extension/settings-core';
import {
  CustomProviderEntrySchema,
  MESSAGE_TYPES,
  SessionId,
  TabId,
  isBuiltInProviderId,
  type ICapabilityResolver,
  type FlatStreamEventUnion,
  type SessionStatsEntry,
} from '@ptah-extension/shared';
import {
  TOKENS,
  RpcUserError,
  type AuthSecretsService,
  type Logger,
  type WebviewManager,
} from '@ptah-extension/vscode-core';
import {
  createNativeSkillSource,
  nativeToolKind,
  type CodeExecutionMCP,
  type NativeToolSession,
  type NativeToolBridge,
} from '@ptah-extension/vscode-lm-tools';
import {
  parsePiCommand,
  expandPiCommand,
  type PiDiscoverCommands,
} from './pi-command';
import { acceptsImages } from './pi-capabilities';
import { fitToolImages } from './pi-images';
import { isPiHostTool, leavePiPlanMode, piCallLimit } from './pi-child-policy';
import { createPiConnection, isPiChoice } from './pi-connection';
import {
  PiGate,
  PiGateRefusal,
  PiModeChanged,
  type PiLaneLeaseState,
} from './pi-gate';
import { PiHistory } from './pi-history';
import {
  createPiHooks,
  resolvePiHookRegistries,
  type PiHookRegistries,
  type PiHooks,
} from './pi-hooks';
import {
  piProcessFactory,
  turnText,
  type PiPreservedWindowsWorker,
} from './pi-isolation';
import { createPiWorkerJobs } from './pi-worker-job';
import {
  ownerMatches,
  safeShellErrorTag,
  stopWorkerShellsAsync,
} from './pi-worker-shells';
import { PI_NATIVE_TOOLS } from './pi-protocol';
import {
  buildPiPrompt,
  piCommandFits,
  readPiRules,
  serializePiFirstRequest,
} from './pi-prompt';
import { piRestoredStats } from './pi-restored-stats';
import {
  PiChatRuntime,
  type PiRuntimePorts,
  type PiOperation,
} from './pi-runtime';
import {
  buildPiCatalog,
  createPiToolResolver,
  piToolRefusalReason,
  type PiScreenshotResult,
} from './pi-tools';
import { createPiPlanAsk, piPlanRequest } from './pi-plan';
import { piAgentTool } from './pi-subagent';
import {
  loadPiMcpTools,
  reconcilePiMcpToolSet,
  type PiMcpGatewayPort,
  type PiMcpToolResult,
  type PiMcpToolSet,
} from './pi-mcp';

type Host = Parameters<typeof createPiConnection>[0];
type Owner = NonNullable<ReturnType<Host['dialog']>> & {
  dispose?(): void;
  savedOnly?: boolean;
};
type Skill = { name: string; description: string; directory: string };
type Services = Pick<
  Host,
  'userData' | 'keys' | 'connections' | 'secrets' | 'fetch' | 'logger'
> & {
  spawn: PiRuntimePorts['spawn'];
  roots(): string[];
  manager: Pick<AgentProcessManager, 'previewPiLane' | 'getStatus'>;
  children?: Pick<SessionSpawnerService, 'previewPiChild'>;
  bridge: CodeExecutionMCP['createNativeToolBridge'];
  /** The user's own MCP servers. */
  mcpGateway?: PiMcpGatewayPort;
  discoverCommands: PiDiscoverCommands;
  discoverAgents?: PiRuntimePorts['discoverAgents'];
  askQuestion: SdkPermissionHandler['askPiQuestion'];
  askPlan: SdkPermissionHandler['askPiPlan'];
  /** The chat asks on the project page, not with question cards. */
  asksOnPage(sessionId: SessionId): boolean;
  /** The limit of a child session, registered under one of these ids. */
  childPolicy(ids: readonly string[]): UnattendedSessionPolicy | undefined;
  /** Change the mode of one chat and show it on that chat's mode chip. */
  setChatMode(sessionId: SessionId, mode: Mode): Promise<void>;
  skills(root: string): Promise<Skill[]>;
  /** Memory, session links and routing listen to these events of each chat. */
  hooks?: PiHookRegistries;
};
type Context = Parameters<PiRuntimePorts['describe']>[1];
type Chat = {
  readonly id: string;
  codexGate?: PiCodexGate;
  changedTurn?: string;
  mode: Mode;
  revision: number;
  owner: Owner;
  readonly shellOwner: string;
  readonly shellLedgerDir: string;
  readonly shellLedgerPath: string;
  readonly preservedWindowsWorkers: PiPreservedWindowsWorker[];
  activeWorkers: number;
  sweepPromise?: Promise<void>;
  warned?: boolean;
  failure?: string;
  stopped: Set<string>;
  live?: Live;
};
type Live = Context & {
  request: Request;
  root: string;
  controller: AbortController;
  modeController: AbortController;
  refreshController?: AbortController;
  refreshGeneration?: number;
  skills: NativeToolSession['skills'];
  toolProfile: Request['toolProfile'];
  bridge?: NativeToolBridge;
  catalog: ReturnType<typeof buildPiCatalog>;
  refresh?: Promise<void>;
  updateCatalog?: (
    entries: ReturnType<typeof buildPiCatalog>['entries'],
  ) => void;
  commandFits?: (text: string, images?: number) => boolean;
  acceptsImages: boolean;
  mcp?: PiMcpToolSet;
  lastGoodMcp?: PiMcpToolSet;
  gate?: PiGate;
  turnId?: string;
};
const toolArguments = z.record(z.string(), z.unknown());
const MCP_RETRY_DELAYS_MS = [1_000, 2_000] as const;

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
/**
 * Settle with `work`, or reject with `cancel()` as soon as `signal` aborts.
 * `work` keeps a rejection handler after an abort, so a late failure of
 * abandoned work is never an unhandled rejection.
 */
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
  cancel: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(cancel());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    void work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}
export interface PiComposition extends PiChatRuntimePort {
  settingsConnection(): ReturnType<typeof createPiConnection> | undefined;
  readHistory(
    session: string,
    workspacePath: string,
    nativeId: string,
  ): Promise<{
    events: FlatStreamEventUnion[];
    stats: SessionStatsEntry | null;
  }>;
  bind(
    ports: ProviderSessionChatHostPorts,
    retirePool: (id?: string) => Promise<void>,
  ): ProviderSessionChatHostPorts;
  revoke(id: string): void;
  permissionChanged(id: string, mode: Mode): void;
  /** Close a chat outside ports.release (for example when deleted while idle-released). */
  closeChat?(id: string): Promise<void>;
  /** The app closes now. Chats that end from here on end with it. */
  quit(): void;
}
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
function registered(services: Services, root: string) {
  return services.roots().some((path) => {
    try {
      return realpathSync(path) === root;
    } catch {
      // degradation-audit: optional-capability — An unresolved workspace entry cannot establish root membership.
      return false;
    }
  });
}
function permitted(
  { manager, logger }: Services,
  owner: string,
  args: Readonly<Record<string, unknown>>,
) {
  const agent = args['agentId'],
    resume = args['resume_session_id'];
  if (agent === undefined && resume === undefined) return true;
  try {
    const records = manager.getStatus();
    return (
      Array.isArray(records) &&
      records.some(
        (record) =>
          record.parentSessionId === owner &&
          (agent === undefined || record.agentId === agent) &&
          (resume === undefined || record.cliSessionId === resume),
      )
    );
  } catch {
    // degradation-audit: reported — logger.warn records the failed ownership lookup before denial.
    logger.warn('PI_AGENT_STATUS_FAILED');
    return false;
  }
}
function result(
  value: unknown,
  canHaveImages: boolean,
): Awaited<ReturnType<PiRuntimePorts['gate']>> {
  if (canHaveImages) {
    const { output, images } = value as PiScreenshotResult | PiMcpToolResult;
    const fit = fitToolImages(images ?? []);
    return {
      outcome: 'completed',
      output: output + fit.note,
      ...(fit.images.length && { images: fit.images }),
    };
  }
  if (
    typeof value === 'object' &&
    value &&
    'exitCode' in value &&
    typeof value.exitCode === 'number' &&
    'output' in value &&
    typeof value.output === 'string'
  )
    return {
      outcome:
        value.exitCode === 0 ? ('completed' as const) : ('failed' as const),
      output: value.output,
      exitCode: value.exitCode,
    };
  return {
    outcome: 'completed' as const,
    output: typeof value === 'string' ? value : JSON.stringify(value),
  };
}

export function createPiComposition(options: {
  userData: string;
  settings: Host['settings'];
  logger: Services['logger'];
  services(): Services;
  capture(): () => Owner | undefined;
}): PiComposition {
  let releasePi: (id?: string) => Promise<void> = async () => undefined;
  let currentTab: ProviderSessionChatHostPorts['tabId'] | undefined;
  const chats = new Map<string, Chat>();
  /** The spawner registers a child policy under the first tab of the chat. */
  const routingTabs = new Map<string, Set<string>>();
  function noteTab(id: string, tab: string | undefined) {
    if (!tab) return;
    const tabs = routingTabs.get(id) ?? new Set();
    routingTabs.set(id, tabs.add(tab));
  }
  const owners = new Map<string, Owner>();
  const opening = new Set<string>();
  const protectedValues = new Set<string>();
  const pendingSweeps = new Set<Promise<void>>();
  const ledgerDirs = new Set<string>();
  let disposed = false;
  let quitting = false;
  let services: Services;
  let connection: ReturnType<typeof createPiConnection> | undefined;
  let history: PiHistory | undefined;
  let runtime: PiChatRuntime | undefined;
  let stopping = Promise.resolve();
  let hooks: PiHooks | undefined;
  /** The workspace of each chat that the hook listeners know. */
  const started = new Map<string, string>();
  function notify(
    id: string,
    run: (
      hooks: PiHooks,
      session: { sessionId: string; workspaceRoot: string },
    ) => string | void,
  ) {
    const workspaceRoot = started.get(id);
    if (!workspaceRoot) return;
    hooks ??= createPiHooks({
      codexGateEnabled: (sessionId) =>
        chats.get(sessionId)?.codexGate?.enabled === true,
      registries: services.hooks ?? {},
      redact: redactText,
      logger: options.logger,
    });
    return run(hooks, { sessionId: id, workspaceRoot });
  }
  function removeLedgerDir(dir: string) {
    ledgerDirs.delete(dir);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // degradation-audit: optional-capability — scratch ledger dir cleanup cannot fail close or dispose.
    }
  }
  type ProcessQueryEntry = {
    readonly batch: symbol;
    readonly at: number;
    readonly seq: number;
    /** Highest sequence number that existed when this query settled. */
    settledSeq: number;
    promise: ReturnType<OrphanCleanupDependencies['query']>;
  };
  let processQuerySeq = 0;
  let inflightProcessQuery: ProcessQueryEntry | undefined;
  function startProcessQuery(batch: symbol): ProcessQueryEntry {
    const entry = {
      batch,
      at: Date.now(),
      seq: ++processQuerySeq,
      settledSeq: 0,
    } as ProcessQueryEntry;
    entry.promise = defaultOrphanCleanupDependencies.query().finally(() => {
      entry.settledSeq = processQuerySeq;
      if (inflightProcessQuery === entry) inflightProcessQuery = undefined;
    });
    inflightProcessQuery = entry;
    return entry;
  }
  /** One pair for each worker, so that its confirmation query is newer than its
   * first query, and its sweep query is newer than its last kill. */
  function sharedProcessCleanup(
    batch: symbol,
    minAt: number,
  ): Pick<OrphanCleanupDependencies, 'query' | 'kill'> {
    let after = 0;
    return {
      query: () => {
        const current = inflightProcessQuery;
        const entry =
          current &&
          current.seq > after &&
          (current.batch === batch || current.at >= minAt)
            ? current
            : startProcessQuery(batch);
        return entry.promise.finally(() => {
          after = entry.settledSeq;
        });
      },
      kill: (pid) =>
        defaultOrphanCleanupDependencies.kill(pid).finally(() => {
          after = processQuerySeq;
        }),
    };
  }
  function sweepPreservedWindowsWorkers(chat: Chat): Promise<void> | undefined {
    const workers = chat.preservedWindowsWorkers.splice(0);
    if (!workers.length) return undefined;
    for (const worker of workers) worker.job?.close();
    const batch = Symbol('preserved-windows-sweep');
    const maxExitedAt = workers.reduce(
      (max, worker) => Math.max(max, worker.exitedAt),
      0,
    );
    const reportError = (error: unknown) => {
      services.logger.warn(
        `PI_SHELL_CLEANUP_FAILED ${safeShellErrorTag(error)}`,
      );
    };
    const sweep = Promise.all(
      workers.map((worker) =>
        scheduleWindowsOrphanCleanup(
          worker.pid,
          worker.startedAt,
          false,
          reportError,
          {
            ...sharedProcessCleanup(batch, maxExitedAt),
            now: () => worker.exitedAt,
          },
        ),
      ),
    )
      .then(() => undefined)
      .catch((error: unknown) => {
        services.logger.warn(
          `PI_SHELL_CLEANUP_FAILED ${safeShellErrorTag(error)}`,
        );
      })
      .finally(() => {
        pendingSweeps.delete(sweep);
      });
    chat.sweepPromise = sweep;
    pendingSweeps.add(sweep);
    return sweep;
  }
  function scheduleChatSweep(chat: Chat) {
    if (chat.activeWorkers > 0) return;
    if (process.platform === 'win32') {
      removeLedgerDir(chat.shellLedgerDir);
      sweepPreservedWindowsWorkers(chat);
      return;
    }
    if (!existsSync(chat.shellLedgerPath)) {
      removeLedgerDir(chat.shellLedgerDir);
      return;
    }
    const sweep = stopWorkerShellsAsync(chat.shellOwner, {
      ledgerPath: chat.shellLedgerPath,
      warn: (message) => services.logger.warn(message),
    })
      .catch((error: unknown) => {
        // degradation-audit: reported — log background cleanup failure for an already idle-released chat.
        services.logger.warn(
          `PI_SHELL_CLEANUP_FAILED ${safeShellErrorTag(error)}`,
        );
      })
      .finally(() => {
        pendingSweeps.delete(sweep);
        removeLedgerDir(chat.shellLedgerDir);
      });
    chat.sweepPromise = sweep;
    pendingSweeps.add(sweep);
  }
  function close(id: string, reason = quitting ? 'disposed' : undefined) {
    notify(id, (h, session) => h.sessionEnded({ ...session, reason }));
    started.delete(id);
    const chat = chats.get(id);
    chats.delete(id);
    chat?.live?.controller.abort();
    owners.get(id)?.dispose?.();
    owners.delete(id);
    routingTabs.delete(id);
    connection?.close(id);
    if (chat) scheduleChatSweep(chat);
  }
  async function waitForStop(signal?: AbortSignal, closing?: Promise<void>) {
    signal?.throwIfAborted();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 10000);
    const limit = signal
      ? AbortSignal.any([signal, timeout.signal])
      : timeout.signal;
    let abort!: () => void;
    const expired = new Promise<never>((_, reject) => {
      abort = () => reject(Error('Pi is still stopping. Try again.'));
      limit.addEventListener('abort', abort, { once: true });
    });
    try {
      const waitAll = async () => {
        while (!limit.aborted) {
          const activeStopping = stopping;
          const sweeps = [...pendingSweeps];
          await Promise.allSettled([activeStopping, closing, ...sweeps]);
          if (stopping === activeStopping && pendingSweeps.size === 0) break;
        }
      };
      await Promise.race([waitAll(), expired]);
    } finally {
      clearTimeout(timer);
      limit.removeEventListener('abort', abort);
    }
  }
  function retire() {
    for (const id of owners.keys()) close(id);
    const old = runtime;
    runtime = undefined;
    if (old) {
      stopping = Promise.allSettled([old.dispose(), releasePi()]).then(
        (results) => {
          if (results.some((result) => result.status === 'rejected'))
            services.logger.warn('Pi could not confirm worker shutdown.');
        },
      );
    }
  }
  function revoke(id: string) {
    close(id);
    void releasePi(id).catch(() =>
      services.logger.warn('Pi chat shutdown failed.'),
    );
  }
  async function protect(promise: Promise<string | undefined>) {
    const key = await promise;
    if (key && key.length >= 16 && !disposed) protectedValues.add(key);
    return key;
  }
  function redactText(value: string) {
    for (const key of protectedValues)
      value = value.replaceAll(key, '[redacted]');
    return value;
  }
  function settingsConnection():
    ReturnType<typeof createPiConnection> | undefined {
    if (disposed) return undefined;
    try {
      if (!connection) {
        services = options.services();
        connection = createPiConnection({
          userData: services.userData,
          fetch: services.fetch,
          logger: services.logger,
          connections: services.connections,
          secrets: services.secrets,
          settings: options.settings,
          now: Date.now,
          keys: {
            getCredential: (slot) => protect(services.keys.getCredential(slot)),
            getProviderKey: (id) => protect(services.keys.getProviderKey(id)),
          },
          dialog: ({ runId }) => owners.get(runId),
          onDisable: retire,
        });
      }
      return connection;
    } catch {
      // degradation-audit: reported — the host logger covers failures before services are ready.
      options.logger.warn('PI_CONNECTION_INIT_FAILED');
      return undefined;
    }
  }
  function generation() {
    if (disposed) return undefined;
    try {
      if (
        !connection &&
        !isPiChoice(options.settings.readGlobal('provider.ptah-pi.selection'))
      )
        return undefined;
      return settingsConnection()?.generation();
    } catch {
      // degradation-audit: reported — the host logger records failed generation lookups.
      options.logger.warn('PI_GENERATION_READ_FAILED');
      return undefined;
    }
  }
  function current(chat: Chat, live: Live) {
    return (
      chat.live === live &&
      !live.controller.signal.aborted &&
      !chat.owner.signal.aborted &&
      chats.get(live.request.runId) === chat &&
      registered(services, live.root) &&
      !!connection?.grants.current(live.request.runId, live.request.model)
    );
  }
  function bridge(chat: Chat, live: Live) {
    const { toolProfile, modeController, root, request } = live;
    const mode = chat.mode;
    if (toolProfile === 'disabled') return undefined;
    return services.bridge(() =>
      current(chat, live)
        ? {
            port: live.port,
            generation: live.processGeneration,
            piChat: true,
            sessionId: request.runId,
            workspaceRoot: root,
            toolProfile,
            chatMode: mode,
            capability: mode === 'plan' ? 'read-only' : 'privileged',
            skills: live.skills,
            signal: live.controller.signal,
            turnId: live.turnId,
            permits: (name, args) =>
              current(chat, live) &&
              (modeController === live.modeController ||
                nativeToolKind(name) === 'read') &&
              permitted(services, request.runId, args),
          }
        : undefined,
    );
  }
  async function loadModeCatalog(
    chat: Chat,
    live: Live,
    source: NativeToolBridge,
    refreshGeneration: number,
    signal: AbortSignal,
    mcpSnapshot?: PiMcpToolSet,
  ) {
    const catalog = buildPiCatalog(await source.list(), live.catalog.profile);
    catalog.entries.push(piAgentTool);
    const existingNames = new Set(catalog.entries.map((entry) => entry.name));
    const mcp = mcpSnapshot
      ? reconcilePiMcpToolSet(mcpSnapshot, existingNames)
      : await loadPiMcpTools({
          gateway: services.mcpGateway,
          workspaceRoot: live.root,
          redact: redactText,
          toolProfile: live.toolProfile,
          existingNames,
          logger: services.logger,
          signal,
        });
    if (
      !current(chat, live) ||
      signal.aborted ||
      live.bridge !== source ||
      live.refreshGeneration !== refreshGeneration
    )
      return undefined;
    return { catalog, mcp };
  }
  function applyCatalog(
    live: Live,
    catalog: ReturnType<typeof buildPiCatalog>,
    mcp: PiMcpToolSet,
    publish: boolean,
  ) {
    catalog.entries.push(...mcp.entries);
    if (catalog.skipped.length)
      services.logger.warn(
        'Skipped invalid Pi tool declarations (' +
          catalog.skipped.length +
          '): ' +
          catalog.skipped.join(', '),
      );
    const unchanged =
      JSON.stringify(live.catalog.entries) === JSON.stringify(catalog.entries);
    live.catalog = catalog;
    live.mcp = mcp;
    if (publish && !unchanged) live.updateCatalog?.(catalog.entries);
  }
  async function retryMcpCatalog(
    chat: Chat,
    live: Live,
    source: NativeToolBridge,
    refreshGeneration: number,
    signal: AbortSignal,
  ) {
    for (const delay of MCP_RETRY_DELAYS_MS) {
      await abortableDelay(delay, signal);
      const loaded = await loadModeCatalog(
        chat,
        live,
        source,
        refreshGeneration,
        signal,
      );
      if (!loaded) return;
      if (loaded.mcp.status === 'ok' || loaded.mcp.status === 'disabled') {
        live.lastGoodMcp = loaded.mcp.status === 'ok' ? loaded.mcp : undefined;
        applyCatalog(live, loaded.catalog, loaded.mcp, true);
        return;
      }
    }
    if (
      current(chat, live) &&
      !signal.aborted &&
      live.bridge === source &&
      live.refreshGeneration === refreshGeneration
    )
      services.logger.warn('PI_MCP_LIST_RETRY_EXHAUSTED');
  }
  async function refreshCatalog(
    chat: Chat,
    live: Live,
    signal: AbortSignal,
    publish: boolean,
    mcpSnapshot?: PiMcpToolSet,
  ) {
    const source = live.bridge;
    if (!source) {
      live.refreshController?.abort();
      live.refreshGeneration = (live.refreshGeneration ?? 0) + 1;
      live.mcp = undefined;
      live.lastGoodMcp = undefined;
      return;
    }
    live.refreshController?.abort();
    const refreshController = new AbortController();
    live.refreshController = refreshController;
    const myGeneration = (live.refreshGeneration =
      (live.refreshGeneration ?? 0) + 1);
    const refreshSignal = AbortSignal.any([
      signal,
      live.controller.signal,
      refreshController.signal,
    ]);
    try {
      const loaded = await loadModeCatalog(
        chat,
        live,
        source,
        myGeneration,
        refreshSignal,
        mcpSnapshot,
      );
      if (!loaded) return;
      const { catalog, mcp } = loaded;
      if (mcp.status === 'ok' || mcp.status === 'disabled') {
        live.lastGoodMcp = mcp.status === 'ok' ? mcp : undefined;
        applyCatalog(live, catalog, mcp, publish);
        return;
      }
      const existingNames = new Set(catalog.entries.map((entry) => entry.name));
      const kept = live.lastGoodMcp
        ? reconcilePiMcpToolSet(live.lastGoodMcp, existingNames)
        : mcp;
      if (live.lastGoodMcp)
        services.logger.warn('PI_MCP_LIST_RETAINED_PREVIOUS');
      applyCatalog(live, catalog, kept, publish);
      const retrySignal = AbortSignal.any([
        live.controller.signal,
        refreshController.signal,
      ]);
      void retryMcpCatalog(chat, live, source, myGeneration, retrySignal).catch(
        () => {
          if (
            current(chat, live) &&
            !retrySignal.aborted &&
            live.bridge === source &&
            live.refreshGeneration === myGeneration
          )
            services.logger.warn('PI_MCP_LIST_RETRY_FAILED');
        },
      );
    } catch (error) {
      if (
        refreshController.signal.aborted &&
        !signal.aborted &&
        !live.controller.signal.aborted
      )
        return;
      throw error;
    }
  }
  async function catalogReady(live: Live) {
    let pending;
    do {
      pending = live.refresh;
      await pending;
    } while (live.refresh !== pending);
  }
  function permissionChanged(id: string, mode: Mode) {
    const chat = chats.get(id);
    if (!chat || mode === chat.mode) return;
    chat.revision++;
    chat.mode = mode;
    const live = chat.live;
    if (!live) return;
    live.modeController.abort(new PiModeChanged());
    live.modeController = new AbortController();

    try {
      live.bridge = bridge(chat, live);
      const source = live.bridge;
      live.refresh = refreshCatalog(
        chat,
        live,
        live.controller.signal,
        true,
      ).catch(() => {
        if (current(chat, live) && live.bridge === source) {
          revoke(id);
          services.logger.warn('PI_PERMISSION_BRIDGE_FAILED');
        }
      });
    } catch {
      // The mode is effective already. No old bridge may keep acting for it.
      revoke(id);
      services.logger.warn('PI_PERMISSION_BRIDGE_FAILED');
    }
  }
  function active(op: PiOperation) {
    const chat = chats.get(op.request.runId);
    const live = chat?.live;
    if (
      !chat ||
      !live ||
      live.processGeneration !== op.processGeneration ||
      live.nativeSessionId !== op.nativeId ||
      live.turnId !== op.turnId ||
      !current(chat, live)
    )
      throw new Error('Pi chat is no longer active.');
    return { chat, live };
  }
  const gate: PiRuntimePorts['gate'] = async (op, name, args, agent) => {
    try {
      const { chat, live } = active(op);
      await catalogReady(live);
      active(op);
      if (!live.bridge)
        throw new PiGateRefusal('failed', 'Tools are disabled in this chat.');
      const id = op.request.runId;
      live.gate ??= new PiGate(
        () =>
          current(chat, live) && live.turnId === op.turnId
            ? {
                sessionId: id,
                threadId: op.nativeId,
                generation: op.processGeneration,
                turnId: op.turnId,
                revision: chat.revision,
                mode: chat.mode,
                capability: chat.mode === 'plan' ? 'read-only' : 'privileged',
              }
            : undefined,
        chat.owner.signal,
        undefined,
        (approved): PiLaneLeaseState => {
          if (chats.get(id) !== chat || chat.owner.signal.aborted)
            return 'closed';
          if (chat.stopped.has(approved.turnId)) return 'stopped';
          if (chat.revision !== approved.revision) return 'mode-changed';
          return generation() === undefined ? 'disabled' : 'valid';
        },
        (tool, input, card) => {
          const sessionId = SessionId.safeParse(id);
          if (sessionId) noteTab(id, currentTab?.(sessionId));
          const policy = services.childPolicy([
            id,
            ...(routingTabs.get(id) ?? []),
          ]);
          if (!policy) return undefined;
          const userMcp = !!live.mcp?.resolve(tool);
          return piCallLimit(policy, chat.mode, {
            tool,
            userMcp,
            card,
            input: toolArguments.parse(
              isPiHostTool(tool) && !userMcp
                ? live.catalog.decode(tool, input)
                : input,
            ),
          });
        },
      );
      const modeSignal = live.modeController.signal;
      const resolve = createPiToolResolver({
        catalog: live.catalog,
        bridge: live.bridge,
        turnId: op.turnId,
        workspaceRoots: [live.root],
        acceptsImages: live.acceptsImages,
        checkpoint(change) {
          active(op);
          if (!history) throw new Error('Pi history is unavailable.');
          history.checkpoint(op, change);
          if (change.original !== change.after) chat.changedTurn = op.turnId;
        },
        toolProfile: live.toolProfile,
        agentProcessManager: services.manager,
        children: services.children,
        plan: {
          getMode: () => chat.mode,
          // The user can change the mode while the card is open. The old card
          // must not change the mode again.
          async askPlan(input, signal) {
            const ask = createPiPlanAsk({
              runId: id,
              requestId: op.requestId,
              currentTab,
              waitForUser: op.waitForUser,
              askPiPlan: services.askPlan,
            });
            const reply = await ask(
              input,
              AbortSignal.any([signal, modeSignal]),
            );
            modeSignal.throwIfAborted();
            return reply;
          },
          async setMode(mode) {
            modeSignal.throwIfAborted();
            await services.setChatMode(SessionId.from(id), mode);
            await catalogReady(live);
          },
        },
        async askQuestion(input, signal) {
          const sessionId = SessionId.safeParse(id);
          if (sessionId && services.asksOnPage(sessionId))
            throw new PiGateRefusal('failed', PAGE_QUESTION_DENY_MESSAGE);
          const tab = sessionId && currentTab?.(sessionId);
          if (!sessionId || !tab || !TabId.validate(tab) || !op.waitForUser)
            throw new PiGateRefusal(
              'failed',
              'No active chat tab for this question.',
            );
          const response = await op.waitForUser(() =>
            services.askQuestion(input, op.requestId, sessionId, signal, tab),
          );
          if (response.behavior !== 'allow')
            throw new PiGateRefusal('failed', response.message);
          return response.updatedInput?.['answers'];
        },
      });
      let fromMcp = false;
      const reply = result(
        await live.gate.call(
          op.requestId,
          name,
          args,
          AbortSignal.any([op.signal, live.controller.signal]),
          (target) => {
            if (target === 'Agent') return agent;
            const user = live.mcp?.resolve(target);
            fromMcp = !!user;
            const operation = user ?? resolve(target);
            if (!user && target === 'bash' && operation)
              return {
                ...operation,
                async prepare(input, check) {
                  const prepared = await operation.prepare(input, check);
                  return {
                    ...prepared,
                    execute(check, signal, lease) {
                      check();
                      chat.changedTurn = op.turnId;
                      return prepared.execute(check, signal, lease);
                    },
                  };
                },
              };
            return operation;
          },
          op.request.approvals,
          modeSignal,
        ),
        fromMcp || name === 'ptah_browser_screenshot',
      );
      if (
        !fromMcp &&
        name === 'ptah_agent_spawn' &&
        args['cli'] === 'codex' &&
        args['permission'] !== 'plan' &&
        reply.outcome === 'completed'
      )
        chat.changedTurn = op.turnId;
      const output = redactText(reply.output);
      if (!PI_NATIVE_TOOLS.has(name)) return { ...reply, output };
      // This output is the approved path, so it must not change.
      if (output !== reply.output)
        throw new PiGateRefusal('failed', 'The path contains a stored key.');
      return { ...reply, ...(name === 'read' ? {} : { modeSignal }) };
    } catch (error) {
      return {
        outcome: error instanceof PiGateRefusal ? error.outcome : 'failed',
        output: '',
        // A refusal can repeat text that the user typed.
        errorText: redactText(piToolRefusalReason(error)),
      };
    }
  };
  const lifecycle: PiRuntimePorts['lifecycle'] = (event) => {
    const chat = chats.get(event.runId);
    const live = chat?.live;
    if (!chat || !live || live.processGeneration !== event.processGeneration)
      return;
    if (event.type === 'turn-started') {
      live.turnId = event.turnId;
      chat.changedTurn = undefined;
    }
    if (event.type === 'turn-stopped' && event.turnId)
      chat.stopped.add(event.turnId);
    if (event.type === 'turn-ended' || event.type === 'turn-stopped') {
      if (event.type === 'turn-ended') chat.changedTurn = undefined;
      live.gate = undefined;
      live.turnId = undefined;
    }
    if (event.type === 'closed') {
      live.controller.abort();
      chat.live = undefined;
      if (!event.idle && !opening.has(event.runId))
        close(event.runId, quitting ? 'disposed' : 'broken');
      else connection?.close(event.runId);
    }
  };

  async function open(
    request: Request,
    signal?: AbortSignal,
  ): Promise<ProviderSession> {
    const id = request.runId;
    const version = generation();
    const source = connection;
    if (!source || version === undefined)
      throw new Error(
        'Pi is not ready. Choose a model for it in the provider settings.',
      );
    const owner = owners.get(id);
    if (!owner || owner.signal.aborted)
      throw new Error('Reopen Pi from the original chat window.');
    // An idle worker can still be stopping after the pool dropped its session.
    const closing = runtime?.stopping(id);
    if (opening.has(id) || (chats.get(id)?.live && !closing))
      throw new Error('This Pi chat is already open.');
    opening.add(id);
    const previous = chats.get(id);
    let changeRefused = false;
    let reason = 'Pi is still stopping. Try again.';
    try {
      await waitForStop(signal, closing);
      reason = 'Pi connection needs your approval.';
      if (
        version !== generation() ||
        // The user can close the chat during the wait.
        owners.get(id) !== owner ||
        !(await source.authorize(request, signal, owner.savedOnly))
      )
        throw new Error(reason);
      const createChat = (): Chat => {
        const shellLedgerDir = mkdtempSync(join(tmpdir(), 'ptah-pi-shells-'));
        ledgerDirs.add(shellLedgerDir);
        return {
          id,
          mode: request.policy.permission,
          revision: 1,
          stopped: new Set<string>(),
          owner,
          shellOwner: randomUUID(),
          shellLedgerDir,
          shellLedgerPath: join(shellLedgerDir, 'ledger'),
          preservedWindowsWorkers: [],
          activeWorkers: 0,
        };
      };
      const chat: Chat = previous ?? createChat();
      chats.set(id, chat);
      permissionChanged(id, request.policy.permission);
      reason = 'Pi workspace or history is unavailable.';
      const root = realpathSync(request.policy.cwd);
      const dir = source.historyDirectory;
      if (
        !registered(services, root) ||
        services.roots().some((folder) => {
          let canonical: string;
          try {
            canonical = realpathSync(folder);
          } catch {
            // degradation-audit: reported — logger.warn records the failed history check without the path.
            services.logger.warn('PI_HISTORY_ROOT_CHECK_FAILED');
            return false;
          }
          return isPiPolicyRoot(canonical, dir);
        })
      )
        throw new Error(reason);
      if (version !== generation() || owner.signal.aborted || signal?.aborted)
        throw new Error(reason);
      const describe: PiRuntimePorts['describe'] = async (
        r,
        context,
        abort,
      ) => {
        const state = chats.get(r.runId);
        if (!state) throw new Error('Pi chat closed.');
        const {
          binding: b,
          promptProfile,
          toolProfile: saved,
        } = source.describe(r);
        const toolProfile =
          saved === 'disabled' || r.toolProfile === 'disabled'
            ? 'disabled'
            : saved === 'apps' || r.toolProfile === 'apps'
              ? 'apps'
              : 'coding';
        state.failure = 'Pi cannot load the workspace tools.';
        const cwd = realpathSync(r.policy.cwd);
        const enabled =
          toolProfile === 'disabled' ? [] : await services.skills(cwd);
        abort.throwIfAborted();
        const initial = createNativeSkillSource(enabled);
        const skills: typeof initial = {
          ...initial,
          async read(name, signal) {
            const current = await services.skills(cwd);
            signal.throwIfAborted();
            const original = enabled.find((skill) => skill.name === name);
            if (
              !original ||
              !current.some(
                (skill) =>
                  skill.name === name && skill.directory === original.directory,
              )
            )
              throw new ProviderSessionChatAdapterError(
                'unavailable',
                'Pi skill disabled',
              );
            return initial.read(name, signal);
          },
        };
        const live: Live = {
          ...context,
          request: r,
          root: cwd,
          controller: new AbortController(),
          modeController: new AbortController(),
          skills,
          toolProfile,
          catalog: buildPiCatalog([], promptProfile, false),
          acceptsImages: acceptsImages(b.sourceId, b.model),
        };
        state.live = live;
        live.bridge = bridge(state, live);
        live.refresh = refreshCatalog(state, live, abort, false);
        await catalogReady(live);
        abort.throwIfAborted();
        state.failure =
          'Pi cannot fit the chat instructions. Check the model window and prompt profile.';
        const prompt = buildPiPrompt({
          profile: promptProfile,
          model: b.model,
          provider: b.sourceId,
          cwd,
          ...readPiRules(cwd),
          role: r.instructions,
          skills: enabled.filter((_, i) => !skills.skipped?.includes(i)),
          loadedWindow: b.contextWindow,
          outputReserve: b.maxOutput,
          serializeFirstRequest: (instructions) =>
            serializePiFirstRequest(
              live,
              b.protocol,
              b.maxOutput,
              instructions,
            ),
        });
        live.commandFits = (text, images = 0) =>
          piCommandFits(
            serializePiFirstRequest(
              live,
              b.protocol,
              b.maxOutput,
              prompt.instructions,
              text,
            ),
            b.contextWindow - images * 4096,
            b.maxOutput,
          );
        if (prompt.truncatedRole) services.logger.warn('PI_ROLE_TRUNCATED');
        if (prompt.skippedSkills.length)
          services.logger.warn(
            `PI_SKILLS_SKIPPED ${prompt.skippedSkills.length}`,
          );
        if (prompt.truncatedWorkspace && !state.warned) {
          state.warned = true;
          services.logger.warn(
            'Pi shortened workspace instructions. The model must read the rules file before editing or running commands.',
          );
        }
        state.failure = undefined;
        if (!current(state, live)) throw new Error('Pi chat closed.');
        return {
          instructions: prompt.instructions,
          catalog: live.catalog.entries,
          toolProfile,
          promptProfile,
          shellOwner: state.shellOwner,
          shellLedgerPath: state.shellLedgerPath,
          model: {
            id: b.model,
            api: b.protocol,
            contextWindow: b.contextWindow,
            maxTokens: b.maxOutput,
            images: live.acceptsImages,
          },
        };
      };
      history ??= new PiHistory(dir, {
        workspaceId: (r) => {
          const root = realpathSync(r.policy.cwd);
          return registered(services, root) ? hash(root) : undefined;
        },
        modelChange(r) {
          const { previous, binding } = source.describe(r);
          if (!previous) return;
          const state = chats.get(r.runId);
          return {
            model: previous.model,
            modelRevision: hash(
              JSON.stringify([
                binding.protocol,
                previous.contextWindow,
                previous.outputLimit,
                binding.endpointRevision,
              ]),
            ),
            fits(text, images) {
              const fits =
                (!images || acceptsImages(binding.sourceId, binding.model)) &&
                state?.live?.commandFits?.(text, images);
              if (!fits && state && r.attach) {
                source.refuseChange(r.attach.nativeSessionId);
                state.failure =
                  'This history does not fit the selected Pi model. The chat kept its previous model. Try again or compact first.';
              }
              return !!fits;
            },
          };
        },
        modelRevision: (r) => {
          const { binding: b } = source.describe(r);
          return hash(
            JSON.stringify([
              b.protocol,
              b.contextWindow,
              b.maxOutput,
              b.endpointRevision,
            ]),
          );
        },
        redactText,
      });
      const journal = history;
      runtime ??= new PiChatRuntime({
        generation,
        selection: source.selection,
        isChatOpen: (runId) => !quitting && !disposed && chats.has(runId),
        journal,
        gate,
        redact: redactText,
        lifecycle,
        hooks: {
          promptSubmitted: (id, prompt, expansion) =>
            notify(id, (h, session) =>
              h.promptSubmitted({ ...session, prompt, expansion }),
            ),
          toolCompleted: (id, event) =>
            notify(id, (h, session) =>
              h.toolCompleted({ ...session, ...event }),
            ),
          gateNotice: (id, event) =>
            notify(id, (h, session) => {
              const chat = chats.get(id);
              const filesChanged =
                event.turnId !== undefined &&
                chat?.changedTurn === event.turnId;
              if (chat && filesChanged) chat.changedTurn = undefined;
              return h.gateNotice({ ...session, ...event, filesChanged });
            }),
          turnEnded: (id, event) => {
            const chat = chats.get(id);
            if (chat && chat.changedTurn === event.turnId)
              chat.changedTurn = undefined;
            notify(id, (h, session) => h.turnEnded({ ...session, ...event }));
          },
          compactionStarted: (id, event) =>
            notify(id, (h, session) =>
              h.compactionStarted({ ...session, ...event }),
            ),
        },
        compacted: source.retryChange,
        spawn: (spawnOpts) => {
          const shellOwner = spawnOpts?.shellOwner;
          const ownerChat =
            shellOwner === undefined
              ? undefined
              : [...chats.values()].find((entry) =>
                  ownerMatches(shellOwner, entry.shellOwner),
                );
          const proc = services.spawn(
            spawnOpts
              ? {
                  ...spawnOpts,
                  warn: spawnOpts.warn ?? ((msg) => services.logger.warn(msg)),
                  ...(ownerChat
                    ? {
                        onPreserveWindowsWorker: (worker) =>
                          ownerChat.preservedWindowsWorkers.push(worker),
                      }
                    : {}),
                }
              : { warn: (msg) => services.logger.warn(msg) },
          );
          if (ownerChat) {
            ownerChat.activeWorkers++;
            const workerExited = () => {
              ownerChat.activeWorkers = Math.max(
                0,
                ownerChat.activeWorkers - 1,
              );
              if (
                ownerChat.activeWorkers > 0 ||
                chats.get(ownerChat.id) === ownerChat
              )
                return;
              // A sub-agent worker stopped only its own shells on exit. The
              // chat closed while it ran, so its other jobs still need a stop.
              if (shellOwner !== ownerChat.shellOwner) {
                scheduleChatSweep(ownerChat);
                return;
              }
              removeLedgerDir(ownerChat.shellLedgerDir);
              sweepPreservedWindowsWorkers(ownerChat);
            };
            // One handler: the sweep is registered before the runtime reports the exit.
            void proc.exited.then(workerExited, (error: unknown) => {
              services.logger.warn(
                `PI_WORKER_EXIT_FAILED ${safeShellErrorTag(error)}`,
              );
              workerExited();
            });
          }
          return proc;
        },
        discoverAgents: services.discoverAgents,
        async expandCommand(request, input) {
          const chat = chats.get(request.runId);
          const live = chat?.live;
          if (
            !chat ||
            !live ||
            live.request !== request ||
            !current(chat, live)
          )
            throw new ProviderSessionChatAdapterError(
              'unavailable',
              'Pi command session closed',
            );
          const signal = live.controller.signal;
          signal.throwIfAborted();
          const expanded = await expandPiCommand(
            input.text,
            live.root,
            services.discoverCommands,
            live.skills,
            signal,
            (chat.codexGate ??= { enabled: false }),
          );
          signal.throwIfAborted();
          if (!current(chat, live))
            throw new ProviderSessionChatAdapterError(
              'cancelled',
              'Pi command',
            );
          const command = parsePiCommand(input.text)?.name.toLowerCase();
          if (command?.startsWith('codex:') && command !== 'codex:gate') {
            if (live.toolProfile === 'disabled')
              throw new RpcUserError(
                'Enable tools to use this Codex command.',
                'PROVIDER_SESSION_UNSUPPORTED_OPTION',
              );
            const planRefuses = () =>
              chat.mode === 'plan' &&
              [
                'codex:review',
                'codex:adversarial-review',
                'codex:rescue',
                'codex:cancel',
              ].includes(command);
            const leavePlan = () =>
              new RpcUserError(
                'Leave Plan mode to use this Codex command.',
                'PROVIDER_SESSION_UNSUPPORTED_OPTION',
              );
            if (planRefuses()) throw leavePlan();
            const requiredTool = piCodexRequiredTool(command);
            if (requiredTool) {
              const cancelled = () =>
                new ProviderSessionChatAdapterError('cancelled', 'Pi command');
              // A mode-change rebuild still running keeps its revoke
              // fail-safe: the command's rebuild would abort it. The native
              // listing does not observe the chat signal, so every wait races
              // it: closing the chat cancels the command at once.
              await untilAborted(catalogReady(live), signal, cancelled);
              if (signal.aborted || !current(chat, live)) throw cancelled();
              // The catalog omits the lane tools when the agent namespace is
              // disabled. The bridge reads that setting on every call, so the
              // catalog is rebuilt here instead of trusting the last snapshot.
              // The required tools are native, so a settled MCP listing is
              // reused rather than paying an MCP discovery timeout again. A
              // retained or failed listing (retries pending) is loaded anew.
              const mcpSnapshot =
                live.mcp &&
                (live.mcp === live.lastGoodMcp ||
                  live.mcp.status === 'disabled')
                  ? live.mcp
                  : undefined;
              const refresh = refreshCatalog(
                chat,
                live,
                live.controller.signal,
                true,
                mcpSnapshot,
              );
              live.refresh = refresh.catch(() => {
                services.logger.warn('PI_COMMAND_CATALOG_REFRESH_FAILED');
              });
              try {
                await untilAborted(
                  refresh.then(() => catalogReady(live)),
                  signal,
                  cancelled,
                );
              } catch {
                // live.refresh logs the failure; the user gets a coded error.
                if (signal.aborted || !current(chat, live)) throw cancelled();
                throw new RpcUserError(
                  'Pi could not load its tools. Try the Codex command again.',
                  'PROVIDER_SESSION_UNAVAILABLE',
                );
              }
              if (signal.aborted || !current(chat, live)) throw cancelled();
            }
            // The mode can change to Plan while the catalog loads.
            if (planRefuses()) throw leavePlan();
            if (
              requiredTool &&
              !live.catalog.entries.some((entry) => entry.name === requiredTool)
            )
              throw new RpcUserError(
                'Enable the Agent tools to use this Codex command.',
                'PROVIDER_SESSION_UNSUPPORTED_OPTION',
              );
          }
          const text = turnText({ ...input, text: redactText(expanded.text) });
          if (!live.commandFits?.(text))
            throw new ProviderSessionChatAdapterError(
              'unsupported-option',
              'Expanded Pi command exceeds the model window',
            );
          const nextGate = expanded.nextGate;
          if (nextGate === undefined) return text;
          // The change applies only after the runtime accepts the turn.
          return {
            text,
            commit: () => {
              if (current(chat, live)) chat.codexGate = { enabled: nextGate };
            },
          };
        },
        async inference(op, body, onChunk) {
          const { chat } = active(op);
          return source.send(
            op.request,
            JSON.stringify(piPlanRequest(body, chat.mode === 'plan')),
            onChunk,
            op.signal,
            op.effort,
          );
        },
        describe,
      });
      reason =
        'Pi could not open this workspace, model or history. Check the model window and chat settings.';
      const switching = request.attach && source.describe(request).previous;
      let session: ProviderSession;
      try {
        session = await runtime.open(request, signal);
      } catch (error) {
        if (
          switching &&
          request.attach &&
          !signal?.aborted &&
          !owner.signal.aborted &&
          version === generation()
        ) {
          source.refuseChange(request.attach.nativeSessionId);
          changeRefused = true;
          reason =
            chat.failure ??
            'Pi could not start the selected model, so the next send will use the previous model.';
          throw error;
        }
        reason =
          error instanceof Error && error.name === 'PiDescribeTimeout'
            ? 'Pi tool setup timed out. Try again.'
            : (chat.failure ?? reason);
        throw error;
      }
      const grant = source.grants.current(id, request.model);
      if (
        !grant ||
        owner.signal.aborted ||
        !source.remember(id, session.nativeSessionId, () =>
          journal.acceptModel(session.nativeSessionId),
        )
      ) {
        // The consent can be gone here, so use the binding of the open journal.
        const binding = request.attach
          ? undefined
          : journal.openBinding(session.nativeSessionId);
        await session.close();
        if (binding) journal.delete(binding);
        throw new Error(reason);
      }
      grant.signal.addEventListener(
        'abort',
        () => {
          if (chats.get(id) === chat && chat.live?.port === session) revoke(id);
        },
        { once: true },
      );
      session.getPermission = () => chat.mode;
      session.setPermission = async (mode) => {
        if (chats.get(id) !== chat || chat.live?.port !== session)
          throw new Error('Pi chat closed.');
        const live = chat.live;
        permissionChanged(id, mode);
        await catalogReady(live);
        return { timing: 'effectiveNow', revision: chat.revision };
      };
      // A worker that starts again after an idle time is the same chat.
      if (chat.live && !started.has(id)) {
        started.set(id, chat.live.root);
        notify(id, (h, session) =>
          h.sessionStarted({
            ...session,
            source: request.attach ? 'resume' : 'startup',
          }),
        );
      }
      return session;
    } catch {
      if (
        previous &&
        chats.get(id) === previous &&
        !owner.signal.aborted &&
        version === generation()
      ) {
        previous.live?.controller.abort();
        previous.live = undefined;
        previous.failure = undefined;
        source.close(id);
      } else if (owners.get(id) === owner) close(id);
      if (signal?.aborted) throw new Error('Pi open cancelled.');
      if (changeRefused)
        throw new RpcUserError(reason, 'PROVIDER_SESSION_UNAVAILABLE');
      throw new ProviderSessionChatAdapterError('unavailable', reason, {
        providerId: 'ptah-pi',
      });
    } finally {
      opening.delete(id);
    }
  }
  function bind(
    ports: ProviderSessionChatHostPorts,
    retirePool: (id?: string) => Promise<void>,
  ): ProviderSessionChatHostPorts {
    releasePi = retirePool;
    currentTab = (id) => ports.tabId(id);
    const windows = new WeakMap<object, ReturnType<typeof options.capture>>();
    return {
      ...ports,
      async prepare(config, id) {
        let capture: ReturnType<typeof options.capture> | undefined;
        try {
          if (
            isPiChoice(
              options.settings.readGlobal('provider.ptah-pi.selection'),
            )
          )
            capture = options.capture();
        } catch {
          /* Only Pi requires a window. */
        }
        const prepared = await ports.prepare(config, id);
        if (prepared.seed.profile === 'pi' && prepared.open && capture) {
          const savedOnly = PI_CHILD_SAVED_ONLY in config;
          windows.set(prepared.open, () => {
            const owner = capture();
            return owner && { ...owner, savedOnly };
          });
        }
        return prepared;
      },
      async acquire(request, signal) {
        if (request.seed.profile !== 'pi')
          return ports.acquire(request, signal);
        const id = request.sessionId;
        noteTab(id, request.tabId);
        if (!owners.has(id)) {
          const owner = request.open && windows.get(request.open)?.();
          if (!owner || owner.signal.aborted)
            throw new Error('Pi needs its original chat window.');
          owners.set(id, owner);
          owner.signal.addEventListener(
            'abort',
            () => {
              if (owners.get(id) === owner) revoke(id);
            },
            { once: true },
          );
        }
        try {
          // The saved chat binding supersedes the original composer selection on resume.
          return await ports.acquire(
            request.resume
              ? { ...request, seed: { ...request.seed, model: undefined } }
              : request,
            signal,
          );
        } catch (error) {
          if (!chats.has(id)) close(id);
          throw error;
        }
      },
      async release(id, reason) {
        const chat = chats.get(id);
        if (owners.has(id)) close(id, reason);
        try {
          return await ports.release(id, reason);
        } finally {
          if (chat?.sweepPromise) await chat.sweepPromise;
        }
      },
      async releaseAll() {
        const closing = [...chats.values()];
        for (const id of owners.keys()) close(id, 'disposed');
        try {
          return await ports.releaseAll();
        } finally {
          await Promise.allSettled(
            closing.map((chat) => chat.sweepPromise ?? Promise.resolve()),
          );
        }
      },
    };
  }
  return {
    branches: createPiBranches((id) => {
      const source = settingsConnection();
      if (!source) throw new Error('Pi storage unavailable.');
      return {
        history,
        historyDirectory: source.historyDirectory,
        roots: services.roots(),
        busy: opening.has(id) || !!chats.get(id)?.live?.turnId,
        redactText,
        copyChoice: source.copyChoice,
        forget: source.forget,
      };
    }),
    async readHistory(session, workspacePath, nativeId) {
      const root = realpathSync(workspacePath);
      const directory = join(realpathSync(options.userData), 'pi', 'history');
      if (isPiPolicyRoot(root, directory))
        throw new Error('Unsafe Pi history location.');
      const snapshot = new PiHistory(directory, 'read-only').read(
        {
          session,
          nativeId,
          root,
          workspace: hash(root),
        },
        history,
      );
      return {
        events: snapshot.stream,
        stats: piRestoredStats(session, snapshot),
      };
    },
    generation,
    settingsConnection,
    selection: (input) =>
      generation() === undefined ? undefined : connection?.selection(input),
    open,
    bind,
    permissionChanged,
    revoke,
    async closeChat(id: string) {
      const chat = chats.get(id);
      if (owners.has(id)) close(id);
      if (chat?.sweepPromise) await chat.sweepPromise;
    },
    quit() {
      quitting = true;
    },
    async dispose() {
      disposed = quitting = true;
      connection?.dispose();
      retire();
      protectedValues.clear();
      await waitForStop().catch(() =>
        services.logger.warn('Pi shutdown timed out.'),
      );
      for (const dir of [...ledgerDirs]) removeLedgerDir(dir);
    },
  };
}

/** A root covers itself and each folder below it, never another Windows drive. Both paths are canonical. */
export function isPiPolicyRoot(policyRoot: string, workspace: string) {
  const rel = relative(policyRoot, workspace);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

/**
 * Settings straight from the file layer. The shared settings store caches each
 * value and does not see an edit of the file by the user or another process,
 * so a running chat would continue after the Pi model is removed there.
 *
 * Pi runs only while the file holds a model for it. An unfinished write, a
 * missed change event or an unreadable file cannot keep it running.
 */
export function piSettings(
  files: Pick<PtahFileSettingsManager, 'get' | 'watch' | 'readStored'>,
): Host['settings'] {
  // Each worker message asks for the saved model, so one look at the file that
  // has it counts for a short time. A change event or another value in memory
  // needs a new look: a write that is not finished can still fail.
  let last: { value: unknown; stored: unknown; at: number } | undefined;
  return {
    readGlobal: <T>(key: string) => {
      const value = files.get<T>(key);
      if (key !== 'provider.ptah-pi.selection') return value;
      if (value == null) return value;
      if (last && last.value === value && performance.now() - last.at < 250)
        return last.stored as T;
      const stored = files.readStored(key);
      last =
        stored == null ? undefined : { value, stored, at: performance.now() };
      return stored as T | undefined;
    },
    watchGlobal: (key, listener) =>
      files.watch(key, (value) => {
        // Two quick writes can hide a removal behind a pending new value.
        last = undefined;
        listener(value);
      }),
  };
}

/**
 * Custom connections from the same source as the change events. The shared
 * store publishes a new address later, so a check during the event would
 * still approve the old one.
 */
export function piConnections(
  settings: Host['settings'],
): Services['connections'] {
  return {
    get(id) {
      // CustomProviderStore.get also publishes its entries to all providers.
      // The value here can be an edit that is not saved yet, so only read it.
      const entries = settings.readGlobal<unknown>(CUSTOM_PROVIDER_ENTRIES_KEY);
      if (!Array.isArray(entries) || isBuiltInProviderId(id)) return undefined;
      // The first valid entry wins, as in the shared registry.
      for (const entry of entries) {
        const parsed = CustomProviderEntrySchema.safeParse(entry);
        if (parsed.success && parsed.data.id === id) return parsed.data;
      }
      return undefined;
    },
  };
}

export function createElectronPiRuntime(
  container: DependencyContainer,
  electron: {
    getMainWindow(): BrowserWindow | null;
    dialog: typeof dialog;
    utilityProcess: typeof utilityProcess;
    bundleDir: string;
    userData: string;
  },
) {
  const { fileSettings } = container.resolve<
    IWorkspaceProvider & { fileSettings: PtahFileSettingsManager }
  >(PLATFORM_TOKENS.WORKSPACE_PROVIDER);
  const settings = piSettings(fileSettings);
  const logger = container.resolve<Logger>(TOKENS.LOGGER);
  const assignJob = createPiWorkerJobs(
    {
      assignToNewJob: (pid) =>
        container
          .resolve<IWindowsJobAssigner>(PLATFORM_TOKENS.WINDOWS_JOB_ASSIGNER)
          .assignToNewJob(pid),
    },
    (message) => logger.warn(message),
  );
  // Resolved on use, so the registration order does not matter here.
  const childPolicies = () =>
    container.isRegistered(
      SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
      true,
    )
      ? container.resolve<UnattendedSessionPolicyRegistry>(
          SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
        )
      : undefined;
  const runtime = createPiComposition({
    userData: electron.userData,
    settings,
    logger,
    capture() {
      const window = electron.getMainWindow();
      const frame =
        window && !window.isDestroyed()
          ? window.webContents.mainFrame
          : undefined;
      return () => {
        if (
          !window ||
          !frame ||
          window.isDestroyed() ||
          window.webContents.mainFrame !== frame ||
          electron.getMainWindow() !== window
        )
          return undefined;
        const controller = new AbortController();
        const contents = window.webContents;
        const abort = () => controller.abort();
        const navigate = (
          _event: unknown,
          _url: string,
          inPlace: boolean,
          mainFrame: boolean,
        ) => {
          if (mainFrame && !inPlace) abort();
        };
        window.once('closed', abort);
        contents.once('destroyed', abort);
        contents.on('did-start-navigation', navigate);
        return {
          signal: controller.signal,
          showMessageBox: (options) =>
            electron.dialog.showMessageBox(window, options),
          dispose() {
            window.off('closed', abort);
            contents.off('destroyed', abort);
            contents.off('did-start-navigation', navigate);
          },
        };
      };
    },
    services() {
      const workspace = container.resolve<IWorkspaceProvider>(
        PLATFORM_TOKENS.WORKSPACE_PROVIDER,
      );
      return {
        userData: electron.userData,
        fetch,
        logger,
        connections: piConnections(settings),
        keys: container.resolve<AuthSecretsService>(
          TOKENS.AUTH_SECRETS_SERVICE,
        ),
        secrets: container.resolve<ISecretStorage>(
          PLATFORM_TOKENS.SECRET_STORAGE,
        ),
        roots: () => workspace.getWorkspaceFolders(),
        spawn: piProcessFactory(
          electron.bundleDir,
          electron.utilityProcess,
          assignJob,
        ),
        get manager() {
          return container.resolve<AgentProcessManager>(
            TOKENS.AGENT_PROCESS_MANAGER,
          );
        },
        children: {
          previewPiChild: (request) =>
            container
              .resolve<SessionSpawnerService>(
                CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER,
              )
              .previewPiChild(request),
        },
        mcpGateway: container.isRegistered(PLATFORM_TOKENS.MCP_GATEWAY, true)
          ? container.resolve<IMcpGateway>(PLATFORM_TOKENS.MCP_GATEWAY)
          : undefined,
        bridge: (current) =>
          container
            .resolve<CodeExecutionMCP>(TOKENS.CODE_EXECUTION_MCP)
            .createNativeToolBridge(current),
        asksOnPage: (sessionId) =>
          container
            .resolve<ProviderSessionChatAdapter | null>(
              SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER,
            )
            ?.asksOnPage(sessionId) === true,
        askQuestion: (...args) =>
          container
            .resolve<SdkPermissionHandler>(SDK_TOKENS.SDK_PERMISSION_HANDLER)
            .askPiQuestion(...args),
        askPlan: (...args) =>
          container
            .resolve<SdkPermissionHandler>(SDK_TOKENS.SDK_PERMISSION_HANDLER)
            .askPiPlan(...args),
        childPolicy: (ids) => {
          const policies = childPolicies();
          return ids.map((id) => policies?.get(id)).find((policy) => policy);
        },
        async setChatMode(sessionId, mode) {
          const adapter = container.resolve<ProviderSessionChatAdapter | null>(
            SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER,
          );
          if (!adapter?.owns(sessionId))
            throw new Error('The Pi chat is not open.');
          await leavePiPlanMode(
            {
              adapter,
              store: container.resolve<SessionMetadataStore>(
                SDK_TOKENS.SDK_SESSION_METADATA_STORE,
              ),
              registry: childPolicies(),
            },
            sessionId,
            mode,
          );
          await container
            .resolve<Pick<WebviewManager, 'broadcastMessage'>>(
              TOKENS.WEBVIEW_MANAGER,
            )
            .broadcastMessage(MESSAGE_TYPES.PLAN_MODE_CHANGED, { sessionId })
            .catch(() => logger.warn('PI_MODE_CHIP_NOT_UPDATED'));
        },
        discoverCommands: (root) =>
          container
            .resolve<{ discoverCommands: PiDiscoverCommands }>(
              TOKENS.COMMAND_DISCOVERY_SERVICE,
            )
            .discoverCommands(root),
        discoverAgents: (root) =>
          container
            .resolve<{
              discoverAgents: NonNullable<PiRuntimePorts['discoverAgents']>;
            }>(TOKENS.AGENT_DISCOVERY_SERVICE)
            .discoverAgents(root),
        hooks: resolvePiHookRegistries(container, logger),
        async skills(root) {
          const resolver = container.resolve<ICapabilityResolver>(
            SDK_TOKENS.SDK_CAPABILITY_RESOLVER,
          );
          const policy = await resolver.resolve(root);
          if (
            policy.status !== 'verified' ||
            !policy.ptahEnabled ||
            !isPiPolicyRoot(policy.physicalRoot, root)
          )
            throw new Error('Pi tools unavailable.');
          const loader = container.resolve<PluginLoaderService>(
            SDK_TOKENS.SDK_PLUGIN_LOADER,
          );
          return loader.resolveCurrentPluginPaths(root).flatMap((path) =>
            loader
              .discoverSkillsForPlugins([path])
              .filter(
                (s) =>
                  !policy.disabledPluginIds.includes(s.pluginId) &&
                  !policy.deniedSkillNames.includes(s.skillId) &&
                  !policy.deniedSkillNames.includes(
                    s.pluginId + ':' + s.skillId,
                  ),
              )
              .map((s) => ({
                name: s.invocationName,
                description: s.description,
                directory: join(path, 'skills', s.skillId),
              })),
          );
        },
      };
    },
  });
  registerPiChildConsent(container, (path, id) =>
    runtime.settingsConnection()?.savedChildConsent(path, id),
  );
  return runtime;
}
