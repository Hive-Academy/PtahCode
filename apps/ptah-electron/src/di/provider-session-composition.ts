/**
 * Electron provider-session chat composition (plan component 11, P8): binds
 * the host side of the provider-session main chat (Antigravity in P8) over
 * one `ProviderSessionPool` and the ACP provider-session runtime.
 *
 * Mirrors the Codex binding: everything is built first, without registering
 * anything; the native chat core finish calls `register` in the same
 * synchronous step as the core tokens, so a failure can never leave
 * provider-session ports without the core. A failure here is logged by the
 * caller and leaves `providerSessions: []`; Claude and Codex are unaffected.
 */
import { createPiSettings, piPickerModels } from './pi/pi-settings';
import type { createPiConnection } from './pi/pi-connection';
import { ContainedCommandTemplates } from '@ptah-extension/workspace-intelligence';
import { PI_UNCONFIGURED_STATUS, PI_ON_STATUS } from '@ptah-extension/shared';
import type { PiComposition } from './pi/pi-composition';
import type { PiChatRuntimePort } from '@ptah-extension/provider-session-contracts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import which from 'which';
import type { DependencyContainer } from 'tsyringe';
import {
  TOKENS,
  type Logger,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  ProcessTerminationError,
  resolveAuthProviderKey,
  type IMcpCallerCredentials,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import {
  SETTINGS_TOKENS,
  providerReasoningEffortDef,
  providerSelectedModelDef,
  type CustomAcpAgentStore,
} from '@ptah-extension/settings-core';
import {
  SDK_TOKENS,
  isBackgroundRunError,
  createProviderSessionUsagePersistence,
  ProviderSessionUsageLedger,
  type ManualCompactAdmission,
  type SessionUsageSink,
  type IBackgroundNativeRunner,
  type IBackgroundNativeRunnerRegistry,
  ProviderSessionChatAdapterError,
  type ProviderSessionChatAdapter,
  type ProviderSessionHistoryPort,
  type SessionApprovalRouter,
  type SessionMetadataStore,
  type NativeSessionControls,
  restoreChildLimit,
  type UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  createStoredLoopbackCatalog,
  NativeApiKeyAccess,
  type ProviderModelsService,
  type ProviderOwnerResolver,
  quotaOwnerRefFromKey,
  unknownOwnerKey,
  type PlanLimitLedgerService,
  prewarmAntigravityCliUsage,
} from '@ptah-extension/auth-providers';
import {
  createProviderSessionBackgroundRunner,
  laneAcpBaseEnv,
  laneAcpCommandPreparer,
  type BackgroundAcpProviderId,
  type ProviderSessionBackgroundRunnerOptions,
  type CliDetectionService,
} from '@ptah-extension/cli-agent-runtime';
import {
  ANTIGRAVITY_ACP_PTAH_MCP_NAME,
  ANTIGRAVITY_ACP_PTAH_MCP_TOOL_PREFIX,
  antigravityAcpProfile,
  copilotAcpProfile,
  AcpProviderSessionError,
  copilotPromptLimit,
  createAcpProviderSessionRuntime,
  createCustomAcpProfile,
  kimiAcpProfile,
  type AcpCommandPreparer,
  type AcpVendorProfile,
} from '@ptah-extension/acp-runtime';
import {
  AUTOCOMPLETE_ANTIGRAVITY_LOOKUP,
  type AntigravityCommandLookup,
  PI_SETTINGS_PORT,
  CHAT_TOKENS,
  ConnectionCheckRecorder,
  UserLaneSubmissionRecorder,
  ProviderSessionPool,
  createProviderSessionAuthStatusProbe,
  createProviderSessionChatHostPorts,
  createProviderSessionHistoryPort,
  createProviderSessionNativeControls,
  createProviderSessionOpenRequests,
  resolveSavedCodexPermissionLevel,
  SESSION_DELETE_TOKENS,
  type NativeSessionControlsDeps,
  type ProviderSessionAuthLane,
  type ProviderSessionAuthProfile,
  type ProviderSessionAuthStatusProbe,
  type ProviderSessionChatHostPorts,
  type ProviderSessionChatHostPortsDeps,
  type ProviderSessionDeleteRelease,
  type ProviderSessionPidLedger,
  type ProviderSessionPoolRuntime,
  type SessionControlSettings,
} from '@ptah-extension/rpc-handlers';
import {
  customAcpProviderId,
  MESSAGE_TYPES,
  nativeApiKeySlotFor,
  type EffortLevel,
  type ProviderInfo,
  type ProviderSessionProfileId,
  type RuntimeHostCapabilities,
  type SessionId,
} from '@ptah-extension/shared';
import type { ElectronCodexIdentityLookup } from './codex-binding.types';
import type { ElectronNativeChatCore } from './native-chat-core-composition';
import { recordAntigravityPromptLimit } from './chat-limit-evidence';
import { trackElectronProviderSessionBinding } from './provider-session-binding-registry';
import {
  createElectronCustomAcpAgentsPort,
  customAcpCommandPreparer,
} from './custom-acp-composition';
import { createElectronBackgroundMcpAttachmentFactory } from './background-mcp-attachment-factory';

/** The profiles this host admits for native chat. */
export const ELECTRON_PROVIDER_SESSION_PROFILES = [
  'antigravity',
  'copilot',
  'kimi',
] as const satisfies readonly ProviderSessionProfileId[];

/**
 * Per-profile ACP behavior. The load flag enables an attempt; the runtime
 * still checks the agent's advertised capabilities before sending a request.
 */
type AdmittedProfile = (typeof ELECTRON_PROVIDER_SESSION_PROFILES)[number];
const PROFILE_TABLE: Readonly<
  Record<
    AdmittedProfile,
    {
      readonly acp: AcpVendorProfile;
      readonly load: boolean;
      readonly ptahMcpToolPrefix?: string;
      /** The name the agent gives Ptah's attachment. */
      readonly ptahMcpServerName?: string;
    }
  >
> = {
  antigravity: {
    acp: antigravityAcpProfile,
    load: true,
    ptahMcpToolPrefix: ANTIGRAVITY_ACP_PTAH_MCP_TOOL_PREFIX,
    ptahMcpServerName: ANTIGRAVITY_ACP_PTAH_MCP_NAME,
  },
  copilot: {
    acp: copilotAcpProfile,
    load: true,
  },
  // No live `kimi acp` probe confirms `session/load` (history replay) or the
  // tool-name prefix the agent puts on Ptah's MCP tools (kimi-acp-profile.ts
  // documents the same verification gap). `load: false` is the conservative
  // default: a resumed session reopens fresh rather than risking a guessed
  // replay path. The prefix follows Ptah's own attachment name (`'ptah'`,
  // unrenamed by `kimiAcpProfile.buildMcpServers`) in the same `mcp_<name>_`
  // shape Antigravity's agent uses; if Kimi's agent names tool calls
  // differently, this prefix simply never matches, so the UI drops the
  // cosmetic Ptah-tool relabeling instead of mislabeling something else.
  kimi: {
    acp: kimiAcpProfile,
    load: false,
    ptahMcpToolPrefix: 'mcp_ptah_',
    ptahMcpServerName: 'ptah',
  },
};

function isAdmittedProfile(
  profile: ProviderSessionProfileId,
): profile is AdmittedProfile {
  return (
    ELECTRON_PROVIDER_SESSION_PROFILES as readonly ProviderSessionProfileId[]
  ).includes(profile);
}

const BACKGROUND_PROVIDER_IDS = {
  antigravity: 'antigravity-cli',
  copilot: 'copilot-cli',
  kimi: 'kimi-cli',
} as const satisfies Record<AdmittedProfile, BackgroundAcpProviderId>;

const BACKGROUND_COMMANDS = {
  antigravity: 'agy',
  copilot: 'copilot',
  kimi: 'kimi',
} as const satisfies Record<AdmittedProfile, string>;

function findBackgroundBinary(profile: AdmittedProfile): string | null {
  // A PATH lookup avoids opening a version or ACP process just to detect installation.
  const path = which.sync(BACKGROUND_COMMANDS[profile], { nothrow: true });
  if (path) return path;
  if (profile === 'kimi') {
    const home = process.env['HOME'] || process.env['USERPROFILE'] || homedir();
    const names =
      process.platform === 'win32' ? ['kimi.exe', 'kimi.cmd'] : ['kimi'];
    for (const name of names) {
      const candidate = join(home, '.kimi-code', 'bin', name);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Try the next executable name from the installer.
      }
    }
  }
  return null;
}

export interface ElectronProviderSessionBindingInput {
  readonly piRuntime?: PiChatRuntimePort & {
    settingsConnection?(): ReturnType<typeof createPiConnection> | undefined;
  } & Partial<
      Pick<PiComposition, 'bind' | 'readHistory' | 'quit' | 'closeChat'>
    > &
    (
      | Pick<PiComposition, 'permissionChanged' | 'revoke'>
      | { permissionChanged?: never; revoke?: never }
    );
  /** WorkspaceScopeResolver.readForPath; values are unknown until validated. */
  readonly scopeResolver: {
    readForPath(
      globalKey: string,
      workspacePath: string,
      appScopable?: boolean,
    ): unknown;
  };
  readonly settingsStore: NativeSessionControlsDeps['store'];
  /** Persistent ledger the pool records its pids in (crash sweep). */
  readonly pidLedger: ProviderSessionPidLedger;
  /** Environment the agent starts from; defaults to the host env, cleaned. */
  readonly baseEnv?: () => Readonly<Record<string, string | undefined>>;
  /** Spawn command preparer; defaults to the lane one (Windows `.cmd` shims). */
  readonly prepareCommand?: AcpCommandPreparer;
}

/**
 * A built provider-session binding whose ports are not registered yet. The
 * native chat core finish registers it with the core.
 */
export interface ElectronProviderSessionPendingBinding {
  readonly profiles: readonly ProviderSessionProfileId[];
  /** Register the ports, controls, history, auth probe; call at most once. */
  register(): void;
  /** Close every agent process; safe before and after `register`. */
  dispose(): Promise<void>;
}

const PROVIDER_SESSION_INFO: ProviderInfo = {
  // The adapter label, like Codex's `codex-app-server`: never `ptah-cli`. The
  // session's provider (`antigravity-cli`) rides on its runtime identity.
  id: 'provider-session',
  name: 'Provider Session',
  vendor: 'Ptah',
  version: '1',
  description: 'Native provider-session chat runtime (ACP agents)',
  capabilities: {
    streaming: true,
    fileAttachments: false,
    contextManagement: true,
    sessionPersistence: true,
    multiTurn: true,
    codeGeneration: true,
    imageAnalysis: false,
    functionCalling: true,
  },
};

function effortOf(value: unknown): EffortLevel | undefined {
  if (value === undefined || value === '') return undefined;
  if (
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max'
  )
    return value;
  throw new ProviderSessionChatAdapterError('runtime-failed', 'settings');
}

/**
 * Effective settings of a provider session for the native controls: the
 * persisted binding's workspace and provider, then the saved model, effort and
 * permission under that provider's settings namespace.
 */
export function createProviderSessionControlSettings(
  lookup: Pick<ElectronCodexIdentityLookup, 'lookup'>,
  scopeResolver: ElectronProviderSessionBindingInput['scopeResolver'],
): (sessionId: SessionId) => SessionControlSettings {
  return (sessionId) => {
    const binding = lookup.lookup(sessionId);
    const identity = binding?.live ?? binding?.persisted;
    if (
      !identity ||
      identity.sessionId !== sessionId ||
      identity.runtime !== 'provider-session'
    )
      throw new ProviderSessionChatAdapterError('unavailable', 'settings');
    const workspacePath = binding?.workspacePath;
    if (!workspacePath)
      throw new ProviderSessionChatAdapterError('unavailable', 'settings');
    const authKey = resolveAuthProviderKey('thirdParty', identity.providerId);
    const read = (name: string) =>
      scopeResolver.readForPath(name, workspacePath, true);
    const modelDef = providerSelectedModelDef(authKey);
    const effortDef = providerReasoningEffortDef(authKey);
    const model = modelDef.schema.safeParse(
      read(modelDef.key) ?? modelDef.default,
    );
    const effort = effortDef.schema.safeParse(
      read(effortDef.key) ?? effortDef.default,
    );
    if (!model.success || !effort.success)
      throw new ProviderSessionChatAdapterError('runtime-failed', 'settings');
    const level = effortOf(effort.data);
    return {
      workspacePath,
      authKey,
      ...(model.data ? { model: model.data } : {}),
      ...(level ? { effort: level } : {}),
      permissionLevel: resolveSavedCodexPermissionLevel(read, () => {
        throw new ProviderSessionChatAdapterError('runtime-failed', 'settings');
      }),
    };
  };
}

type ContextDeps = Pick<
  ProviderSessionChatHostPortsDeps,
  'memory' | 'capabilityResolver' | 'harnessPolicySync'
>;

/**
 * The Ptah context a provider-session start carries (memory blocks, the
 * capability policy, the harness preflight), from the same services Claude
 * chat uses. Each is optional: a host without one starts without it. Memory
 * and the harness sync resolve on use, so binding does not build their graphs.
 */
export function createProviderSessionContextDeps(
  container: DependencyContainer,
): ContextDeps {
  const has = (token: symbol) => container.isRegistered(token, true);
  const deps: { -readonly [K in keyof ContextDeps]: ContextDeps[K] } = {};
  if (has(SDK_TOKENS.SDK_MEMORY_PROMPT_INJECTOR)) {
    const memory = () =>
      container.resolve<NonNullable<ContextDeps['memory']>>(
        SDK_TOKENS.SDK_MEMORY_PROMPT_INJECTOR,
      );
    deps.memory = {
      buildSessionStartBlock: (...args) =>
        memory().buildSessionStartBlock(...args),
      buildBlock: (...args) => memory().buildBlock(...args),
    };
  }
  if (has(SDK_TOKENS.SDK_CAPABILITY_RESOLVER)) {
    deps.capabilityResolver = container.resolve<
      NonNullable<ContextDeps['capabilityResolver']>
    >(SDK_TOKENS.SDK_CAPABILITY_RESOLVER);
  }
  if (has(SDK_TOKENS.SDK_HARNESS_POLICY_SYNC)) {
    deps.harnessPolicySync = {
      apply: (...args) =>
        container
          .resolve<NonNullable<ContextDeps['harnessPolicySync']>>(
            SDK_TOKENS.SDK_HARNESS_POLICY_SYNC,
          )
          .apply(...args),
    };
  }
  return deps;
}

const COPILOT_AUTH_PROBE_TIMEOUT_MS = 10_000;

/**
 * The lane adapter surface of one built-in profile, read on every probe. A
 * custom ACP agent has no lane adapter and no sign-in, so like Pi it never
 * comes here.
 */
function authLane(
  cliDetection: Pick<CliDetectionService, 'getAdapter'>,
  profile: AdmittedProfile,
): ProviderSessionAuthLane {
  const lane = cliDetection.getAdapter(profile);
  return {
    detect: async () => {
      try {
        return lane ? await lane.detect() : { installed: false };
      } catch {
        throw new Error('Provider-session CLI detection failed.');
      }
    },
    ...(lane?.ensureTokensFresh && {
      ensureTokensFresh: async () => {
        try {
          return (await lane.ensureTokensFresh?.()) === true;
        } catch {
          throw new Error('Provider-session token freshness check failed.');
        }
      },
    }),
  };
}

type SessionRuntime = ProviderSessionPoolRuntime['runtime'];
type LiveSession = Awaited<ReturnType<SessionRuntime['open']>>;

/** The recorder is registered later in bootstrap. Resolve it only on a current rejection. */
function geminiCredentials(container: DependencyContainer) {
  const keys = container.isRegistered(NativeApiKeyAccess, true)
    ? container.resolve(NativeApiKeyAccess)
    : undefined;
  const revision = () => keys?.revision('gemini-api');
  const ownerKey = (key: string) => {
    const owner = container
      .resolve<ProviderOwnerResolver>(
        AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER,
      )
      .ownerForCredential('gemini-api', key);
    return owner.identityKind === 'credential' ? owner.key : undefined;
  };
  const failed = (
    expected: number,
    reason: 'credential-rejected' | 'method-unsupported' | 'timeout',
  ) => {
    if (revision() !== expected) return;
    const checks = container.resolve(ConnectionCheckRecorder);
    // Sequence at failure so an in-flight probe cannot erase this evidence.
    checks.complete(checks.begin('gemini-api'), {
      status: 'failed',
      reason,
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    });
  };
  const rejected = (expected: number) =>
    failed(expected, 'credential-rejected');
  const registerSession = (
    sessionId: string,
    key: string | undefined,
    model?: string,
  ) => {
    if (!container.isRegistered(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, true))
      return;
    const owner = key ? quotaOwnerRefFromKey(key) : null;
    container
      .resolve<PlanLimitLedgerService>(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER)
      .setSessionOwner(
        sessionId,
        owner?.providerId === 'gemini-api' &&
          owner.identityKind === 'credential'
          ? owner
          : null,
        model ?? null,
      );
  };
  return { keys, revision, ownerKey, failed, rejected, registerSession };
}

type GeminiCredentials = ReturnType<typeof geminiCredentials>;

function geminiRuntime(
  runtime: SessionRuntime,
  credentials: GeminiCredentials,
  revision: number,
  logger: Logger,
): SessionRuntime {
  // ACP fans out events to every subscriber and ends subscriptions on close.
  async function observe(session: LiveSession): Promise<void> {
    for await (const event of session.events(new AbortController().signal)) {
      if (event.type === 'error' && event.error.code === 'auth-required') {
        credentials.rejected(revision);
        return;
      }
    }
  }
  return {
    async open(request, signal) {
      const key = request.apiKeyEnv?.['GEMINI_API_KEY'];
      if (request.credentialKind !== 'api-key' || !key)
        throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      const ownerKey = credentials.ownerKey(key);
      try {
        const session = await runtime.open(request, signal);
        credentials.registerSession(request.runId, ownerKey, request.model);
        void observe(session).catch(() => {
          logger.warn('Failed to observe Gemini API session authentication.');
        });
        // Keep ACP's live getters intact and bind spend to this process only.
        return Object.assign(session, { ownerKey });
      } catch (error) {
        // D-31/D-45: only auth-required rejects the key; the other two are check failures.
        if (error instanceof AcpProviderSessionError) {
          if (error.code === 'auth-required') credentials.rejected(revision);
          else if (error.code === 'protocol-unsupported')
            credentials.failed(revision, 'method-unsupported');
          else if (error.code === 'handshake-timeout')
            credentials.failed(revision, 'timeout');
        }
        throw error;
      }
    },
  };
}

type RoleUsage = Parameters<
  NonNullable<ProviderSessionBackgroundRunnerOptions['onTurnUsage']>
>[0];
interface RoleLaunch {
  revision?: number;
  ownerKey?: string;
  turns: Array<{ usage: RoleUsage; endedAtMs: number }>;
}

function backgroundRunner(
  options: ProviderSessionBackgroundRunnerOptions,
  credentials: GeminiCredentials,
  container: DependencyContainer,
  logger: Logger,
): IBackgroundNativeRunner {
  const agy = options.providers['antigravity-cli'];
  if (!agy) return createProviderSessionBackgroundRunner(options);
  // The runner creates its own signal. Keep only non-secret metadata per async run.
  const launches = new AsyncLocalStorage<RoleLaunch>();
  const runner = createProviderSessionBackgroundRunner({
    ...options,
    onTurnUsage(usage) {
      launches.getStore()?.turns.push({ usage, endedAtMs: Date.now() });
    },
    providers: {
      ...options.providers,
      'gemini-api': {
        ...agy,
        async apiKeyEnv(signal) {
          const launch = launches.getStore();
          if (!launch || signal.aborted) return undefined;
          const revision = credentials.revision();
          if (revision === undefined) return undefined;
          const credential = await credentials.keys?.forLaunch(
            'gemini-api',
            revision,
          );
          if (
            !credential ||
            signal.aborted ||
            credentials.revision() !== revision
          )
            return undefined;
          launch.ownerKey = credentials.ownerKey(credential.apiKey);
          launch.revision = revision;
          return credential.env;
        },
      },
    },
  });
  return {
    kind: runner.kind,
    availability: (id) => runner.availability(id),
    shutdown: (budget) => runner.shutdown(budget),
    forceKill: () => runner.forceKill(),
    async run(request, target, owner) {
      const { providerId } = target;
      const api = providerId === 'gemini-api';
      if (!api && providerId !== 'antigravity-cli')
        return runner.run(request, target, owner);
      const launch: RoleLaunch = { turns: [] };
      let startedAtMs = Date.now();
      let result: Awaited<ReturnType<typeof runner.run>> | undefined;
      try {
        const completed = await launches.run(launch, () =>
          runner.run(request, target, owner),
        );
        result = api ? { ...completed, ownerKey: launch.ownerKey } : completed;
        return result;
      } catch (error) {
        if (
          launch.revision !== undefined &&
          isBackgroundRunError(error) &&
          error.cause === 'auth' &&
          error.code === 'signed-out'
        )
          credentials.rejected(launch.revision);
        throw error;
      } finally {
        // Validation can fail after billable prompts, leaving no final result.
        try {
          if (
            launch.turns.length &&
            container.isRegistered(PLATFORM_TOKENS.SESSION_USAGE_SINK, true)
          ) {
            const sink = container.resolve<SessionUsageSink | null>(
              PLATFORM_TOKENS.SESSION_USAGE_SINK,
            );
            const capture = createProviderSessionUsagePersistence(sink, logger);
            const ledger = new ProviderSessionUsageLedger(
              owner.jobId,
              api ? 'api-key' : 'subscription',
              false,
              { profile: 'antigravity' },
            );
            for (const { usage, endedAtMs } of launch.turns) {
              const model = usage.model || result?.model || target.model;
              const recorded = ledger.record(
                model,
                usage,
                endedAtMs - startedAtMs,
                undefined,
              );
              capture.record({
                sessionId: owner.jobId,
                providerId,
                ownerKey: result?.ownerKey ?? launch.ownerKey,
                workspacePath: request.workspaceRoot,
                model,
                usage,
                startedAtMs,
                endedAtMs,
                recorded: { ...recorded, runId: owner.jobId },
              });
              startedAtMs = endedAtMs;
            }
          }
        } catch {
          logger.warn('Failed to persist background provider usage.');
        }
      }
    },
  };
}

/**
 * Starts the Antigravity usage prewarm with each open. The pool aborts the
 * per-open signal only for its caller or its dispose, never after a
 * successful open, so it stops the prewarm at shutdown without cutting a
 * normal read; an open that is already aborted starts none.
 */
export function withAntigravityUsagePrewarm(
  runtime: ProviderSessionPoolRuntime['runtime'],
  logger: Logger,
): ProviderSessionPoolRuntime['runtime'] {
  return {
    open: (request, signal) => {
      if (!signal?.aborted && request.credentialKind !== 'api-key')
        prewarmAntigravityCliUsage(logger, signal);
      return runtime.open(request, signal);
    },
  };
}

/**
 * Build the provider-session binding. Registers nothing: the core finish
 * calls `register`. The identity lookup belongs to the core; this binding
 * never disposes it.
 */
export function bindElectronProviderSessionChat(
  container: DependencyContainer,
  core: Pick<ElectronNativeChatCore, 'lookup'>,
  input: ElectronProviderSessionBindingInput,
): ElectronProviderSessionPendingBinding {
  const logger = container.resolve<Logger>(TOKENS.LOGGER);
  const profiles: readonly AdmittedProfile[] =
    ELECTRON_PROVIDER_SESSION_PROFILES;
  const spawner = container.resolve<IProcessSpawner>(
    SDK_TOKENS.SDK_PROCESS_SPAWNER,
  );
  const cliDetection = container.resolve<
    Pick<CliDetectionService, 'getDetection' | 'getAdapter'>
  >(TOKENS.CLI_DETECTION_SERVICE);
  const metadataStore = container.resolve<SessionMetadataStore>(
    SDK_TOKENS.SDK_SESSION_METADATA_STORE,
  );
  let copilotAuthentication: 'deferred' | 'signed-out' | 'authenticated' =
    'deferred';
  let copilotAuthRevision = 0;
  const acpDeps = {
    spawner,
    logger,
    // Same spawn policy as the Antigravity lane: a Windows `.cmd` shim is
    // resolved to its target, then the command-line length is checked.
    prepareCommand: input.prepareCommand ?? laneAcpCommandPreparer,
  };
  const acpRuntime = createAcpProviderSessionRuntime({
    ...acpDeps,
    profiles: profiles.map((profile) => PROFILE_TABLE[profile].acp),
    onPromptError: (request, error) => {
      if (request.profile === 'antigravity')
        return recordAntigravityPromptLimit(container, request, error);
      if (request.profile !== 'copilot') return;
      const observedAt = Date.now();
      const limit = copilotPromptLimit(error, observedAt);
      if (!limit) return;
      const ledger = container.resolve<PlanLimitLedgerService>(
        AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER,
      );
      const owner = quotaOwnerRefFromKey(
        unknownOwnerKey('copilot-cli', `session:${request.runId}`),
      );
      if (limit.kind === 'rate-limit' && limit.resetsAt !== undefined) {
        ledger.recordCooldown(owner, { observedAt, until: limit.resetsAt });
        return;
      }
      ledger.recordOwnerEvidence(owner, {
        observedAt,
        source: 'error-derived',
        ...(limit.resetsAt !== undefined && {
          resetsAt: limit.resetsAt,
          resetSource: 'error-derived',
        }),
      });
    },
  });
  const runtimes = new Map<
    ProviderSessionProfileId,
    ProviderSessionPoolRuntime
  >(
    profiles.map((profile) => [
      profile,
      {
        profile,
        runtime:
          profile === 'copilot'
            ? {
                async open(request, signal) {
                  const revision = ++copilotAuthRevision;
                  try {
                    const session = await acpRuntime.open(request, signal);
                    if (revision === copilotAuthRevision)
                      copilotAuthentication = 'authenticated';
                    return session;
                  } catch (error: unknown) {
                    if (
                      revision === copilotAuthRevision &&
                      error instanceof AcpProviderSessionError &&
                      error.code === 'auth-required'
                    ) {
                      copilotAuthentication = 'signed-out';
                    }
                    throw error;
                  }
                },
              }
            : profile === 'antigravity'
              ? withAntigravityUsagePrewarm(acpRuntime, logger)
              : acpRuntime,
        load: PROFILE_TABLE[profile].load,
      },
    ]),
  );
  const piRuntime = input.piRuntime;
  // Absent when the settings registration failed at start: no custom agents.
  const customAcpStore = container.isRegistered(
    SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE,
    true,
  )
    ? container.resolve<CustomAcpAgentStore>(
        SETTINGS_TOKENS.CUSTOM_ACP_AGENT_STORE,
      )
    : undefined;
  const customAcpAgents =
    customAcpStore &&
    createElectronCustomAcpAgentsPort(customAcpStore, {
      logger,
      prepareCommand: acpDeps.prepareCommand,
    });
  // Kept from the change event: each routing decision reads the profiles, and
  // a store read parses the whole list again.
  let customAcpIds = (customAcpStore?.list() ?? []).map(({ id }) => id);
  const chatProfiles = (): readonly ProviderSessionProfileId[] => [
    ...profiles,
    ...(customAcpIds.length > 0 ? (['custom-acp'] as const) : []),
    ...(piRuntime?.generation() === undefined ? [] : (['pi'] as const)),
  ];
  if (piRuntime) {
    runtimes.set('pi', {
      profile: 'pi',
      load: false,
      runtime: {
        open(request, signal) {
          if (request.profile !== 'pi' || piRuntime.generation() === undefined)
            throw new ProviderSessionChatAdapterError(
              'unavailable',
              'pi-runtime',
            );
          return piRuntime.open(request, signal);
        },
      },
    });
  }
  const credentials = container.isRegistered(
    PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
    true,
  )
    ? container.resolve<IMcpCallerCredentials>(
        PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
      )
    : undefined;
  const gemini = geminiCredentials(container);
  const commandTemplates = new ContainedCommandTemplates();
  const webviewManager = container.resolve<
    ProviderSessionChatHostPortsDeps['webviewManager']
  >(TOKENS.WEBVIEW_MANAGER);
  const pool = new ProviderSessionPool({
    antigravityTemplates: (scope, fresh) => {
      if (fresh) commandTemplates.adoptDraft(scope);
      return commandTemplates.forScope(scope);
    },
    invalidateCommands: (scope) => {
      void Promise.resolve(
        webviewManager.broadcastMessage(
          MESSAGE_TYPES.AUTOCOMPLETE_COMMANDS_INVALIDATED,
          scope,
        ),
      ).catch((error) => {
        logger.warn('Command invalidation failed.', { error });
      });
    },
    runtimeFor: (profile, keyRevision, _providerId, customAcp) => {
      if (profile === 'custom-acp')
        // One runtime per open, for one agent: the runtime selects its profile
        // by vendor, which every custom agent shares, and the profile keeps
        // the secrets that were read for this launch.
        return (
          customAcp && {
            profile,
            runtime: createAcpProviderSessionRuntime({
              ...acpDeps,
              prepareCommand: customAcpCommandPreparer(acpDeps.prepareCommand),
              profiles: [
                createCustomAcpProfile(customAcp.entry, {
                  secretEnv: customAcp.secretEnv,
                }),
              ],
            }),
            load: true,
          }
        );
      return profile === 'antigravity' && keyRevision !== undefined
        ? {
            runtime: geminiRuntime(acpRuntime, gemini, keyRevision, logger),
            load: PROFILE_TABLE.antigravity.load,
          }
        : runtimes.get(profile);
    },
    ...(credentials ? { credentials } : {}),
    pidLedger: input.pidLedger,
    logger,
  });
  const unsubscribeKeys = gemini.keys?.onRevisionChange((slot) => {
    if (slot !== nativeApiKeySlotFor('gemini-api')) return;
    void pool.retireStaleKeys('gemini-api', gemini.revision()).catch(() => {
      logger.warn('Failed to retire stale Gemini API sessions.');
    });
  });
  // A removed, edited or re-keyed agent must not keep its old process until the
  // next send. An edit of the settings file by hand changes no revision; the
  // options key of the next send finds that one.
  const customAcpChanges = customAcpStore?.onChange((entries) => {
    const ids = new Set([...customAcpIds, ...entries.map(({ id }) => id)]);
    customAcpIds = entries.map(({ id }) => id);
    for (const id of ids)
      void pool
        .retireStaleKeys(customAcpProviderId(id), customAcpStore.revision(id))
        .catch(() => {
          logger.warn('Failed to retire stale custom agent sessions.');
        });
  });
  const readSavedPermissionLevel = (workspacePath: string) =>
    resolveSavedCodexPermissionLevel(
      (name) => input.scopeResolver.readForPath(name, workspacePath, true),
      () => {
        throw new ProviderSessionChatAdapterError(
          'runtime-failed',
          'permission',
        );
      },
    );
  const openRequests = createProviderSessionOpenRequests({
    piRuntime,
    customAcpAgents,
    cliDetection,
    readSavedPermissionLevel,
    mcpServerRunning: () =>
      container
        .resolve<{ isMcpServerRunning(): boolean }>(CHAT_TOKENS.SDK_CONTEXT)
        .isMcpServerRunning(),
    baseEnv: input.baseEnv ?? laneAcpBaseEnv,
    ptahMcpToolPrefix: (profile) =>
      isAdmittedProfile(profile)
        ? PROFILE_TABLE[profile].ptahMcpToolPrefix
        : undefined,
    ptahMcpServerName: (profile) =>
      isAdmittedProfile(profile)
        ? PROFILE_TABLE[profile].ptahMcpServerName
        : undefined,
    keyRevision: gemini.revision,
    apiKeyEnv: async (id, revision) =>
      (await gemini.keys?.forLaunch(id, revision))?.env,
    logger,
  });
  // The resolver admits a provider session only on a host that lists its
  // profile; this service serves provider sessions alone.
  const hostCapabilities: RuntimeHostCapabilities = Object.freeze({
    nativeCodex: false,
    nativeCodexGateway: false,
    get providerSessions() {
      return chatProfiles();
    },
  });
  const broadcaster: ProviderSessionChatHostPortsDeps['broadcaster'] = {
    streamEventsToWebview: (...args) =>
      container
        .resolve<ProviderSessionChatHostPortsDeps['broadcaster']>(
          CHAT_TOKENS.STREAM_BROADCASTER,
        )
        .streamEventsToWebview(...args),
  };
  const hostPorts: ProviderSessionChatHostPorts =
    createProviderSessionChatHostPorts({
      bindNativeSession: (tabId, sessionId, nativeId) =>
        container
          .resolve(UserLaneSubmissionRecorder)
          .bind(tabId, sessionId, nativeId),
      resolver: container.resolve<ProviderSessionChatHostPortsDeps['resolver']>(
        AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
      ),
      workspaceProvider: container.resolve<
        ProviderSessionChatHostPortsDeps['workspaceProvider']
      >(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
      platformInfo: container.resolve<
        ProviderSessionChatHostPortsDeps['platformInfo']
      >(PLATFORM_TOKENS.PLATFORM_INFO),
      hostCapabilities,
      customAcpAgents,
      webviewManager,
      logger,
      info: PROVIDER_SESSION_INFO,
      pool,
      openRequests,
      readSavedPermissionLevel,
      metadata: metadataStore,
      approvals: {
        respond: (...args) =>
          container
            .resolve<SessionApprovalRouter>(SDK_TOKENS.SESSION_APPROVAL_ROUTER)
            .respond(...args),
      },
      broadcaster,
      hostAttention: container.resolve<
        NonNullable<ProviderSessionChatHostPortsDeps['hostAttention']>
      >(SDK_TOKENS.HOST_ATTENTION_COORDINATOR),
      ...createProviderSessionContextDeps(container),
    });
  // Resolved on use, so the registration order does not matter here.
  const unattendedPolicies = () =>
    container.isRegistered(
      SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
      true,
    )
      ? container.resolve<UnattendedSessionPolicyRegistry>(
          SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
        )
      : undefined;
  const basePorts: ProviderSessionChatHostPorts = {
    ...hostPorts,
    // After a restart the registry is empty. A resumed child takes its level
    // and limit again before the profile is built and the resume is admitted;
    // a failure refuses the resume. The Ptah MCP of a provider session routes
    // by the session id, so the limit is registered under it.
    restoreChildLimit: (sessionId, _tab, callerLevel) =>
      restoreChildLimit({
        store: metadataStore,
        registry: unattendedPolicies(),
        sessionId,
        routingId: sessionId,
        callerLevel,
      }),
    setChildUserLevel: async (sessionId, level) => {
      await metadataStore.setChildUserLevel(sessionId, level);
    },
    notifyLevelChange: (sessionId, level, source) =>
      unattendedPolicies()?.notifyLevelChange(sessionId, level, source),
  };
  const ports =
    piRuntime?.bind?.(basePorts, (id) => pool.retirePi(id)) ?? basePorts;
  const historyPort: ProviderSessionHistoryPort =
    createProviderSessionHistoryPort({
      readPi: piRuntime?.readHistory,
      logger,
      usageSink: container.isRegistered(
        PLATFORM_TOKENS.SESSION_USAGE_SINK,
        true,
      )
        ? container.resolve<SessionUsageSink | null>(
            PLATFORM_TOKENS.SESSION_USAGE_SINK,
          )
        : null,
      metadata: metadataStore,
      pool,
      openRequests,
    });
  const adapter = () =>
    container.resolve<ProviderSessionChatAdapter | null>(
      SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER,
    );
  const liveAdapter = (): ProviderSessionChatAdapter => {
    const resolved = adapter();
    if (!resolved)
      throw new ProviderSessionChatAdapterError('unavailable', 'controls');
    return resolved;
  };
  const controls: NativeSessionControls = createProviderSessionNativeControls({
    store: input.settingsStore,
    settings: createProviderSessionControlSettings(
      core.lookup,
      input.scopeResolver,
    ),
    broadcaster,
    tabId: (id) => ports.tabId(id),
    childLevels: { store: metadataStore, logger },
    adapter: {
      setSessionModel: (...args) => liveAdapter().setSessionModel(...args),
      setSessionEffort: (...args) => liveAdapter().setSessionEffort(...args),
      setSessionPermissionLevel: async (...args) => {
        const applied = await liveAdapter().setSessionPermissionLevel(...args);
        const [id, requested] = args;
        // The current void adapter applies the exact requested permission.
        const result: unknown = applied;
        const mode = result ?? requested;
        if (
          mode === 'plan' ||
          mode === 'ask' ||
          mode === 'auto-edit' ||
          mode === 'yolo'
        ) {
          try {
            piRuntime?.permissionChanged?.(id, mode);
          } catch {
            try {
              piRuntime?.revoke?.(id);
            } catch {
              logger.warn('PI_REVOCATION_FAILED');
            }
            logger.warn('PI_PERMISSION_NOTIFICATION_FAILED');
          }
        }
        return applied;
      },
      configuredPermissionLevel: (id) => liveAdapter().getPermissionLevel(id),
      // A provider session has one interrupt; the stop cause is not forwarded.
      interruptCurrentTurn: (id) => liveAdapter().interruptCurrentTurn(id),
      executeSlashCommand: (...args) =>
        liveAdapter().executeSlashCommand(...args),
      getSessionToken: (...args) => liveAdapter().getSessionToken(...args),
      canSendFollowUp: (id) => liveAdapter().canSendFollowUp(id),
    },
  });
  const deleteRelease: ProviderSessionDeleteRelease = {
    async release(sessionId) {
      // The adapter's own close also gives the session back to the pool and
      // clears the host routing; the pool release covers an entry only a
      // history read opened (no adapter record), and closeChat sweeps any
      // already idle-released Pi chat's background jobs.
      const owner = adapter();
      if (owner?.owns(sessionId)) await owner.closeSession(sessionId);
      await pool.release(sessionId, 'deleted');
      await piRuntime?.closeChat?.(sessionId);
    },
    branches: piRuntime?.branches,
  };
  const authStatusProbe = createProviderSessionAuthStatusProbe({
    profiles: profiles
      .filter((profile) => profile !== 'copilot')
      .map((profile): ProviderSessionAuthProfile => ({
        profile,
        get lane() {
          return authLane(cliDetection, profile);
        },
        signInHint: PROFILE_TABLE[profile].acp.signInHint,
      })),
    logger,
  });

  type Detection = Awaited<ReturnType<CliDetectionService['getDetection']>>;
  let copilotDetection: Detection;
  let copilotRefresh:
    | {
        readonly controller: AbortController;
        readonly response: Promise<void>;
        readonly settled: Promise<void>;
      }
    | undefined;
  let disposed: Promise<void> | undefined;

  const detectCopilot = async (waitForFresh = false): Promise<Detection> => {
    copilotDetection = await cliDetection.getDetection('copilot', {
      waitForFresh,
    });
    return copilotDetection;
  };

  const startCopilotRefresh = () => {
    const revision = ++copilotAuthRevision;
    const controller = new AbortController();
    const { signal } = controller;
    const check = async (): Promise<typeof copilotAuthentication> => {
      try {
        const detection = await detectCopilot(true);
        if (!detection?.installed || !detection.path || signal.aborted)
          return 'deferred';
        const session = await acpRuntime.open(
          {
            profile: 'copilot',
            binaryPath: detection.path,
            policy: { cwd: process.cwd(), permission: 'ask' },
            mcp: [],
            approvals: { request: async () => 'cancel' },
            baseEnv: (input.baseEnv ?? laneAcpBaseEnv)(),
            consumer: 'chat',
            runId: `copilot-auth:${randomUUID()}`,
            waitForProcessExit: true,
          },
          signal,
        );
        await session.close();
        return 'authenticated';
      } catch (error: unknown) {
        // degradation-audit: optional-capability — an aborted or failed probe
        // reports 'deferred' (unknown sign-in state); other failures are logged.
        if (signal.aborted && !(error instanceof ProcessTerminationError))
          return 'deferred';
        if (
          error instanceof AcpProviderSessionError &&
          error.code === 'auth-required'
        ) {
          return 'signed-out';
        }
        logger.warn(
          'Copilot ACP sign-in check could not establish authentication',
          {
            errorType: error instanceof Error ? error.name : typeof error,
          },
        );
        return 'deferred';
      }
    };
    const aborted = new Promise<'deferred'>((resolve) => {
      signal.addEventListener('abort', () => resolve('deferred'), {
        once: true,
      });
    });
    const timer = setTimeout(
      () => controller.abort(),
      COPILOT_AUTH_PROBE_TIMEOUT_MS,
    );
    const work = check();
    const response = Promise.race([aborted, work]).then((result) => {
      clearTimeout(timer);
      if (revision === copilotAuthRevision) copilotAuthentication = result;
    });
    // The deadline completes the response. A retry shares that response until
    // teardown finishes or reports a termination failure.
    const settled = work.then(async () => {
      await response;
      copilotRefresh = undefined;
    });
    return { controller, response, settled };
  };

  const authStatus: ProviderSessionAuthStatusProbe = {
    readEligibility: authStatusProbe.readEligibility?.bind(authStatusProbe),
    async probe(options) {
      const refresh = options?.refreshProfile === 'copilot';
      const rows = refresh ? {} : await authStatusProbe.probe();
      if (refresh && !disposed) {
        copilotRefresh ??= startCopilotRefresh();
        await copilotRefresh.response;
      } else if (!copilotRefresh && !disposed) {
        try {
          await detectCopilot();
        } catch (error: unknown) {
          logger.warn('Copilot CLI detection failed', {
            errorType: error instanceof Error ? error.name : typeof error,
          });
        }
      }
      const installed = copilotDetection?.installed ?? false;
      const deferred =
        copilotDetection?.installed !== false &&
        copilotAuthentication === 'deferred';
      return {
        ...rows,
        ...(piRuntime && {
          pi:
            piRuntime.generation() === undefined
              ? PI_UNCONFIGURED_STATUS
              : PI_ON_STATUS,
        }),
        copilot: {
          installed,
          authenticated: installed && copilotAuthentication === 'authenticated',
          ...(copilotDetection?.version && {
            version: copilotDetection.version,
          }),
          ...(deferred && { authenticationCheckedOnOpen: true as const }),
          signInHint:
            installed || deferred
              ? PROFILE_TABLE.copilot.acp.signInHint
              : 'Install the Copilot CLI, then try again.',
        },
      };
    },
  };

  let registered = false;
  let untrack: (() => void) | undefined;
  let unregisterBackground: (() => void) | undefined;
  const dispose = (): Promise<void> => {
    if (!disposed) {
      unsubscribeKeys?.();
      customAcpChanges?.dispose();
      unregisterBackground?.();
      unregisterBackground = undefined;
      const refresh = copilotRefresh;
      refresh?.controller.abort();
      piRuntime?.quit?.();
      disposed = pool
        .dispose()
        .finally(() => piRuntime?.dispose())
        .finally(() => refresh?.settled)
        .finally(() => untrack?.());
    }
    return disposed;
  };
  return {
    get profiles() {
      return chatProfiles();
    },
    register() {
      if (registered)
        throw new Error('Provider-session chat binding is already registered');
      if (disposed)
        throw new Error('Provider-session chat binding is disposed');
      const registry = container.resolve<IBackgroundNativeRunnerRegistry>(
        SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY,
      );
      const providers: ProviderSessionBackgroundRunnerOptions['providers'] =
        Object.fromEntries(
          profiles.map((profile) => [
            BACKGROUND_PROVIDER_IDS[profile],
            {
              profile: PROFILE_TABLE[profile].acp,
              detect: async (signal: AbortSignal) => {
                signal.throwIfAborted();
                const path = findBackgroundBinary(profile);
                return path ? { installed: true, path } : { installed: false };
              },
              isInstalled: () => findBackgroundBinary(profile) !== null,
            },
          ]),
        );
      const runner = backgroundRunner(
        {
          providers,
          mcpFactory: createElectronBackgroundMcpAttachmentFactory(container),
          logger,
          spawner,
        },
        gemini,
        container,
        logger,
      );
      if (piRuntime?.settingsConnection) {
        const listStoredModels = createStoredLoopbackCatalog(
          async (id) =>
            (await container
              .resolve<IAuthSecretsService>(TOKENS.AUTH_SECRETS_SERVICE)
              .getProviderKey(id)) ?? undefined,
        );
        const settings = createPiSettings(
          () => piRuntime.settingsConnection?.(),
          input.settingsStore,
          listStoredModels,
          async (options) => {
            const { BrowserWindow, dialog } = await import('electron');
            // Pi settings do not ask here for a paired device, so the caller is the main renderer.
            // Refuse an ambiguous owner or a focus switch to a child window.
            const candidates = BrowserWindow.getAllWindows().filter(
              (window) => {
                if (window.isDestroyed() || window.webContents.isDestroyed())
                  return false;
                const address = window.webContents.getURL();
                if (!address.startsWith('file:')) return false;
                const url = new URL(address);
                return (
                  url.pathname.endsWith('/renderer/index.html') &&
                  !url.searchParams.has('ptahWindow')
                );
              },
            );
            const [owner] = candidates;
            if (candidates.length !== 1 || !owner?.isFocused())
              return 'no-window' as const;
            const contents = owner.webContents;
            const frame = contents.mainFrame;
            const closed = new AbortController();
            const abort = () => closed.abort();
            const navigate = (
              _event: unknown,
              _url: string,
              inPlace: boolean,
              main: boolean,
            ) => {
              if (main && !inPlace) abort();
            };
            owner.once('closed', abort);
            contents.once('destroyed', abort);
            contents.on('did-start-navigation', navigate);
            try {
              const signal = options.signal
                ? AbortSignal.any([closed.signal, options.signal])
                : closed.signal;
              if (signal.aborted) return undefined;
              const answer = await dialog.showMessageBox(owner, {
                ...options,
                signal,
              });
              return !signal.aborted &&
                !owner.isDestroyed() &&
                contents.mainFrame === frame
                ? answer.response
                : undefined;
            } finally {
              owner.off('closed', abort);
              contents.off('destroyed', abort);
              contents.off('did-start-navigation', navigate);
            }
          },
        );
        container
          .resolve<ProviderModelsService>(
            AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
          )
          .registerDynamicFetcher('ptah-pi', () => piPickerModels(settings));
        container.register(PI_SETTINGS_PORT, { useValue: settings });
      }
      const lookup: AntigravityCommandLookup = {
        peekAvailableCommands: ({ sessionId, providerId, workspaceRoot }) =>
          sessionId
            ? pool.peekAvailableCommands({
                sessionId,
                providerId,
                workspaceRoot,
                profile: 'antigravity',
              })
            : undefined,
        listTemplates: (scope) => commandTemplates.list(scope),
      };
      container.register(AUTOCOMPLETE_ANTIGRAVITY_LOOKUP, {
        useValue: lookup,
      });
      container.register(SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS, {
        useValue: {
          ...ports,
          get manualCompactAdmission() {
            return container.isRegistered(
              SDK_TOKENS.SDK_COMPACTION_COORDINATOR,
              true,
            )
              ? container.resolve<ManualCompactAdmission>(
                  SDK_TOKENS.SDK_COMPACTION_COORDINATOR,
                )
              : undefined;
          },
        },
      });
      container.register(SDK_TOKENS.PROVIDER_SESSION_HISTORY_PORT, {
        useValue: historyPort,
      });
      container.register(SDK_TOKENS.PROVIDER_SESSION_CONTROLS, {
        useValue: controls,
      });
      // Read once by AuthRpcHandlers' constructor, which resolves later
      // (wireRuntime), after this bootstrap step.
      container.register(CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS, {
        useValue: authStatus,
      });
      container.register(SESSION_DELETE_TOKENS.PROVIDER_SESSION_RELEASE, {
        useValue: deleteRelease,
      });
      untrack = trackElectronProviderSessionBinding({ dispose });
      registry.register(runner);
      unregisterBackground = () => {
        if (registry.get(runner.kind) === runner)
          registry.unregister(runner.kind);
      };
      registered = true;
    },
    dispose,
  };
}
