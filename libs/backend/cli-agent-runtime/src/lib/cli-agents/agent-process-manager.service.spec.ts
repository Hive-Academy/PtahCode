/**
 * AgentProcessManager Unit Tests - SDK Execution Path
 *
 * Tests: SDK spawn path, output streaming, stop/abort, timeout, sendToAgent
 *        mode routing and its pending queue,
 *        idle subprocess release, disposeAll with mixed CLI/SDK agents,
 *        concurrent limit enforcement.
 */

import 'reflect-metadata';
import { laneTestFreeMemory } from '../__fixtures__/memory-probe';
import { homedir, tmpdir } from 'node:os';
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  rmSync,
  promises as fsPromises,
} from 'fs';
const trustedWorktrees: string[] = [];

// ---- Mock vscode before any imports that use it ----
const mockGetConfiguration = jest.fn();
const mockWorkspaceFolders = [{ uri: { fsPath: '/workspace/root' } }];

jest.mock(
  'vscode',
  () => ({
    workspace: {
      getConfiguration: mockGetConfiguration,
      get workspaceFolders() {
        return mockWorkspaceFolders;
      },
    },
  }),
  { virtual: true },
);

// Mock child_process (for CLI path, we don't test that deeply here but need it importable)
const mockSpawn = jest.fn();
const mockExecFile = jest.fn();
jest.mock('child_process', () => ({
  spawn: mockSpawn,
  execFile: mockExecFile,
}));

// Mock fs.promises so validateWorkingDirectory()'s realpath() calls don't
// hit the real filesystem (the tests use the synthetic path '/workspace/root'
// which doesn't exist on CI runners). Identity-resolve any input so the
// startsWith() prefix check downstream still works.
jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    promises: {
      ...actual.promises,
      realpath: jest.fn((p: string) => Promise.resolve(p)),
    },
  };
});

// Mock tsyringe decorators to no-ops
jest.mock('tsyringe', () => ({
  injectable: () => (target: unknown) => target,
  inject: () => () => undefined,
}));

// Mock the Logger token + service classes that AgentProcessManager now
// depends on after the god-service split-up. The source file
// constructor-injects SubagentRegistryService and SentryService alongside
// the original logger/cliDetection.
jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: {
    LOGGER: Symbol('LOGGER'),
    CLI_DETECTION_SERVICE: Symbol('CLI_DETECTION_SERVICE'),
    SUBAGENT_REGISTRY_SERVICE: Symbol('SUBAGENT_REGISTRY_SERVICE'),
    SENTRY_SERVICE: Symbol('SENTRY_SERVICE'),
  },
  Logger: class {},
  SubagentRegistryService: class {},
  SentryService: class {},
  // No desktop grant in this suite; `agent-process-manager.desktop-grant.spec.ts`
  // covers the launch check against the real guard.
  desktopApprovalGuard: {
    assert: () => undefined,
    assertAtLaunch: () => undefined,
    isGrantActive: () => false,
    onGrantEnded: () => () => undefined,
  },
}));

// Keep platform-core's real path guards while replacing DI tokens used by this
// manually-constructed unit. A closed mock hides new runtime exports and makes
// the suite fail before SDK-path assertions can run.
jest.mock('@ptah-extension/platform-core', () => {
  const actual = jest.requireActual<
    typeof import('@ptah-extension/platform-core')
  >('@ptah-extension/platform-core');
  return {
    ...actual,
    PLATFORM_TOKENS: {
      WORKSPACE_PROVIDER: Symbol('WORKSPACE_PROVIDER'),
      MCP_SERVER_STATUS: Symbol('MCP_SERVER_STATUS'),
    },
    killProcessTree: jest.fn().mockResolvedValue(undefined),
  };
});

// We need uuid to generate valid AgentIds, but shared uses it internally.
// Produce unique-but-valid v4-shaped ids so multiple agents can coexist in
// the manager's map (a constant id would make every spawn overwrite the
// previous tracked agent under the same key).
let uuidCounter = 0;
jest.mock('uuid', () => ({
  v4: () => {
    const seq = (uuidCounter++).toString(16).padStart(12, '0');
    return `aaaaaaaa-bbbb-4ccc-8ddd-${seq}`;
  },
}));

import {
  AgentProcessManager,
  AgentContinueError,
  AgentCapacityError,
  LaneModelBlockedError,
  type AgentRoleStamp,
} from './agent-process-manager.service';
import {
  LaneOwnerResolver,
  type LaneOwnerSource,
} from './limits/lane-owner.resolver';
import type { DependencyContainer } from 'tsyringe';
import {
  SessionMetadataStore,
  SDK_TOKENS,
  flushSessionMetadataStores,
} from '@ptah-extension/agent-sdk';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
} from '@ptah-extension/acp-runtime/testing';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import { AgentId } from '@ptah-extension/shared';
import { persistCliSessionReference } from '../wiring/agent-events';
import { SystemCliLaneResumer } from './messaging/lane-resumers/system-cli-lane-resumer';
import { PTAH_CLI_ROLE_DELIVERY } from '../ptah-cli/helpers/ptah-cli-registry.utils';
import {
  BUFFER_LOW_WATER_SIZE,
  COMPLETED_AGENT_TTL,
  DEFAULT_INACTIVITY_TIMEOUT,
  MAX_BUFFER_SIZE,
  OUTPUT_FLUSH_INTERVAL,
  MIN_SDK_IDLE_RELEASE_MS,
  SDK_IDLE_RELEASE_MS,
  countNewlines,
} from './agent-process-manager-helpers';
import { CliDetectionService } from './cli-detection.service';
import { CodexLaneResumeIdentityError } from './cli-adapters/codex/codex-app-server-lane.adapter';
import { KimiCliAdapter } from './cli-adapters/kimi-cli.adapter';
import * as providerSessionLane from './cli-adapters/provider-session/provider-session-lane-handle';
import { AgentMessageRouter } from './agent-message-router.service';
import { createLaneBudget } from './lane-budget-deadline';
import { AgentSpawnEnvironment } from './agent-spawn-environment.service';
import { AgentOutputBuffer } from './agent-output-buffer.service';
import {
  LaneResumeGate,
  RESUME_GATE_MAX_HOST_RESTART_AGE_MS,
  type LaneResumeGateInput,
} from './lane-resume-gate';
import { PTAH_API_RATE_LIMIT_SEGMENT } from './limits/lane-rate-limit-classifier';
import { LANE_PLAN_MODE_INSTRUCTION } from './lane-reporting-contract';

/** D24: a lane with no saved choice runs in plan, so the task gets the plan instruction. */
const PLAN_SUFFIX = `\n\n${LANE_PLAN_MODE_INSTRUCTION}`;
import type {
  CliAdapter,
  CliCommandOptions,
  SdkHandle,
} from './cli-adapters/cli-adapter.interface';
import {
  LaneTurnInputRefusal,
  LaneTurnSettingRefusal,
} from './cli-adapters/cli-adapter.interface';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  ICallerWorkspaceResolver,
  IMcpCallerCredentials,
  IOutputChannel,
} from '@ptah-extension/platform-core';
import type { HostAttentionCoordinator } from '@ptah-extension/agent-sdk';
import { SYSTEM_CLI_TYPES } from '@ptah-extension/shared';
import {
  announceLaneNotice,
  clearLaneAdmission,
  type TrackedAgent,
} from './tracked-agent';
import { pendingToolCallCount } from './tool-call-summary';
import type {
  AgentActionNotice,
  AgentOutputDelta,
  AgentProcessInfo,
  CliAdapterManifest,
  AgentRoleDefinition,
  CliDetectionResult,
  CliOutputSegment,
  LaneSessionUsageEvidence,
  CliSessionReference,
  EffectiveLanePolicy,
  PhaseDispatchV1,
  QuotaOwnerRef,
} from '@ptah-extension/shared';

// ---- Test Helpers ----

function phaseDispatch(disallowedTools: readonly string[]): PhaseDispatchV1 {
  const toolProfile = {
    disallowedTools,
    permission: 'allow' as const,
  };
  return {
    version: 1,
    kind: 'implement',
    text: 'implement',
    definition: {
      version: 1,
      kind: 'implement',
      input: [],
      deliverable: [],
      verdict: [],
      acceptanceStep: [],
      requiredCapabilities: [],
      machineCapabilities: [],
      toolProfile,
      discipline: {
        method: 'method',
        outputContract: 'contract',
        returnValue: 'return',
        refusals: 'refusals',
        escalationProtocol: 'escalation',
      },
    },
    toolProfile,
  };
}

function createMockLogger(): jest.Mocked<Logger> {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

interface MockSdkHandleControls {
  handle: SdkHandle;
  /** Call to resolve the done promise with given exit code */
  resolve: (code: number) => void;
  /** Call to reject the done promise */
  reject: (err: Error) => void;
  /** All output callbacks registered */
  outputCallbacks: Array<(data: string) => void>;
  /** Push output to all registered callbacks */
  emitOutput: (data: string) => void;
  /** The abort controller */
  abortController: AbortController;
  /** Messages passed to continue() */
  continueMessages: string[];
  /** Resolve the most recently created continue() turn done promise */
  resolveContinue: (code: number) => void;
  /** Number of times continue() was invoked */
  continueCallCount: () => number;
}

function createMockSdkHandle(
  options: { supportsContinuation?: boolean } = {},
): MockSdkHandleControls {
  const abortController = new AbortController();
  const outputCallbacks: Array<(data: string) => void> = [];

  let resolvePromise!: (code: number) => void;
  let rejectPromise!: (err: Error) => void;

  const done = new Promise<number>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const continueMessages: string[] = [];
  let continueResolve: ((code: number) => void) | null = null;
  let continueCalls = 0;

  const handle: SdkHandle = {
    abort: abortController,
    done,
    onOutput: (cb: (data: string) => void) => {
      outputCallbacks.push(cb);
    },
    ...(options.supportsContinuation
      ? {
          supportsContinuation: () => true,
          continue: (message: string) => {
            continueCalls += 1;
            continueMessages.push(message);
            const turnDone = new Promise<number>((resolve) => {
              continueResolve = resolve;
            });
            return Promise.resolve({ done: turnDone });
          },
        }
      : {}),
  };

  return {
    handle,
    resolve: resolvePromise,
    reject: rejectPromise,
    outputCallbacks,
    emitOutput: (data: string) => {
      for (const cb of outputCallbacks) {
        cb(data);
      }
    },
    abortController,
    continueMessages,
    resolveContinue: (code: number) => {
      continueResolve?.(code);
    },
    continueCallCount: () => continueCalls,
  };
}

/**
 * Create a fake SDK adapter (has runSdk) for testing.
 */
function createSdkAdapter(
  sdkHandleControls: MockSdkHandleControls,
): jest.Mocked<CliAdapter> {
  return {
    name: 'codex',
    displayName: 'Codex CLI',
    roleChannel: 'developer-instructions',
    detect: jest.fn<Promise<CliDetectionResult>, []>().mockResolvedValue({
      cli: 'codex',
      installed: true,
      path: '/usr/local/bin/codex',
      version: '1.0.0',
      messagingMode: 'queue',
    }),
    capabilities: jest.fn().mockReturnValue({
      messaging: {
        steer: { state: 'unsupported' },
        interrupt: { state: 'unsupported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: 'developer-instructions',
      // A supported plan mode lets the fail-closed lane default resolve.
      permissionModes: {
        plan: {
          state: 'supported',
          nativeMode: 'plan',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: { state: 'unsupported' },
      },
      limitReader: { state: 'no-reliable-source' },
      mcp: { state: 'supported' },
    } satisfies CliAdapterManifest),
    parseOutput: jest.fn((raw: string) => raw),
    runSdk: jest
      .fn<Promise<SdkHandle>, []>()
      .mockResolvedValue(sdkHandleControls.handle),
  } as unknown as jest.Mocked<CliAdapter>;
}

/**
 * Create a mock CliDetectionService.
 */
function createMockCliDetection(
  adapter: CliAdapter,
  detection?: CliDetectionResult,
): jest.Mocked<CliDetectionService> {
  const det: CliDetectionResult = detection ?? {
    cli: 'codex',
    installed: true,
    path: '/usr/local/bin/codex',
    version: '1.0.0',
    messagingMode: 'queue',
  };

  return {
    getAdapter: jest.fn().mockReturnValue(adapter),
    nativeEfforts: jest.fn().mockReturnValue({ provenance: 'unknown' }),
    getDetection: jest.fn().mockResolvedValue(det),
    getInstalledClis: jest.fn().mockResolvedValue([det]),
    detectAll: jest.fn().mockResolvedValue([det]),
    invalidateCache: jest.fn(),
    dropDetection: jest.fn(),
  } as unknown as jest.Mocked<CliDetectionService>;
}

/** Shared store of config values so setupVscodeConfig can re-prime the
 *  IWorkspaceProvider stub between tests (tests call setupVscodeConfig
 *  mid-suite to tweak maxConcurrentAgents etc.). */
let currentConfig: Record<string, unknown> = {};

function setupVscodeConfig(overrides: Record<string, unknown> = {}): void {
  const defaults: Record<string, unknown> = {
    maxConcurrentAgents: 3,
    preferredAgentOrder: [],
  };
  currentConfig = { ...defaults, ...overrides };
  // Also prime the legacy mock in case anything transitively pulls on
  // the vscode namespace mock (belt + braces).
  mockGetConfiguration.mockReturnValue({
    get: <T>(key: string, defaultValue?: T): T => {
      return (
        currentConfig[key] !== undefined ? currentConfig[key] : defaultValue
      ) as T;
    },
  });
}

/** Build a minimal IWorkspaceProvider stub backed by currentConfig. */
function createMockWorkspaceProvider(): Record<string, jest.Mock> {
  return {
    getWorkspaceFolders: jest.fn().mockReturnValue(['/workspace/root']),
    getWorkspaceRoot: jest.fn().mockReturnValue('/workspace/root'),
    getConfiguration: jest.fn(
      <T>(section: string, key: string, defaultValue?: T): T | undefined => {
        // Production code uses two forms:
        //   - workspace.getConfiguration('ptah.agentOrchestration', 'foo')
        //   - workspace.getConfiguration('ptah', 'agentOrchestration.foo')
        // Normalise to a single suffix lookup so tests can set bare keys
        // (e.g. 'maxConcurrentAgents') regardless of which form production uses.
        const sectionSuffix = section.startsWith('ptah.')
          ? section.slice('ptah.'.length) + '.'
          : section === 'ptah'
            ? ''
            : section + '.';
        const fullKey = sectionSuffix + key;
        const lastSegment = fullKey.split('.').pop() ?? key;
        const lookup =
          currentConfig[fullKey] !== undefined
            ? currentConfig[fullKey]
            : currentConfig[key] !== undefined
              ? currentConfig[key]
              : currentConfig[lastSegment];
        return (lookup !== undefined ? lookup : defaultValue) as T | undefined;
      },
    ),
    setConfiguration: jest.fn().mockResolvedValue(undefined),
  };
}

/** Minimal SubagentRegistryService stub — spawn() only touches it when a
 *  parentSessionId is provided (none of these tests do). */
function createMockSubagentRegistry(): Record<string, jest.Mock> {
  return {
    getRunningBySession: jest.fn().mockReturnValue([]),
    update: jest.fn(),
  };
}

/** Minimal SentryService stub. */
function createMockSentryService(): Record<string, jest.Mock> {
  return {
    captureException: jest.fn(),
  };
}

/** Lane owner stub: no owner unless a test sets one (TASK_2026_596). */
interface LaneOwnersStub {
  ownerForLane: jest.Mock<QuotaOwnerRef | undefined, [string, string?]>;
  codexApiSpendOwnerKey: jest.Mock<string, []>;
  rememberLaneOwner: jest.Mock<
    void,
    [{ cli: string; ptahCliId?: string }, QuotaOwnerRef]
  >;
}

/** Plan-limit ledger stub (TASK_2026_596). */
interface PlanLimitsStub {
  recordWindowEvidence: jest.Mock;
  recordOwnerEvidence: jest.Mock;
  recordCooldown: jest.Mock;
  recordSuccess: jest.Mock;
  snapshotFor: jest.Mock;
}

interface ManagerHarness {
  manager: AgentProcessManager;
  outputBuffer: AgentOutputBuffer;
  /** The stubbed lane completion notifier (TASK_2026_515). */
  laneCompletion: { signal: jest.Mock; notifyActionNotice: jest.Mock };
  /** The stubbed resume gate (TASK_2026_597, R9.1); resumes by default. */
  resumeGate: { evaluate: jest.Mock };
  laneOwners: LaneOwnersStub;
  planLimits: PlanLimitsStub;
}

function createManager(deps: {
  logger: jest.Mocked<Logger>;
  cliDetection: jest.Mocked<CliDetectionService>;
  workspaceProvider: Record<string, jest.Mock>;
  reasoningSettings: { effort: { get: jest.Mock } };
  harnessPreflight: { ensure: jest.Mock } | null;
  mcpServerStatus: { getPort: jest.Mock<number | null, []> };
  hostAttention?: HostAttentionCoordinator;
  attachmentProbe?: import('./mcp-attachment-probe.port').IMcpAttachmentProbe;
  mcpCredentials?: IMcpCallerCredentials;
  callerWorkspaceResolver?: ICallerWorkspaceResolver;
}): ManagerHarness {
  type EnvironmentArgs = ConstructorParameters<typeof AgentSpawnEnvironment>;
  type ManagerArgs = ConstructorParameters<typeof AgentProcessManager>;
  const sentryService = createMockSentryService();
  const spawnEnvironment = new AgentSpawnEnvironment(
    deps.logger,
    deps.cliDetection,
    deps.workspaceProvider as unknown as EnvironmentArgs[2],
    deps.reasoningSettings as unknown as EnvironmentArgs[3],
    sentryService as unknown as EnvironmentArgs[4],
    deps.harnessPreflight as unknown as EnvironmentArgs[5],
    deps.mcpServerStatus,
    deps.callerWorkspaceResolver ?? null,
    { roots: () => trustedWorktrees },
  );
  jest
    .spyOn(spawnEnvironment, 'freeMemory')
    .mockImplementation(laneTestFreeMemory);
  const outputBuffer = new AgentOutputBuffer(deps.logger);
  const laneCompletion = {
    signal: jest.fn(async () => ({
      delivered: false,
      reason: 'chat-runtime-unavailable',
    })),
    replayOutbox: jest.fn(async () => undefined),
    notifyActionNotice: jest.fn().mockResolvedValue('queued'),
  };
  const resumeGate = {
    evaluate: jest.fn(async () => ({
      decision: 'resume',
      reason: 'within the context and idle limits',
      contextTokens: null,
      source: 'estimate',
      idleMs: null,
    })),
  };
  const laneOwners: LaneOwnersStub = {
    codexApiSpendOwnerKey: jest.fn(
      () => 'openai-codex#unknown:0123456789abcdef',
    ),
    ownerForLane: jest.fn<QuotaOwnerRef | undefined, [string, string?]>(
      () => undefined,
    ),
    rememberLaneOwner: jest.fn(),
  };
  const planLimits: PlanLimitsStub = {
    recordWindowEvidence: jest.fn(),
    recordOwnerEvidence: jest.fn(),
    recordCooldown: jest.fn(),
    recordSuccess: jest.fn(),
    snapshotFor: jest.fn(),
  };
  const manager = new AgentProcessManager(
    deps.logger,
    deps.cliDetection,
    createMockSubagentRegistry() as unknown as ManagerArgs[2],
    sentryService as unknown as ManagerArgs[3],
    new AgentMessageRouter(deps.logger, deps.cliDetection),
    spawnEnvironment,
    outputBuffer,
    // Stubbed: the signal's own content is pinned by
    // `lane-completion-notifier.service.spec.ts`. What these tests own is that
    // every terminal path calls it (TASK_2026_515).
    laneCompletion as unknown as ManagerArgs[7],
    // Stubbed: the decision itself is pinned by `lane-resume-gate.spec.ts`.
    // What these tests own is what the manager does with each decision.
    resumeGate as unknown as ManagerArgs[8],
    laneOwners as unknown as ManagerArgs[9],
    planLimits as unknown as ManagerArgs[10],
    deps.hostAttention,
    deps.attachmentProbe,
    undefined,
    undefined,
    undefined,
    deps.mcpCredentials,
  );
  return {
    manager,
    outputBuffer,
    laneCompletion,
    resumeGate,
    laneOwners,
    planLimits,
  };
}

describe('AgentProcessManager - SDK Execution Path', () => {
  let manager: AgentProcessManager;
  let workspaceProvider: ReturnType<typeof createMockWorkspaceProvider>;
  let onBudgetSettingsChanged: () => void;
  let outputBuffer: AgentOutputBuffer;
  let laneCompletion: { signal: jest.Mock; notifyActionNotice: jest.Mock };
  let resumeGate: { evaluate: jest.Mock };
  let laneOwners: LaneOwnersStub;
  let planLimits: PlanLimitsStub;
  let logger: jest.Mocked<Logger>;
  let sdkControls: MockSdkHandleControls;
  let sdkAdapter: jest.Mocked<CliAdapter>;
  let cliDetection: jest.Mocked<CliDetectionService>;
  let reasoningEffortGet: jest.Mock<string, []>;
  let getMcpPort: jest.Mock<number | null, []>;
  let hostAttention: HostAttentionCoordinator;
  let presentLaneFailure: jest.Mock;
  let releaseLaneFailure: jest.Mock;
  let mcpCredentials: { issue: jest.Mock; revokeSubject: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();

    logger = createMockLogger();
    sdkControls = createMockSdkHandle();
    sdkAdapter = createSdkAdapter(sdkControls);
    cliDetection = createMockCliDetection(sdkAdapter);

    setupVscodeConfig();
    workspaceProvider = createMockWorkspaceProvider();
    workspaceProvider['onDidChangeConfiguration'] = jest.fn((listener) => {
      onBudgetSettingsChanged = () =>
        listener({ affectsConfiguration: () => true });
      return { dispose: jest.fn() };
    });

    reasoningEffortGet = jest.fn(() => '');
    getMcpPort = jest.fn<number | null, []>(() => null);
    presentLaneFailure = jest.fn(async () => undefined);
    releaseLaneFailure = jest.fn();
    mcpCredentials = {
      issue: jest.fn(() => 'a'.repeat(43)),
      revokeSubject: jest.fn(),
    };
    hostAttention = Object.create(null) as HostAttentionCoordinator;
    hostAttention.presentLaneFailure = presentLaneFailure;
    hostAttention.releaseLaneFailure = releaseLaneFailure;
    ({
      manager,
      outputBuffer,
      laneCompletion,
      laneOwners,
      planLimits,
      resumeGate,
    } = createManager({
      logger,
      cliDetection,
      workspaceProvider,
      reasoningSettings: { effort: { get: reasoningEffortGet } },
      harnessPreflight: null,
      mcpServerStatus: { getPort: getMcpPort },
      hostAttention,
      mcpCredentials,
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('lane admission seams (P4)', () => {
    const SESSION_ID = 'budget-session';
    const PAUSE_NOTICE: AgentActionNotice = {
      actor: 'ptah-watchdog',
      action: 'paused',
      reason: 'lane-inactive',
      nextStep: 'review-live-agent',
    };
    type ManagerInternals = {
      agents: Map<string, TrackedAgent>;

      publishLaneNotice(
        agentId: string,
        source: 'inactivity',
        notice: AgentActionNotice,
      ): boolean;
      budgetTelemetry: {
        dispatch(
          agentId: string,
          tracked: TrackedAgent,
          decision: { admission: { phase: string; reason?: string } },
        ): void;
      };
    };
    const internals = () => manager as unknown as ManagerInternals;

    function restoreBudgetLane(
      weightedTokens: number,
      stopReason?: AgentProcessInfo['stopReason'],
    ): TrackedAgent {
      const startedAt = '2026-10-04T08:00:00.000Z';
      manager.restoreAgents(
        [
          {
            cliSessionId: SESSION_ID,
            cli: 'codex',
            agentId: 'budget-lane' as CliSessionReference['agentId'],
            task: 'Implement the parser',
            startedAt,
            completedAt: '2026-10-04T08:05:00.000Z',
            status: stopReason ? 'stopped' : 'completed',
            ...(stopReason ? { stopReason } : {}),
            agentBudget: {
              weightedTokens,
              rawTokens: 0,
              turnIds: [],
              startedAtMs: Date.parse(startedAt),
            },
          },
        ],
        '/workspace/root',
      );
      const tracked = internals().agents.get('budget-lane');
      if (!tracked) throw new Error('restored lane missing');
      return tracked;
    }

    function useBudgetSettings(): void {
      jest
        .spyOn(AgentSpawnEnvironment.prototype, 'resolveAgentBudgetSettings')
        .mockReturnValue({
          warnRatio: 0.85,
          stopWeightedTokens: 1_000,
          handoffContextTokens: 1_000_000,
          maxDurationMin: 10,
        });
    }

    afterEach(() => jest.restoreAllMocks());

    it('leaves the resume decision to the normal gate for an old lane', async () => {
      useBudgetSettings();
      restoreBudgetLane(100);
      await manager.spawn({
        task: 'Continue',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION_ID,
      });
      expect(resumeGate.evaluate).toHaveBeenCalledTimes(1);
      expect(resumeGate.evaluate.mock.calls[0][0]).not.toHaveProperty(
        'pausedBudgetNotice',
      );
    });

    it.each([
      undefined,
      'budget',
      'duration',
      'telemetry-unavailable',
    ] as const)(
      'passes the existing session to the resume gate with historical stop reason %s',
      async (stopReason) => {
        useBudgetSettings();
        restoreBudgetLane(8_000, stopReason);
        await manager.spawn({
          task: 'Continue',
          cli: 'codex',
          workingDirectory: '/workspace/root',
          resumeSessionId: SESSION_ID,
        });
        const [input] = resumeGate.evaluate.mock.calls[0];
        expect(input).toMatchObject({ cli: 'codex', cliSessionId: SESSION_ID });
        for (const field of [
          'budget',
          'budgetSettings',
          'pausedBudgetNotice',
          'stopReason',
        ])
          expect(input).not.toHaveProperty(field);
      },
    );

    it('applies lower budget settings to an idle lane without blocking its next turn', async () => {
      const settings = {
        warnRatio: 0.85,
        stopWeightedTokens: 10_000,
        handoffContextTokens: 1_000_000,
        maxDurationMin: 10,
      };
      const resolveSettings = jest
        .spyOn(AgentSpawnEnvironment.prototype, 'resolveAgentBudgetSettings')
        .mockReturnValue(settings);
      jest
        .spyOn(AgentSpawnEnvironment.prototype, 'sdkIdleReleaseMs')
        .mockReturnValue(100);
      const controls = createMockSdkHandle({ supportsContinuation: true });
      sdkAdapter.runSdk.mockResolvedValue({
        ...controls.handle,
        getSessionId: () => SESSION_ID,
      });
      const { agentId } = await manager.spawn({
        task: 'Start work',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const tracked = internals().agents.get(agentId);
      if (!tracked) throw new Error('Expected a continuation-capable lane');
      tracked.budget = createLaneBudget(settings, tracked.info.startedAt, {
        weightedTokens: 2000,
        rawTokens: 0,
        turnIds: [],
        startedAtMs: Date.parse(tracked.info.startedAt),
      });
      controls.resolve(0);
      await controls.handle.done;
      expect(tracked.info.status).toBe('completed');
      expect(tracked.info.actionNotice).toBeUndefined();

      resolveSettings.mockReturnValue({
        ...settings,
        stopWeightedTokens: 1000,
      });
      onBudgetSettingsChanged();

      const receipt = await manager.sendToAgent(agentId, 'follow up');
      expect(receipt.mode).toBe('start-turn');
      expect(controls.continueMessages).toEqual(['follow up']);
      jest.advanceTimersByTime(500);
      expect(controls.abortController.signal.aborted).toBe(false);
      expect(tracked.info.actionNotice).toMatchObject({
        action: 'asked-handoff',
        reason: 'weighted-budget',
      });
      expect(manager.laneToolGateFor(agentId)()).toBeUndefined();
    });

    it.each(['budget', 'inactivity'] as const)(
      'refuses adapter and registry resume while the matching live owner is paused by %s',
      async (source) => {
        const tracked = restoreBudgetLane(0);
        tracked.info = { ...tracked.info, status: 'running' };
        const notice: AgentActionNotice =
          source === 'budget'
            ? {
                actor: 'ptah-budget',
                action: 'paused',
                reason: 'weighted-budget',
                unit: 'tokens',
                nextStep: 'review-live-agent',
                measured: 6,
                limit: 3,
              }
            : {
                actor: 'ptah-watchdog',
                action: 'paused',
                reason: 'lane-inactive',
                unit: 'milliseconds',
                nextStep: 'review-live-agent',
                measured: 2_000,
                limit: 2_000,
              };
        announceLaneNotice(tracked, source, notice);

        await expect(
          manager.spawn({
            task: 'Continue',
            cli: 'codex',
            workingDirectory: '/workspace/root',
            resumeSessionId: SESSION_ID,
          }),
        ).rejects.toThrow(/Ptah .*Resume is refused while that lane is paused/);
        tracked.info = { ...tracked.info, cli: 'ptah-cli' };
        await expect(
          manager.prepareSdkHandleSpawn({
            task: 'Continue',
            cli: 'ptah-cli',
            resumeSessionId: SESSION_ID,
          }),
        ).rejects.toThrow(/Ptah .*Resume is refused while that lane is paused/);
        expect(resumeGate.evaluate).not.toHaveBeenCalled();
        expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['below the weighted threshold', 100],
      ['above the weighted threshold', 900],
    ])(
      'advises once for current-run duration after resuming a lane %s',
      async (_priorUsage, weightedTokens) => {
        jest.setSystemTime(new Date('2026-10-04T11:00:00.000Z'));
        useBudgetSettings();
        restoreBudgetLane(weightedTokens);
        const steer = jest.fn().mockResolvedValue(undefined);
        Object.assign(sdkControls.handle, { steer });

        const result = await manager.spawn({
          task: 'Continue',
          cli: 'codex',
          workingDirectory: '/workspace/root',
          resumeSessionId: SESSION_ID,
          timeout: 0,
        });

        expect(manager.getStatus(result.agentId)).toMatchObject({
          status: 'running',
          cliSessionId: SESSION_ID,
          agentBudget: {
            weightedTokens,
            startedAtMs: Date.parse('2026-10-04T08:00:00.000Z'),
          },
        });
        expect(manager.getStatus(result.agentId)).not.toHaveProperty(
          'actionNotice',
        );
        expect(laneCompletion.notifyActionNotice).not.toHaveBeenCalled();
        expect(steer).not.toHaveBeenCalled();
        expect(manager.laneToolGateFor(result.agentId)()).toBeUndefined();

        const durationAskMs = 0.85 * 10 * 60_000;
        jest.advanceTimersByTime(durationAskMs - 1);
        expect(laneCompletion.notifyActionNotice).not.toHaveBeenCalled();
        expect(steer).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(manager.getStatus(result.agentId)).toMatchObject({
          status: 'running',
          actionNotice: {
            action: 'asked-handoff',
            reason: 'duration',
            measured: durationAskMs,
          },
        });
        expect(steer).toHaveBeenCalledWith(
          expect.stringContaining('Finish your current task or milestone.'),
        );

        jest.advanceTimersByTime(10 * 60_000);
        expect(steer).toHaveBeenCalledTimes(1);
        expect(laneCompletion.notifyActionNotice).toHaveBeenCalledTimes(1);
        expect(manager.getStatus(result.agentId)).toMatchObject({
          status: 'running',
        });
        expect(manager.laneToolGateFor(result.agentId)()).toBeUndefined();
      },
    );

    it('advises a resumed lane once when it crosses the weighted threshold during the turn', async () => {
      jest.setSystemTime(new Date('2026-10-04T08:06:00.000Z'));
      useBudgetSettings();
      restoreBudgetLane(100);
      const steer = jest.fn().mockResolvedValue(undefined);
      const segments: Array<(segment: CliOutputSegment) => void> = [];
      Object.assign(sdkControls.handle, {
        steer,
        onSegment: (callback: (segment: CliOutputSegment) => void) => {
          segments.push(callback);
        },
      });
      const result = await manager.spawn({
        task: 'Continue',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION_ID,
        timeout: 0,
      });
      expect(steer).not.toHaveBeenCalled();

      const missing = {
        status: 'unavailable',
        reason: 'none',
        source: 'sdk',
      } as const;
      for (const turnId of ['resume-1', 'resume-2']) {
        for (const emit of segments)
          emit({
            type: 'info',
            content: 'Usage',
            turnTelemetry: {
              status: 'reported',
              usage: {
                turnId,
                modelId: 'unpriced-model',
                scope: 'turn',
                source: 'sdk',
                inputTokens: 800,
                outputTokens: 0,
                cacheReadTokens: missing,
                cacheWriteTokens: missing,
                requestContextTokens: missing,
                providerCostUsd: missing,
                cacheSemantics: 'unknown',
              },
            },
          });
      }

      expect(manager.getStatus(result.agentId)).toMatchObject({
        status: 'running',
        agentBudget: { weightedTokens: 1700 },
        actionNotice: { action: 'asked-handoff', reason: 'weighted-budget' },
      });
      expect(steer).toHaveBeenCalledTimes(1);
      expect(steer).toHaveBeenCalledWith(
        expect.stringContaining('Finish your current task or milestone.'),
      );
      expect(laneCompletion.notifyActionNotice).toHaveBeenCalledTimes(1);
      expect(manager.laneToolGateFor(result.agentId)()).toBeUndefined();
    });

    it('rechecks the original owner before a registry launch even after a fresh handoff decision', async () => {
      const tracked = restoreBudgetLane(0);
      tracked.info = { ...tracked.info, status: 'running', cli: 'ptah-cli' };
      resumeGate.evaluate.mockResolvedValueOnce({
        decision: 'fresh',
        reason: 'context limit',
        contextTokens: null,
        source: 'estimate',
        idleMs: null,
      });
      const prepared = await manager.prepareSdkHandleSpawn({
        task: 'Continue',
        cli: 'ptah-cli',
        resumeSessionId: SESSION_ID,
      });
      expect(prepared.resumeSessionId).toBeUndefined();
      announceLaneNotice(tracked, 'inactivity', PAUSE_NOTICE);
      expect(prepared.checkResumeOwner).toThrow(/Ptah .*Resume is refused/);
    });

    it('retries a failed parent enqueue without announcing the lane notice twice', async () => {
      const tracked = restoreBudgetLane(0);
      tracked.info = { ...tracked.info, parentSessionId: 'parent-session' };
      const announced = jest.fn();
      manager.events.on('agent:action-notice', announced);
      laneCompletion.notifyActionNotice
        .mockResolvedValueOnce('failed')
        .mockResolvedValueOnce('queued');

      internals().publishLaneNotice('budget-lane', 'inactivity', PAUSE_NOTICE);
      await jest.advanceTimersByTimeAsync(4999);
      expect(laneCompletion.notifyActionNotice).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(laneCompletion.notifyActionNotice).toHaveBeenCalledTimes(2);
      expect(laneCompletion.notifyActionNotice.mock.calls[1]).toEqual(
        laneCompletion.notifyActionNotice.mock.calls[0],
      );
      expect(announced).toHaveBeenCalledTimes(1);
    });

    it('cancels pending parent retries on dispose', async () => {
      restoreBudgetLane(0);
      laneCompletion.notifyActionNotice.mockResolvedValueOnce('failed');
      internals().publishLaneNotice('budget-lane', 'inactivity', PAUSE_NOTICE);
      await Promise.resolve();

      await manager.disposeAll();
      await jest.advanceTimersByTimeAsync(5000);
      expect(laneCompletion.notifyActionNotice).toHaveBeenCalledTimes(1);
    });

    it('gates tools only while the lane is paused', () => {
      const tracked = restoreBudgetLane(0);
      const gate = manager.laneToolGateFor('budget-lane');
      expect(gate()).toBeUndefined();
      announceLaneNotice(tracked, 'inactivity', PAUSE_NOTICE);
      expect(gate()).toEqual(PAUSE_NOTICE);
      clearLaneAdmission(tracked, 'inactivity');
      expect(gate()).toBeUndefined();
      expect(manager.laneToolGateFor('unknown-lane')()).toBeUndefined();
    });

    it('notifies the parent once per notice', () => {
      const tracked = restoreBudgetLane(0);
      internals().publishLaneNotice('budget-lane', 'inactivity', PAUSE_NOTICE);
      internals().publishLaneNotice('budget-lane', 'inactivity', PAUSE_NOTICE);
      expect(laneCompletion.notifyActionNotice).toHaveBeenCalledTimes(1);
      expect(laneCompletion.notifyActionNotice).toHaveBeenCalledWith(
        tracked.info,
        PAUSE_NOTICE,
        expect.any(String),
      );
    });

    it('emits one event and one parent notice per budget advisory dimension', () => {
      const tracked = restoreBudgetLane(0);
      tracked.info = { ...tracked.info, status: 'running' };
      const events: AgentActionNotice[] = [];
      manager.events.on(
        'agent:action-notice',
        (event: { notice: AgentActionNotice }) => events.push(event.notice),
      );
      const { budgetTelemetry } = internals();
      const ask = { phase: 'asked-handoff', reason: 'weighted-budget' };
      const durationAsk = { phase: 'asked-handoff', reason: 'duration' };
      budgetTelemetry.dispatch('budget-lane', tracked, { admission: ask });
      budgetTelemetry.dispatch('budget-lane', tracked, { admission: ask });
      budgetTelemetry.dispatch('budget-lane', tracked, {
        admission: durationAsk,
      });
      budgetTelemetry.dispatch('budget-lane', tracked, {
        admission: durationAsk,
      });
      expect(events.map((n) => [n.action, n.reason])).toEqual([
        ['asked-handoff', 'weighted-budget'],
        ['asked-handoff', 'duration'],
      ]);
      expect(
        laneCompletion.notifyActionNotice.mock.calls.map(
          ([, notice]: [unknown, AgentActionNotice]) => notice.action,
        ),
      ).toEqual(['asked-handoff', 'asked-handoff']);
      expect(laneCompletion.notifyActionNotice).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ agentId: 'budget-lane' }),
        expect.objectContaining({ reason: 'weighted-budget' }),
        expect.stringMatching(
          /^Ptah budget monitor advised budget-lane to hand off at its next milestone because .+\. The execution continues\.$/,
        ),
      );
    });

    it('keeps the monitor and trigger in the pause text of a lane without a tool gate', () => {
      restoreBudgetLane(0);
      internals().publishLaneNotice('budget-lane', 'inactivity', {
        ...PAUSE_NOTICE,
        measured: 7_200_000,
        limit: 7_200_000,
        unit: 'milliseconds',
      });
      const text = laneCompletion.notifyActionNotice.mock.calls[0][2] as string;
      expect(text).toContain(
        'Ptah watchdog paused new work for budget-lane because the lane produced no output for 120 minutes.',
      );
      expect(text).toContain('This CLI has no verified tool gate');
      expect(text).not.toContain('no verified tool gate is available');
    });

    it('logs a failed parent notice and keeps the lane', async () => {
      restoreBudgetLane(0);
      laneCompletion.notifyActionNotice.mockRejectedValueOnce(
        new Error('parent gone'),
      );
      expect(() =>
        internals().publishLaneNotice(
          'budget-lane',
          'inactivity',
          PAUSE_NOTICE,
        ),
      ).not.toThrow();
      await Promise.resolve();
      await Promise.resolve();
      expect(logger.error).toHaveBeenCalledWith(
        '[AgentProcessManager] Lane notice delivery failed',
        expect.objectContaining({ message: 'parent gone' }),
      );
      expect(internals().agents.get('budget-lane')).toBeDefined();
    });
  });

  describe('spawn() with SDK adapter', () => {
    it('forwards resume images only to an adapter that carries them on resume (L3)', async () => {
      const images = [{ data: 'iVBORw0KGgo=', mediaType: 'image/png' }];
      // The fixture adapter declares no images.onResume: it would drop them.
      await expect(
        manager.spawn({
          task: 'look',
          cli: 'codex',
          workingDirectory: '/workspace/root',
          turnImages: images,
        }),
      ).rejects.toThrow('Codex CLI cannot take images when it resumes.');
      expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
      const base = sdkAdapter.capabilities() as CliAdapterManifest;
      sdkAdapter.capabilities.mockReturnValue({
        ...base,
        turnInput: {
          model: { state: 'supported' },
          effort: { state: 'supported' },
          images: { state: 'supported', onResume: true },
          files: { state: 'supported' },
          commands: { state: 'supported' },
          skills: { state: 'supported' },
        },
      });
      await manager.spawn({
        task: 'look',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        turnImages: images,
      });
      expect(sdkAdapter.runSdk).toHaveBeenCalledWith(
        expect.objectContaining({ turnImages: images }),
      );
    });

    it('queues a replied lane and releases it when memory becomes available', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 3 });
      process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '10';
      try {
        const request = {
          task: 'work',
          cli: 'codex' as const,
          workingDirectory: '/workspace/root',
        };
        await manager.spawn(request);
        process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '1';
        const ticket = manager.beginSpawn(request);
        manager.markSpawnReplied(ticket);
        const pending = manager.executeSpawn(ticket, request);
        await Promise.resolve();
        expect(manager.findAgentInfo(ticket.agentId)).toMatchObject({
          status: 'starting',
          waitingForMemory: true,
        });
        process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '10';
        await jest.advanceTimersByTimeAsync(1000);
        await expect(pending).resolves.toMatchObject({ status: 'running' });
      } finally {
        delete process.env['PTAH_VERIFY_FAKE_FREE_GB'];
      }
    });

    it('stops a queued replied lane with one completion signal', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 3 });
      process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '10';
      try {
        const request = {
          task: 'work',
          cli: 'codex' as const,
          workingDirectory: '/workspace/root',
        };
        await manager.spawn(request);
        process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '1';
        const ticket = manager.beginSpawn(request);
        manager.markSpawnReplied(ticket);
        const pending = manager.executeSpawn(ticket, request);
        await manager.stop(ticket.agentId);
        await expect(pending).rejects.toThrow('stopped');
        expect(laneCompletion.signal).toHaveBeenCalledTimes(1);
      } finally {
        delete process.env['PTAH_VERIFY_FAKE_FREE_GB'];
      }
    });
    it('discards a pre-reply refusal without an exit event', () => {
      const ticket = manager.beginSpawn({ task: 'blocked', cli: 'codex' });
      const exited = jest.fn();
      manager.events.on('agent:exited', exited);
      manager.failSpawn(ticket, new Error('gate refused'));
      expect(manager.listTrackedAgents()).toHaveLength(0);
      expect(exited).not.toHaveBeenCalled();
      expect(laneCompletion.signal).not.toHaveBeenCalled();
    });
    it.each([false, true])(
      'expires a %s replied admission without a handle',
      async (replied) => {
        setupVscodeConfig({ maxConcurrentAgents: 1 });
        const request = { task: 'work', cli: 'codex' as const };
        const ticket = manager.beginSpawn(request);
        if (replied) manager.markSpawnReplied(ticket);
        const exited = jest.fn();
        manager.events.on('agent:exited', exited);
        sdkAdapter.runSdk.mockImplementationOnce(
          () => new Promise<SdkHandle>(() => undefined),
        );
        void manager.executeSpawn(ticket, request).catch(() => undefined);
        await jest.advanceTimersByTimeAsync(1);
        await jest.advanceTimersByTimeAsync(120_000);
        expect(manager.findAgentInfo(ticket.agentId)?.status).toBe(
          replied ? 'failed' : undefined,
        );
        expect(exited).toHaveBeenCalledTimes(replied ? 1 : 0);
        expect(laneCompletion.signal).toHaveBeenCalledTimes(replied ? 1 : 0);
        expect(mcpCredentials.revokeSubject).toHaveBeenCalledWith(
          ticket.agentId,
        );
        expect(() => manager.beginSpawn(request)).not.toThrow();
      },
    );

    it('disposes a starting admission and clears its watchdog', async () => {
      const ticket = manager.beginSpawn({ task: 'work', cli: 'codex' });
      await manager.disposeAll();
      expect(manager.findAgentInfo(ticket.agentId)).toBeUndefined();
      await jest.advanceTimersByTimeAsync(120_000);
      expect(laneCompletion.signal).not.toHaveBeenCalled();
    });

    it('does not mark a stopped unreplied admission', async () => {
      const ticket = manager.beginSpawn({ task: 'work', cli: 'codex' });
      expect((await manager.stop(ticket.agentId)).status).toBe('stopped');
      expect(manager.markSpawnReplied(ticket)).toBe(false);
      expect(manager.findAgentInfo(ticket.agentId)).toBeUndefined();
    });

    it.each([false, true])(
      'refuses the launch of an admission stopped during setup (replied: %s)',
      async (replied) => {
        const ticket = manager.beginSpawn({ task: 'work', cli: 'ptah-cli' });
        expect(() => manager.assertSpawnActive(ticket)).not.toThrow();
        if (replied) manager.markSpawnReplied(ticket);
        await manager.stop(ticket.agentId);
        // Setup can issue a token after stop() revoked the subject.
        mcpCredentials.revokeSubject.mockClear();
        expect(() => manager.assertSpawnActive(ticket)).toThrow(
          `Spawn stopped before launch: ${ticket.agentId}`,
        );
        expect(mcpCredentials.revokeSubject).toHaveBeenCalledWith(
          ticket.agentId,
        );
      },
    );

    it('marks a live starting admission', () => {
      const ticket = manager.beginSpawn({ task: 'work', cli: 'codex' });
      expect(manager.markSpawnReplied(ticket)).toBe(true);
    });

    it('admits a starting lane synchronously and counts its slot', () => {
      setupVscodeConfig({ maxConcurrentAgents: 1 });
      const request = {
        task: 'work',
        cli: 'codex' as const,
        workingDirectory: '/workspace/root',
      };
      const ticket = manager.beginSpawn(request);
      expect(manager.getStatus(ticket.agentId)).toMatchObject({
        agentId: ticket.agentId,
        status: 'starting',
        startedAt: ticket.startedAt,
      });
      expect(() => manager.beginSpawn(request)).toThrow(AgentCapacityError);
    });
    it('moves the admitted record to running after the SDK handle arrives', async () => {
      const request = {
        task: 'work',
        cli: 'codex' as const,
        workingDirectory: '/workspace/root',
      };
      const ticket = manager.beginSpawn(request);
      expect(manager.findAgentInfo(ticket.agentId)?.status).toBe('starting');
      const result = await manager.executeSpawn(ticket, request);
      expect(result.agentId).toBe(ticket.agentId);
      expect(result.status).toBe('running');
      expect(manager.findAgentInfo(ticket.agentId)?.status).toBe('running');
      expect(laneCompletion.signal).not.toHaveBeenCalled();
    });

    it('pauses the admission watchdog in the memory queue and starts the budget at release', async () => {
      setupVscodeConfig({ 'agentBudget.maxDurationMin': 10 });
      const environment = Reflect.get(manager, 'spawnEnvironment') as {
        freeMemory: () => number;
        minFreeMemoryGb: () => number;
      };
      jest.spyOn(environment, 'freeMemory').mockReturnValue(0);
      jest.spyOn(environment, 'minFreeMemoryGb').mockReturnValue(3);
      const request = {
        task: 'work',
        cli: 'codex' as const,
        workingDirectory: '/workspace/root',
      };
      const blocker = manager.beginSpawn(request);
      const ticket = manager.beginSpawn(request);
      const tracked = (
        Reflect.get(manager, 'agents') as Map<
          string,
          {
            admissionTimer?: NodeJS.Timeout;
            info: AgentProcessInfo;
          }
        >
      ).get(ticket.agentId);
      const blockerTracked = (
        Reflect.get(manager, 'agents') as Map<
          string,
          {
            admissionTimer?: NodeJS.Timeout;
          }
        >
      ).get(blocker.agentId);
      clearTimeout(blockerTracked?.admissionTimer);
      if (blockerTracked) blockerTracked.admissionTimer = undefined;
      expect(tracked?.admissionTimer).toBeDefined();
      sdkAdapter.runSdk.mockImplementationOnce(async () => {
        expect(tracked?.admissionTimer).toBeDefined();
        return sdkControls.handle;
      });
      const execution = manager.executeSpawn(ticket, request);
      expect(tracked?.info.waitingForMemory).toBe(true);
      expect(tracked?.admissionTimer).toBeUndefined();
      jest.advanceTimersByTime(180_000);
      expect(tracked?.info.status).toBe('starting');
      await manager.stop(blocker.agentId);
      const releasedAt = Date.now();
      const spawned = await execution;
      const budget = (manager.getStatus(spawned.agentId) as AgentProcessInfo)
        .agentBudget;
      expect(budget?.startedAtMs).toBe(releasedAt);
      expect(budget?.startedAtMs).toBeGreaterThan(Date.parse(ticket.startedAt));
    });

    it('fails a late launch once and releases the admitted slot', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 1 });
      const request = {
        task: 'work',
        cli: 'codex' as const,
        workingDirectory: '/workspace/root',
      };
      const ticket = manager.beginSpawn(request);
      sdkAdapter.runSdk.mockRejectedValueOnce(new Error('launch failed'));
      manager.markSpawnReplied(ticket);
      const exited = jest.fn();
      manager.events.on('agent:exited', exited);
      await expect(manager.executeSpawn(ticket, request)).rejects.toThrow(
        'launch failed',
      );
      expect(manager.findAgentInfo(ticket.agentId)?.status).toBe('failed');
      expect(manager.readOutput(ticket.agentId).stderr).toContain(
        'launch failed',
      );
      expect(exited).toHaveBeenCalledTimes(1);
      expect(laneCompletion.signal).toHaveBeenCalledTimes(1);
      expect(() => manager.beginSpawn(request)).not.toThrow();
    });

    it.each([
      ['directly', () => new CodexLaneResumeIdentityError()],
      [
        'through its cause chain',
        () =>
          new Error('spawn failed', {
            cause: new CodexLaneResumeIdentityError(),
          }),
      ],
    ])(
      'sends a failed completion for a resume identity refusal after the spawn replied (%s)',
      async (_label, makeError) => {
        const request = {
          task: 'work',
          cli: 'codex' as const,
          workingDirectory: '/workspace/root',
        };
        const ticket = manager.beginSpawn(request);
        const refusal = makeError();
        sdkAdapter.runSdk.mockRejectedValueOnce(refusal);
        manager.markSpawnReplied(ticket);
        const exited = jest.fn();
        manager.events.on('agent:exited', exited);
        await expect(manager.executeSpawn(ticket, request)).rejects.toBe(
          refusal,
        );
        expect(manager.findAgentInfo(ticket.agentId)?.status).toBe('failed');
        expect(exited).toHaveBeenCalledTimes(1);
        // The caller already got an acknowledgement (not the refusal itself),
        // so a push-only parent needs this completion signal to learn the
        // lane never ran a turn.
        expect(laneCompletion.signal).toHaveBeenCalledTimes(1);
        expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
          status: 'failed',
          agentId: ticket.agentId,
        });
        expect(() => manager.beginSpawn(request)).not.toThrow();
      },
    );

    it('sends no completion for a resume identity refusal before the spawn replied', async () => {
      const request = {
        task: 'work',
        cli: 'codex' as const,
        workingDirectory: '/workspace/root',
      };
      const ticket = manager.beginSpawn(request);
      const refusal = new CodexLaneResumeIdentityError();
      sdkAdapter.runSdk.mockRejectedValueOnce(refusal);
      const exited = jest.fn();
      manager.events.on('agent:exited', exited);
      // No markSpawnReplied(ticket): the caller's ptah_agent_spawn call is
      // still pending and will receive this rejection directly.
      await expect(manager.executeSpawn(ticket, request)).rejects.toBe(refusal);
      expect(manager.findAgentInfo(ticket.agentId)).toBeUndefined();
      expect(exited).not.toHaveBeenCalled();
      expect(laneCompletion.signal).not.toHaveBeenCalled();
      expect(() => manager.beginSpawn(request)).not.toThrow();
    });

    it('stops a starting lane before the pipeline starts', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 1 });
      const request = {
        task: 'work',
        cli: 'codex' as const,
        workingDirectory: '/workspace/root',
      };
      const ticket = manager.beginSpawn(request);
      manager.markSpawnReplied(ticket);
      expect((await manager.stop(ticket.agentId)).status).toBe('stopped');
      await expect(manager.executeSpawn(ticket, request)).rejects.toThrow(
        'stopped',
      );
      expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
      expect(() => manager.beginSpawn(request)).not.toThrow();
    });

    it('aborts an SDK handle that arrives after stop', async () => {
      const request = {
        task: 'work',
        cli: 'codex' as const,
        workingDirectory: '/workspace/root',
      };
      const ticket = manager.beginSpawn(request);
      manager.markSpawnReplied(ticket);
      let resolveHandle!: (handle: SdkHandle) => void;
      let reachedSdk!: () => void;
      const sdkStarted = new Promise<void>((resolve) => {
        reachedSdk = resolve;
      });
      let startupSignal: AbortSignal | undefined;
      sdkAdapter.runSdk.mockImplementationOnce((options: CliCommandOptions) => {
        startupSignal = options.startupSignal;
        reachedSdk();
        return new Promise<SdkHandle>((resolve) => {
          resolveHandle = resolve;
        });
      });
      const execution = manager.executeSpawn(ticket, request);
      await sdkStarted;
      expect(startupSignal?.aborted).toBe(false);
      await manager.stop(ticket.agentId);
      // The adapter can cancel its startup waits before it returns a handle.
      expect(startupSignal?.aborted).toBe(true);
      sdkControls.resolve(0);
      resolveHandle(sdkControls.handle);
      await expect(execution).rejects.toThrow('stopped');
      expect(sdkControls.abortController.signal.aborted).toBe(true);
      expect(manager.findAgentInfo(ticket.agentId)?.status).toBe('stopped');
      expect(laneCompletion.signal).toHaveBeenCalledTimes(1);
    });

    it('aborts a ptah-cli SDK handle delivered after an admitted lane stops', async () => {
      const request = {
        task: 'provider work',
        cli: 'ptah-cli' as const,
        ptahCliId: 'provider-1',
      };
      const ticket = manager.beginSpawn(request);
      manager.markSpawnReplied(ticket);
      await manager.stop(ticket.agentId);
      await expect(
        manager.spawnFromSdkHandle(sdkControls.handle, {
          task: request.task,
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          expectsMcp: false,
          admission: ticket,
          agentId: ticket.agentId,
        }),
      ).rejects.toThrow('stopped');
      expect(sdkControls.abortController.signal.aborted).toBe(true);
      expect(manager.findAgentInfo(ticket.agentId)?.status).toBe('stopped');
    });

    it('projects a starting lane as pending in wait', async () => {
      const ticket = manager.beginSpawn({ task: 'work', cli: 'codex' });
      const result = await manager.waitForAgents([ticket.agentId], 'all', 0);
      expect(result.entries[0]).toMatchObject({
        state: 'running',
        info: { status: 'starting' },
      });
    });
    it.each([
      [
        'ENOENT code',
        Object.assign(new Error('launch failure'), { code: 'ENOENT' }),
        true,
      ],
      ['module error', new Error("Cannot find module 'x'"), false],
      ['spawn EINVAL', new Error('spawn EINVAL'), true],
    ])(
      'drops detection only for missing executable: %s',
      async (_case, error, shouldDrop) => {
        sdkAdapter.runSdk.mockRejectedValueOnce(error);
        await expect(
          manager.spawn({
            task: 'work',
            cli: 'codex',
            workingDirectory: '/workspace/root',
          }),
        ).rejects.toThrow();
        if (shouldDrop)
          expect(cliDetection.dropDetection).toHaveBeenCalledTimes(1);
        else expect(cliDetection.dropDetection).not.toHaveBeenCalled();
        if (shouldDrop)
          expect(cliDetection.dropDetection).toHaveBeenCalledWith('codex');
      },
    );

    it('logs one timing line when CLI detection rejects the spawn early', async () => {
      cliDetection.getDetection.mockResolvedValueOnce({
        cli: 'codex',
        installed: false,
        messagingMode: 'none',
      });
      await expect(
        manager.spawn({
          task: 'work',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        }),
      ).rejects.toThrow('not installed');
      const lines = logger.info.mock.calls.filter(
        ([message]) => message === '[AgentProcessManager] spawn step timing',
      );
      expect(lines).toHaveLength(1);
      expect(lines[0][1]).toMatchObject({
        cli: 'codex',
        agentId: null,
        outcome: 'error',
      });
    });
    it('logs one completed spawn timing with its agent ID', async () => {
      const result = await manager.spawn({
        task: 'work',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const lines = logger.info.mock.calls.filter(
        ([message]) => message === '[AgentProcessManager] spawn step timing',
      );
      expect(lines).toHaveLength(1);
      expect(lines[0][1]).toMatchObject({
        cli: 'codex',
        agentId: result.agentId,
        outcome: 'ok',
      });
    });

    it('logs one failed spawn timing', async () => {
      sdkAdapter.runSdk.mockRejectedValueOnce(new Error('launch failed'));
      await expect(
        manager.spawn({
          task: 'work',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        }),
      ).rejects.toThrow('launch failed');
      const lines = logger.info.mock.calls.filter(
        ([message]) => message === '[AgentProcessManager] spawn step timing',
      );
      expect(lines).toHaveLength(1);
      expect(lines[0][1]).toMatchObject({ cli: 'codex', outcome: 'error' });
    });
    it('stamps one caller workspace across worktrees and keeps it on resume', async () => {
      ({ manager } = createManager({
        logger,
        cliDetection,
        workspaceProvider: createMockWorkspaceProvider(),
        reasoningSettings: { effort: { get: reasoningEffortGet } },
        harnessPreflight: null,
        mcpServerStatus: { getPort: getMcpPort },
        callerWorkspaceResolver: {
          resolveCallerWorkspaceRoot: () => '/workspace/caller',
        },
      }));
      const first = await manager.spawn({
        task: 'A',
        cli: 'codex',
        workingDirectory: '/workspace/caller/worktree-a',
        resumeSessionId: 'workspace-thread',
      });
      const sibling = await manager.spawn({
        task: 'B',
        cli: 'codex',
        workingDirectory: '/workspace/caller/worktree-b',
      });
      const resumed = await manager.spawn({
        task: 'continue',
        cli: 'codex',
        workingDirectory: '/workspace/caller/worktree-c',
        resumeSessionId: 'workspace-thread',
        parentSessionId: 'parent-session',
      });

      expect(
        (manager.getStatus(first.agentId) as AgentProcessInfo).workspaceKey,
      ).toBe('/workspace/caller');
      expect(
        (manager.getStatus(sibling.agentId) as AgentProcessInfo).workspaceKey,
      ).toBe('/workspace/caller');
      expect(manager.getStatus(resumed.agentId)).toMatchObject({
        workspaceKey: '/workspace/caller',
        parentSessionId: 'parent-session',
      });
    });

    it('leaves workspaceKey absent at spawn without a caller or provider scope', async () => {
      const workspaceProvider = createMockWorkspaceProvider();
      workspaceProvider.getWorkspaceRoot.mockReturnValue(undefined);
      workspaceProvider.getWorkspaceFolders.mockReturnValue([]);
      ({ manager } = createManager({
        logger,
        cliDetection,
        workspaceProvider,
        reasoningSettings: { effort: { get: reasoningEffortGet } },
        harnessPreflight: null,
        mcpServerStatus: { getPort: getMcpPort },
        callerWorkspaceResolver: {
          resolveCallerWorkspaceRoot: () => undefined,
        },
      }));

      const spawned = await manager.spawn({
        task: 'A',
        cli: 'codex',
        workingDirectory: homedir(),
      });
      expect(manager.getStatus(spawned.agentId)).not.toHaveProperty(
        'workspaceKey',
      );
    });

    it('starts SDK and handle records at turn one', async () => {
      const sdk = await manager.spawn({
        task: 'A',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      expect((manager.getStatus(sdk.agentId) as AgentProcessInfo).turnSeq).toBe(
        1,
      );
      const handle = await manager.spawnFromSdkHandle(
        createMockSdkHandle().handle,
        {
          task: 'B',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          expectsMcp: false,
        },
      );
      expect(
        (manager.getStatus(handle.agentId) as AgentProcessInfo).turnSeq,
      ).toBe(1);
    });

    it('follows a configured lane outside the Pi call that started it', async () => {
      const { handle } = createMockSdkHandle();
      const onOutput = jest.spyOn(handle, 'onOutput');
      const seen: unknown[] = [];
      onOutput.mockImplementation(() => {
        seen.push(AgentSpawnEnvironment.piCall);
      });
      await AgentSpawnEnvironment.withPiCall(
        { ownerId: 'owner', chatMode: 'ask', check: jest.fn() },
        () =>
          manager.spawnFromSdkHandle(handle, {
            task: 'B',
            cli: 'ptah-cli',
            workingDirectory: '/workspace/root',
            expectsMcp: false,
          }),
      );
      expect(seen).toEqual([undefined]);
    });

    it.each(['folder', 'capacity'])(
      'stops a running configured lane that the %s check refuses',
      async (check) => {
        const meta = {
          task: 'B',
          cli: 'ptah-cli' as const,
          workingDirectory: '/workspace/root',
          expectsMcp: false,
        };
        if (check === 'capacity') {
          setupVscodeConfig({ maxConcurrentAgents: 1 });
          await manager.spawnFromSdkHandle(createMockSdkHandle().handle, meta);
        }
        const { handle } = createMockSdkHandle();
        const abort = jest.spyOn(handle.abort, 'abort');
        const before = (manager.getStatus() as AgentProcessInfo[]).length;
        await expect(
          manager.spawnFromSdkHandle(handle, {
            ...meta,
            ...(check === 'folder'
              ? { workingDirectory: '/outside/root' }
              : {}),
          }),
        ).rejects.toThrow();
        expect(abort).toHaveBeenCalledTimes(1);
        expect(manager.getStatus()).toHaveLength(before);
      },
    );

    it('records a tool-profile result and stamps the lane credential', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 8 });
      getMcpPort.mockReturnValue(51820);
      const denied = phaseDispatch(['ptah_task_create']);
      const codex = await manager.spawn({
        task: 'A',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        phase: denied,
      });
      expect(codex.toolProfileAdapter).toEqual({
        executorId: 'codex',
        toolProfileStatus: 'filtered',
      });
      expect(manager.getStatus(codex.agentId)).toMatchObject({
        toolProfileAdapter: codex.toolProfileAdapter,
        phaseKind: 'implement',
      });
      expect(mcpCredentials.issue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'agent',
          phaseKind: 'implement',
          disallowedTools: ['ptah_task_create'],
        }),
        codex.agentId,
        expect.any(Number),
      );

      mcpCredentials.issue.mockClear();
      const claude = await manager.spawn({
        task: 'B',
        cli: 'claude',
        workingDirectory: '/workspace/root',
        phase: denied,
      });
      expect(claude.toolProfileAdapter).toEqual({
        executorId: 'claude',
        toolProfileStatus: 'unfiltered',
      });
      expect(manager.getStatus(claude.agentId)).toMatchObject({
        phaseKind: 'implement',
      });
      expect(mcpCredentials.issue).not.toHaveBeenCalled();

      const open = await manager.spawn({
        task: 'C',
        cli: 'pi',
        workingDirectory: '/workspace/root',
        phase: phaseDispatch([]),
      });
      expect(open.toolProfileAdapter).toBeUndefined();
      expect(manager.getStatus(open.agentId)).toMatchObject({
        phaseKind: 'implement',
      });
      expect(manager.getStatus(open.agentId)).not.toHaveProperty(
        'toolProfileAdapter',
      );
      const deniedPi = await manager.spawn({
        task: 'Pi denied',
        cli: 'pi',
        workingDirectory: '/workspace/root',
        phase: denied,
      });
      expect(deniedPi.toolProfileAdapter).toEqual({
        executorId: 'pi',
        toolProfileStatus: 'unfiltered',
      });

      const plain = await manager.spawn({
        task: 'D',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      expect(plain.toolProfileAdapter).toBeUndefined();
      expect(manager.getStatus(plain.agentId)).not.toHaveProperty('phaseKind');
      expect(mcpCredentials.issue.mock.calls.at(-1)?.[0]).not.toHaveProperty(
        'phaseKind',
      );
      expect(mcpCredentials.issue.mock.calls.at(-1)?.[0]).not.toHaveProperty(
        'disallowedTools',
      );

      const ptahCli = await manager.spawnFromSdkHandle(
        createMockSdkHandle().handle,
        {
          task: 'E',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          expectsMcp: false,
          phase: denied,
        },
      );
      expect(ptahCli.toolProfileAdapter).toEqual({
        executorId: 'ptah-cli',
        toolProfileStatus: 'unfiltered',
      });
      expect(manager.getStatus(ptahCli.agentId)).toMatchObject({
        phaseKind: 'implement',
      });
      const appliedPtahCli = await manager.spawnFromSdkHandle(
        createMockSdkHandle().handle,
        {
          task: 'F',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          expectsMcp: true,
          mcpPort: 51820,
          phase: denied,
          toolProfileApplied: true,
        },
      );
      expect(appliedPtahCli.toolProfileAdapter).toEqual({
        executorId: 'ptah-cli',
        toolProfileStatus: 'filtered',
      });
    });

    it('uses the stored review phase for effort on resume without a new phase', async () => {
      const basePhase = phaseDispatch([]);
      const reviewPhase: PhaseDispatchV1 = {
        ...basePhase,
        kind: 'review',
        text: 'review',
        definition: { ...basePhase.definition, kind: 'review' },
      };
      const first = await manager.spawn({
        task: 'Review',
        cli: 'claude',
        workingDirectory: '/workspace/root',
        resumeSessionId: 'review-thread',
        phase: reviewPhase,
      });
      const resumed = await manager.spawn({
        task: 'Continue review',
        cli: 'claude',
        workingDirectory: '/workspace/root',
        resumeSessionId: 'review-thread',
      });
      expect(manager.getStatus(resumed.agentId)).toMatchObject({
        resumedFromAgentId: first.agentId,
        phaseKind: 'review',
      });
      expect(
        (sdkAdapter.runSdk as jest.Mock).mock.calls.at(-1)?.[0],
      ).toMatchObject({
        reasoningEffort: 'medium',
        phaseKind: 'review',
      });
    });

    it.each(['claude', 'codex'] as const)(
      'passes the owner to %s runSdk',
      async (cli) => {
        const parentSessionId = 'e16d62aa-7a74-442d-baf3-69582906b13c';
        await manager.spawn({
          task: 'A',
          cli,
          workingDirectory: '/workspace/root',
          parentSessionId,
        });
        expect(sdkAdapter.runSdk).toHaveBeenCalledWith(
          expect.objectContaining({ parentSessionId }),
        );
      },
    );

    it('omits parentSessionId for an ownerless Claude lane', async () => {
      await manager.spawn({
        task: 'A',
        cli: 'claude',
        workingDirectory: '/workspace/root',
      });
      expect(
        (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0],
      ).not.toHaveProperty('parentSessionId');
    });

    it('passes the current caller’s resolved owner to Claude on resume', async () => {
      const request = {
        cli: 'claude',
        workingDirectory: '/workspace/root',
        resumeSessionId: 'thread',
      } as const;
      const first = await manager.spawn({
        ...request,
        task: 'A',
        parentSessionId: 'previous',
      });
      manager.resolveParentSessionId('current-tab', 'current-session');
      const resumed = await manager.spawn({
        ...request,
        task: 'B',
        parentSessionId: 'current-tab',
      });
      expect(manager.getStatus(resumed.agentId)).toMatchObject({
        resumedFromAgentId: first.agentId,
        parentSessionId: 'current-session',
      });
      expect(sdkAdapter.runSdk).toHaveBeenLastCalledWith(
        expect.objectContaining({ parentSessionId: 'current-session' }),
      );
    });

    it('keeps predecessor but uses only the current caller as resume owner', async () => {
      const first = await manager.spawn({
        task: 'A',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        parentSessionId: 'owner-one',
        resumeSessionId: 'thread',
      });
      const inherited = await manager.spawn({
        task: 'B',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: 'thread',
      });
      expect(manager.getStatus(inherited.agentId)).toMatchObject({
        resumedFromAgentId: first.agentId,
      });
      expect(
        (manager.getStatus(inherited.agentId) as AgentProcessInfo)
          .parentSessionId,
      ).toBeUndefined();
      const explicit = await manager.spawn({
        task: 'C',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        parentSessionId: 'owner-two',
        resumeSessionId: 'thread',
      });
      expect(
        (manager.getStatus(explicit.agentId) as AgentProcessInfo)
          .parentSessionId,
      ).toBe('owner-two');
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('resume owner'),
        expect.objectContaining({
          agentId: explicit.agentId,
          previousAgentId: inherited.agentId,
          parentSessionId: 'owner-two',
        }),
      );
    });

    it('keeps predecessor but no owner from a prior SDK-handle record', async () => {
      const first = await manager.spawnFromSdkHandle(
        createMockSdkHandle().handle,
        {
          task: 'A',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          expectsMcp: false,
          parentSessionId: 'owner',
          resumeSessionId: 'thread',
        },
      );
      const resumed = await manager.spawnFromSdkHandle(
        createMockSdkHandle().handle,
        {
          task: 'B',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          expectsMcp: false,
          resumeSessionId: 'thread',
        },
      );
      expect(manager.getStatus(resumed.agentId)).toMatchObject({
        resumedFromAgentId: first.agentId,
      });
      expect(
        (manager.getStatus(resumed.agentId) as AgentProcessInfo)
          .parentSessionId,
      ).toBeUndefined();
    });
    it('should call runSdk() instead of child_process.spawn for SDK adapters', async () => {
      // Auto-resolve the SDK handle after a tick
      setTimeout(() => sdkControls.resolve(0), 10);

      const result = await manager.spawn({
        task: 'Write unit tests',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      expect(result.cli).toBe('codex');
      expect(result.status).toBe('running');
      expect(result.agentId).toBeDefined();
      expect(sdkAdapter.runSdk).toHaveBeenCalledTimes(1);
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('revokes the lane credential when the SDK launch fails', async () => {
      getMcpPort.mockReturnValue(51821);
      (sdkAdapter.runSdk as jest.Mock).mockRejectedValueOnce(
        new Error('launch failed'),
      );
      await expect(
        manager.spawn({
          task: 'Use Ptah tools',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        }),
      ).rejects.toThrow('launch failed');
      expect(mcpCredentials.revokeSubject).toHaveBeenCalledWith(
        expect.any(String),
      );
    });

    it('propagates the actual MCP status port to MCP-capable adapters', async () => {
      getMcpPort.mockReturnValue(51821);
      setTimeout(() => sdkControls.resolve(0), 10);

      await manager.spawn({
        task: 'Use Ptah tools',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      expect(getMcpPort).toHaveBeenCalledTimes(1);
      expect((sdkAdapter.runSdk as jest.Mock).mock.calls[0][0].mcpPort).toBe(
        51821,
      );
    });

    it.each([
      [undefined, 'privileged', undefined],
      ['plan', 'lane-report', undefined],
    ] as const)(
      'issues a phase-scoped Kimi MCP binding for permission %s with capability %s (limitedByChild %s)',
      async (permission, capability, limitedByChild) => {
        const port = 51821;
        const workingDirectory = '/workspace/root';
        const token = 'a'.repeat(43);
        getMcpPort.mockReturnValue(port);
        mcpCredentials.issue.mockReturnValue(token);
        const agent = createFakeAcpAgent({
          agentCapabilities: { mcpCapabilities: { http: true } },
        });
        const transport = createFakeAcpTransport(agent);
        const createHandle =
          providerSessionLane.createProviderSessionLaneHandle;
        let handle: SdkHandle | undefined;
        const transportOverride = jest
          .spyOn(providerSessionLane, 'createProviderSessionLaneHandle')
          .mockImplementation((config) => {
            handle = createHandle({
              ...config,
              transportFactory: () => transport,
            });
            return handle;
          });
        const detection = createMockCliDetection(
          new KimiCliAdapter(undefined, logger),
          {
            cli: 'kimi',
            installed: true,
            path: '/usr/local/bin/kimi',
            version: '2.8.1',
            messagingMode: 'queue',
          },
        );
        const harness = createManager({
          logger,
          cliDetection: detection,
          workspaceProvider: createMockWorkspaceProvider(),
          reasoningSettings: { effort: { get: reasoningEffortGet } },
          harnessPreflight: null,
          mcpServerStatus: { getPort: getMcpPort },
          mcpCredentials,
        });

        try {
          const { agentId } = await harness.manager.spawn({
            task: 'Use Ptah tools',
            cli: 'kimi',
            permission,
            ...(limitedByChild ? { limitedByChild } : {}),
            workingDirectory,
            phase: phaseDispatch(['ptah_task_create']),
          });
          const request = await agent.next(
            (message) => message.method === 'session/new',
          );
          expect(mcpCredentials.issue).toHaveBeenCalledWith(
            {
              kind: 'agent',
              agentId,
              workspaceRoot: workingDirectory,
              capability,
              phaseKind: 'implement',
              disallowedTools: ['ptah_task_create'],
            },
            agentId,
            expect.any(Number),
          );
          expect(request.params).toMatchObject({
            mcpServers: [
              {
                type: 'http',
                name: 'ptah',
                url: `http://localhost:${port}/agent/${agentId}/workspace/%2Fworkspace%2Froot`,
                headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
              },
            ],
          });
          await expect(handle?.done).resolves.toBe(0);
        } finally {
          transportOverride.mockRestore();
          await transport.exit(0);
        }
      },
    );

    it('records a no-port warning without failing an MCP-capable lane', async () => {
      getMcpPort.mockReturnValue(null);
      const result = await manager.spawn({
        task: 'Use Ptah tools',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      expect(result.status).toBe('running');
      expect(manager.getStatus(result.agentId)).toMatchObject({
        mcpAttachmentWarning: expect.stringContaining('(no-port)'),
      });
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentProcessManager] MCP attachment warning',
        expect.objectContaining({ cause: 'no-port', agentId: result.agentId }),
      );
      sdkControls.resolve(0);
    });

    it('records no-port for a Ptah CLI SdkHandle', async () => {
      const controls = createMockSdkHandle();
      const result = await manager.spawnFromSdkHandle(controls.handle, {
        task: 'Use tools',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        expectsMcp: true,
      });
      expect(manager.getStatus(result.agentId)).toMatchObject({
        mcpAttachmentWarning: expect.stringContaining('(no-port)'),
      });
      controls.resolve(0);
      await controls.handle.done;
      await Promise.resolve();
      expect(
        laneCompletion.signal.mock.calls[0][0].mcpAttachmentWarning,
      ).toContain('(no-port)');
    });

    it('leaves the attachment state unknown for a configured lane without a probe', async () => {
      const controls = createMockSdkHandle();
      const result = await manager.spawnFromSdkHandle(controls.handle, {
        task: 'Use tools',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        expectsMcp: true,
        mcpPort: 51820,
      });
      const status = manager.getStatus(result.agentId);
      expect(status).not.toHaveProperty('mcpAttachment');
      expect(status).not.toHaveProperty('mcpAttachmentWarning');
      controls.resolve(0);
      await controls.handle.done;
    });

    it('records the model and effort a Ptah CLI handle was started with', async () => {
      const controls = createMockSdkHandle();
      const result = await manager.spawnFromSdkHandle(controls.handle, {
        task: 'Resume',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        expectsMcp: false,
        model: 'claude-opus-4',
        reasoningEffort: 'high',
      });
      expect(manager.getStatus(result.agentId)).toMatchObject({
        model: 'claude-opus-4',
        reasoningEffort: 'high',
      });
      controls.resolve(0);
    });

    it('records a config write failure in status and completion', async () => {
      const controls = createMockSdkHandle();
      const handle = { ...controls.handle, mcpConfigWriteFailed: true };
      const result = await manager.spawnFromSdkHandle(handle, {
        task: 'Use tools',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        mcpPort: 51820,
        expectsMcp: true,
      });
      expect(manager.getStatus(result.agentId)).toMatchObject({
        mcpAttachmentWarning: expect.stringContaining('(config-write-failed)'),
      });
      controls.resolve(0);
      await handle.done;
      await Promise.resolve();
      expect(
        laneCompletion.signal.mock.calls[0][0].mcpAttachmentWarning,
      ).toContain('(config-write-failed)');
    });

    it('reports a forbidden rejection and records a later attachment', async () => {
      getMcpPort.mockReturnValue(51821);
      let notifyTimeout: (() => void) | undefined;
      // A holder: probe.get() reads it before the attachment arrives.
      const attachmentRef: {
        current?: import('./mcp-attachment-probe.port').McpAttachment;
      } = {};
      let resolveAttachment: (
        entry: import('./mcp-attachment-probe.port').McpAttachment | undefined,
      ) => void = () => undefined;
      const probe: import('./mcp-attachment-probe.port').IMcpAttachmentProbe = {
        get: () => attachmentRef.current,
        getAttempt: () => ({
          agentId: 'agent-under-test',
          port: 4888,
          reason: 'forbidden',
          method: 'POST',
          time: Date.now(),
        }),
        waitFor: () =>
          new Promise<
            import('./mcp-attachment-probe.port').McpAttachment | undefined
          >((resolve) => {
            resolveAttachment = resolve;
          }),
      };
      const controls = createMockSdkHandle();
      const handle = {
        ...controls.handle,
        onMcpAttachmentTimeout: (callback: () => void) => {
          notifyTimeout = callback;
        },
      };
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(handle);
      const harness = createManager({
        logger,
        cliDetection,
        workspaceProvider: createMockWorkspaceProvider(),
        reasoningSettings: { effort: { get: reasoningEffortGet } },
        harnessPreflight: null,
        mcpServerStatus: { getPort: getMcpPort },
        hostAttention,
        attachmentProbe: probe,
        mcpCredentials,
      });
      const result = await harness.manager.spawn({
        task: 'Use tools',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      await jest.advanceTimersByTimeAsync(15_000);
      expect(harness.manager.getStatus(result.agentId)).not.toHaveProperty(
        'mcpAttachmentWarning',
      );
      notifyTimeout?.();
      expect(harness.manager.getStatus(result.agentId)).toMatchObject({
        mcpAttachment: 'not-attached',
        mcpAttachmentWarning: expect.stringContaining(
          '(rejected); detail: forbidden',
        ),
      });
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentProcessManager] MCP attachment warning',
        expect.objectContaining({ cause: 'rejected', detail: 'forbidden' }),
      );
      expect(logger.warn).not.toHaveBeenCalledWith(
        '[AgentProcessManager] MCP attachment warning',
        expect.objectContaining({ cause: 'handshake-timeout' }),
      );
      await jest.advanceTimersByTimeAsync(5_000);
      attachmentRef.current = {
        agentId: result.agentId,
        port: 51821,
        method: 'initialize',
        time: Date.now(),
      };
      resolveAttachment(attachmentRef.current);
      await Promise.resolve();
      expect(harness.manager.getStatus(result.agentId)).not.toHaveProperty(
        'mcpAttachmentWarning',
      );
      controls.resolve(0);
      await controls.handle.done;
      await Promise.resolve();
      expect(
        harness.laneCompletion.signal.mock.calls[0][0].mcpAttachmentWarning,
      ).toBeUndefined();
      expect(harness.laneCompletion.signal.mock.calls[0][0].mcpAttachment).toBe(
        'attached',
      );
    });

    it('reports a handshake timeout when the Ptah CLI probe sees no request', async () => {
      const probe: import('./mcp-attachment-probe.port').IMcpAttachmentProbe = {
        get: () => undefined,
        waitFor: (_id, _port, timeout) =>
          new Promise((resolve) =>
            setTimeout(() => resolve(undefined), timeout),
          ),
      };
      const { manager: probingManager } = createManager({
        logger,
        cliDetection,
        workspaceProvider: createMockWorkspaceProvider(),
        reasoningSettings: { effort: { get: reasoningEffortGet } },
        harnessPreflight: null,
        mcpServerStatus: { getPort: getMcpPort },
        attachmentProbe: probe,
      });
      const controls = createMockSdkHandle();
      const result = await probingManager.spawnFromSdkHandle(controls.handle, {
        task: 'Use tools',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        expectsMcp: true,
        mcpPort: 51821,
      });
      await jest.advanceTimersByTimeAsync(15_000);
      expect(probingManager.getStatus(result.agentId)).toMatchObject({
        mcpAttachment: 'not-attached',
      });
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentProcessManager] MCP attachment warning',
        expect.objectContaining({
          cause: 'handshake-timeout',
          detail: 'no-request-seen',
        }),
      );
      controls.resolve(0);
      await controls.handle.done;
    });

    it('settles the attachment state before a stop signals completion', async () => {
      const probe: import('./mcp-attachment-probe.port').IMcpAttachmentProbe = {
        get: () => undefined,
        waitFor: () => new Promise(() => undefined),
      };
      const harness = createManager({
        logger,
        cliDetection,
        workspaceProvider: createMockWorkspaceProvider(),
        reasoningSettings: { effort: { get: reasoningEffortGet } },
        harnessPreflight: null,
        mcpServerStatus: { getPort: getMcpPort },
        attachmentProbe: probe,
      });
      const controls = createMockSdkHandle();
      const result = await harness.manager.spawnFromSdkHandle(controls.handle, {
        task: 'Use tools',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        expectsMcp: true,
        mcpPort: 51821,
      });
      expect(harness.manager.getStatus(result.agentId)).not.toHaveProperty(
        'mcpAttachment',
      );
      const stopping = harness.manager.stop(result.agentId);
      controls.resolve(0);
      await stopping;
      const signal = harness.laneCompletion.signal.mock.calls[0][0];
      expect(signal.mcpAttachment).toBe('not-attached');
      expect(signal.mcpAttachmentWarning).toContain(
        '(lane-exited-before-handshake)',
      );
    });

    it.each([
      {
        code: 0,
        output:
          '[Grok] Grok is rate limited: Weekly usage limit reached. It resets in 1 day.: Buy credits to keep going now, or upgrade your plan for more weekly usage.',
        expected: { stopReason: 'usage-limit', stopWindowKind: 'weekly' },
      },
      {
        code: 1,
        output: 'HTTP 401 Unauthorized',
        expected: { stopReason: 'auth' },
      },
    ])(
      'preserves adapter failure evidence before the MCP handshake on exit $code',
      async ({ code, output, expected }) => {
        const harness = createManager({
          logger,
          cliDetection,
          workspaceProvider: createMockWorkspaceProvider(),
          reasoningSettings: { effort: { get: reasoningEffortGet } },
          harnessPreflight: null,
          mcpServerStatus: { getPort: getMcpPort },
          attachmentProbe: {
            get: () => undefined,
            waitFor: () => new Promise(() => undefined),
          },
        });
        const controls = createMockSdkHandle();
        const { agentId } = await harness.manager.spawnFromSdkHandle(
          controls.handle,
          {
            task: 'Use tools',
            cli: 'grok',
            workingDirectory: '/workspace/root',
            expectsMcp: true,
            mcpPort: 51821,
          },
        );
        controls.emitOutput(output);
        controls.resolve(code);
        await jest.advanceTimersByTimeAsync(1);

        expect(harness.manager.getStatus(agentId)).toMatchObject({
          ...expected,
          mcpAttachmentWarning: expect.stringContaining(
            '(lane-exited-before-handshake)',
          ),
        });
        expect(harness.laneCompletion.signal.mock.calls[0][0]).toMatchObject(
          expected,
        );
      },
    );

    it('keeps a confirmed attachment when the probe record expires before exit', async () => {
      const entry = {
        agentId: '',
        port: 51821,
        method: 'initialize' as const,
        time: 0,
      };
      let recorded = true;
      const probe: import('./mcp-attachment-probe.port').IMcpAttachmentProbe = {
        get: (agentId) => (recorded ? { ...entry, agentId } : undefined),
        waitFor: (agentId) => Promise.resolve({ ...entry, agentId }),
      };
      const harness = createManager({
        logger,
        cliDetection,
        workspaceProvider: createMockWorkspaceProvider(),
        reasoningSettings: { effort: { get: reasoningEffortGet } },
        harnessPreflight: null,
        mcpServerStatus: { getPort: getMcpPort },
        attachmentProbe: probe,
      });
      const controls = createMockSdkHandle();
      const result = await harness.manager.spawnFromSdkHandle(controls.handle, {
        task: 'Use tools',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        expectsMcp: true,
        mcpPort: 51821,
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.manager.getStatus(result.agentId)).toMatchObject({
        mcpAttachment: 'attached',
      });
      recorded = false;
      controls.resolve(0);
      await controls.handle.done;
      await Promise.resolve();
      const signal = harness.laneCompletion.signal.mock.calls[0][0];
      expect(signal.mcpAttachment).toBe('attached');
      expect(signal.mcpAttachmentWarning).toBeUndefined();
    });

    it.each(['codex', 'kimi', 'pi'] as const)(
      'classifies a missing credential at spawn for an MCP-capable %s lane',
      async (cli) => {
        getMcpPort.mockReturnValue(51821);
        mcpCredentials.issue.mockReturnValue(undefined);
        // Simulate Pi gaining MCP support before the token rule is updated.
        Object.assign(sdkAdapter, { supportsMcp: true });
        const waitFor = jest.fn(async () => undefined);
        const harness = createManager({
          logger,
          cliDetection,
          workspaceProvider: createMockWorkspaceProvider(),
          reasoningSettings: { effort: { get: reasoningEffortGet } },
          harnessPreflight: null,
          mcpServerStatus: { getPort: getMcpPort },
          mcpCredentials,
          attachmentProbe: { get: () => undefined, waitFor },
        });
        const result = await harness.manager.spawn({
          task: 'Use tools',
          cli,
          workingDirectory: '/workspace/root',
        });
        expect(harness.manager.getStatus(result.agentId)).toMatchObject({
          status: 'running',
          mcpAttachment: 'not-attached',
          mcpAttachmentWarning: expect.stringContaining('(no-credential)'),
        });
        expect(logger.warn).toHaveBeenCalledWith(
          '[AgentProcessManager] MCP attachment warning',
          expect.objectContaining({
            cause: 'no-credential',
            configAttempted: false,
          }),
        );
        expect(waitFor).not.toHaveBeenCalled();
        sdkControls.resolve(0);
        await sdkControls.handle.done;
        expect(
          harness.laneCompletion.signal.mock.calls[0][0].mcpAttachmentWarning,
        ).toContain('(no-credential)');
      },
    );

    it('valid authenticated handshake prevents warning', async () => {
      getMcpPort.mockReturnValue(51821);
      let agentId = '';
      const probe: import('./mcp-attachment-probe.port').IMcpAttachmentProbe = {
        getAttempt: () => undefined,
        get: (id, port) =>
          id === agentId && port === 51821
            ? { agentId: id, port, method: 'initialize', time: Date.now() }
            : undefined,
        waitFor: async (id, port) =>
          id === agentId && port === 51821
            ? { agentId: id, port, method: 'initialize', time: Date.now() }
            : undefined,
      };
      let notifyTimeout: (() => void) | undefined;
      const controls = createMockSdkHandle();
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue({
        ...controls.handle,
        onMcpAttachmentTimeout: (callback: () => void) => {
          notifyTimeout = callback;
        },
      });
      const harness = createManager({
        logger,
        cliDetection,
        workspaceProvider: createMockWorkspaceProvider(),
        reasoningSettings: { effort: { get: reasoningEffortGet } },
        harnessPreflight: null,
        mcpServerStatus: { getPort: getMcpPort },
        hostAttention,
        attachmentProbe: probe,
        mcpCredentials,
      });
      const result = await harness.manager.spawn({
        task: 'Use tools',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      agentId = result.agentId;
      notifyTimeout?.();
      expect(harness.manager.getStatus(agentId)).not.toHaveProperty(
        'mcpAttachmentWarning',
      );
      controls.resolve(0);
      await controls.handle.done;
      expect(harness.laneCompletion.signal.mock.calls[0][0].mcpAttachment).toBe(
        'attached',
      );
    });

    it('does not resolve an MCP port for adapters that opt out', async () => {
      Object.assign(sdkAdapter, { supportsMcp: false });
      getMcpPort.mockReturnValue(51821);
      setTimeout(() => sdkControls.resolve(0), 10);

      await manager.spawn({
        task: 'No MCP support',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      expect(getMcpPort).not.toHaveBeenCalled();
      expect(
        (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0].mcpPort,
      ).toBeUndefined();
    });

    it('should pass unsanitized task to runSdk (SDK runs in-process, not via shell)', async () => {
      setTimeout(() => sdkControls.resolve(0), 10);

      await manager.spawn({
        task: 'Run tests $(injected)',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        files: ['src/app.ts'],
        taskFolder: '/tmp/task',
      });

      const runSdkCall = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
      // SDK adapters should receive the original task without shell sanitization
      // because they run in-process and $, (), {} are legitimate code content
      expect(runSdkCall.task).toBe(`Run tests $(injected)${PLAN_SUFFIX}`);
      expect(runSdkCall.workingDirectory).toBe('/workspace/root');
      expect(runSdkCall.files).toEqual(['src/app.ts']);
      expect(runSdkCall.taskFolder).toBe('/tmp/task');
    });

    it('should set agent status to running initially', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      const status = manager.getStatus(result.agentId);
      expect(status).toHaveProperty('status', 'running');
    });
  });

  describe('role plumbing', () => {
    const roleDefinition: AgentRoleDefinition = {
      name: 'backend-developer',
      description: 'Writes server-side code',
      body: 'You write server-side code.',
      sourcePath: '/workspace/root/.claude/agents/backend-developer.md',
      bytes: 27,
    };

    it('forwards the role definition to runSdk', async () => {
      await manager.spawn({
        task: 'Implement the batch',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        role: 'backend-developer',
        roleDefinition,
      });

      const runSdkCall = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
      expect(runSdkCall.role).toBe(roleDefinition);
    });

    it('carries the potential and effective capabilities on the first spawned event (F3)', async () => {
      const spawnedInfos: AgentProcessInfo[] = [];
      manager.events.on('agent:spawned', (info: AgentProcessInfo) =>
        spawnedInfos.push(info),
      );
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      expect(spawnedInfos).toHaveLength(1);
      expect(spawnedInfos[0].potentialCapabilities).toEqual(
        sdkAdapter.capabilities(),
      );
      expect(spawnedInfos[0].effectiveCapabilities).toMatchObject({
        source: 'live-handle',
        messaging: { continuation: { state: 'unsupported' } },
      });
    });

    it('stamps role, delivery and channel on the record, the spawned event and the result', async () => {
      const spawnedInfos: AgentProcessInfo[] = [];
      manager.events.on('agent:spawned', (info: AgentProcessInfo) =>
        spawnedInfos.push(info),
      );

      const result = await manager.spawn({
        task: 'Implement the batch',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        role: 'backend-developer',
        roleDefinition,
      });

      const expected = {
        role: 'backend-developer',
        roleDelivery: 'preamble',
        roleChannel: 'developer-instructions',
      };
      expect(result).toMatchObject(expected);
      expect(manager.getStatus(result.agentId)).toMatchObject(expected);
      expect(spawnedInfos).toHaveLength(1);
      expect(spawnedInfos[0]).toMatchObject(expected);
      expect(logger.info).toHaveBeenCalledWith(
        '[AgentProcessManager] Spawning SDK agent',
        expect.objectContaining({
          role: 'backend-developer',
          roleChannel: 'developer-instructions',
        }),
      );
    });

    it('carries none of the role fields on a role-less spawn', async () => {
      const spawnedInfos: AgentProcessInfo[] = [];
      manager.events.on('agent:spawned', (info: AgentProcessInfo) =>
        spawnedInfos.push(info),
      );

      const result = await manager.spawn({
        task: 'Implement the batch',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      const runSdkCall = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
      expect(runSdkCall.role).toBeUndefined();
      for (const carrier of [
        result,
        manager.getStatus(result.agentId),
        spawnedInfos[0],
      ]) {
        expect(carrier).not.toHaveProperty('role');
        expect(carrier).not.toHaveProperty('roleDelivery');
        expect(carrier).not.toHaveProperty('roleChannel');
      }
    });

    it('copies role meta from spawnFromSdkHandle onto the record and the result', async () => {
      const spawnedInfos: AgentProcessInfo[] = [];
      manager.events.on('agent:spawned', (info: AgentProcessInfo) =>
        spawnedInfos.push(info),
      );
      const handleControls = createMockSdkHandle();

      const result = await manager.spawnFromSdkHandle(handleControls.handle, {
        task: 'Review the batch',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        ptahCliName: 'Kimi Code',
        ptahCliId: 'ptah-cli-1',
        roleStamp: { role: 'code-style-reviewer', ...PTAH_CLI_ROLE_DELIVERY },
        expectsMcp: false,
      });

      const expected = {
        role: 'code-style-reviewer',
        roleDelivery: 'preamble',
        roleChannel: 'system-prompt',
      };
      expect(result).toMatchObject(expected);
      expect(manager.getStatus(result.agentId)).toMatchObject(expected);
      expect(spawnedInfos[0]).toMatchObject(expected);
    });

    it('keeps the authenticated external owner on a direct SDK lane record', async () => {
      const externalOwner = {
        transport: 'stdio' as const,
        principal: 'a'.repeat(32),
        exclusive: true,
      };
      const result = await manager.spawnFromSdkHandle(
        createMockSdkHandle().handle,
        {
          task: 'Review',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          ptahCliId: 'ptah-cli-1',
          expectsMcp: false,
          externalOwner,
        },
      );
      expect(manager['agents'].get(result.agentId)?.externalOwner).toEqual(
        externalOwner,
      );
    });

    it('accepts role fields on spawnFromSdkHandle only as one complete stamp', () => {
      type Meta = Parameters<AgentProcessManager['spawnFromSdkHandle']>[1];
      const noFlatRoleKeys: Extract<
        keyof Meta,
        'role' | 'roleDelivery' | 'roleChannel'
      > extends never
        ? true
        : false = true;
      const partialStampAccepted: Partial<AgentRoleStamp> extends NonNullable<
        Meta['roleStamp']
      >
        ? true
        : false = false;
      const stampWithoutChannelAccepted: Omit<
        AgentRoleStamp,
        'roleChannel'
      > extends NonNullable<Meta['roleStamp']>
        ? true
        : false = false;

      expect(noFlatRoleKeys).toBe(true);
      expect(partialStampAccepted).toBe(false);
      expect(stampWithoutChannelAccepted).toBe(false);
    });

    it('omits role fields from spawnFromSdkHandle when meta carries none', async () => {
      const handleControls = createMockSdkHandle();

      const result = await manager.spawnFromSdkHandle(handleControls.handle, {
        task: 'Review the batch',
        cli: 'ptah-cli',
        workingDirectory: '/workspace/root',
        expectsMcp: false,
      });

      const record = manager.getStatus(result.agentId);
      for (const carrier of [result, record]) {
        expect(carrier).not.toHaveProperty('role');
        expect(carrier).not.toHaveProperty('roleDelivery');
        expect(carrier).not.toHaveProperty('roleChannel');
      }
    });
  });

  describe('reasoning effort resolution', () => {
    const spawnCodex = async (
      extra: { effort?: string; roleName?: string } = {},
    ) => {
      setTimeout(() => sdkControls.resolve(0), 10);
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        ...(extra.effort !== undefined ? { effort: extra.effort } : {}),
        ...(extra.roleName
          ? {
              roleDefinition: {
                name: extra.roleName,
                body: 'Review.',
                sourcePath: `/ws/.claude/agents/${extra.roleName}.md`,
                bytes: 7,
              },
            }
          : {}),
      });
      return (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
    };

    it('lets the UI effort selection drive the CLI agent when no setting is set', async () => {
      reasoningEffortGet.mockReturnValue('high');

      const runSdkCall = await spawnCodex();

      expect(runSdkCall.reasoningEffort).toBe('high');
    });

    it('lets a concrete per-CLI setting win over the UI effort (R2.3)', async () => {
      reasoningEffortGet.mockReturnValue('high');
      setupVscodeConfig({ codexReasoningEffort: 'low' });

      const runSdkCall = await spawnCodex();

      expect(runSdkCall.reasoningEffort).toBe('low');
    });

    it('lets the spawn effort win over the setting', async () => {
      setupVscodeConfig({ codexReasoningEffort: 'low' });

      const runSdkCall = await spawnCodex({ effort: 'high' });

      expect(runSdkCall.reasoningEffort).toBe('high');
    });

    it('gives a reviewer medium when the setting is empty, by role name', async () => {
      reasoningEffortGet.mockReturnValue('xhigh');

      const runSdkCall = await spawnCodex({ roleName: 'code-logic-reviewer' });

      expect(runSdkCall.reasoningEffort).toBe('medium');
    });

    it("maps UI 'max' to 'xhigh' (Codex/Copilot have no max tier)", async () => {
      reasoningEffortGet.mockReturnValue('max');

      const runSdkCall = await spawnCodex();

      expect(runSdkCall.reasoningEffort).toBe('xhigh');
    });

    it('falls back to the per-CLI config when no UI effort is set', async () => {
      reasoningEffortGet.mockReturnValue('');
      setupVscodeConfig({ codexReasoningEffort: 'low' });

      const runSdkCall = await spawnCodex();

      expect(runSdkCall.reasoningEffort).toBe('low');
    });

    it('is undefined when neither UI effort nor config is set', async () => {
      reasoningEffortGet.mockReturnValue('');
      setupVscodeConfig({ codexReasoningEffort: '' });

      const runSdkCall = await spawnCodex();

      expect(runSdkCall).toMatchObject({
        reasoningEffort: undefined,
        reasoningEffortResolved: true,
        cliVersion: '1.0.0',
      });
    });

    const spawnPi = async () => {
      setTimeout(() => sdkControls.resolve(0), 10);
      await manager.spawn({
        task: 'Task',
        cli: 'pi',
        workingDirectory: '/workspace/root',
      });
      return (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
    };

    // Pi maps effort to `--thinking` and supports the full off..max scale, so
    // a configured level flows through RAW — no `max`→`xhigh` coercion
    // (unlike Codex/Copilot). These cases guard that documented divergence.
    it.each([
      ['max', 'max'],
      ['off', 'off'],
      ['high', 'high'],
    ])(
      "passes Pi reasoning effort '%s' through raw (no max->xhigh coercion)",
      async (configured, expected) => {
        // A concrete setting wins over the UI effort (R2.3 step 2).
        reasoningEffortGet.mockReturnValue('low');
        setupVscodeConfig({ piReasoningEffort: configured });

        const runSdkCall = await spawnPi();

        expect(runSdkCall.reasoningEffort).toBe(expected);
      },
    );

    it.each(
      (['pi', 'codex', 'kimi', 'cursor', 'grok'] as const).flatMap((cli) =>
        (['ask', 'auto-edit', 'plan', undefined] as const).map(
          (level) => [cli, level] as const,
        ),
      ),
    )(
      'refuses a %s lane at %s for a limited child before the adapter runs',
      async (cli, permission) => {
        await expect(
          manager.spawn({
            task: 'Task',
            cli,
            workingDirectory: '/workspace/root',
            limitedByChild: true,
            ...(permission ? { permission } : {}),
          }),
        ).rejects.toThrow('[limited-child-lane-refused]');
        expect(sdkAdapter.runSdk as jest.Mock).not.toHaveBeenCalled();
      },
    );

    it.each(['pi', 'codex', 'kimi'] as const)(
      'does not refuse a %s lane of a caller with no limit, at any level',
      async (cli) => {
        for (const permission of [
          'plan',
          'ask',
          'auto-edit',
          'yolo',
          undefined,
        ] as const) {
          await manager
            .spawn({
              task: 'Task',
              cli,
              workingDirectory: '/workspace/root',
              ...(permission ? { permission } : {}),
            })
            .catch((error: unknown) => {
              expect(String(error)).not.toContain('limited-child-lane-refused');
            });
        }
      },
    );

    it('does not mark or refuse a Pi lane of a top-level caller', async () => {
      const runSdkCall = await spawnPi();
      expect(runSdkCall).not.toHaveProperty('limitedByChild');
    });

    it('is undefined for Pi when neither a setting nor a UI effort is set', async () => {
      setupVscodeConfig({ piReasoningEffort: '' });

      const runSdkCall = await spawnPi();

      expect(runSdkCall.reasoningEffort).toBeUndefined();
    });

    it('resolves a stored Pi inherit to the UI effort, never passing inherit', async () => {
      reasoningEffortGet.mockReturnValue('high');
      setupVscodeConfig({ piReasoningEffort: 'inherit' });

      const runSdkCall = await spawnPi();

      expect(runSdkCall.reasoningEffort).toBe('high');
    });
  });

  describe('lane policy (TASK_2026_597, R2.5)', () => {
    type RejectionCallback = () => void;

    const spawnCodex = async (effort?: string) => {
      setTimeout(() => sdkControls.resolve(0), 10);
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        ...(effort !== undefined ? { effort } : {}),
      });
      return (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
    };
    const lanePolicyLines = () =>
      logger.info.mock.calls.filter(
        ([message]) => message === '[AgentProcessManager] Lane policy',
      );

    it('logs one line with model, source, effort, step, version and prefix state', async () => {
      reasoningEffortGet.mockReturnValue('high');

      await spawnCodex();

      expect(lanePolicyLines()).toHaveLength(1);
      expect(lanePolicyLines()[0][1]).toEqual(
        expect.objectContaining({
          cli: 'codex',
          model: 'cli-default',
          modelSource: 'cli-default',
          effort: 'high',
          effortStep: 5,
          detectedCliVersion: '1.0.0',
          prefixKeys: 'applied',
        }),
      );
      expect(lanePolicyLines()[0][1]).not.toHaveProperty('ignoredEfforts');
    });

    it('names an ignored effort value and the step it was offered at', async () => {
      setupVscodeConfig({ codexReasoningEffort: 'low' });

      await spawnCodex('turbo');

      expect(lanePolicyLines()[0][1]).toEqual(
        expect.objectContaining({
          effort: 'low',
          effortStep: 2,
          ignoredEfforts: ['step 1: turbo'],
        }),
      );
    });

    it('records a request model and the CLI default effort', async () => {
      setTimeout(() => sdkControls.resolve(0), 10);
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        model: 'gpt-requested',
        workingDirectory: '/workspace/root',
      });

      expect(lanePolicyLines()[0][1]).toEqual(
        expect.objectContaining({
          model: 'gpt-requested',
          modelSource: 'request',
          effort: 'cli-default',
          effortStep: 6,
        }),
      );
    });

    it.each([
      ['codex', 'codex-api', 'env-key'],
      ['codex-api', 'openai-codex', undefined],
      ['codex-api', 'codex-api', undefined],
      ['codex-api', 'codex-api', 'legacy'],
    ] as const)(
      'checks raw %s thread identity (%s, %s) before any launch',
      async (cli, providerId, apiTransport) => {
        Object.assign(sdkAdapter, {
          readCodexResumeIdentity: async (threadId: string) => ({
            threadId,
            providerId,
            apiTransport,
          }),
        });
        await expect(
          manager.spawn({
            cli,
            task: 'next',
            resumeSessionId: 'unknown-thread',
          }),
        ).rejects.toThrow(
          'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.',
        );
        expect(cliDetection.getDetection).not.toHaveBeenCalled();
        expect(resumeGate.evaluate).not.toHaveBeenCalled();
        expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
      },
    );

    it('passes the Codex budgets and logs policy for API spawns', async () => {
      Object.assign(sdkControls.handle, { providerId: 'codex-api' });
      await manager.spawn({
        cli: 'codex-api',
        task: 'review',
        workingDirectory: '/workspace/root',
      });
      expect(sdkAdapter.runSdk).toHaveBeenCalledWith(
        expect.objectContaining({
          laneBudgets: expect.objectContaining({ webSearch: true }),
        }),
      );
      expect(logger.info).toHaveBeenCalledWith(
        '[AgentProcessManager] Lane policy',
        expect.objectContaining({ cli: 'codex-api', prefixKeys: 'applied' }),
      );
    });

    it('passes the model source and the Codex lane budgets to the adapter', async () => {
      setupVscodeConfig({ 'agentBudget.handoffContextTokens': 100000 });

      const runSdkCall = await spawnCodex();

      expect(runSdkCall.model).toBeUndefined();
      expect(runSdkCall.modelSource).toBe('cli-default');
      expect(runSdkCall.laneBudgets).toEqual({
        autoCompactTokens: 85000,
        toolOutputTokenLimit: 2500,
        webSearch: true,
      });
      expect(runSdkCall).not.toHaveProperty('systemPrompt');
    });

    it('re-emits the line when Codex rejects the lane config prefix', async () => {
      let onRejected: RejectionCallback | undefined;
      Object.assign(sdkControls.handle, {
        onLaneConfigRejected: (callback: RejectionCallback) => {
          onRejected = callback;
        },
      });

      await spawnCodex();
      expect(lanePolicyLines()).toHaveLength(1);
      onRejected?.();

      expect(lanePolicyLines()).toHaveLength(2);
      expect(lanePolicyLines()[1][1]).toEqual(
        expect.objectContaining({
          model: 'cli-default',
          prefixKeys: 'dropped (config rejected)',
        }),
      );
    });

    it('omits the Codex-only fields and budgets for another CLI', async () => {
      setTimeout(() => sdkControls.resolve(0), 10);
      await manager.spawn({
        task: 'Task',
        cli: 'pi',
        workingDirectory: '/workspace/root',
      });
      const runSdkCall = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];

      expect(runSdkCall.laneBudgets).toBeUndefined();
      expect(runSdkCall.modelSource).toBe('cli-default');
      expect(lanePolicyLines()[0][1]).not.toHaveProperty('detectedCliVersion');
      expect(lanePolicyLines()[0][1]).not.toHaveProperty('prefixKeys');
    });
  });

  describe('permission routing (TASK_2026_1172, R1.1)', () => {
    // Permission parts of the real adapter manifests
    // (`claude-cli.adapter.ts`, `codex-app-server-lane.adapter.ts`).
    const CLAUDE_POLICY_MANIFEST: Pick<
      CliAdapterManifest,
      'permissionModes' | 'networkModes'
    > = {
      permissionModes: {
        plan: {
          state: 'supported',
          nativeMode: 'plan',
          networkModes: ['allow'],
        },
        ask: {
          state: 'supported',
          nativeMode: 'default',
          networkModes: ['allow'],
        },
        'auto-edit': {
          state: 'supported',
          nativeMode: 'acceptEdits',
          networkModes: ['allow'],
        },
        yolo: {
          state: 'supported',
          nativeMode: 'bypassPermissions',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: { state: 'unsupported', reason: 'no network sandbox' },
      },
    };
    const CODEX_POLICY_MANIFEST: Pick<
      CliAdapterManifest,
      'permissionModes' | 'networkModes'
    > = {
      permissionModes: {
        plan: {
          state: 'supported',
          nativeMode: 'read-only',
          networkModes: ['deny'],
        },
        ask: {
          state: 'unsupported',
          reason: 'no approval route',
          networkModes: [],
        },
        'auto-edit': {
          state: 'supported',
          nativeMode: 'workspace-write',
          networkModes: ['allow', 'deny'],
        },
        yolo: {
          state: 'supported',
          nativeMode: 'danger-full-access',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: { state: 'supported' },
      },
    };

    function useAdapter(name: 'claude' | 'codex'): void {
      const base = sdkAdapter.capabilities();
      Object.assign(sdkAdapter, {
        name,
        capabilities: jest.fn().mockReturnValue({
          ...base,
          ...(name === 'claude'
            ? CLAUDE_POLICY_MANIFEST
            : CODEX_POLICY_MANIFEST),
        }),
      });
    }

    function lastRunSdkCall(): {
      permission?: string;
      network?: string;
      permissionSource?: string;
    } {
      const calls = (sdkAdapter.runSdk as jest.Mock).mock.calls;
      return calls[calls.length - 1][0];
    }

    /** The stored record and the spawn result carry the same flat policy. */
    function expectFlatPolicy(
      result: {
        agentId: AgentProcessInfo['agentId'];
        effectivePolicy?: EffectiveLanePolicy;
      },
      expected: EffectiveLanePolicy,
    ): void {
      const stored = manager.getStatus(result.agentId) as AgentProcessInfo;
      for (const policy of [result.effectivePolicy, stored.effectivePolicy]) {
        expect(policy).toMatchObject(expected);
        expect(policy).not.toHaveProperty('requested');
      }
    }

    it.each([
      [
        'claude',
        { permission: 'ask', permissionSource: 'spawn' },
        { permission: 'ask' },
        { permission: 'ask', permissionSource: 'spawn' },
      ],
      [
        'codex',
        {
          permission: 'auto-edit',
          network: 'deny',
          permissionSource: 'spawn',
          networkSource: 'spawn',
        },
        { permission: 'auto-edit', network: 'deny' },
        { permission: 'auto-edit', network: 'deny', permissionSource: 'spawn' },
      ],
      [
        'claude',
        { permission: 'ask', permissionSource: 'spawn' },
        { permission: 'ask' },
        { permission: 'plan', permissionSource: 'parent-plan' },
      ],
      [
        'codex',
        { permission: 'auto-edit', network: 'deny', permissionSource: 'spawn' },
        { permission: 'auto-edit', network: 'deny' },
        {
          permission: 'plan',
          network: 'deny',
          permissionSource: 'parent-plan',
        },
      ],
      [
        'claude',
        { permission: 'ask', unexpected: true },
        { permission: 'ask' },
        { permission: 'plan' },
      ],
      [
        'codex',
        { permission: 'auto-edit', unexpected: true },
        { permission: 'auto-edit' },
        { permission: 'plan', network: 'deny' },
      ],
    ] as const)(
      'persists, restores, and resumes %s policy case %#',
      async (cli, effectivePolicy, requestedPolicy, expected) => {
        useAdapter(cli);
        const storage = createMockStateStorage();
        const store = new SessionMetadataStore(storage, logger);
        const parent = 'policy-parent';
        await store.create(parent, '/workspace/root', 'Parent');
        const child = Object.assign(
          Object.create(null) as DependencyContainer,
          {
            isRegistered: (token: symbol) =>
              token === SDK_TOKENS.SDK_SESSION_METADATA_STORE,
            resolve: (token: symbol) =>
              token === SDK_TOKENS.SDK_SESSION_METADATA_STORE
                ? store
                : undefined,
          },
        );
        const agentId = AgentId.from('aaaaaaaa-bbbb-4ccc-8ddd-000000000999');
        const info: AgentProcessInfo = {
          agentId,
          cli,
          task: 'Original',
          workingDirectory: '/workspace/root',
          status: 'completed',
          startedAt: '2026-11-07T00:00:00.000Z',
          cliSessionId: `thread-${cli}`,
          parentSessionId: parent,
          effectivePolicy: effectivePolicy as EffectiveLanePolicy,
          requestedPolicy,
        };
        await persistCliSessionReference(
          child,
          logger,
          '[test]',
          info,
          undefined,
        );
        setupVscodeConfig({
          cliLaneDefaults: {
            claude: { permission: 'yolo', network: 'allow' },
            codex: { permission: 'yolo', network: 'allow' },
          },
        });
        const [restored] = await store.getCliSessionsForRestore(parent);
        manager.restoreAgents([restored], '/workspace/root', parent);
        const restoredInfo = manager.getStatus(agentId);
        if (!restoredInfo || Array.isArray(restoredInfo))
          throw new Error('Expected restored lane');
        expect(restoredInfo.effectivePolicy?.permission).toBe(
          'unexpected' in effectivePolicy ? 'plan' : effectivePolicy.permission,
        );
        const capped =
          'permissionSource' in expected &&
          expected.permissionSource === 'parent-plan';
        const resumer = new SystemCliLaneResumer(
          manager,
          capped ? () => 'plan' : undefined,
        );
        await resumer.resume(restoredInfo, 'Continue');
        expect(lastRunSdkCall()).toMatchObject(expected);
        if ('unexpected' in effectivePolicy) {
          // Saved defaults (yolo, network allow) must not leak into the resume.
          expect(lastRunSdkCall().network).toBe(
            cli === 'codex' ? 'deny' : undefined,
          );
          expect(lastRunSdkCall().permissionSource).toBeUndefined();
        }
        await flushSessionMetadataStores();
      },
    );

    it.each([
      ['claude', 'ask', undefined],
      ['claude', 'plan', undefined],
      ['claude', 'auto-edit', undefined],
      ['codex', 'auto-edit', 'deny'],
      ['codex', 'plan', 'deny'],
    ] as const)(
      'stores %s spawn %s as requested -> effective with the same flat value',
      async (cli, permission, network) => {
        useAdapter(cli);
        const result = await manager.spawn({
          task: 'Task',
          cli,
          workingDirectory: '/workspace/root',
          permission,
          ...(network ? { network } : {}),
        });

        expectFlatPolicy(result, { permission, permissionSource: 'spawn' });
        expect(result.requestedPolicy).toEqual({ permission, network });
        expect(
          (manager.getStatus(result.agentId) as AgentProcessInfo)
            .requestedPolicy,
        ).toEqual({ permission, network });
        expect(lastRunSdkCall()).toMatchObject({
          permission,
          permissionSource: 'spawn',
        });
      },
    );

    it('refuses deliverables when a saved default resolves the effective permission to plan', async () => {
      // The spawn request itself never says `permission: 'plan'` — only a
      // saved lane default does. The MCP schema and execute_code refusals
      // only see the raw request, so this is the one place that catches it.
      useAdapter('codex');
      setupVscodeConfig({
        cliLaneDefaults: { codex: { permission: 'plan', network: 'deny' } },
      });
      await expect(
        manager.spawn({
          task: 'Task',
          cli: 'codex',
          workingDirectory: '/workspace/root',
          deliverables: ['report.md'],
        }),
      ).rejects.toThrow(/permission "plan" refuses writes/);
      expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
    });

    it('allows deliverables when the effective permission resolves to something other than plan', async () => {
      useAdapter('codex');
      setupVscodeConfig({
        cliLaneDefaults: {
          codex: { permission: 'auto-edit', network: 'deny' },
        },
      });
      await expect(
        manager.spawn({
          task: 'Task',
          cli: 'codex',
          workingDirectory: '/workspace/root',
          deliverables: ['report.md'],
        }),
      ).resolves.toBeDefined();
      expect(sdkAdapter.runSdk).toHaveBeenCalled();
    });

    it('resolves the lane manifest with the spawn permission (M1)', async () => {
      useAdapter('claude');
      await manager.spawn({
        task: 'Task',
        cli: 'claude',
        workingDirectory: '/workspace/root',
        permission: 'yolo',
      });
      expect(sdkAdapter.capabilities).toHaveBeenCalledWith('yolo');
    });

    it.each([
      ['claude', 'ask', undefined],
      ['codex', 'auto-edit', 'deny'],
    ] as const)(
      'keeps %s %s when the stored snapshot is resumed',
      async (cli, permission, network) => {
        useAdapter(cli);
        const first = await manager.spawn({
          task: 'Initial task',
          cli,
          workingDirectory: '/workspace/root',
          permission,
          ...(network ? { network } : {}),
        });
        const snapshot = (manager.getStatus(first.agentId) as AgentProcessInfo)
          .effectivePolicy;

        const resumed = await manager.spawn({
          task: 'Resume task',
          cli,
          workingDirectory: '/workspace/root',
          resumeSessionId: `thread-${cli}`,
          permission: snapshot?.permission,
          network: snapshot?.network,
          resumePolicy: snapshot,
        });

        expectFlatPolicy(resumed, { permission, permissionSource: 'spawn' });
        expect(lastRunSdkCall()).toMatchObject({
          permission,
          permissionSource: 'spawn',
        });
      },
    );

    it('still caps a resumed Codex snapshot to plan under a parent plan', async () => {
      useAdapter('codex');
      const resumed = await manager.spawn({
        task: 'Resume task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: 'thread-capped',
        parentLevel: 'plan',
        resumePolicy: {
          permission: 'auto-edit',
          network: 'allow',
          permissionSource: 'spawn',
          networkSource: 'spawn',
        },
      });

      expectFlatPolicy(resumed, {
        permission: 'plan',
        network: 'deny',
        permissionSource: 'parent-plan',
        networkSource: 'parent-plan',
      });
      expect(lastRunSdkCall()).toMatchObject({
        permission: 'plan',
        network: 'deny',
      });
    });

    it('lets an SDK-handle effectivePolicy replace the stored policy', async () => {
      useAdapter('codex');
      const handlePolicy: EffectiveLanePolicy = {
        permission: 'plan',
        network: 'deny',
        permissionSource: 'spawn',
        networkSource: 'spawn',
      };
      Object.assign(sdkControls.handle, { effectivePolicy: handlePolicy });

      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        permission: 'auto-edit',
        network: 'deny',
      });

      expect(result.effectivePolicy).toEqual(handlePolicy);
      expect(
        (manager.getStatus(result.agentId) as AgentProcessInfo).effectivePolicy,
      ).toEqual(handlePolicy);
    });
  });

  describe('resume gate (TASK_2026_597, R9.1)', () => {
    const SESSION = 'thread-1';

    it.each([
      [
        'claude',
        { permission: 'ask' as const, permissionSource: 'spawn' as const },
        { permission: 'ask' as const },
      ],
      [
        'codex',
        { permission: 'auto-edit' as const, network: 'deny' as const },
        { permission: 'auto-edit' as const, network: 'deny' as const },
      ],
    ] as const)(
      'restores %s lane policy snapshots',
      (cli, effectivePolicy, requestedPolicy) => {
        const agentId = 'policy-previous' as CliSessionReference['agentId'];
        manager.restoreAgents(
          [
            {
              cliSessionId: SESSION,
              cli,
              agentId,
              task: 'Continue',
              startedAt: '2026-10-04T08:00:00.000Z',
              status: 'completed',
              effectivePolicy,
              requestedPolicy,
            },
          ],
          '/workspace/root',
        );

        expect(manager.getStatus(agentId)).toMatchObject({
          effectivePolicy,
          requestedPolicy,
        });
      },
    );

    function restorePreviousLane(): void {
      const ref: CliSessionReference = {
        cliSessionId: SESSION,
        cli: 'codex',
        agentId: 'agent-previous' as CliSessionReference['agentId'],
        task: 'Implement the parser',
        startedAt: '2026-10-04T08:00:00.000Z',
        status: 'completed',
        segments: [
          { type: 'text', content: 'Started on the parser. ' },
          {
            type: 'file-change',
            content: 'src/parser.ts',
            changeKind: 'added',
          },
          {
            type: 'file-change',
            content: 'src/parser.ts',
            changeKind: 'modified',
          },
          {
            type: 'file-change',
            content: 'src/lexer.ts',
            changeKind: 'modified',
          },
          { type: 'text', content: 'Parser done; lexer tests still fail.' },
        ],
      };
      manager.restoreAgents([ref], '/workspace/root');
    }

    it('passes the explicit interruption marker and resumes after the idle window', async () => {
      manager.restoreAgents(
        [
          {
            cliSessionId: SESSION,
            cli: 'codex',
            agentId: 'interrupted-previous' as CliSessionReference['agentId'],
            task: 'Implement the parser',
            startedAt: '2026-10-04T08:00:00.000Z',
            completedAt: '2026-10-04T08:01:00.000Z',
            lastActivityAt: '2026-10-04T08:01:00.000Z',
            status: 'stopped',
            stopReason: 'host-restart',
          },
        ],
        '/workspace/root',
      );
      const previous = manager.getStatus(
        'interrupted-previous',
      ) as AgentProcessInfo;
      if (!previous.completedAt)
        throw new Error('Expected interruption timestamp');
      resumeGate.evaluate.mockImplementationOnce(
        async (input: { interruptedByHostRestart?: boolean }) => ({
          decision: input.interruptedByHostRestart ? 'resume' : 'fresh',
          reason: 'host restart interrupted the lane',
          contextTokens: null,
          source: 'estimate',
          idleMs: 601_000,
        }),
      );

      const result = await manager.spawn({
        task: 'Continue',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });

      expect(resumeGate.evaluate).toHaveBeenCalledWith(
        expect.objectContaining({
          cliSessionId: SESSION,
          interruptedByHostRestart: true,
          lastActivityAt: Date.parse(previous.completedAt),
          hostRestartLaneStartedAt: Date.parse(previous.startedAt),
        }),
      );
      expect(result.resumeDecision?.decision).toBe('resumed');
      expect(
        (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0].resumeSessionId,
      ).toBe(SESSION);
    });

    it('starts fresh for a host-restart lane that started over 24 hours ago', async () => {
      const startedAt = new Date(
        Date.now() - RESUME_GATE_MAX_HOST_RESTART_AGE_MS - 1,
      ).toISOString();
      manager.restoreAgents(
        [
          {
            cliSessionId: SESSION,
            cli: 'codex',
            agentId: 'old-interruption' as CliSessionReference['agentId'],
            task: 'Implement the parser',
            startedAt,
            // The store normalizes an interrupted lane before restore.
            status: 'stopped',
            stopReason: 'host-restart',
            completedAt: new Date().toISOString(),
          },
        ],
        '/workspace/root',
      );
      const realGate = new LaneResumeGate(
        {
          name: 'test',
          appendLine: jest.fn(),
          append: jest.fn(),
          clear: jest.fn(),
          show: jest.fn(),
          dispose: jest.fn(),
        } as IOutputChannel,
        async () => null,
        () => Date.now(),
      );
      resumeGate.evaluate.mockImplementationOnce((input: LaneResumeGateInput) =>
        realGate.evaluate(input),
      );
      const result = await manager.spawn({
        task: 'Continue',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });
      expect(resumeGate.evaluate).toHaveBeenCalledWith(
        expect.objectContaining({
          interruptedByHostRestart: true,
          hostRestartLaneStartedAt: Date.parse(startedAt),
        }),
      );
      expect(result.resumeDecision).toMatchObject({
        decision: 'fresh',
        reason:
          'host restart interruption: interrupted lane started more than 24h ago',
      });
    });

    it('resumes a host-restart lane that started within 24 hours', async () => {
      const startedAt = new Date(Date.now() - 60_000).toISOString();
      manager.restoreAgents(
        [
          {
            cliSessionId: SESSION,
            cli: 'codex',
            agentId: 'recent-interruption' as CliSessionReference['agentId'],
            task: 'Implement the parser',
            startedAt,
            // The store normalizes an interrupted lane before restore.
            status: 'stopped',
            stopReason: 'host-restart',
            completedAt: new Date().toISOString(),
          },
        ],
        '/workspace/root',
      );
      const realGate = new LaneResumeGate(
        {
          name: 'test',
          appendLine: jest.fn(),
          append: jest.fn(),
          clear: jest.fn(),
          show: jest.fn(),
          dispose: jest.fn(),
        } as IOutputChannel,
        async () => null,
        () => Date.now(),
      );
      resumeGate.evaluate.mockImplementationOnce((input: LaneResumeGateInput) =>
        realGate.evaluate(input),
      );
      const result = await manager.spawn({
        task: 'Continue',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });
      expect(resumeGate.evaluate).toHaveBeenCalledWith(
        expect.objectContaining({
          interruptedByHostRestart: true,
          hostRestartLaneStartedAt: Date.parse(startedAt),
        }),
      );
      expect(result.resumeDecision?.decision).toBe('resumed');
    });

    it('leaves an ordinary stopped lane subject to the idle gate', async () => {
      manager.restoreAgents(
        [
          {
            cliSessionId: SESSION,
            cli: 'codex',
            agentId: 'stopped-previous' as CliSessionReference['agentId'],
            task: 'Implement the parser',
            startedAt: '2026-10-04T08:00:00.000Z',
            completedAt: '2026-10-04T08:01:00.000Z',
            status: 'stopped',
          },
        ],
        '/workspace/root',
      );
      resumeGate.evaluate.mockResolvedValueOnce({
        decision: 'fresh',
        reason: 'idle 601s exceeds 600s',
        contextTokens: null,
        source: 'estimate',
        idleMs: 601_000,
      });
      const result = await manager.spawn({
        task: 'Continue',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });
      expect(resumeGate.evaluate).toHaveBeenCalledWith(
        expect.objectContaining({
          cliSessionId: SESSION,
          lastActivityAt: Date.parse('2026-10-04T08:01:00.000Z'),
        }),
      );
      expect(resumeGate.evaluate.mock.calls[0][0]).not.toHaveProperty(
        'interruptedByHostRestart',
      );
      expect(result.resumeDecision?.decision).toBe('fresh');
      expect(
        (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0].resumeSessionId,
      ).toBeUndefined();
    });

    it('keeps limitedByChild when the gate turns a resume of a limited lane into a fresh handoff', async () => {
      manager.restoreAgents(
        [
          {
            cliSessionId: SESSION,
            cli: 'claude',
            agentId: 'limited-previous' as CliSessionReference['agentId'],
            task: 'Implement the parser',
            startedAt: '2026-10-04T08:00:00.000Z',
            completedAt: '2026-10-04T08:01:00.000Z',
            status: 'stopped',
            limitedByChild: true,
            effectivePolicy: { permission: 'plan' },
          },
        ],
        '/workspace/root',
      );
      resumeGate.evaluate.mockResolvedValueOnce({
        decision: 'fresh',
        reason: 'lifetime budget expired',
        contextTokens: null,
        source: 'estimate',
        idleMs: 0,
      });
      const result = await manager.spawn({
        task: 'Continue',
        cli: 'claude',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
        permission: 'plan',
      });
      expect(result.resumeDecision?.decision).toBe('fresh');
      const call = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
      expect(call.resumeSessionId).toBeUndefined();
      expect(call.limitedByChild).toBe(true);
    });

    it('links a fresh handoff of a restored lane to the record it resumes (F2)', async () => {
      manager.restoreAgents(
        [
          {
            cliSessionId: SESSION,
            cli: 'codex',
            agentId: 'orphan-previous' as CliSessionReference['agentId'],
            task: 'Implement the parser',
            startedAt: '2026-10-04T08:00:00.000Z',
            completedAt: '2026-10-04T08:01:00.000Z',
            status: 'stopped',
          },
        ],
        '/workspace/root',
      );
      resumeGate.evaluate.mockResolvedValueOnce({
        decision: 'fresh',
        reason: 'lifetime budget expired',
        contextTokens: null,
        source: 'estimate',
        idleMs: 0,
      });
      const result = await manager.spawn({
        task: 'Continue',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
        resumedFromAgentId: 'orphan-previous',
      });
      expect(result.resumeDecision?.decision).toBe('fresh');
      const info = manager.getStatus(result.agentId) as AgentProcessInfo;
      expect(info.resumedFromAgentId).toBe('orphan-previous');
    });

    it('ignores a resumed-from id that names no record of the same CLI (F2)', async () => {
      const result = await manager.spawn({
        task: 'Fresh',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumedFromAgentId: 'no-such-lane',
      });
      expect(manager.getStatus(result.agentId)).not.toHaveProperty(
        'resumedFromAgentId',
      );
    });

    it('does not inherit an owner from a restored lane when resume omits the owner', async () => {
      restorePreviousLane();
      // Simulate a legacy restored record that retained its old owner.
      const previous = manager['agents'].get('agent-previous');
      if (!previous) throw new Error('Expected restored lane');
      previous.info.parentSessionId = 'stale-owner';

      const resumed = await manager.spawn({
        task: 'Fix the lexer tests',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });
      const info = manager.getStatus(resumed.agentId) as AgentProcessInfo;
      expect(info.parentSessionId).toBeUndefined();
      expect(info.resumedFromAgentId).toBe(previous.info.agentId);
    });

    it('passes the previous lane figures to the gate and resumes on `resume`', async () => {
      restorePreviousLane();

      await manager.spawn({
        task: 'Fix the lexer tests',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });

      expect(resumeGate.evaluate).toHaveBeenCalledWith({
        cli: 'codex',
        cliSessionId: SESSION,
        accountReference: {},
        lastActivityAt: Date.parse('2026-10-04T08:00:00.000Z'),
      });
      const runSdkCall = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
      expect(runSdkCall.task).toBe(`Fix the lexer tests${PLAN_SUFFIX}`);
      expect(runSdkCall.resumeSessionId).toBe(SESSION);
    });

    it('reports a `resumed` decision on the spawn result', async () => {
      restorePreviousLane();

      const result = await manager.spawn({
        task: 'Fix the lexer tests',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });

      expect(result.resumeDecision).toEqual({
        decision: 'resumed',
        reason: expect.any(String),
        sessionKnown: true,
      });
    });

    it('spawns a fresh lane with the handoff fields on `fresh`', async () => {
      restorePreviousLane();
      resumeGate.evaluate.mockResolvedValueOnce({
        decision: 'fresh',
        reason: 'last request 151000 tokens exceeds 150000',
        contextTokens: 151_000,
        source: 'rollout',
        idleMs: 1_000,
      });

      const result = await manager.spawn({
        task: 'Fix the lexer tests',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });

      const runSdkCall = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
      expect(runSdkCall.resumeSessionId).toBeUndefined();
      const task: string = runSdkCall.task;
      expect(task).toContain('last request 151000 tokens exceeds 150000');
      expect(task).toContain('Original task:\nImplement the parser');
      expect(task).toContain('- src/parser.ts\n- src/lexer.ts');
      expect(task.match(/src\/parser\.ts/g)).toHaveLength(1);
      expect(task).toContain(
        'Started on the parser. Parser done; lexer tests still fail.',
      );
      expect(
        task.endsWith(`New instruction:\nFix the lexer tests${PLAN_SUFFIX}`),
      ).toBe(true);
      // The record keeps the caller's message as its task, and is a new lane:
      // it does not claim the old session.
      const info = manager.getStatus(result.agentId) as AgentProcessInfo;
      expect(info.task).toBe('Fix the lexer tests');
      expect(info.cliSessionId).toBeUndefined();
      // S2: the caller is told the lane was not resumed, and why.
      expect(result.resumeDecision).toEqual({
        decision: 'fresh',
        reason: 'last request 151000 tokens exceeds 150000',
        sessionKnown: true,
      });
      // M1: the fresh record keeps the chain's first task.
      expect(info.originalTask).toBe('Implement the parser');
    });

    it('keeps the original task across two successive fresh lanes (M1)', async () => {
      restorePreviousLane();
      const fresh = {
        decision: 'fresh' as const,
        reason: 'idle 900s exceeds 600s',
        contextTokens: null,
        source: 'estimate' as const,
        idleMs: 900_000,
      };
      resumeGate.evaluate
        .mockResolvedValueOnce(fresh)
        .mockResolvedValueOnce(fresh);
      // The first fresh lane reports a new CLI session id.
      (
        sdkControls.handle as unknown as { getSessionId: () => string }
      ).getSessionId = () => 'thread-2';

      const first = await manager.spawn({
        task: 'Fix the lexer tests',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });
      expect(
        (manager.getStatus(first.agentId) as AgentProcessInfo).cliSessionId,
      ).toBe('thread-2');

      const second = await manager.spawn({
        task: 'Now the docs',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: 'thread-2',
      });

      const secondTask: string = (sdkAdapter.runSdk as jest.Mock).mock
        .calls[1][0].task;
      expect(secondTask).toContain('Original task:\nImplement the parser');
      expect(
        secondTask.endsWith(`New instruction:\nNow the docs${PLAN_SUFFIX}`),
      ).toBe(true);
      expect(
        (manager.getStatus(second.agentId) as AgentProcessInfo).originalTask,
      ).toBe('Implement the parser');
    });

    it('still consults the gate when this host holds no record of the session', async () => {
      resumeGate.evaluate.mockResolvedValueOnce({
        decision: 'fresh',
        reason: 'idle 900s exceeds 600s',
        contextTokens: null,
        source: 'estimate',
        idleMs: 900_000,
      });

      const result = await manager.spawn({
        task: 'Carry on',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: 'unknown-thread',
      });

      expect(resumeGate.evaluate).toHaveBeenCalledWith({
        cli: 'codex',
        cliSessionId: 'unknown-thread',
      });
      const task: string = (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0]
        .task;
      expect(task).toContain('This host holds no record of the previous lane');
      expect(task).toContain('Original task:\n(unknown');
      expect(result.resumeDecision).toEqual({
        decision: 'fresh',
        reason: 'idle 900s exceeds 600s',
        sessionKnown: false,
      });
      expect(task).toContain(
        'Files the previous lane changed:\n(none recorded)',
      );
    });

    it('does not consult the gate for a spawn without a resume id', async () => {
      await manager.spawn({
        task: 'New work',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      expect(resumeGate.evaluate).not.toHaveBeenCalled();
    });

    describe('Ptah CLI resumes (TASK_2026_614, E.4)', () => {
      it('gates the resume before the handle is built and surfaces `fresh` over 60k', async () => {
        restorePreviousLane();
        resumeGate.evaluate.mockResolvedValueOnce({
          decision: 'fresh',
          reason: 'last request 61000 tokens exceeds 60000',
          contextTokens: 61_000,
          source: 'stream',
          idleMs: 1_000,
        });

        const prepared = await manager.prepareSdkHandleSpawn({
          cli: 'ptah-cli',
          task: 'Fix the lexer tests',
          resumeSessionId: SESSION,
        });

        expect(resumeGate.evaluate).toHaveBeenCalledWith({
          cli: 'ptah-cli',
          cliSessionId: SESSION,
          accountReference: {},
          lastActivityAt: Date.parse('2026-10-04T08:00:00.000Z'),
        });
        expect(prepared.resumeSessionId).toBeUndefined();
        expect(prepared.task).toContain('Original task:\nImplement the parser');
        expect(
          prepared.task.endsWith('New instruction:\nFix the lexer tests'),
        ).toBe(true);

        const result = await manager.spawnFromSdkHandle(sdkControls.handle, {
          task: 'Fix the lexer tests',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          resumeSessionId: prepared.resumeSessionId,
          resumeDecision: prepared.resumeDecision,
          originalTask: prepared.originalTask,
          expectsMcp: false,
        });

        expect(result.resumeDecision).toEqual({
          decision: 'fresh',
          reason: 'last request 61000 tokens exceeds 60000',
          sessionKnown: true,
        });
        const info = manager.getStatus(result.agentId) as AgentProcessInfo;
        expect(info.originalTask).toBe('Implement the parser');
      });

      it('keeps the resume id and the task on `resume`', async () => {
        restorePreviousLane();

        const prepared = await manager.prepareSdkHandleSpawn({
          cli: 'ptah-cli',
          task: 'Fix the lexer tests',
          resumeSessionId: SESSION,
        });

        expect(prepared).toEqual({
          task: 'Fix the lexer tests',
          resumeSessionId: SESSION,
          checkResumeOwner: expect.any(Function),
          resumeDecision: {
            decision: 'resumed',
            reason: expect.any(String),
            sessionKnown: true,
          },
        });
      });

      it('does not consult the gate without a resume id', async () => {
        await expect(
          manager.prepareSdkHandleSpawn({ cli: 'ptah-cli', task: 'New work' }),
        ).resolves.toEqual({ task: 'New work' });
        expect(resumeGate.evaluate).not.toHaveBeenCalled();
      });

      it('checks the lane default model when no model is given (G.8)', async () => {
        setupVscodeConfig({ opencodeModel: 'opencode/mimo-v2.6-flash-free' });

        await expect(
          manager.prepareSdkHandleSpawn({ cli: 'opencode', task: 'New work' }),
        ).rejects.toBeInstanceOf(LaneModelBlockedError);
        expect(resumeGate.evaluate).not.toHaveBeenCalled();
      });

      it('lets an explicit allowed model override a blocked default', async () => {
        setupVscodeConfig({ opencodeModel: 'mimo-v2.6-flash-free' });

        await expect(
          manager.prepareSdkHandleSpawn({
            cli: 'opencode',
            task: 'New work',
            model: 'opencode/gpt-5',
          }),
        ).resolves.toEqual({ task: 'New work' });
      });

      it('still refuses an explicit blocked model', async () => {
        await expect(
          manager.prepareSdkHandleSpawn({
            cli: 'ptah-cli',
            task: 'New work',
            model: 'mimo-v2.6-flash-free',
          }),
        ).rejects.toBeInstanceOf(LaneModelBlockedError);
      });

      it('checks a model resolved from the Claude tier before SDK spawn', async () => {
        const resolveModel = jest.spyOn(
          AgentSpawnEnvironment.prototype,
          'resolveModel',
        );
        resolveModel.mockReturnValue({
          model: 'mimo-v2.6-flash-free',
          source: 'request',
        });
        try {
          await expect(
            manager.prepareSdkHandleSpawn({
              cli: 'claude',
              task: 'New work',
              modelTier: 'haiku',
            }),
          ).rejects.toBeInstanceOf(LaneModelBlockedError);
          expect(resolveModel).toHaveBeenCalledWith(
            'claude',
            undefined,
            'haiku',
            undefined,
          );
        } finally {
          resolveModel.mockRestore();
        }
      });
    });

    it('records a declared terminal turn total and hands its input estimate to the gate', async () => {
      const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];
      Object.assign(sdkControls.handle, {
        outcomeUsageIsTurnTotal: true,
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          segmentCallbacks.push(cb);
        },
        getSessionId: () => SESSION,
      });
      const first = await manager.spawn({
        task: 'Implement the parser',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const emit = (segment: CliOutputSegment): void => {
        for (const cb of segmentCallbacks) cb(segment);
      };
      emit({ type: 'info', content: 'Turn started' });
      emit({
        type: 'info',
        content: 'Usage',
        usage: { inputTokens: 18_500, outputTokens: 321, cacheReadTokens: 900 },
      });

      const info = manager.getStatus(first.agentId) as AgentProcessInfo;
      expect(info.lastRequestContext).toEqual({
        tokens: 18_500,
        source: 'estimate',
      });

      sdkControls.resolve(0);
      await Promise.resolve();
      expect(laneCompletion.signal).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: first.agentId }),
        expect.objectContaining({
          usage: {
            inputTokens: 18_500,
            outputTokens: 321,
            cacheReadTokens: 900,
          },
        }),
      );
      await manager.spawn({
        task: 'Next step',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumeSessionId: SESSION,
      });

      expect(resumeGate.evaluate).toHaveBeenCalledWith(
        expect.objectContaining({
          lastRequestContext: { tokens: 18_500, source: 'estimate' },
        }),
      );
    });

    describe('findAgentUsage and the ledger workspace key', () => {
      const recordUsage = jest.fn();
      let emit: (segment: CliOutputSegment) => void;

      beforeEach(() => {
        recordUsage.mockReset();
        (
          manager as unknown as { usageSink: { recordUsage: jest.Mock } }
        ).usageSink = { recordUsage };
        const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];
        Object.assign(sdkControls.handle, {
          outcomeUsageIsTurnTotal: true,
          onSegment: (cb: (segment: CliOutputSegment) => void) => {
            segmentCallbacks.push(cb);
          },
          getSessionId: () => SESSION,
        });
        emit = (segment) => {
          for (const cb of segmentCallbacks) cb(segment);
        };
      });

      const usageSegment: CliOutputSegment = {
        type: 'info',
        content: 'Usage',
        usage: {
          inputTokens: 120,
          outputTokens: 30,
          models: [
            {
              modelId: 'gpt-5',
              inputTokens: 120,
              outputTokens: 30,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
          ],
        },
      };

      it('returns the turn total after completion, as a copy', async () => {
        const { agentId } = await manager.spawn({
          task: 'Review',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });
        emit(usageSegment);
        sdkControls.resolve(0);
        await Promise.resolve();

        const first = manager.findAgentUsage(agentId);
        expect(first).toEqual(usageSegment.usage);
        first?.models?.push({
          modelId: 'extra',
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        });
        if (first?.models?.[0]) first.models[0].inputTokens = 999;

        expect(manager.findAgentUsage(agentId)).toEqual(usageSegment.usage);
      });

      it('returns the turn total after stop()', async () => {
        const { agentId } = await manager.spawn({
          task: 'Review',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });
        emit(usageSegment);
        // stop() awaits the handle's teardown; the mock settles it here.
        const stopping = manager.stop(agentId);
        sdkControls.resolve(0);
        await stopping;

        expect(manager.findAgentUsage(agentId)).toEqual(usageSegment.usage);
      });

      it('returns undefined for an unknown agent or a lane without usage', async () => {
        expect(manager.findAgentUsage('no-such-agent')).toBeUndefined();
        const { agentId } = await manager.spawn({
          task: 'Review',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });
        expect(manager.findAgentUsage(agentId)).toBeUndefined();
      });

      it('records one API usage total with the historical home spend key', async () => {
        Object.assign(sdkControls.handle, { providerId: 'codex-api' });
        await manager.spawn({
          task: 'Review',
          cli: 'codex-api',
          workingDirectory: '/workspace/root',
        });
        emit(usageSegment);
        sdkControls.resolve(0);
        await Promise.resolve();
        expect(recordUsage).toHaveBeenCalledTimes(1);
        expect(recordUsage).toHaveBeenCalledWith(
          expect.objectContaining({
            providerId: 'codex-api',
            billingMode: 'api-key',
            ownerKey: 'openai-codex#unknown:0123456789abcdef',
          }),
        );
      });

      it.each(['ambient:ab', 'profile-1', undefined])(
        'records the launched Codex usage scope %s',
        async (codexUsageRef) => {
          Object.assign(sdkControls.handle, { codexUsageRef });
          await manager.spawn({
            task: 'Review',
            cli: 'codex',
            workingDirectory: '/workspace/root',
          });
          emit(usageSegment);
          sdkControls.resolve(0);
          await Promise.resolve();

          expect(recordUsage).toHaveBeenCalledTimes(1);
          expect(recordUsage.mock.calls[0][0].accountRef).toBe(codexUsageRef);
        },
      );

      it('keys ledger rows by the spawn request usageWorkspaceRoot', async () => {
        const { agentId } = await manager.spawn({
          task: 'Review',
          cli: 'codex',
          workingDirectory: '/workspace/root/.reviews/worktree',
          usageWorkspaceRoot: '/workspace/root',
        });
        expect(manager.findAgentInfo(agentId)).not.toHaveProperty(
          'usageWorkspaceRoot',
        );
        emit(usageSegment);
        sdkControls.resolve(0);
        await Promise.resolve();

        expect(recordUsage).toHaveBeenCalledWith(
          expect.objectContaining({
            runId: String(agentId),
            workspaceKey: '/workspace/root',
          }),
        );
      });

      it('keys SDK handle ledger rows by the supplied repository workspace', async () => {
        const { agentId } = await manager.spawnFromSdkHandle(
          sdkControls.handle,
          {
            task: 'Review',
            cli: 'ptah-cli',
            workingDirectory: '/workspace/root/.reviews/worktree',
            expectsMcp: false,
            usageWorkspaceRoot: '/workspace/root',
          },
        );
        emit(usageSegment);
        sdkControls.resolve(0);
        await Promise.resolve();
        expect(recordUsage).toHaveBeenCalledWith(
          expect.objectContaining({
            runId: String(agentId),
            workspaceKey: '/workspace/root',
          }),
        );
      });

      it('keys ledger rows by workingDirectory without an override', async () => {
        const { agentId } = await manager.spawn({
          task: 'Review',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });
        emit(usageSegment);
        sdkControls.resolve(0);
        await Promise.resolve();

        expect(recordUsage).toHaveBeenCalledWith(
          expect.objectContaining({
            runId: String(agentId),
            workspaceKey: '/workspace/root',
          }),
        );
      });

      it.each(['gpt-5', undefined])(
        'records the Codex turn model %s from usage evidence',
        async (model) => {
          await manager.spawn({
            task: 'Review',
            cli: 'codex',
            workingDirectory: '/workspace/root',
          });
          emit({
            type: 'info',
            content: 'Codex turn usage.',
            usageScope: 'turn',
            usage: { inputTokens: 7, outputTokens: 2, model },
          });
          sdkControls.resolve(0);
          await Promise.resolve();

          expect(recordUsage).toHaveBeenCalledWith(
            expect.objectContaining({
              producer: 'cli-lane',
              models: [
                expect.objectContaining({
                  modelId: model ?? null,
                  inputTokens: 7,
                  outputTokens: 2,
                }),
              ],
            }),
          );
        },
      );

      it('records Copilot usage when the lane fails', async () => {
        const { agentId } = await manager.spawn({
          task: 'Review',
          cli: 'copilot',
          workingDirectory: '/workspace/root',
        });
        emit({
          type: 'info',
          content: 'Provider turn usage.',
          usage: {
            model: 'billed-model',
            inputTokens: 7,
            outputTokens: 2,
            cacheReadTokens: 3,
            costUsd: 0.01,
          },
        });
        sdkControls.resolve(1);
        await Promise.resolve();
        expect(manager.getStatus(agentId)).toMatchObject({ status: 'failed' });
        expect(recordUsage).toHaveBeenCalledWith(
          expect.objectContaining({
            runId: String(agentId),
            models: [
              expect.objectContaining({
                modelId: 'billed-model',
                inputTokens: 7,
                outputTokens: 2,
                cacheReadTokens: 3,
              }),
            ],
          }),
        );
      });

      it('preserves Copilot session evidence alongside separate turn ledger totals', async () => {
        const continuable = createMockSdkHandle({ supportsContinuation: true });
        const callbacks: Array<(segment: CliOutputSegment) => void> = [];
        const evidenceCallbacks: Array<
          (snapshot: LaneSessionUsageEvidence) => void
        > = [];
        Object.assign(continuable.handle, {
          onSessionUsage: (
            callback: (snapshot: LaneSessionUsageEvidence) => void,
          ) => evidenceCallbacks.push(callback),
          outcomeUsageIsTurnTotal: true,
          usageScope: 'turn',
          onSegment: (callback: (segment: CliOutputSegment) => void) =>
            callbacks.push(callback),
        });
        sdkAdapter.runSdk.mockResolvedValue(continuable.handle);
        const { agentId } = await manager.spawn({
          task: 'Review',
          cli: 'copilot',
          workingDirectory: '/workspace/root',
        });
        for (const callback of callbacks) {
          callback({
            type: 'info',
            content: 'Usage',
            usage: { inputTokens: 7, outputTokens: 2 },
          });
        }
        continuable.resolve(0);
        await Promise.resolve();
        const idle = {
          sessionId: SESSION,
          processGeneration: 1,
          usage: { contextTokens: 950, cost: { amount: 1, currency: 'USD' } },
        };
        for (const callback of evidenceCallbacks) callback(idle);
        expect(manager.findAgentInfo(agentId)?.sessionUsageEvidence).toEqual(
          idle,
        );

        await manager.continueConversation(agentId, 'another turn');
        const late = { ...idle, usage: { ...idle.usage, contextTokens: 975 } };
        for (const callback of evidenceCallbacks) callback(late);
        expect(manager.findAgentInfo(agentId)?.sessionUsageEvidence).toEqual(
          late,
        );
        for (const callback of callbacks) {
          callback({
            type: 'info',
            content: 'Usage',
            usage: { inputTokens: 9, outputTokens: 3 },
          });
        }
        continuable.resolveContinue(0);
        await Promise.resolve();

        expect(recordUsage).toHaveBeenCalledTimes(2);
        expect(recordUsage.mock.calls.map(([row]) => row)).toMatchObject([
          {
            runId: String(agentId),
            models: [{ inputTokens: 7, outputTokens: 2 }],
          },
          {
            runId: String(agentId),
            models: [{ inputTokens: 9, outputTokens: 3 }],
          },
        ]);
        const [[first], [second]] = recordUsage.mock.calls;
        expect(first.turnId).not.toBe(second.turnId);
        expect(first.totalCostMicroUsd).toBeNull();
        expect(second.totalCostMicroUsd).toBeNull();
      });
    });

    it('hands each mid-turn usage increment to the buffer before the turn ends, and records the turn total', async () => {
      const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];
      Object.assign(sdkControls.handle, {
        outcomeUsageIsTurnTotal: true,
        usageScope: 'turn',
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          segmentCallbacks.push(cb);
        },
      });
      const appended: CliOutputSegment[] = [];
      const append = jest
        .spyOn(outputBuffer, 'appendSegment')
        .mockImplementation((_id, _tracked, segment: CliOutputSegment) => {
          appended.push(segment);
        });
      try {
        const spawned = await manager.spawn({
          task: 'Usage increments',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });
        const emit = (segment: CliOutputSegment): void => {
          for (const cb of segmentCallbacks) cb(segment);
        };
        emit({
          type: 'info',
          content: 'Usage',
          usageScope: 'message',
          usage: { inputTokens: 100, outputTokens: 10 },
        });
        expect(appended.at(-1)?.usage).toEqual({
          inputTokens: 100,
          outputTokens: 10,
        });
        emit({
          type: 'info',
          content: 'Usage',
          usageScope: 'message',
          usage: { inputTokens: 50, outputTokens: 5 },
        });
        expect(appended.at(-1)?.usage).toEqual({
          inputTokens: 50,
          outputTokens: 5,
        });
        expect(manager.getStatus(spawned.agentId)).toHaveProperty(
          'status',
          'running',
        );
        emit({
          type: 'info',
          content: 'Usage',
          usage: { inputTokens: 160, outputTokens: 15, costUsd: 0.01 },
        });
        expect(appended.at(-1)?.usage).toEqual({
          inputTokens: 10,
          outputTokens: 0,
          costUsd: 0.01,
        });

        sdkControls.resolve(0);
        await Promise.resolve();
        expect(laneCompletion.signal).toHaveBeenCalledWith(
          expect.objectContaining({ agentId: spawned.agentId }),
          expect.objectContaining({
            usage: { inputTokens: 160, outputTokens: 15, costUsd: 0.01 },
          }),
        );
      } finally {
        append.mockRestore();
      }
    });

    it('leaves outcome usage absent for multiple step usage segments without a turn-total declaration', async () => {
      const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          segmentCallbacks.push(cb);
        },
      });
      const spawned = await manager.spawn({
        task: 'Implement two steps',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      for (const usage of [
        { inputTokens: 100, outputTokens: 20 },
        { inputTokens: 200, outputTokens: 40 },
      ]) {
        for (const callback of segmentCallbacks) {
          callback({ type: 'info', content: 'Step usage', usage });
        }
      }
      sdkControls.resolve(0);
      await Promise.resolve();
      expect(laneCompletion.signal).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: spawned.agentId }),
        expect.any(Object),
      );
      expect(laneCompletion.signal.mock.calls[0]?.[1]).not.toHaveProperty(
        'usage',
      );
    });
  });

  describe('standalone agy connection', () => {
    const base = {
      cli: 'antigravity',
      task: 'continue',
      workingDirectory: '/workspace/root',
    } as const;
    const sentinel = 'override-sentinel';

    it.each([true, false])(
      'uses only the handle owner for Gemini API (bound: %s)',
      async (bound) => {
        const launchOwner: QuotaOwnerRef | undefined = bound
          ? {
              key: 'gemini-api#credential:0123456789abcdef',
              providerId: 'gemini-api',
              identityKind: 'credential',
              label: 'Gemini API',
            }
          : undefined;
        sdkAdapter.runSdk.mockResolvedValue({
          ...sdkControls.handle,
          nativeConnectionId: 'gemini-api',
          launchOwner,
        });
        laneOwners.ownerForLane.mockReturnValue(launchOwner);
        const result = await manager.spawn({
          ...base,
          nativeConnectionId: 'gemini-api',
        });
        expect(manager.findAgentInfo(result.agentId)?.quotaOwner).toEqual(
          launchOwner,
        );
        expect(
          manager.recordQuotaOwner(result.agentId, {
            key: 'antigravity#cli-store:0123456789abcdef',
            providerId: 'antigravity',
            identityKind: 'cli-store',
            label: 'CLI',
          }),
        ).toBe(false);
        sdkControls.resolve(0);
        await Promise.resolve();
        expect(laneOwners.ownerForLane).toHaveBeenCalledWith(
          'antigravity',
          undefined,
          'gemini-api',
          launchOwner,
        );
        expect(laneOwners.ownerForLane).toHaveBeenCalledTimes(bound ? 1 : 2);
        expect(laneOwners.rememberLaneOwner).not.toHaveBeenCalled();
      },
    );

    it.each([undefined, 'antigravity-cli', 'gemini-api'] as const)(
      'binds %s before runSdk',
      async (nativeConnectionId) => {
        const resolved = nativeConnectionId ?? 'antigravity-cli';
        sdkAdapter.runSdk.mockResolvedValue({
          ...sdkControls.handle,
          nativeConnectionId: resolved,
        });
        const result = await manager.spawn({ ...base, nativeConnectionId });
        const options = sdkAdapter.runSdk.mock.calls[0][0];
        expect(options.nativeConnectionId).toBe(resolved);
        expect(options).not.toHaveProperty('apiKeyEnv');
        expect(options).not.toHaveProperty('env');
        expect(manager.findAgentInfo(result.agentId)?.nativeConnectionId).toBe(
          resolved === 'gemini-api' ? resolved : undefined,
        );
      },
    );

    it.each([
      { cli: 'codex', nativeConnectionId: 'gemini-api' },
      { nativeConnectionId: 'codex-api' },
      { nativeConnectionId: null },
      { apiKey: sentinel },
      { env: { GEMINI_API_KEY: sentinel } },
      { apiKeyEnv: { GEMINI_API_KEY: sentinel } },
      { credentialKind: 'api-key' },
      { GEMINI_API_KEY: sentinel },
    ])(
      'rejects unsupported or injected input %# without echoing it',
      async (fields) => {
        await expect(
          manager.spawn({ ...base, ...fields } as never),
        ).rejects.toThrow(
          /^Unsupported native connection or credential override\.$/,
        );
        expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
        expect(
          JSON.stringify([
            logger.info.mock.calls,
            logger.warn.mock.calls,
            logger.error.mock.calls,
          ]),
        ).not.toContain(sentinel);
      },
    );

    it('rejects an inherited API selection and aborts a handle that ignores an explicit one', async () => {
      const inherited = Object.assign(
        Object.create({ nativeConnectionId: 'gemini-api' }),
        base,
      );
      await expect(manager.spawn(inherited)).rejects.toThrow(
        'Unsupported native connection',
      );
      expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
      await expect(
        manager.spawn({ ...base, nativeConnectionId: 'gemini-api' }),
      ).rejects.toThrow('did not confirm');
      expect(sdkControls.handle.abort.signal.aborted).toBe(true);
    });

    it.each(['antigravity-cli', 'gemini-api', 'openai-codex', 'codex-api'])(
      'aborts an injected %s Ptah CLI handle',
      async (providerId) => {
        await expect(
          manager.spawnFromSdkHandle(
            { ...sdkControls.handle, providerId },
            {
              ...base,
              cli: 'ptah-cli',
              expectsMcp: false,
            },
          ),
        ).rejects.toThrow('Native providers');
        expect(sdkControls.handle.abort.signal.aborted).toBe(true);
      },
    );

    it.each(['gemini-api', undefined] as const)(
      'restores %s and refuses a changed connection',
      async (nativeConnectionId) => {
        const resumeSessionId = 'agy-session';
        const storage = createMockStateStorage();
        const store = new SessionMetadataStore(storage, logger);
        const parentSessionId = 'agy-parent';
        await store.create(parentSessionId, base.workingDirectory, 'Parent');
        const child = Object.assign(
          Object.create(null) as DependencyContainer,
          {
            isRegistered: (token: symbol) =>
              token === SDK_TOKENS.SDK_SESSION_METADATA_STORE,
            resolve: () => store,
          },
        );
        await persistCliSessionReference(
          child,
          logger,
          '[test]',
          {
            ...base,
            nativeConnectionId,
            cliSessionId: resumeSessionId,
            status: 'completed',
            agentId: AgentId.create(),
            parentSessionId,
            startedAt: new Date().toISOString(),
          },
          undefined,
        );
        await flushSessionMetadataStores();
        const restarted = new SessionMetadataStore(storage, logger);
        const refs = await restarted.getCliSessionsForRestore(parentSessionId);
        expect(refs).toHaveLength(1);
        expect(refs[0].nativeConnectionId).toBe(nativeConnectionId);
        manager.restoreAgents(refs, base.workingDirectory, parentSessionId);
        await expect(
          manager.spawn({ ...base, cli: 'codex', resumeSessionId }),
        ).rejects.toThrow('Cannot verify');
        await expect(
          manager.spawn({
            ...base,
            resumeSessionId,
            nativeConnectionId: nativeConnectionId
              ? 'antigravity-cli'
              : 'gemini-api',
          }),
        ).rejects.toThrow('Cannot change');
        expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
        sdkAdapter.runSdk.mockResolvedValue({
          ...sdkControls.handle,
          nativeConnectionId,
        });
        const result = await manager.spawn({ ...base, resumeSessionId });
        expect(sdkAdapter.runSdk.mock.calls[0][0].nativeConnectionId).toBe(
          nativeConnectionId ?? 'antigravity-cli',
        );
        expect(manager.findAgentInfo(result.agentId)?.nativeConnectionId).toBe(
          nativeConnectionId,
        );
      },
    );
  });

  describe('model resolution', () => {
    const spawnWith = async (
      cli: 'pi' | 'opencode' | 'antigravity' | 'grok',
    ) => {
      setTimeout(() => sdkControls.resolve(0), 10);
      await manager.spawn({
        task: 'Task',
        cli,
        workingDirectory: '/workspace/root',
      });
      return (sdkAdapter.runSdk as jest.Mock).mock.calls[0][0];
    };

    // MODEL_CONFIG_KEYS maps each CLI to its `agentOrchestration.*Model` key;
    // these cases guard the CLI entries added after codex/copilot/cursor.
    it.each([
      ['pi', 'piModel', 'anthropic/claude-sonnet'],
      ['opencode', 'opencodeModel', 'gpt-5-codex'],
      ['antigravity', 'antigravityModel', 'gemini-2.5-pro'],
      ['grok', 'grokModel', 'grok-4'],
    ] as const)(
      'reads %s model via MODEL_CONFIG_KEYS (%s)',
      async (cli, configKey, model) => {
        setupVscodeConfig({ [configKey]: model });

        const runSdkCall = await spawnWith(cli);

        expect(runSdkCall.model).toBe(model);
      },
    );
  });

  describe('SDK output in readOutput()', () => {
    it('should capture SDK output in the stdout buffer', async () => {
      const result = await manager.spawn({
        task: 'Write code',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      // Emit output from SDK
      sdkControls.emitOutput('Line 1\n');
      sdkControls.emitOutput('Line 2\n');

      const output = manager.readOutput(result.agentId);

      expect(output.stdout).toContain('Line 1');
      expect(output.stdout).toContain('Line 2');
      expect(output.stderr).toBe('');
    });
  });

  describe('readOutput bounded windows (TASK_2026_559)', () => {
    const lines = (start: number, end: number): string =>
      Array.from({ length: end - start }, (_, i) => `line ${start + i}\n`).join(
        '',
      );

    const spawnOutput = async (stdout: string, stderr = '') => {
      const { agentId } = await manager.spawn({
        task: 'Read bounded output',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      // Use the adapter boundary to exercise both parsed streams on the SDK path.
      sdkAdapter.parseOutput.mockImplementation((raw) =>
        raw === 'stdout marker' ? stdout : stderr,
      );
      sdkControls.emitOutput('stdout marker');
      return agentId;
    };

    // A bound callable lets these regressions run against the old two-argument API.
    const readWindow = (agentId: string, tail?: number, offset?: number) => {
      const read: (
        id: string,
        count?: number,
        start?: number,
      ) => ReturnType<AgentProcessManager['readOutput']> =
        manager.readOutput.bind(manager);
      return read(agentId, tail, offset);
    };

    it('returns the last 200 of 1000 lines by default without flagging buffer truncation', async () => {
      const agentId = await spawnOutput(lines(0, 1000));
      expect(readWindow(agentId)).toMatchObject({
        stdout: lines(800, 1000),
        stderr: '',
        lineCount: 200,
        totalLines: 1000,
        omittedLines: 800,
        truncated: false,
      });
    });

    it('applies the default tail independently to stderr and stdout', async () => {
      const agentId = await spawnOutput(lines(0, 1000), lines(0, 300));
      expect(readWindow(agentId)).toMatchObject({
        stdout: lines(800, 1000),
        stderr: lines(100, 300),
        lineCount: 400,
        totalLines: 1300,
        omittedLines: 900,
        // TASK_2026_559 Batch 13 r1 S2: per-stream totals, for exact ranges.
        stdoutTotalLines: 1000,
        stderrTotalLines: 300,
      });
    });

    it('returns the first 100 lines at offset zero without mutating the buffers', async () => {
      const agentId = await spawnOutput(lines(0, 1000));
      expect(readWindow(agentId, 100, 0)).toMatchObject({
        stdout: lines(0, 100),
        lineCount: 100,
        totalLines: 1000,
        omittedLines: 900,
      });
      expect(readWindow(agentId).stdout).toBe(lines(800, 1000));
    });

    it('defaults an offset-only forward window to 200 lines per stream', async () => {
      const agentId = await spawnOutput(lines(0, 1000), lines(0, 300));
      expect(readWindow(agentId, undefined, 250)).toMatchObject({
        stdout: lines(250, 450),
        stderr: lines(250, 300),
        lineCount: 250,
        totalLines: 1300,
        omittedLines: 1050,
      });
    });

    it.each([3, 30])(
      'returns an empty window at or beyond the end: %s',
      async (offset) => {
        const agentId = await spawnOutput(lines(0, 3));
        expect(readWindow(agentId, 100, offset)).toMatchObject({
          stdout: '',
          lineCount: 0,
          totalLines: 3,
          omittedLines: 3,
        });
      },
    );

    it.each(['', 'one', 'one\ntwo\n', 'one\n\ntwo'])(
      'returns all of a short buffer: %j',
      async (stdout) => {
        const agentId = await spawnOutput(stdout);
        const count = stdout
          ? stdout.split('\n').length - Number(stdout.endsWith('\n'))
          : 0;
        expect(readWindow(agentId)).toMatchObject({
          stdout,
          lineCount: count,
          totalLines: count,
          omittedLines: 0,
        });
      },
    );

    it.each([0, -2, 0.9, NaN, Infinity])(
      'clamps an invalid or empty tail to zero: %s',
      async (tail) => {
        const agentId = await spawnOutput(lines(0, 10));
        for (const offset of [undefined, 2]) {
          expect(readWindow(agentId, tail, offset)).toMatchObject({
            stdout: '',
            lineCount: 0,
            totalLines: 10,
            omittedLines: 10,
          });
        }
      },
    );

    it('floors fractional tail and offset values', async () => {
      const agentId = await spawnOutput(lines(0, 10));
      expect(readWindow(agentId, 2.9)).toMatchObject({
        stdout: lines(8, 10),
        omittedLines: 8,
      });
      expect(readWindow(agentId, 2.9, 3.9)).toMatchObject({
        stdout: lines(3, 5),
        omittedLines: 8,
      });
    });

    it.each([-2, NaN, Infinity])(
      'clamps invalid offsets to zero: %s',
      async (offset) => {
        const agentId = await spawnOutput(lines(0, 10));
        expect(readWindow(agentId, 2, offset)).toMatchObject({
          stdout: lines(0, 2),
          omittedLines: 8,
        });
      },
    );

    it('keeps the final unterminated line in a tail', async () => {
      const agentId = await spawnOutput(`${lines(0, 999)}final`);
      expect(readWindow(agentId)).toMatchObject({
        stdout: `${lines(800, 999)}final`,
        lineCount: 200,
        totalLines: 1000,
        omittedLines: 800,
      });
    });
  });

  describe('stop() on SDK agent', () => {
    it('should call AbortController.abort() when stopping an SDK agent', async () => {
      const result = await manager.spawn({
        task: 'Long task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      const abortSpy = jest.spyOn(sdkControls.abortController, 'abort');

      // Stop the agent - the done promise needs to resolve for cleanup
      const stopPromise = manager.stop(result.agentId);

      // Simulate the SDK responding to abort by resolving
      sdkControls.resolve(1);
      // calling AbortController.abort() for SDK agents, so we must advance
      // past that window (jest.useFakeTimers() is active via beforeEach).
      jest.advanceTimersByTime(600);

      const info = await stopPromise;

      expect(abortSpy).toHaveBeenCalled();
      expect(info.status).toBe('stopped');
      expect(presentLaneFailure).not.toHaveBeenCalled();
    });

    it('should return current info if agent already completed', async () => {
      const result = await manager.spawn({
        task: 'Quick task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      // Simulate completion
      sdkControls.resolve(0);
      // Advance timers so handleExit processes
      jest.advanceTimersByTime(10);

      // Wait for the microtask to process
      await Promise.resolve();

      // `stop()` on a finished agent is no longer a no-op — it reclaims the
      // subprocess a continuation-capable handle may still be holding, and
      // waits for the kill to settle (TASK_2026_323 B11). Pump the fake clock
      // past that settle so the awaited call can resolve.
      const pending = manager.stop(result.agentId);
      jest.advanceTimersByTime(600);
      const info = await pending;
      expect(info.status).toBe('completed');
    });
  });

  describe('inactivity watchdog for SDK agents', () => {
    it('asks at W of silence, pauses at 2W, and never ends the lane', async () => {
      const notices: Array<Record<string, unknown>> = [];
      manager.events.on(
        'agent:action-notice',
        (event: { notice: Record<string, unknown> }) =>
          notices.push(event.notice),
      );
      const exited = jest.fn();
      manager.events.on('agent:exited', exited);
      const result = await manager.spawn({
        task: 'Slow task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 5000,
      });
      const gate = (sdkAdapter.runSdk as jest.Mock).mock.calls.at(-1)[0]
        .laneToolGate as () => unknown;
      expect(gate()).toBeUndefined();

      jest.advanceTimersByTime(5000);
      await Promise.resolve();
      expect(notices).toEqual([
        expect.objectContaining({
          actor: 'ptah-watchdog',
          action: 'asked-handoff',
          reason: 'lane-inactive',
          measured: 5000,
          unit: 'milliseconds',
        }),
      ]);
      expect(gate()).toBeUndefined();

      jest.advanceTimersByTime(5000);
      await Promise.resolve();
      expect(notices.map((n) => n['action'])).toEqual([
        'asked-handoff',
        'paused',
      ]);
      expect(gate()).toEqual(
        expect.objectContaining({ action: 'paused', reason: 'lane-inactive' }),
      );
      const status = manager.getStatus(result.agentId) as AgentProcessInfo;
      expect(status.status).toBe('running');
      expect(status.actionNotice).toEqual(
        expect.objectContaining({ action: 'paused' }),
      );
      expect(sdkControls.handle.abort.signal.aborted).toBe(false);
      expect(exited).not.toHaveBeenCalled();
      expect(laneCompletion.signal).not.toHaveBeenCalled();

      // Real output clears the inactivity notice and re-arms from W.
      sdkControls.emitOutput('back again');
      jest.advanceTimersByTime(OUTPUT_FLUSH_INTERVAL);
      expect(
        (manager.getStatus(result.agentId) as AgentProcessInfo).actionNotice,
      ).toBeUndefined();
      expect(gate()).toBeUndefined();
      jest.advanceTimersByTime(5000);
      expect(notices.map((n) => n['action'])).toEqual([
        'asked-handoff',
        'paused',
        'asked-handoff',
      ]);
    });
    it('counts real output received immediately before 2W even while it is buffered', async () => {
      const notices = jest.fn();
      manager.events.on('agent:action-notice', notices);
      await manager.spawn({
        task: 'Slow task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 5000,
      });
      jest.advanceTimersByTime(9999);
      expect(notices).toHaveBeenCalledTimes(1);

      sdkControls.emitOutput('still working');
      jest.advanceTimersByTime(1);

      expect(notices).toHaveBeenCalledTimes(1);
      expect(sdkControls.abortController.signal.aborted).toBe(false);
    });

    it('releases the notice on the monitor channel when output resumes', async () => {
      const released = jest.fn();
      manager.events.on('agent:action-notice-cleared', released);
      await manager.spawn({
        task: 'Slow task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 5000,
      });
      jest.advanceTimersByTime(5000);
      expect(released).not.toHaveBeenCalled();

      sdkControls.emitOutput('back again');
      expect(released).toHaveBeenCalledTimes(1);
      expect(released).toHaveBeenCalledWith(
        expect.objectContaining({ notice: null, text: '' }),
      );
      sdkControls.emitOutput('more output');
      expect(released).toHaveBeenCalledTimes(1);
    });

    it.each([1_200_000_000, 2_200_000_000])(
      'honors both inactivity deadlines for W = %d ms',
      async (window) => {
        const onNotice = jest.fn();
        manager.events.on('agent:action-notice', onNotice);
        await manager.spawn({
          task: 'Long silence',
          cli: 'codex',
          workingDirectory: '/workspace/root',
          timeout: window,
        });
        const inactivityActions = () =>
          onNotice.mock.calls
            .map(([event]) => event.notice as AgentActionNotice)
            .filter((notice) => notice.reason === 'lane-inactive')
            .map((notice) => notice.action);
        jest.advanceTimersByTime(window - 1);
        expect(inactivityActions()).toEqual([]);
        jest.advanceTimersByTime(1);
        expect(inactivityActions()).toEqual(['asked-handoff']);
        jest.advanceTimersByTime(window - 1);
        expect(inactivityActions()).toEqual(['asked-handoff']);
        jest.advanceTimersByTime(1);
        expect(inactivityActions()).toEqual(['asked-handoff', 'paused']);
      },
    );

    it.each(['stop', 'dispose'] as const)(
      'invalidates inactivity timers before %s finishes',
      async (teardown) => {
        const notices = jest.fn();
        manager.events.on('agent:action-notice', notices);
        const { agentId } = await manager.spawn({
          task: 'Pending teardown',
          cli: 'codex',
          workingDirectory: '/workspace/root',
          timeout: 50,
        });
        const pending =
          teardown === 'stop' ? manager.stop(agentId) : manager.disposeAll();
        sdkControls.emitOutput('teardown output');
        jest.advanceTimersByTime(100);

        expect(notices).not.toHaveBeenCalled();
        sdkControls.resolve(0);
        await pending;
      },
    );

    it('never attaches a failed inactivity steer to pending or later caller messages', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const queueForNextTurn = jest.fn();
      let rejectSteer!: (reason: Error) => void;
      const steer = jest.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectSteer = reject;
          }),
      );
      sdkAdapter.runSdk.mockResolvedValue({
        ...controls.handle,
        getSessionId: () => 'inactivity-session',
        steer,
        queueForNextTurn,
      });
      const { agentId } = await manager.spawn({
        task: 'Slow task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 5000,
      });
      expect(
        (await manager.sendToAgent(agentId, 'first caller message')).mode,
      ).toBe('queue-next-turn');
      jest.advanceTimersByTime(5000);
      expect(steer).toHaveBeenCalledWith(
        expect.stringContaining('Ptah watchdog'),
      );

      controls.emitOutput('work resumed');
      rejectSteer(new Error('steer unavailable'));
      await Promise.resolve();
      await Promise.resolve();
      expect(
        (await manager.sendToAgent(agentId, 'second caller message')).mode,
      ).toBe('queue-next-turn');

      controls.resolve(0);
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(queueForNextTurn).not.toHaveBeenCalled();
      expect(controls.continueMessages).toEqual(['first caller message']);
      controls.resolveContinue(0);
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(controls.continueMessages).toEqual([
        'first caller message',
        'second caller message',
      ]);
    });

    it('re-arms the window on output, so a working agent outlives it', async () => {
      const result = await manager.spawn({
        task: 'Long task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 5000,
      });

      // Five windows' worth of wall clock, each broken by output before the
      // window elapses. The flush that re-arms is itself throttled, so let it
      // fire between the chunks.
      for (let i = 0; i < 5; i++) {
        jest.advanceTimersByTime(4000);
        sdkControls.emitOutput(`still working ${i}\n`);
        jest.advanceTimersByTime(OUTPUT_FLUSH_INTERVAL);
      }
      await Promise.resolve();

      expect(manager.getStatus(result.agentId)).toHaveProperty(
        'status',
        'running',
      );
    });

    it('arms no watchdog at all when the caller passes timeout: 0', async () => {
      setupVscodeConfig({ 'agentBudget.maxDurationMin': 600 });
      const result = await manager.spawn({
        task: 'Unbounded task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 0,
      });

      jest.advanceTimersByTime(DEFAULT_INACTIVITY_TIMEOUT * 3);
      await Promise.resolve();
      await Promise.resolve();

      expect(manager.getStatus(result.agentId)).toHaveProperty(
        'status',
        'running',
      );
      expect(
        (manager.getStatus(result.agentId) as AgentProcessInfo).actionNotice,
      ).toBeUndefined();
    });

    // The old ceiling clamped a larger request back down to one hour and said
    // nothing, so a caller asking for four hours got one.
    it('honours a window larger than the default instead of clamping it', async () => {
      setupVscodeConfig({ 'agentBudget.maxDurationMin': 600 });
      const result = await manager.spawn({
        task: 'Very long task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: DEFAULT_INACTIVITY_TIMEOUT * 4,
      });

      jest.advanceTimersByTime(DEFAULT_INACTIVITY_TIMEOUT * 2);
      await Promise.resolve();
      await Promise.resolve();

      expect(manager.getStatus(result.agentId)).toHaveProperty(
        'status',
        'running',
      );
    });
  });

  describe('agent budget lifetime', () => {
    it('rehydrates counters and the original clock when a native ID arrives after tracking', async () => {
      setupVscodeConfig({
        'agentBudget.maxDurationMin': 10,
        'agentBudget.stopWeightedTokens': 1_000,
      });
      const firstStarted = Date.now() - 10 * 60_000;
      manager.restoreAgents(
        [
          {
            cliSessionId: 'late-native',
            cli: 'codex',
            agentId: 'prior-budget-lane' as CliSessionReference['agentId'],
            task: 'Prior turn',
            startedAt: new Date(firstStarted).toISOString(),
            status: 'completed',
            agentBudget: {
              weightedTokens: 900,
              rawTokens: 700,
              turnIds: ['late-native:1'],
              turnCount: 1,
              startedAtMs: firstStarted,
              stopWeightedTokens: 1000,
              maxDurationMin: 90,
            },
          },
        ],
        '/workspace/root',
      );
      let resolved: ((id: string) => void) | undefined;
      const steer = jest.fn().mockResolvedValue(undefined);
      Object.assign(sdkControls.handle, {
        onSessionResolved: (callback: (id: string) => void) => {
          resolved = callback;
        },
        steer,
      });
      const spawned = await manager.spawn({
        task: 'Next turn',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 0,
      });
      expect(
        (manager.getStatus(spawned.agentId) as AgentProcessInfo).agentBudget
          ?.rawTokens,
      ).toBe(0);
      resolved?.('late-native');
      const budget = (manager.getStatus(spawned.agentId) as AgentProcessInfo)
        .agentBudget;
      expect(budget).toMatchObject({
        rawTokens: 700,
        weightedTokens: 900,
        startedAtMs: firstStarted,
        turnCount: 1,
      });
      expect(steer).not.toHaveBeenCalled();
      expect(laneCompletion.notifyActionNotice).not.toHaveBeenCalled();
    });
    it('keeps the lane live and tools available far beyond both lifetime limits', async () => {
      setupVscodeConfig({
        'agentBudget.maxDurationMin': 10,
        'agentBudget.stopWeightedTokens': 1_000,
      });
      let emitSegment: ((segment: CliOutputSegment) => void) | undefined;
      const steer = jest.fn().mockResolvedValue(undefined);
      Object.assign(sdkControls.handle, {
        onSegment: (callback: (segment: CliOutputSegment) => void) => {
          emitSegment = callback;
        },
        steer,
      });
      const result = await manager.spawn({
        task: 'Long running task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 0,
      });

      await jest.advanceTimersByTimeAsync(40 * 60_000);
      expect(manager.getStatus(result.agentId)).toMatchObject({
        actionNotice: { action: 'asked-handoff', reason: 'duration' },
      });
      const missing = {
        status: 'unavailable',
        reason: 'none',
        source: 'sdk',
      } as const;
      emitSegment?.({
        type: 'info',
        content: 'Usage',
        turnTelemetry: {
          status: 'reported',
          usage: {
            turnId: 'turn-1',
            modelId: 'unpriced-model',
            scope: 'turn',
            source: 'sdk',
            inputTokens: 50_000,
            outputTokens: 0,
            cacheReadTokens: missing,
            cacheWriteTokens: missing,
            requestContextTokens: missing,
            providerCostUsd: missing,
            cacheSemantics: 'unknown',
          },
        },
      });
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      const info = manager.getStatus(result.agentId) as AgentProcessInfo;
      expect(info.status).toBe('running');
      expect(info.stopReason).toBeUndefined();
      expect(info.agentBudget?.weightedTokens).toBeGreaterThan(2 * 1_000);
      expect(manager.laneToolGateFor(result.agentId)()).toBeUndefined();
      expect(steer).toHaveBeenCalledTimes(2);
      expect(steer).toHaveBeenCalledWith(
        expect.stringMatching(/finish your current task or milestone/i),
      );
      expect(sdkControls.handle.abort.signal.aborted).toBe(false);
    });
  });

  // TASK_2026_515: the orchestrator hears from a lane on EVERY ending. A path
  // that forgets this call puts the session back to polling with no notice.
  describe('lane completion signal', () => {
    it('logs requested policy and one observed model outcome at completion', async () => {
      const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) =>
          segmentCallbacks.push(cb),
      });
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        model: 'gpt-requested',
        modelTier: 'sonnet',
        effort: 'high',
        routingSource: 'ranking',
      });
      expect(logger.info).toHaveBeenCalledWith(
        '[AgentProcessManager] Lane policy',
        expect.objectContaining({
          requestedModel: 'gpt-requested',
          requestedTier: 'sonnet',
          requestedEffort: 'high',
          routingSource: 'ranking',
        }),
      );
      const telemetry: CliOutputSegment = {
        type: 'info',
        content: 'Usage',
        turnTelemetry: {
          status: 'reported',
          usage: {
            turnId: 'turn-1',
            modelId: 'provider/observed',
            scope: 'turn',
            source: 'sdk',
            inputTokens: 1,
            outputTokens: 1,
            cacheReadTokens: {
              status: 'unavailable',
              reason: 'none',
              source: 'sdk',
            },
            cacheWriteTokens: {
              status: 'unavailable',
              reason: 'none',
              source: 'sdk',
            },
            requestContextTokens: {
              status: 'unavailable',
              reason: 'none',
              source: 'sdk',
            },
            providerCostUsd: {
              status: 'unavailable',
              reason: 'none',
              source: 'sdk',
            },
            cacheSemantics: 'unknown',
          },
        },
      };
      for (const callback of segmentCallbacks) callback(telemetry);
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      const outcomes = logger.info.mock.calls.filter(
        ([message]) => message === '[AgentProcessManager] Lane model outcome',
      );
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0][1]).toEqual(
        expect.objectContaining({
          agentId: result.agentId,
          requestedModel: 'gpt-requested',
          selectedModel: 'gpt-requested',
          actualModel: 'provider/observed',
        }),
      );
    });
    it('flushes the final output before signalling a normal completion', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const order: string[] = [];
      manager.events.on('agent:output', () => order.push('output'));
      laneCompletion.signal.mockImplementation(() => {
        order.push('completion');
        return Promise.resolve({
          delivered: false,
          reason: 'chat-runtime-unavailable',
        });
      });

      sdkControls.emitOutput('final delta');
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(order).toEqual(['output', 'completion']);
      expect(manager.readOutput(result.agentId).stdout).toContain(
        'final delta',
      );
    });

    it('stamps steerAvailable on the output delta only when it changes (D1)', async () => {
      let steerOpen = false;
      Object.assign(sdkControls.handle, {
        steer: jest.fn(async () => undefined),
        supportsSteer: () => steerOpen,
      });
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const deltas: AgentOutputDelta[] = [];
      manager.events.on('agent:output', (delta: AgentOutputDelta) =>
        deltas.push(delta),
      );
      const flush = (data: string): void => {
        sdkControls.emitOutput(data);
        jest.advanceTimersByTime(250);
      };
      flush('turn starts');
      flush('still thinking');
      steerOpen = true;
      flush('tool started');
      flush('tool output');
      steerOpen = false;
      flush('tool ended');
      expect(deltas.map((delta) => delta.steerAvailable)).toEqual([
        false,
        undefined,
        true,
        undefined,
        false,
      ]);
    });

    it('never stamps steerAvailable for a handle without steer (D1)', async () => {
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const deltas: AgentOutputDelta[] = [];
      manager.events.on('agent:output', (delta: AgentOutputDelta) =>
        deltas.push(delta),
      );
      sdkControls.emitOutput('output');
      jest.advanceTimersByTime(250);
      expect(deltas).toHaveLength(1);
      expect(deltas[0]).not.toHaveProperty('steerAvailable');
    });

    it('sends a second agent:exited with the exit code once a stopped process really exits', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const exits: AgentProcessInfo[] = [];
      manager.events.on('agent:exited', (info: AgentProcessInfo) =>
        exits.push(info),
      );
      const stopped = manager.stop(result.agentId);
      jest.advanceTimersByTime(600);
      await stopped;
      expect(exits).toHaveLength(1);
      expect(exits[0]).toMatchObject({ status: 'stopped' });
      expect(exits[0].exitCode).toBeUndefined();
      sdkControls.resolve(1);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(5_000);
      expect(exits).toHaveLength(2);
      expect(exits[1]).toMatchObject({ status: 'stopped', exitCode: 1 });
    });

    it('flushes buffered output before signalling a stop', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const order: string[] = [];
      manager.events.on('agent:output', () => order.push('output'));
      laneCompletion.signal.mockImplementation(() => {
        order.push('completion');
        return Promise.resolve({
          delivered: false,
          reason: 'chat-runtime-unavailable',
        });
      });

      sdkControls.emitOutput('last words');
      const stopped = manager.stop(result.agentId);
      jest.advanceTimersByTime(600);
      await stopped;

      expect(order).toEqual(['output', 'completion']);
    });

    it('signals a normal completion with the terminal status', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(laneCompletion.signal).toHaveBeenCalledTimes(1);
      const [info, context] = laneCompletion.signal.mock.calls[0];
      expect(info).toMatchObject({
        agentId: result.agentId,
        status: 'completed',
        exitCode: 0,
      });
      expect(context).toEqual({
        reportsDelivered: 0,
        reportAttempts: 0,
        reportsFailed: 0,
        authMatched: false,
      });
    });

    it('signals a failure', async () => {
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      sdkControls.resolve(1);
      await Promise.resolve();
      await Promise.resolve();

      expect(laneCompletion.signal).toHaveBeenCalledTimes(1);
      expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
        status: 'failed',
        exitCode: 1,
      });
    });

    it('signals a stop', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      // `stop()` waits for the kill to settle, so pump the fake clock past
      // that window the way the `stop()` tests above do.
      const stopped = manager.stop(result.agentId);
      jest.advanceTimersByTime(600);
      await stopped;

      expect(laneCompletion.signal).toHaveBeenCalled();
      expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
        status: 'stopped',
      });
    });

    it('carries the declared deliverables onto the record', async () => {
      // The default fixture manifest supports only 'plan', which refuses
      // writes; give it a writable mode too so a declared deliverable can
      // resolve to something other than 'plan' by default.
      const base = sdkAdapter.capabilities();
      Object.assign(sdkAdapter, {
        capabilities: jest.fn().mockReturnValue({
          ...base,
          permissionModes: {
            ...base.permissionModes,
            'auto-edit': {
              state: 'supported',
              nativeMode: 'workspace-write',
              networkModes: ['allow'],
            },
          },
        }),
      });
      await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        taskFolder: '.ptah/specs/TASK_X',
        deliverables: ['report.md'],
      });

      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
        taskFolder: '.ptah/specs/TASK_X',
        deliverables: ['report.md'],
      });
    });

    it('counts a delivered report for the signal', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      manager.markReportDelivered(result.agentId);
      manager.markReportDelivered(result.agentId);
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(laneCompletion.signal.mock.calls[0][1]).toEqual({
        reportsDelivered: 2,
        reportAttempts: 0,
        reportsFailed: 0,
        authMatched: false,
      });
    });
  });

  // TASK_2026_857 B10c (Req 1): a CLI can print an API 429 and still exit 0.
  // The exit path reads the current turn's error segments for it, before the
  // output is discarded, and hands the result to the notifier as
  // `rateLimited`. It is not quota.
  describe('lane completion signal: provider failures', () => {
    const attachSegments = (
      controls: MockSdkHandleControls,
    ): ((segment: CliOutputSegment) => void) => {
      const callbacks: Array<(segment: CliOutputSegment) => void> = [];
      Object.assign(controls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          callbacks.push(cb);
        },
      });
      return (segment) => {
        for (const cb of callbacks) cb(segment);
      };
    };

    const spawnCodex = async (): Promise<string> =>
      (
        await manager.spawn({
          task: 'Task',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        })
      ).agentId;

    const contextOf = (call: number): Record<string, unknown> =>
      laneCompletion.signal.mock.calls[call][1] as Record<string, unknown>;

    const connectionRefused =
      'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)';

    const spawnPtahCli = async (): Promise<string> =>
      (
        await manager.spawn({
          task: 'Task',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
        })
      ).agentId;

    it('fails an exit-zero Ptah CLI turn with a structured refusal despite completion metadata', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnPtahCli();
      sdkControls.emitOutput(
        `[PtahCli] Session started (model: kimi-k2.7-code:cloud)\n${connectionRefused}\n[Completed: 0 input, 0 output, $0.0000, 179.7s, 1 turns]\n`,
      );
      emit({ type: 'error', content: 'API Error: Connection refused' });
      sdkControls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);

      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        exitCode: 0,
        failureKind: undefined,
        stopReason: undefined,
        stopWindowKind: undefined,
      });
      expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
        status: 'failed',
      });
      expect(contextOf(0)).toMatchObject({
        infrastructureMatched: true,
        toolCalls: 0,
      });
      expect(planLimits.recordCooldown).not.toHaveBeenCalled();
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      expect(planLimits.recordWindowEvidence).not.toHaveBeenCalled();
    });

    it('signals a structured provider transport error', async () => {
      const emit = attachSegments(sdkControls);
      await spawnPtahCli();
      emit({ type: 'error', content: 'API Error: Connection refused' });
      sdkControls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);

      expect(contextOf(0)).toMatchObject({
        infrastructureMatched: true,
        toolCalls: 0,
      });
    });

    it('preserves structured authentication evidence when exit-zero output also names a transport error', async () => {
      const emit = attachSegments(sdkControls);
      await spawnPtahCli();
      emit({ type: 'error', content: 'HTTP 401 Unauthorized' });
      emit({ type: 'error', content: connectionRefused });
      sdkControls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);

      expect(contextOf(0)).toMatchObject({
        authMatched: true,
        infrastructureMatched: true,
      });
    });

    it.each([
      'Delivered the report. It explains how the client handles ECONNREFUSED.',
      `> ${connectionRefused}`,
      `"${connectionRefused}"`,
      `${connectionRefused}\nContinuing with a different provider.\n`,
      `The delivered report quotes this output:\n${connectionRefused}`,
      'Shell error: connect ECONNREFUSED 127.0.0.1',
    ])('leaves other output alone on exit zero: %s', async (output) => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnPtahCli();
      sdkControls.emitOutput(output);
      emit({ type: 'text', content: output });
      sdkControls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);

      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');
      expect(contextOf(0)).not.toHaveProperty('infrastructureMatched');
    });

    it.each([0, 1])(
      'matches a system CLI transport error as the entire turn text on exit %i',
      async (code) => {
        const emit = attachSegments(sdkControls);
        await spawnCodex();
        emit({ type: 'info', content: 'Session started' });
        emit({ type: 'text', content: connectionRefused });
        emit({ type: 'info', content: 'Completed' });
        sdkControls.resolve(code);
        await jest.advanceTimersByTimeAsync(1);

        expect(contextOf(0)).toMatchObject({
          infrastructureMatched: true,
          toolCalls: 0,
        });
      },
    );

    it('ignores a provider-shaped error from a tool call', async () => {
      const emit = attachSegments(sdkControls);
      await spawnPtahCli();
      emit({
        type: 'tool-call',
        content: '',
        toolCallId: 'call-1',
        toolName: 'Bash',
      });
      emit({ type: 'error', content: connectionRefused });
      sdkControls.emitOutput(connectionRefused);
      sdkControls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);

      expect(contextOf(0)).toMatchObject({ toolCalls: 1 });
      expect(contextOf(0)).not.toHaveProperty('infrastructureMatched');
    });

    it('ignores a tool error segment even if the tool call itself was not reported', async () => {
      const emit = attachSegments(sdkControls);
      await spawnPtahCli();
      emit({ type: 'tool-result-error', content: connectionRefused });
      sdkControls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);

      expect(contextOf(0)).toMatchObject({ toolCalls: 0 });
      expect(contextOf(0)).not.toHaveProperty('infrastructureMatched');
    });

    it('clears the transport flag and stdout boundary on continuation', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const emit = attachSegments(controls);
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValueOnce(controls.handle);
      const agentId = await spawnPtahCli();
      emit({ type: 'error', content: connectionRefused });
      controls.emitOutput(connectionRefused);
      controls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(contextOf(0)).toMatchObject({ infrastructureMatched: true });

      await manager.continueConversation(agentId, 'Try again');
      controls.resolveContinue(0);
      await jest.advanceTimersByTimeAsync(1);

      expect(laneCompletion.signal).toHaveBeenCalledTimes(2);
      expect(contextOf(1)).not.toHaveProperty('infrastructureMatched');
    });

    it('flags an exit-0 turn whose error segment is the ptah-cli marker', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();

      emit({ type: 'error', content: PTAH_API_RATE_LIMIT_SEGMENT });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(contextOf(0)).toMatchObject({ rateLimited: true });
      const info = laneCompletion.signal.mock.calls[0][0] as AgentProcessInfo;
      expect(info.status).toBe('completed');
      expect(info.failureKind).toBeUndefined();
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      expect(planLimits.recordWindowEvidence).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        '[AgentProcessManager] Lane turn matched an API rate-limit wording',
        { agentId, cli: 'codex', exitCode: 0 },
      );
    });

    it('flags an exit-0 turn with a provider 429 wording in an error segment', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();

      emit({ type: 'error', content: 'API Error: Request rejected (429)' });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(contextOf(0)).toMatchObject({ rateLimited: true });
      expect(manager.getStatus(agentId)).toHaveProperty(
        'stopReason',
        'usage-limit',
      );
    });

    it('recognizes the recorded Kimi Code provider error wording on exit 0', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();
      emit({
        type: 'error',
        content:
          'API Error: Request rejected (429) · Kimi Code API rate limit exceeded.',
      });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(manager.getStatus(agentId)).toHaveProperty(
        'stopReason',
        'usage-limit',
      );
    });

    it('does not read stdout on exit 0', async () => {
      await spawnCodex();

      sdkControls.emitOutput('Summary: handled API Error: 429 retries\n');
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(contextOf(0)).not.toHaveProperty('rateLimited');
    });

    it('does not classify a successful turn mentioning 429.md or quota', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();
      emit({
        type: 'error',
        content: 'Read docs/429.md; the quota field is documented there.',
      });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(manager.getStatus(agentId)).toMatchObject({ status: 'completed' });
      expect(manager.getStatus(agentId)).toHaveProperty(
        'stopReason',
        undefined,
      );
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      expect(planLimits.recordWindowEvidence).not.toHaveBeenCalled();
    });

    it('does not classify a successful turn discussing rate limit guidance', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();
      emit({
        type: 'error',
        content: 'Review the rate limit guidance in docs before updating it.',
      });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(manager.getStatus(agentId)).toMatchObject({ status: 'completed' });
      expect(manager.getStatus(agentId)).toHaveProperty(
        'stopReason',
        undefined,
      );
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
    });

    it('ignores a tool error line about rate limit tests on exit 0', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();
      emit({
        type: 'error',
        content: 'rate limit exceeded in the test fixture',
      });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(manager.getStatus(agentId)).toHaveProperty(
        'stopReason',
        undefined,
      );
    });

    it('classifies a structured authentication error on exit 0', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();
      emit({ type: 'error', content: 'HTTP 401 Unauthorized' });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(manager.getStatus(agentId)).toHaveProperty('stopReason', 'auth');
    });

    it('surfaces an OpenCode session mismatch as a typed stop reason', async () => {
      const emit = attachSegments(sdkControls);
      const agentId = await spawnCodex();
      emit({
        type: 'error',
        content: 'session-mismatch: OpenCode resumed a different session',
      });
      sdkControls.resolve(1);
      await Promise.resolve();
      await Promise.resolve();
      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        stopReason: 'session-mismatch',
      });
    });

    it('flags a failed exit with a 429 rate wording in its tail', async () => {
      await spawnCodex();

      sdkControls.emitOutput('429 Too Many Requests from the API\n');
      sdkControls.resolve(1);
      await Promise.resolve();
      await Promise.resolve();

      expect(contextOf(0)).toMatchObject({ rateLimited: true });
      const info = laneCompletion.signal.mock.calls[0][0] as AgentProcessInfo;
      expect(info.status).toBe('failed');
      expect(info.failureKind).toBeUndefined();
    });

    it('sets the flag before the output buffer is discarded', async () => {
      const emit = attachSegments(sdkControls);
      await spawnCodex();
      const atDiscard: Array<Record<string, unknown> | undefined> = [];
      const original = outputBuffer.discard.bind(outputBuffer);
      jest.spyOn(outputBuffer, 'discard').mockImplementation((id: string) => {
        atDiscard.push(
          laneCompletion.signal.mock.calls[0]?.[1] as
            Record<string, unknown> | undefined,
        );
        original(id);
      });

      emit({ type: 'error', content: PTAH_API_RATE_LIMIT_SEGMENT });
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(atDiscard[0]).toMatchObject({ rateLimited: true });
    });

    it('does not let an earlier turn 429 taint a continuation turn', async () => {
      const continuable = createMockSdkHandle({ supportsContinuation: true });
      Object.assign(continuable.handle, { outcomeUsageIsTurnTotal: true });
      const emit = attachSegments(continuable);
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(continuable.handle);
      const agentId = await spawnCodex();

      emit({ type: 'error', content: PTAH_API_RATE_LIMIT_SEGMENT });
      emit({ type: 'info', content: 'Usage', usage: { inputTokens: 42 } });
      continuable.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(contextOf(0)).toMatchObject({ rateLimited: true });
      expect(contextOf(0)).toMatchObject({ usage: { inputTokens: 42 } });

      await manager.continueConversation(agentId, 'second turn');
      continuable.resolveContinue(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(laneCompletion.signal).toHaveBeenCalledTimes(2);
      expect(contextOf(1)).not.toHaveProperty('rateLimited');
      expect(contextOf(1)).not.toHaveProperty('usage');
    });

    it('flags a continuation turn that hits its own 429', async () => {
      const continuable = createMockSdkHandle({ supportsContinuation: true });
      const emit = attachSegments(continuable);
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(continuable.handle);
      const agentId = await spawnCodex();

      continuable.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(contextOf(0)).not.toHaveProperty('rateLimited');

      await manager.continueConversation(agentId, 'second turn');
      emit({ type: 'error', content: PTAH_API_RATE_LIMIT_SEGMENT });
      continuable.resolveContinue(0);
      await Promise.resolve();
      await Promise.resolve();

      expect(contextOf(1)).toMatchObject({ rateLimited: true });
    });

    it('does not carry an earlier turn auth match into a stopped continuation', async () => {
      const continuable = createMockSdkHandle({ supportsContinuation: true });
      const emit = attachSegments(continuable);
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(continuable.handle);
      const agentId = await spawnCodex();

      emit({ type: 'error', content: 'Error: invalid api key' });
      continuable.resolve(1);
      await Promise.resolve();
      await Promise.resolve();
      expect(contextOf(0)).toMatchObject({ authMatched: true });
      expect(manager.getStatus(agentId)).toHaveProperty('stopReason', 'auth');

      await manager.continueConversation(agentId, 'second turn');
      const stopped = manager.stop(agentId);
      jest.advanceTimersByTime(600);
      await stopped;

      expect(laneCompletion.signal).toHaveBeenCalledTimes(2);
      expect(contextOf(1)).toMatchObject({ authMatched: false });
    });
  });

  describe('handleExit for SDK agents', () => {
    it('should set status to completed on exit code 0', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      sdkControls.resolve(0);

      // Wait for promise resolution
      await Promise.resolve();
      await Promise.resolve();

      const status = manager.getStatus(result.agentId);
      expect(status).toHaveProperty('status', 'completed');
    });

    it('should set status to failed on exit code 1', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        parentSessionId: 'parent-session',
      });

      sdkControls.resolve(1);
      await Promise.resolve();
      await Promise.resolve();

      const status = manager.getStatus(result.agentId);
      expect(status).toHaveProperty('status', 'failed');
      expect(presentLaneFailure).toHaveBeenCalledWith(
        result.agentId,
        'parent-session',
        expect.any(Number),
      );
    });

    it('should set status to failed on SDK done promise rejection', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      sdkControls.reject(new Error('SDK crash'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      const status = manager.getStatus(result.agentId);
      expect(status).toHaveProperty('status', 'failed');
      expect(presentLaneFailure).toHaveBeenCalledTimes(1);
    });

    it('should not double-exit when timeout fires after SDK already resolved', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        timeout: 10000,
      });

      // SDK completes first
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      const statusAfterComplete = manager.getStatus(result.agentId);
      expect(statusAfterComplete).toHaveProperty('status', 'completed');

      // Then timeout fires (should be a no-op due to hasExited guard)
      jest.advanceTimersByTime(15000);
      await Promise.resolve();

      // Status should still be 'completed', not overridden by timeout
      const statusAfterTimeout = manager.getStatus(result.agentId);
      expect(statusAfterTimeout).toHaveProperty('status', 'completed');
    });
  });

  // TASK_2026_596 (Component 10; Decision 4 S3; Gate 2 G3).
  describe('plan limits at spawn and exit', () => {
    const owner = (
      providerId: string,
      identityKind: QuotaOwnerRef['identityKind'],
    ): QuotaOwnerRef => ({
      key: `${providerId}#${identityKind}:0123456789abcdef`,
      providerId,
      identityKind,
      label: 'Provider account',
    });
    const codexAccount = owner('openai-codex', 'account');
    const codexUnknown = owner('openai-codex', 'unknown');
    const antigravityStore = owner('antigravity', 'cli-store');
    const antigravityAccount = owner('antigravity', 'account');

    const spawnLane = async (
      cli:
        | 'codex'
        | 'copilot'
        | 'antigravity'
        | 'opencode'
        | 'grok'
        | 'kimi'
        | 'ptah-cli',
      model?: string,
    ): Promise<string> =>
      (
        await manager.spawn({
          task: 'Task',
          cli,
          model,
          workingDirectory: '/workspace/root',
        })
      ).agentId;

    const settle = async (): Promise<void> => {
      for (let i = 0; i < 3; i++) await Promise.resolve();
    };

    const copilotAccount = owner('copilot-cli', 'account');

    it.each(['iso', 'seconds', 'milliseconds', 'expired', 'missing'] as const)(
      'reports a transient Copilot 429 with a %s reset',
      async (format) => {
        const reset = Math.floor(Date.now() / 1000) * 1000 + 60_000;
        const resetValue = {
          iso: new Date(reset).toISOString(),
          seconds: reset / 1000,
          milliseconds: reset,
          expired: reset - 120_000,
          missing: undefined,
        }[format];
        const hasReset = format !== 'expired' && format !== 'missing';
        laneOwners.ownerForLane.mockReturnValue(copilotAccount);
        Object.assign(sdkControls.handle, {
          getPromptError: () => ({
            code: -32000,
            message: 'Synthetic provider failure',
            data: { status: 429, resetsAt: resetValue },
          }),
        });
        const agentId = await spawnLane('copilot');
        sdkControls.resolve(1);
        await settle();
        expect(manager.getStatus(agentId)).toMatchObject({
          status: 'failed',
          stopReason: 'usage-limit',
          failureKind: undefined,
          stopResetAt: hasReset ? reset : undefined,
        });
        expect(laneCompletion.signal).toHaveBeenCalledWith(
          expect.objectContaining({ agentId }),
          expect.objectContaining({ rateLimited: true }),
        );
        if (hasReset) {
          expect(planLimits.recordCooldown).toHaveBeenCalledWith(
            copilotAccount,
            {
              observedAt: expect.any(Number),
              until: reset,
            },
          );
        } else {
          expect(planLimits.recordCooldown).not.toHaveBeenCalled();
        }
        expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      },
    );

    it('files Copilot quota against the run when the production owner is unknown', async () => {
      const ownerSource: LaneOwnerSource = {
        ownerForCodexApiHome: jest.fn(),
        codexApiSpendOwnerKey: jest.fn(),
        ownerForCodexHome: jest.fn(),
        resolveCodexHomeOwner: jest.fn(),
        ownerForCliStore: jest.fn(),
        ownerForOpenCode: jest.fn(),
        ownerForAntigravity: jest.fn(),
        ownerForClaudeAccount: jest.fn(),
        resolveClaudeCliOwner: jest.fn(),
        ownerForPtahCli: jest.fn(),
      };
      const resolver = new LaneOwnerResolver(logger, ownerSource);
      const unknown = resolver.ownerForLane('copilot');
      if (!unknown) throw new Error('Expected an unknown Copilot owner');
      laneOwners.ownerForLane.mockImplementation((cli, model) =>
        cli === 'copilot' ? resolver.ownerForLane(cli, model) : undefined,
      );
      Object.assign(sdkControls.handle, {
        getPromptError: () => ({
          code: -32000,
          message: 'Synthetic provider failure',
          data: { code: 'quota_exhausted' },
        }),
      });
      const agentId = await spawnLane('copilot');
      sdkControls.resolve(1);
      await settle();
      expect(manager.getStatus(agentId)).toMatchObject({ quotaOwner: unknown });
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'copilot-cli',
          identityKind: 'unknown',
          key: expect.not.stringMatching(unknown.key),
        }),
        expect.objectContaining({ source: 'error-derived' }),
      );
    });

    it('records explicit Copilot quota exhaustion without a reset', async () => {
      laneOwners.ownerForLane.mockReturnValue(copilotAccount);
      Object.assign(sdkControls.handle, {
        getPromptError: () => ({
          code: -32000,
          message: 'Synthetic provider failure',
          data: { status: 429, code: 'quota_exhausted' },
        }),
      });
      const agentId = await spawnLane('copilot');
      sdkControls.resolve(1);
      await settle();
      expect(manager.getStatus(agentId)).toMatchObject({
        failureKind: 'quota',
        stopReason: 'usage-limit',
        stopResetAt: undefined,
      });
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
        copilotAccount,
        {
          observedAt: expect.any(Number),
          source: 'error-derived',
        },
      );
      expect(planLimits.recordCooldown).not.toHaveBeenCalled();
    });

    it('does not record conversation text mentioning 429 when a Copilot turn fails', async () => {
      laneOwners.ownerForLane.mockReturnValue(copilotAccount);
      const agentId = await spawnLane('copilot');
      sdkControls.emitOutput(
        'The downstream API returned HTTP 429 Too Many Requests.\n',
      );
      sdkControls.resolve(1);
      await settle();
      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        stopReason: undefined,
      });
      expect(planLimits.recordCooldown).not.toHaveBeenCalled();
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
    });

    it.each([0, 1])(
      'keeps API exit %i out of the plan ledger and ignores owner upgrades',
      async (code) => {
        const api = owner('codex-api', 'unknown');
        laneOwners.ownerForLane.mockReturnValue(api);
        Object.assign(sdkControls.handle, { providerId: 'codex-api' });
        const { agentId } = await manager.spawn({
          cli: 'codex-api',
          task: 'review',
          workingDirectory: '/workspace/root',
        });
        expect(manager.getStatus(agentId)).toMatchObject({
          providerId: 'codex-api',
          quotaOwner: api,
        });
        expect(manager.recordQuotaOwner(agentId, codexAccount)).toBe(false);
        if (code)
          sdkControls.emitOutput(
            "You've hit your usage limit. Upgrade to Pro or try again at 5:05 PM.\n",
          );
        sdkControls.resolve(code);
        await settle();
        expect(laneOwners.rememberLaneOwner).not.toHaveBeenCalled();
        expect(laneOwners.ownerForLane).toHaveBeenCalledTimes(1);
        for (const method of Object.values(planLimits))
          expect(method).not.toHaveBeenCalled();
      },
    );

    it.each(['codex-api', 'openai-codex'])(
      'projects confirmed %s to the lane owner',
      async (providerId) => {
        Object.assign(sdkControls.handle, { providerId });
        const expected =
          providerId === 'codex-api'
            ? owner('codex-api', 'unknown')
            : codexAccount;
        laneOwners.ownerForLane.mockReturnValue(expected);
        const agentId = await spawnLane('codex', 'gpt-test');
        expect(manager.getStatus(agentId)).toMatchObject({
          quotaOwner: expected,
        });
        if (providerId === 'codex-api') {
          expect(laneOwners.ownerForLane).toHaveBeenCalledWith(
            'codex',
            'gpt-test',
            'codex-api',
          );
          expect(manager.getStatus(agentId)).toMatchObject({ providerId });
          sdkControls.resolve(0);
          await settle();
          expect(laneOwners.ownerForLane).toHaveBeenCalledTimes(1);
          expect(laneOwners.rememberLaneOwner).not.toHaveBeenCalled();
        } else {
          expect(laneOwners.ownerForLane).toHaveBeenCalledWith(
            'codex',
            'gpt-test',
          );
        }
      },
    );

    it('records the lane owner at spawn and announces it on agent:spawned', async () => {
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      const spawned = jest.fn();
      manager.events.on('agent:spawned', spawned);

      const agentId = await spawnLane('codex', 'claude-sonnet-4-5');

      expect(laneOwners.ownerForLane).toHaveBeenCalledWith(
        'codex',
        'claude-sonnet-4-5',
      );
      expect(laneOwners.rememberLaneOwner).toHaveBeenCalledWith(
        { cli: 'codex', ptahCliId: undefined },
        codexAccount,
      );
      expect(manager.getStatus(agentId)).toHaveProperty(
        'quotaOwner',
        codexAccount,
      );
      // D3: a Claude id on a non-ptah-cli CLI keeps its full model id.
      expect(spawned.mock.calls[0][0]).toMatchObject({
        quotaOwner: codexAccount,
        modelScope: 'claude-sonnet-4-5',
      });
    });

    it('scopes each CLI: ptah-cli keeps Claude families, others keep the full id (D3)', async () => {
      // Six lanes live at once here; the default cap of the mock config is 3.
      setupVscodeConfig({ maxConcurrentAgents: 10 });
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      const codexGpt = await spawnLane('codex', 'gpt-5-sonnet-x');
      const antigravityClaude = await spawnLane(
        'antigravity',
        'Claude-Sonnet-4.5 ',
      );
      const ptahCliClaude = await spawnLane('ptah-cli', 'claude-sonnet-4-5');
      const ptahCliOther = await spawnLane('ptah-cli', 'Qwen3-Coder ');
      // No model on a Codex lane leaves the CLI to choose.
      const defaultId = await spawnLane('codex');
      const emptyId = await spawnLane('opencode');

      expect(manager.getStatus(codexGpt)).toHaveProperty(
        'modelScope',
        'gpt-5-sonnet-x',
      );
      expect(manager.getStatus(antigravityClaude)).toHaveProperty(
        'modelScope',
        'claude-sonnet-4.5',
      );
      expect(manager.getStatus(ptahCliClaude)).toHaveProperty(
        'modelScope',
        'sonnet',
      );
      expect(manager.getStatus(ptahCliOther)).toHaveProperty(
        'modelScope',
        'qwen3-coder',
      );
      expect(manager.getStatus(defaultId)).toHaveProperty('modelScope', null);
      expect(manager.getStatus(emptyId)).toHaveProperty('modelScope', null);
    });

    it('does not classify a quota notice quoted in successful output', async () => {
      let emit: ((segment: CliOutputSegment) => void) | undefined;
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          emit = cb;
        },
      });
      laneOwners.ownerForLane.mockReturnValue(antigravityAccount);
      const agentId = await spawnLane('antigravity', 'claude-opus-5-5-medium');
      emit?.({
        type: 'text',
        content:
          'The log said: Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 123h0m0s.',
      });
      sdkControls.resolve(0);
      await settle();
      expect(manager.getStatus(agentId)).toMatchObject({ status: 'completed' });
      expect(manager.getStatus(agentId)).toMatchObject({
        failureKind: undefined,
      });
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
    });

    it('records an exit-zero Antigravity quota message for its model pool', async () => {
      let emit: ((segment: CliOutputSegment) => void) | undefined;
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          emit = cb;
        },
      });
      laneOwners.ownerForLane.mockReturnValue(antigravityAccount);
      const agentId = await spawnLane('antigravity', 'claude-opus-5-5-medium');
      emit?.({
        type: 'text',
        content:
          '\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 123h26m56s.\n',
      });
      sdkControls.resolve(0);
      await settle();
      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        failureKind: 'quota',
        stopReason: 'usage-limit',
        stopResetAt: expect.any(Number),
      });
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
        antigravityAccount,
        expect.objectContaining({
          modelScope: 'antigravity/claude-gpt',
          resetsAt: expect.any(Number),
        }),
      );
    });

    it('classifies a quota failure from the output tail and files owner evidence (F35)', async () => {
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      const agentId = await spawnLane('codex');

      sdkControls.emitOutput(
        "You've hit your usage limit. Upgrade to Pro or try again at 5:05 PM.\n",
      );
      sdkControls.resolve(1);
      await settle();

      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        failureKind: 'quota',
        stopReason: 'usage-limit',
        stopResetAt: expect.any(Number),
      });
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
        codexAccount,
        expect.objectContaining({
          source: 'error-derived',
          resetSource: 'error-derived',
          resetsAt: expect.any(Number),
        }),
      );
      expect(planLimits.recordWindowEvidence).not.toHaveBeenCalled();
      expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
        failureKind: 'quota',
      });
    });

    it('classifies generic HTTP 402 usage exhaustion without claiming a plan window', async () => {
      const agentId = await spawnLane('codex');
      sdkControls.emitOutput('HTTP 402: usage balance exhausted\n');
      sdkControls.resolve(1);
      await settle();
      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        stopReason: 'usage-limit',
      });
      expect(manager.findAgentInfo(agentId)?.stopResetAt).toBeUndefined();
    });

    it('marks a Kimi 5-hour quota failure as usage-limit on the five-hour window', async () => {
      const kimiStore = owner('kimi', 'cli-store');
      laneOwners.ownerForLane.mockReturnValue(kimiStore);
      let emit: ((segment: CliOutputSegment) => void) | undefined;
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          emit = cb;
        },
      });
      const agentId = await spawnLane('kimi');

      // The error segment the ACP runtime emits from the failed wire turn.
      emit?.({
        type: 'error',
        content:
          "429 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.",
      });
      sdkControls.resolve(1);
      await settle();

      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        failureKind: 'quota',
        stopReason: 'usage-limit',
        stopWindowKind: 'five_hour',
        stopResetAt: undefined,
      });
      expect(planLimits.recordWindowEvidence).toHaveBeenCalledWith(
        kimiStore,
        expect.objectContaining({
          key: 'five_hour',
          kind: 'five_hour',
          exhaustion: expect.objectContaining({ source: 'error-derived' }),
        }),
      );
      expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
        failureKind: 'quota',
        stopReason: 'usage-limit',
      });
    });

    it('leaves a Kimi turn failure without quota wording a plain failure', async () => {
      laneOwners.ownerForLane.mockReturnValue(owner('kimi', 'cli-store'));
      const agentId = await spawnLane('kimi');

      sdkControls.emitOutput('Error: connection reset by peer\n');
      sdkControls.resolve(1);
      await settle();

      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        failureKind: undefined,
        stopReason: undefined,
      });
      expect(planLimits.recordWindowEvidence).not.toHaveBeenCalled();
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
    });

    it('marks an exit-zero structured quota stop without a wording match as quota (Grok caveat)', async () => {
      let emit: ((segment: CliOutputSegment) => void) | undefined;
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          emit = cb;
        },
      });
      const agentId = await spawnLane('grok');

      // A 402-shaped provider error: `usageMatched`, but the Grok wordings do
      // not claim it and a 402 is no transient rate limit either.
      emit?.({ type: 'error', content: 'API Error: Request rejected (402)' });
      sdkControls.resolve(0);
      await settle();

      expect(manager.getStatus(agentId)).toMatchObject({
        failureKind: 'quota',
        stopReason: 'usage-limit',
      });
      expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject({
        failureKind: 'quota',
        stopReason: 'usage-limit',
      });
    });

    it('keeps a transient exit-zero 429 free of a failure kind', async () => {
      let emit: ((segment: CliOutputSegment) => void) | undefined;
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          emit = cb;
        },
      });
      const agentId = await spawnLane('grok');

      emit?.({ type: 'error', content: 'API Error: Request rejected (429)' });
      sdkControls.resolve(0);
      await settle();

      expect(manager.getStatus(agentId)).toMatchObject({
        failureKind: undefined,
        stopReason: 'usage-limit',
      });
    });

    it('does not read a 429-shaped structured line without rate-limit wording as quota (M4)', async () => {
      let emit: ((segment: CliOutputSegment) => void) | undefined;
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          emit = cb;
        },
      });
      const agentId = await spawnLane('grok');

      emit?.({ type: 'error', content: 'HTTP 429 usage metering is busy' });
      sdkControls.resolve(0);
      await settle();

      expect(manager.getStatus(agentId)).toMatchObject({
        failureKind: undefined,
      });
    });

    it('uses a known limit ledger reset when the rate-limit error has no reset text', async () => {
      const reset = Date.now() + 60_000;
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      planLimits.snapshotFor.mockReturnValue({
        owner: codexAccount,
        windows: [],
        ownerEvidence: [],
        cooldown: { until: reset, observedAt: Date.now() },
      });
      const agentId = await spawnLane('codex');
      sdkControls.emitOutput('HTTP 429 Too Many Requests\n');
      sdkControls.resolve(1);
      await settle();
      expect(manager.getStatus(agentId)).toMatchObject({
        stopReason: 'usage-limit',
        stopResetAt: reset,
      });
      expect(planLimits.snapshotFor).toHaveBeenCalledWith(codexAccount.key);
    });

    it('classifies from an error segment the adapter emitted', async () => {
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];
      Object.assign(sdkControls.handle, {
        onSegment: (cb: (segment: CliOutputSegment) => void) => {
          segmentCallbacks.push(cb);
        },
      });
      const agentId = await spawnLane('codex');

      for (const cb of segmentCallbacks) {
        cb({ type: 'error', content: 'Codex usage limit reached.' });
      }
      sdkControls.resolve(1);
      await settle();

      expect(manager.getStatus(agentId)).toHaveProperty('failureKind', 'quota');
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledTimes(1);
    });

    it('leaves a non-quota failure a plain failure with no ledger write', async () => {
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      const agentId = await spawnLane('codex');

      sdkControls.emitOutput('Error: request timed out after 60000ms\n');
      sdkControls.resolve(1);
      await settle();

      const status = manager.getStatus(agentId) as AgentProcessInfo;
      expect(status.status).toBe('failed');
      expect(status.failureKind).toBeUndefined();
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      expect(planLimits.recordWindowEvidence).not.toHaveBeenCalled();
      expect(planLimits.recordSuccess).not.toHaveBeenCalled();
    });

    it('keeps the exit handling intact when the ledger write throws', async () => {
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      planLimits.recordOwnerEvidence.mockImplementation(() => {
        throw new Error('storage down');
      });
      const exited = jest.fn();
      manager.events.on('agent:exited', exited);
      const agentId = await spawnLane('codex');

      sdkControls.emitOutput('usage limit reached\n');
      sdkControls.resolve(1);
      await settle();
      jest.advanceTimersByTime(5000);

      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        failureKind: 'quota',
      });
      expect(laneCompletion.signal).toHaveBeenCalledTimes(1);
      expect(exited).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentProcessManager] Plan-limit ledger write failed',
        expect.objectContaining({ agentId, errorName: 'Error' }),
      );
    });

    it('contains a throwing ledger snapshot read during a pool failure', async () => {
      laneOwners.ownerForLane.mockReturnValue(antigravityStore);
      planLimits.snapshotFor.mockImplementation(() => {
        throw new Error('storage down');
      });
      const exited = jest.fn();
      manager.events.on('agent:exited', exited);
      const agentId = await spawnLane('antigravity', 'gemini-2.5-pro');

      sdkControls.emitOutput('RESOURCE_EXHAUSTED: quota exceeded');
      sdkControls.resolve(1);
      await settle();
      jest.advanceTimersByTime(5000);

      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'failed',
        failureKind: 'quota',
      });
      expect(exited).toHaveBeenCalledTimes(1);
      expect(planLimits.snapshotFor).toHaveBeenCalledTimes(2);
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentProcessManager] Plan-limit ledger read failed',
        expect.objectContaining({ agentId, errorName: 'Error' }),
      );
    });

    describe('Grok weekly limit', () => {
      const weeklyError =
        '[Grok] Grok is rate limited: Weekly usage limit reached. It resets in 1 day.: Buy credits to keep going now, or upgrade your plan for more weekly usage.';

      it.each([0, 1])(
        'records a weekly stop and owner-ledger window from stdout on exit %i',
        async (code) => {
          const grokStore = owner('grok', 'cli-store');
          laneOwners.ownerForLane.mockReturnValue(grokStore);
          const agentId = await spawnLane('grok');

          sdkControls.emitOutput(weeklyError);
          sdkControls.resolve(code);
          await settle();

          const expected = {
            status: 'failed',
            failureKind: 'quota',
            stopReason: 'usage-limit',
            stopWindowKind: 'weekly',
            stopResetAt: undefined,
          };
          expect(manager.getStatus(agentId)).toMatchObject(expected);
          expect(laneCompletion.signal.mock.calls[0][0]).toMatchObject(
            expected,
          );
          expect(planLimits.recordWindowEvidence).toHaveBeenCalledWith(
            grokStore,
            expect.objectContaining({
              key: 'weekly',
              kind: 'weekly',
              exhaustion: expect.objectContaining({ source: 'error-derived' }),
            }),
          );
          expect(planLimits.recordCooldown).not.toHaveBeenCalled();
        },
      );

      it.each(['grok', 'kimi'] as const)(
        'only accepts the structured weekly error for the Grok adapter (%s)',
        async (cli) => {
          let emit: ((segment: CliOutputSegment) => void) | undefined;
          Object.assign(sdkControls.handle, {
            onSegment: (callback: (segment: CliOutputSegment) => void) => {
              emit = callback;
            },
          });
          const agentId = await spawnLane(cli);
          emit?.({ type: 'error', content: weeklyError });
          sdkControls.resolve(0);
          await settle();

          expect(manager.getStatus(agentId)).toHaveProperty(
            'stopWindowKind',
            cli === 'grok' ? 'weekly' : undefined,
          );
        },
      );
    });

    it('files a Grok free-usage hit under the Grok CLI store owner', async () => {
      const grokStore = owner('grok', 'cli-store');
      laneOwners.ownerForLane.mockImplementation((cli) =>
        cli === 'grok' ? grokStore : undefined,
      );
      const agentId = await spawnLane('grok');

      sdkControls.emitOutput('error: subscription:free-usage-exhausted\n');
      sdkControls.resolve(1);
      await settle();

      expect(manager.getStatus(agentId)).toMatchObject({
        failureKind: 'quota',
      });
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
        grokStore,
        expect.objectContaining({ source: 'error-derived' }),
      );
    });

    it('files an OpenCode free-tier hit under the OpenCode store, not the Go subscription', async () => {
      const goStore = owner('opencode-go', 'cli-store');
      const openCodeStore = owner('opencode', 'cli-store');
      laneOwners.ownerForLane.mockImplementation((_cli, model) =>
        model === 'opencode/' ? openCodeStore : goStore,
      );
      const agentId = await spawnLane('opencode', 'opencode-go/kimi-k2');

      sdkControls.emitOutput('Error: Free usage exceeded\n');
      sdkControls.resolve(1);
      await settle();

      expect(laneOwners.ownerForLane).toHaveBeenCalledWith(
        'opencode',
        'opencode-go/kimi-k2',
      );
      expect(manager.getStatus(agentId)).toHaveProperty('quotaOwner', goStore);
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
        openCodeStore,
        expect.anything(),
      );
      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalledWith(
        goStore,
        expect.anything(),
      );
    });

    it.each([
      [
        'error-derived',
        'RESOURCE_EXHAUSTED: quota exceeded, reset after 1h',
        60,
      ],
      ['provider-api', 'RESOURCE_EXHAUSTED: quota exceeded', 30],
      ['estimated', 'RESOURCE_EXHAUSTED: quota exceeded', 15],
    ] as const)(
      'records a pool failure with a %s reset',
      async (resetSource, error, minutes) => {
        laneOwners.ownerForLane.mockReturnValue(antigravityStore);
        const agentId = await spawnLane('antigravity', 'gemini-2.5-pro');
        const observedAt = Date.now();
        const reading = {
          key: 'weekly',
          kind: 'weekly',
          label: 'Weekly',
          modelScope: 'antigravity/gemini',
          observedAt,
          resetsAt: observedAt + 30 * 60_000,
          resetSource: 'provider-api',
        };
        planLimits.snapshotFor.mockReturnValue({
          windows: [
            ...(resetSource === 'estimated' ? [] : [reading]),
            { ...reading, modelScope: 'antigravity/claude-gpt' },
          ],
          ownerEvidence: [],
        });

        sdkControls.emitOutput(error);
        sdkControls.resolve(1);
        await settle();

        expect(manager.getStatus(agentId)).toHaveProperty(
          'failureKind',
          'quota',
        );
        expect(planLimits.recordOwnerEvidence).toHaveBeenCalledTimes(1);
        expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
          antigravityStore,
          {
            observedAt,
            source: 'error-derived',
            modelScope: 'antigravity/gemini',
            resetsAt: observedAt + minutes * 60_000,
            resetSource,
          },
        );
        expect(planLimits.recordWindowEvidence).not.toHaveBeenCalled();
        if (resetSource !== 'error-derived') {
          expect(planLimits.snapshotFor).toHaveBeenCalledWith(
            antigravityStore.key,
          );
        }
      },
    );

    it('records an antigravity completion as a plan-billed success on its pool', async () => {
      laneOwners.ownerForLane.mockReturnValue(antigravityStore);
      await spawnLane('antigravity', 'Claude-Sonnet-4.5');

      sdkControls.resolve(0);
      await settle();

      expect(planLimits.recordSuccess).toHaveBeenCalledWith({
        ownerKey: antigravityStore.key,
        modelScopes: [
          'claude-sonnet-4.5',
          'antigravity/claude-gpt',
          'claude-gpt',
        ],
        billing: 'plan',
        observedAt: expect.any(Number),
      });
    });

    it('records success for delivered system CLI prose ending with a quoted transport error', async () => {
      let emit: ((segment: CliOutputSegment) => void) | undefined;
      Object.assign(sdkControls.handle, {
        onSegment: (callback: (segment: CliOutputSegment) => void) => {
          emit = callback;
        },
      });
      laneOwners.ownerForLane.mockReturnValue(codexAccount);
      const agentId = await spawnLane('codex');
      const prose =
        'Delivered the report with this example:\nAPI Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)';
      sdkControls.emitOutput(prose);
      emit?.({ type: 'text', content: prose });
      sdkControls.resolve(0);
      await settle();

      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');
      expect(laneCompletion.signal.mock.calls[0][1]).not.toHaveProperty(
        'infrastructureMatched',
      );
      expect(planLimits.recordSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ ownerKey: codexAccount.key }),
      );
    });

    it.each([
      ['codex', codexAccount],
      ['opencode', owner('opencode', 'cli-store')],
    ] as const)(
      'records a %s completion with unknown billing, which clears nothing (F65)',
      async (cli, laneOwner) => {
        laneOwners.ownerForLane.mockReturnValue(laneOwner);
        await spawnLane(cli);

        sdkControls.resolve(0);
        await settle();

        expect(planLimits.recordSuccess).toHaveBeenCalledWith(
          expect.objectContaining({
            ownerKey: laneOwner.key,
            billing: 'unknown',
          }),
        );
      },
    );

    it('skips the S3 success for an unknown owner (F65)', async () => {
      laneOwners.ownerForLane.mockReturnValue(owner('antigravity', 'unknown'));
      await spawnLane('antigravity');

      sdkControls.resolve(0);
      await settle();

      expect(planLimits.recordSuccess).not.toHaveBeenCalled();
    });

    it('skips every ledger write for a lane with no owner', async () => {
      await spawnLane('codex');

      sdkControls.emitOutput('usage limit reached\n');
      sdkControls.resolve(1);
      await settle();

      expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      expect(planLimits.recordSuccess).not.toHaveBeenCalled();
    });

    it('upgrades an unknown owner at exit and files the evidence under the known one', async () => {
      laneOwners.ownerForLane
        .mockReturnValueOnce(codexUnknown)
        .mockReturnValueOnce(codexAccount);
      const agentId = await spawnLane('codex');

      sdkControls.emitOutput('usage limit reached\n');
      sdkControls.resolve(1);
      await settle();

      expect(manager.getStatus(agentId)).toHaveProperty(
        'quotaOwner',
        codexAccount,
      );
      expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
        codexAccount,
        expect.anything(),
      );
    });

    it('keeps the launch store of an Antigravity lane at exit; the exit payload and success use the store key', async () => {
      laneOwners.ownerForLane
        .mockReturnValueOnce(antigravityStore)
        .mockReturnValueOnce(antigravityAccount);
      const exited = jest.fn();
      manager.events.on('agent:exited', exited);
      await spawnLane('antigravity');

      sdkControls.resolve(0);
      await settle();
      jest.advanceTimersByTime(5000);

      expect(planLimits.recordSuccess).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerKey: antigravityStore.key,
          billing: 'plan',
        }),
      );
      expect(exited.mock.calls[0][0]).toMatchObject({
        quotaOwner: antigravityStore,
      });
    });

    describe('stop window kind and reset provenance', () => {
      const stopFields = (agentId: string) => {
        const info = manager.findAgentInfo(agentId);
        return {
          stopReason: info?.stopReason,
          stopResetAt: info?.stopResetAt,
          stopWindowKind: info?.stopWindowKind,
          stopResetSource: info?.stopResetSource,
        };
      };

      it('marks a Codex "try again at" reset as parsed, with no window kind', async () => {
        laneOwners.ownerForLane.mockReturnValue(codexAccount);
        const agentId = await spawnLane('codex');

        sdkControls.emitOutput(
          "You've hit your usage limit. Upgrade to Pro or try again at 5:05 PM.\n",
        );
        sdkControls.resolve(1);
        await settle();

        expect(stopFields(agentId)).toEqual({
          stopReason: 'usage-limit',
          stopResetAt: expect.any(Number),
          stopWindowKind: undefined,
          stopResetSource: 'error-derived',
        });
      });

      it('rounds a fractional-second parsed reset to integer milliseconds', async () => {
        laneOwners.ownerForLane.mockReturnValue(antigravityAccount);
        const agentId = await spawnLane(
          'antigravity',
          'claude-opus-5-5-medium',
        );

        sdkControls.emitOutput(
          '\n⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 1h2m3.1234s.\n',
        );
        sdkControls.resolve(1);
        await settle();

        const fields = stopFields(agentId);
        expect(fields.stopReason).toBe('usage-limit');
        expect(fields.stopResetSource).toBe('error-derived');
        expect(typeof fields.stopResetAt).toBe('number');
        expect(Number.isInteger(fields.stopResetAt)).toBe(true);
      });

      it('marks a reset that only the ledger supplied as ledger-sourced', async () => {
        const reset = Date.now() + 60_000;
        laneOwners.ownerForLane.mockReturnValue(codexAccount);
        planLimits.snapshotFor.mockReturnValue({
          owner: codexAccount,
          windows: [],
          ownerEvidence: [],
          cooldown: { until: reset, observedAt: Date.now() },
        });
        const agentId = await spawnLane('codex');

        sdkControls.emitOutput('HTTP 429 Too Many Requests\n');
        sdkControls.resolve(1);
        await settle();

        expect(stopFields(agentId)).toEqual({
          stopReason: 'usage-limit',
          stopResetAt: reset,
          stopWindowKind: undefined,
          stopResetSource: 'ledger',
        });
      });

      it.each([
        ['opencode', 'Error: Free usage exceeded for this model\n'],
        [
          'grok',
          'You’ve reached your free Grok Build usage limit for now. Get SuperGrok for much higher limits, or try again later: https://grok.com/supergrok?referrer=grok-build\n',
        ],
      ] as const)(
        'stamps neither field on a %s quota hit',
        async (cli, text) => {
          laneOwners.ownerForLane.mockReturnValue(owner(cli, 'cli-store'));
          const agentId = await spawnLane(cli);

          sdkControls.emitOutput(text);
          sdkControls.resolve(1);
          await settle();

          expect(stopFields(agentId)).toEqual({
            stopReason: 'usage-limit',
            stopResetAt: undefined,
            stopWindowKind: undefined,
            stopResetSource: undefined,
          });
          expect(manager.getStatus(agentId)).toHaveProperty(
            'failureKind',
            'quota',
          );
        },
      );

      it('stamps no provenance on a session-mismatch exit that also matched a limit', async () => {
        const callbacks: Array<(segment: CliOutputSegment) => void> = [];
        Object.assign(sdkControls.handle, {
          onSegment: (cb: (segment: CliOutputSegment) => void) => {
            callbacks.push(cb);
          },
        });
        laneOwners.ownerForLane.mockReturnValue(owner('anthropic', 'account'));
        const agentId = await spawnLane('ptah-cli');

        for (const cb of callbacks) {
          cb({
            type: 'error',
            content: 'session-mismatch: OpenCode resumed a different session',
          });
        }
        sdkControls.emitOutput('Weekly limit reached ∙ resets 5pm\n');
        sdkControls.resolve(1);
        await settle();

        const fields = stopFields(agentId);
        expect(fields.stopReason).toBe('session-mismatch');
        expect(fields.stopResetSource).toBeUndefined();
        expect(fields.stopWindowKind).toBeUndefined();
      });

      it('clears both fields when the conversation continues', async () => {
        const continuable = createMockSdkHandle({ supportsContinuation: true });
        const { agentId } = await manager.spawnFromSdkHandle(
          continuable.handle,
          {
            task: 'Task',
            cli: 'ptah-cli',
            workingDirectory: '/workspace/root',
            ptahCliName: 'Lane',
            ptahCliId: 'ptah-cli-1',
            expectsMcp: false,
          },
        );
        manager.recordQuotaOwner(agentId, owner('anthropic', 'account'));
        continuable.emitOutput('Weekly limit reached ∙ resets 5pm\n');
        continuable.resolve(1);
        await settle();
        expect(stopFields(agentId)).toMatchObject({
          stopReason: 'usage-limit',
          stopResetSource: 'error-derived',
          stopWindowKind: 'weekly',
        });

        await manager.continueConversation(agentId, 'second turn');

        expect(stopFields(agentId)).toEqual({
          stopReason: undefined,
          stopResetAt: undefined,
          stopWindowKind: undefined,
          stopResetSource: undefined,
        });
      });
    });

    describe('ptah-cli lanes are classified by their owner provider', () => {
      const spawnPtahCliLane = async (
        laneOwner?: QuotaOwnerRef,
      ): Promise<string> => {
        const { agentId } = await manager.spawnFromSdkHandle(
          sdkControls.handle,
          {
            task: 'Task',
            cli: 'ptah-cli',
            workingDirectory: '/workspace/root',
            ptahCliName: 'Lane',
            ptahCliId: 'ptah-cli-1',
            expectsMcp: false,
          },
        );
        if (laneOwner) manager.recordQuotaOwner(agentId, laneOwner);
        return agentId;
      };
      const RATE_LIMIT_429 =
        'API Error: 429 Too Many Requests {"type":"rate_limit_error"}\n';

      it('does not read an Anthropic lane 429 as quota', async () => {
        const anthropic = owner('anthropic', 'account');
        const agentId = await spawnPtahCliLane(anthropic);

        sdkControls.emitOutput(RATE_LIMIT_429);
        sdkControls.resolve(1);
        await settle();

        const status = manager.getStatus(agentId) as AgentProcessInfo;
        expect(status.status).toBe('failed');
        expect(status.failureKind).toBeUndefined();
        expect(planLimits.recordOwnerEvidence).not.toHaveBeenCalled();
      });

      it('does not read a 429 as quota while the provider is unknown', async () => {
        const agentId = await spawnPtahCliLane();

        sdkControls.emitOutput(RATE_LIMIT_429);
        sdkControls.resolve(1);
        await settle();

        expect(manager.getStatus(agentId)).not.toHaveProperty(
          'failureKind',
          'quota',
        );
      });

      it('still reads the Ollama 429 wording on an ollama-cloud lane (F38)', async () => {
        const ollama = owner('ollama-cloud', 'credential');
        const agentId = await spawnPtahCliLane(ollama);

        sdkControls.emitOutput('status 429: Too Many Requests\n');
        sdkControls.resolve(1);
        await settle();

        expect(manager.getStatus(agentId)).toMatchObject({
          status: 'failed',
          failureKind: 'quota',
        });
        expect(planLimits.recordOwnerEvidence).toHaveBeenCalledWith(
          ollama,
          expect.objectContaining({ source: 'error-derived' }),
        );
      });

      it('reads the Claude wording on an Anthropic lane', async () => {
        const anthropic = owner('anthropic', 'account');
        const agentId = await spawnPtahCliLane(anthropic);

        sdkControls.emitOutput('5-hour limit reached ∙ resets 2am\n');
        sdkControls.resolve(1);
        await settle();

        expect(manager.getStatus(agentId)).toHaveProperty(
          'failureKind',
          'quota',
        );
        expect(planLimits.recordWindowEvidence).toHaveBeenCalledWith(
          anthropic,
          expect.objectContaining({ key: 'five_hour' }),
        );
      });

      it('stamps the weekly window kind and a parsed reset on a Claude weekly stop', async () => {
        const anthropic = owner('anthropic', 'account');
        const agentId = await spawnPtahCliLane(anthropic);

        sdkControls.emitOutput('Weekly limit reached ∙ resets 5pm\n');
        sdkControls.resolve(1);
        await settle();

        expect(manager.getStatus(agentId)).toMatchObject({
          stopReason: 'usage-limit',
          stopResetAt: expect.any(Number),
          stopWindowKind: 'weekly',
          stopResetSource: 'error-derived',
        });
      });
    });

    describe('recordQuotaOwner()', () => {
      it('upgrades unknown to known and announces it for immediate persistence', async () => {
        laneOwners.ownerForLane.mockReturnValue(codexUnknown);
        const announced = jest.fn();
        manager.events.on('agent:quota-owner', announced);
        const agentId = await spawnLane('codex');

        expect(manager.recordQuotaOwner(agentId, codexAccount)).toBe(true);

        expect(manager.getStatus(agentId)).toHaveProperty(
          'quotaOwner',
          codexAccount,
        );
        expect(announced).toHaveBeenCalledTimes(1);
        expect(announced.mock.calls[0][0]).toMatchObject({
          agentId,
          status: 'running',
          quotaOwner: codexAccount,
        });
        expect(laneOwners.rememberLaneOwner).toHaveBeenLastCalledWith(
          { cli: 'codex', ptahCliId: undefined },
          codexAccount,
        );
      });

      it('never overwrites a known owner', async () => {
        laneOwners.ownerForLane.mockReturnValue(codexAccount);
        const announced = jest.fn();
        manager.events.on('agent:quota-owner', announced);
        const agentId = await spawnLane('codex');
        const other = {
          ...codexAccount,
          key: 'openai-codex#account:ffffffffffffffff',
        };

        expect(manager.recordQuotaOwner(agentId, other)).toBe(false);

        expect(manager.getStatus(agentId)).toHaveProperty(
          'quotaOwner',
          codexAccount,
        );
        expect(announced).not.toHaveBeenCalled();
      });

      it('does not replace an unknown owner with another unknown one', async () => {
        laneOwners.ownerForLane.mockReturnValue(codexUnknown);
        const agentId = await spawnLane('codex');

        expect(
          manager.recordQuotaOwner(agentId, {
            ...codexUnknown,
            key: 'openai-codex#unknown:ffffffffffffffff',
          }),
        ).toBe(false);
      });

      it('returns false for an id it does not track', () => {
        expect(manager.recordQuotaOwner('missing', codexAccount)).toBe(false);
      });

      it('carries an owner recorded during the exit grace delay onto agent:exited', async () => {
        laneOwners.ownerForLane.mockReturnValue(codexUnknown);
        const exited = jest.fn();
        manager.events.on('agent:exited', exited);
        const agentId = await spawnLane('codex');

        sdkControls.resolve(0);
        await settle();
        // At exit the lookup still answered unknown; the account arrives late.
        manager.recordQuotaOwner(agentId, codexAccount);
        jest.advanceTimersByTime(5000);

        expect(exited.mock.calls[0][0]).toMatchObject({
          quotaOwner: codexAccount,
        });
      });
    });
  });

  describe('sendToAgent() — one row per capability shape', () => {
    /** Spawn an agent whose handle is exactly the one under test. */
    const spawnWithHandle = async (handle: SdkHandle): Promise<string> => {
      Object.assign(handle, { getSessionId: () => 'thread-message-test' });
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(handle);
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      return result.agentId;
    };

    /** Let the exit handling for a settled turn run to completion. */
    const settle = async (): Promise<void> => {
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(3100);
      await Promise.resolve();
    };

    const piRequest = {
      cli: 'codex' as const,
      task: 'inspect',
      permission: 'plan' as const,
      parentSessionId: 'owner',
      parentLevel: 'ask' as const,
    };
    const preview = async () => {
      workspaceProvider.getWorkspaceRoot.mockReturnValue(process.cwd());
      workspaceProvider.getWorkspaceFolders.mockReturnValue([process.cwd()]);
      return manager.previewPiLane('owner', {
        action: 'spawn',
        cli: 'codex',
        permission: 'plan',
        instruction: 'inspect',
      });
    };

    it('launches with the approved model, role, files and deliverables and rejects drift', async () => {
      await preview();
      const manifest = sdkAdapter.capabilities();
      sdkAdapter.capabilities.mockReturnValue({
        ...manifest,
        permissionModes: {
          ...manifest.permissionModes,
          'auto-edit': {
            state: 'supported',
            nativeMode: 'auto-edit',
            networkModes: ['allow'],
          },
        },
      });
      const options = {
        role: 'reviewer',
        files: ['input.ts'],
        deliverables: ['review.md'],
        model: 'gpt-5',
        taskFolder: 'reviews',
        timeout: 60000,
      };
      const card = await manager.previewPiLane('owner', {
        action: 'spawn',
        cli: 'codex',
        instruction: 'inspect',
        permission: 'auto-edit',
        ...options,
      });
      expect(card.options).toEqual(options);
      expect(Object.isFrozen(card.options)).toBe(true);
      expect(Object.isFrozen(card.options?.files)).toBe(true);
      const roleDefinition = {
        name: 'reviewer',
        description: 'Review',
        body: 'Check',
        sourcePath: '/roles/reviewer.md',
        bytes: 5,
      };
      const request = {
        ...piRequest,
        permission: 'auto-edit' as const,
        ...options,
        roleDefinition,
      };
      const context = {
        ownerId: 'owner',
        chatMode: 'ask' as const,
        check: jest.fn(),
        card,
      };
      await expect(
        AgentSpawnEnvironment.withPiCall(context, () =>
          manager.spawn({ ...request, timeout: 123 }),
        ),
      ).rejects.toThrow('options changed');
      getMcpPort.mockImplementationOnce(() => {
        options.files.push('extra');
        return null;
      });
      await expect(
        AgentSpawnEnvironment.withPiCall(context, () => manager.spawn(request)),
      ).rejects.toThrow('options changed');
      options.files.pop();
      expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
      await AgentSpawnEnvironment.withPiCall(context, () =>
        manager.spawn(request),
      );
      expect(sdkAdapter.runSdk).toHaveBeenCalledWith(
        expect.objectContaining({
          model: options.model,
          role: roleDefinition,
          files: options.files,
          deliverables: options.deliverables,
        }),
      );
    });

    it('pins an omitted folder through a symlink and resumes in an allowed sibling worktree', async () => {
      const base = mkdtempSync(tmpdir() + '/pi-lane-');
      try {
        const link = base + '/link';
        const worktree = base + '/worktree';
        mkdirSync(worktree);
        symlinkSync(worktree, link);
        workspaceProvider.getWorkspaceRoot.mockReturnValue(link);
        workspaceProvider.getWorkspaceFolders.mockReturnValue([link]);
        const card = await manager.previewPiLane('owner', {
          action: 'spawn',
          cli: 'codex',
          permission: 'plan',
          instruction: 'inspect',
        });
        expect(card.folder).toBe(worktree);
        jest
          .mocked(fsPromises.realpath)
          .mockResolvedValueOnce(worktree)
          .mockResolvedValueOnce(worktree);
        Object.assign(sdkControls.handle, {
          getSessionId: () => 'owned-thread',
        });
        const context = {
          ownerId: 'owner',
          chatMode: 'ask' as const,
          check: jest.fn(),
          card,
        };
        const observed: unknown[] = [];
        manager.events.on('agent:spawned', () =>
          observed.push(AgentSpawnEnvironment.piCall),
        );
        manager.events.on('agent:exited', () =>
          observed.push(AgentSpawnEnvironment.piCall),
        );
        await AgentSpawnEnvironment.withPiCall(context, () =>
          manager.spawn(piRequest),
        );
        expect(sdkAdapter.runSdk).toHaveBeenCalledWith(
          expect.objectContaining({ workingDirectory: worktree }),
        );
        sdkControls.resolve(0);
        await settle();
        expect(observed).toEqual([undefined, undefined]);
        workspaceProvider.getWorkspaceRoot.mockReturnValue(process.cwd());
        workspaceProvider.getWorkspaceFolders.mockReturnValue([process.cwd()]);
        trustedWorktrees.push(worktree);
        const resume = await manager.previewPiLane('owner', {
          action: 'resume',
          targetId: 'owned-thread',
          instruction: 'inspect',
        });
        await AgentSpawnEnvironment.withPiCall(
          { ...context, card: resume },
          () =>
            manager.spawn({ ...piRequest, resumeSessionId: 'owned-thread' }),
        );
        expect(sdkAdapter.runSdk).toHaveBeenLastCalledWith(
          expect.objectContaining({
            workingDirectory: worktree,
            resumeSessionId: 'owned-thread',
          }),
        );
      } finally {
        trustedWorktrees.length = 0;
        rmSync(base, { recursive: true, force: true });
      }
    });

    it('reports a missing Pi folder without its path', async () => {
      await expect(
        manager.previewPiLane('owner', {
          action: 'spawn',
          cli: 'codex',
          permission: 'plan',
          instruction: 'inspect',
          folder: '/missing/private/lane',
        }),
      ).rejects.toMatchObject({
        name: 'PiLaneFolderError',
        message: 'Pi lane folder does not exist or is unavailable',
      });
    });

    it('switches from check to lease during the memory wait', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 3 });
      process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '10';
      try {
        await spawnWithHandle(sdkControls.handle);
        const card = await preview();
        process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '1';
        const check = jest.fn();
        const lease = jest.fn();
        const { pending, ticket } = AgentSpawnEnvironment.withPiCall(
          { ownerId: 'owner', chatMode: 'ask', card, check, lease },
          () => {
            const ticket = manager.beginSpawn(piRequest);
            manager.markSpawnReplied(ticket);
            return { ticket, pending: manager.executeSpawn(ticket, piRequest) };
          },
        );
        expect(manager.getStatus(ticket.agentId)).toMatchObject({
          waitingForMemory: true,
        });
        expect(lease).not.toHaveBeenCalled();
        check.mockImplementation(() => {
          throw new Error('turn ended');
        });
        process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '10';
        await jest.advanceTimersByTimeAsync(1000);
        await expect(pending).resolves.toMatchObject({ status: 'running' });
        expect(lease).toHaveBeenCalled();
      } finally {
        delete process.env['PTAH_VERIFY_FAKE_FREE_GB'];
      }
    });

    it.each([
      'normal end',
      'user stopped the turn',
      'permission mode changed',
      'chat closed',
    ])(
      'checks the lease for a queued start and message after %s',
      async (reason) => {
        const controls = createMockSdkHandle({ supportsContinuation: true });
        const agentId = await spawnWithHandle(controls.handle);
        const card = await preview();
        const tracked = manager.getMessageRoutableAgent(agentId);
        if (!tracked) throw new Error('Missing lane');
        Object.assign(tracked.info, {
          parentSessionId: 'owner',
          workingDirectory: card.folder,
          effectivePolicy: { permission: 'plan', network: 'allow' },
        });
        const messageCard = await manager.previewPiLane('owner', {
          action: 'message',
          targetId: agentId,
          instruction: 'review',
        });
        const check = jest.fn();
        const lease = jest.fn(() => {
          if (reason !== 'normal end')
            throw Object.assign(new Error(reason), {
              name: 'PiLaneLeaseError',
            });
        });
        const context = {
          ownerId: 'owner',
          chatMode: 'ask' as const,
          card,
          check,
          lease,
        };
        const ticket = AgentSpawnEnvironment.withPiCall(context, () =>
          manager.beginSpawn(piRequest),
        );
        manager.markSpawnReplied(ticket);
        const receipt = await AgentSpawnEnvironment.withPiCall(
          { ...context, card: messageCard },
          () => manager.sendToAgent(agentId, 'review', 'queue', 'pi-receipt'),
        );
        expect(receipt.mode).toBe('queue-next-turn');
        expect(lease).not.toHaveBeenCalled();
        check.mockImplementation(() => {
          throw new Error('turn ended');
        });
        controls.resolve(0);
        await settle();
        if (reason === 'normal end') {
          await expect(
            manager.executeSpawn(ticket, piRequest),
          ).resolves.toMatchObject({ status: 'running' });
          expect(controls.continueMessages).toEqual(['review']);
        } else {
          await expect(manager.executeSpawn(ticket, piRequest)).rejects.toThrow(
            reason,
          );
          expect(manager.getStatus(ticket.agentId)).toMatchObject({
            status: 'failed',
            lastError: reason,
          });
          expect(controls.continueMessages).toEqual([]);
          expect(
            manager.getAgentMessageStatus(agentId, 'pi-receipt'),
          ).toMatchObject({
            status: 'failed',
            lastError: expect.stringContaining(reason),
          });
        }
        expect(lease).toHaveBeenCalled();
      },
    );
    it('does not deliver a queued message after its cancellation', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);
      const card = await preview();
      const tracked = manager.getMessageRoutableAgent(agentId);
      if (!tracked) throw new Error('Missing lane');
      Object.assign(tracked.info, {
        parentSessionId: 'owner',
        workingDirectory: card.folder,
        effectivePolicy: { permission: 'plan', network: 'allow' },
      });
      const messageCard = await manager.previewPiLane('owner', {
        action: 'message',
        targetId: agentId,
        instruction: 'review',
      });
      const receipt = await AgentSpawnEnvironment.withPiCall(
        {
          ownerId: 'owner',
          chatMode: 'ask',
          card: messageCard,
          check: jest.fn(),
          lease: jest.fn(),
        },
        () => manager.sendToAgent(agentId, 'review', 'queue'),
      );
      if (!receipt.messageId) throw new Error('Expected a queued message');
      expect(
        manager.cancelPendingAgentMessage(agentId, receipt.messageId),
      ).toBe(true);
      controls.resolve(0);
      await settle();
      expect(controls.continueMessages).toEqual([]);
      expect(manager.getAgentMessageStatus(agentId, receipt.messageId)).toEqual(
        { status: 'failed', reason: 'cancelled' },
      );
    });
    it('binds a fresh configured lane admission to its exact configuration', async () => {
      Object.assign(manager, {
        configuredLanes: {
          loadConfigs: () => [
            {
              id: 'configured',
              enabled: true,
              name: 'Fixture',
              providerId: 'anthropic-api',
              updatedAt: 1,
            },
          ],
        },
      });
      const folder = process.cwd();
      const card = await manager.previewPiLane('owner', {
        action: 'spawn',
        ptahCliId: 'configured',
        instruction: piRequest.task,
        folder,
        permission: 'auto-edit',
        network: 'allow',
      });
      expect(card).toMatchObject({
        target: 'ptah-cli',
        targetId: 'configured',
        folder,
        effectiveMode: 'auto-edit',
        configuredAgent: {
          name: 'Fixture',
          providerId: 'anthropic-api',
          updatedAt: 1,
          credentialSource: 'instance',
          model: 'agent default',
          modelTier: 'sonnet',
        },
        proposedMode: 'auto-edit',
        instruction: piRequest.task,
        network: true,
      });
      AgentSpawnEnvironment.withPiCall(
        { ownerId: 'owner', chatMode: 'ask', card, check: jest.fn() },
        () => {
          const req = {
            ...piRequest,
            cli: 'ptah-cli',
            workingDirectory: folder,
            permission: 'auto-edit',
          } as const;
          expect(() =>
            manager.beginSpawn({ ...req, ptahCliId: 'changed' }),
          ).toThrow(/approval/);
          expect(
            manager.beginSpawn({ ...req, ptahCliId: 'configured' }),
          ).toHaveProperty('agentId');
        },
      );
    });

    it('refuses a configured target during preview before looking up a system adapter', async () => {
      await expect(
        manager.previewPiLane('owner', {
          action: 'spawn',
          cli: 'copilot',
          ptahCliId: 'configured-agent',
          instruction: 'review',
          permission: 'plan',
        }),
      ).rejects.toThrow('Use a cli lane from ptah_agent_list');
      expect(cliDetection.getAdapter).not.toHaveBeenCalled();
    });

    it.each(['codex', 'copilot'] as const)(
      'starts, messages and resumes an approved %s lane',
      async (cli) => {
        Object.assign(sdkAdapter, { name: cli });
        cliDetection.getDetection.mockResolvedValue({
          cli,
          installed: true,
          path: '/fake/' + cli,
          messagingMode: 'queue',
        });
        const folder = process.cwd();
        workspaceProvider.getWorkspaceRoot.mockReturnValue(folder);
        workspaceProvider.getWorkspaceFolders.mockReturnValue([folder]);
        const request = {
          cli,
          task: 'inspect',
          permission: 'plan' as const,
          workingDirectory: folder,
          parentSessionId: 'owner',
          parentLevel: 'ask' as const,
        };
        const card = await manager.previewPiLane('owner', {
          action: 'spawn',
          cli,
          folder,
          instruction: request.task,
          permission: request.permission,
        });
        const controls = createMockSdkHandle({ supportsContinuation: true });
        Object.assign(controls.handle, { getSessionId: () => 'pi-thread' });
        sdkAdapter.runSdk.mockResolvedValue(controls.handle);
        let valid = true;
        const check = jest.fn(() => {
          if (!valid) throw new Error('Gate revision changed');
        });
        const context = {
          ownerId: 'owner',
          chatMode: 'ask' as const,
          card,
          check,
        };
        const stale = AgentSpawnEnvironment.withPiCall(context, () =>
          manager.beginSpawn(request),
        );
        valid = false;
        await expect(manager.executeSpawn(stale, request)).rejects.toThrow(
          'Gate revision changed',
        );
        expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
        valid = true;
        const ticket = AgentSpawnEnvironment.withPiCall(context, () =>
          manager.beginSpawn(request),
        );
        expect(AgentSpawnEnvironment.piCall).toBeUndefined();
        check.mockClear();
        const result = await manager.executeSpawn(ticket, request);
        expect(check).toHaveBeenCalled();
        expect(sdkAdapter.runSdk).toHaveBeenCalledWith(
          expect.objectContaining({
            workingDirectory: card.folder,
            permission: card.effectiveMode,
            network: 'allow',
          }),
        );
        expect(manager.getStatus(result.agentId)).toMatchObject({
          parentSessionId: 'owner',
          effectivePolicy: { permission: 'plan', network: 'allow' },
        });
        const messageCard = await manager.previewPiLane('owner', {
          action: 'message',
          targetId: result.agentId,
          instruction: 'review the result',
        });
        const queued = await AgentSpawnEnvironment.withPiCall(
          { ...context, card: messageCard },
          () => manager.sendToAgent(result.agentId, messageCard.instruction),
        );
        expect(queued.mode).toBe('queue-next-turn');
        controls.resolve(0);
        await settle();
        expect(controls.continueMessages).toEqual([messageCard.instruction]);
        controls.resolveContinue(0);
        await settle();

        const resume = {
          action: 'resume' as const,
          targetId: 'pi-thread',
          instruction: 'continue',
        };
        await expect(manager.previewPiLane('other', resume)).rejects.toThrow();
        resumeGate.evaluate.mockResolvedValueOnce({
          decision: 'fresh',
          reason: 'stale',
        });
        await expect(manager.previewPiLane('owner', resume)).rejects.toThrow(
          'new spawn is needed',
        );
        const resumeCard = await manager.previewPiLane('owner', resume);
        resumeGate.evaluate.mockResolvedValueOnce({
          decision: 'fresh',
          reason: 'stale',
        });
        await expect(
          AgentSpawnEnvironment.withPiCall(
            {
              ownerId: 'owner',
              chatMode: 'ask',
              card: resumeCard,
              check: jest.fn(),
            },
            () =>
              manager.spawn({
                ...request,
                task: 'continue',
                resumeSessionId: 'pi-thread',
              }),
          ),
        ).rejects.toThrow();
        expect(sdkAdapter.runSdk).toHaveBeenCalledTimes(1);
        const approvedResume = await manager.previewPiLane('owner', resume);
        await AgentSpawnEnvironment.withPiCall(
          { ...context, card: approvedResume },
          () =>
            manager.spawn({
              ...request,
              task: approvedResume.instruction,
              resumeSessionId: resume.targetId,
            }),
        );
        expect(sdkAdapter.runSdk).toHaveBeenCalledTimes(2);
        expect(sdkAdapter.runSdk).toHaveBeenLastCalledWith(
          expect.objectContaining({
            resumeSessionId: approvedResume.targetId,
            workingDirectory: approvedResume.folder,
            permission: approvedResume.effectiveMode,
            network: 'allow',
          }),
        );
      },
    );

    it.each(['copilot', 'codex'] as const)(
      'refuses a replaced %s adapter immediately before launch',
      async (cli) => {
        Object.assign(sdkAdapter, { name: cli });
        const folder = process.cwd();
        workspaceProvider.getWorkspaceRoot.mockReturnValue(folder);
        workspaceProvider.getWorkspaceFolders.mockReturnValue([folder]);
        const card = await manager.previewPiLane('owner', {
          action: 'spawn',
          cli,
          instruction: 'inspect',
          permission: 'plan',
          folder,
        });
        const replacement = { ...sdkAdapter, runSdk: jest.fn() };
        getMcpPort.mockImplementationOnce(() => {
          cliDetection.getAdapter.mockReturnValue(replacement);
          return null;
        });
        await expect(
          AgentSpawnEnvironment.withPiCall(
            {
              ownerId: 'owner',
              chatMode: 'ask',
              card,
              check: jest.fn(),
            },
            () =>
              manager.spawn({
                cli,
                parentSessionId: 'owner',
                parentLevel: 'ask',
                permission: 'plan',
                workingDirectory: folder,
                task: card.instruction,
              }),
          ),
        ).rejects.toThrow('Pi adapter launch parameters changed');
        expect(sdkAdapter.runSdk).not.toHaveBeenCalled();
        expect(replacement.runSdk).not.toHaveBeenCalled();
      },
    );

    it('refuses a queued Pi message when its policy changes before delivery', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);
      const tracked = manager.getMessageRoutableAgent(agentId);
      if (!tracked) throw new Error('Expected tracked lane');
      const folder = process.cwd();
      Object.assign(tracked.info, {
        parentSessionId: 'owner',
        workingDirectory: folder,
        effectivePolicy: { permission: 'auto-edit', network: 'allow' },
      });
      const result = await AgentSpawnEnvironment.withPiCall(
        {
          ownerId: 'owner',
          chatMode: 'ask',
          check: jest.fn(),
          card: {
            action: 'message',
            targetId: agentId,
            target: 'codex',
            folder,
            effectiveMode: 'auto-edit',
            network: true,
            instruction: 'review',
            separateLaneSpending: true,
          },
        },
        () => manager.sendToAgent(agentId, 'review'),
      );
      expect(result.mode).toBe('queue-next-turn');
      Object.assign(tracked.info, {
        effectivePolicy: { permission: 'yolo', network: 'allow' },
      });
      controls.resolve(0);
      await settle();
      expect(controls.continueMessages).toEqual([]);
    });

    it('steers when the live handle owns a steer channel', async () => {
      const steerSpy = jest.fn();
      const controls = createMockSdkHandle({ supportsContinuation: true });
      (controls.handle as { steer?: (message: string) => void }).steer =
        steerSpy;

      const agentId = await spawnWithHandle(controls.handle);
      const outcome = await manager.sendToAgent(
        agentId,
        'also handle errors',
        'steer',
      );

      expect(outcome.mode).toBe('steer');
      expect(steerSpy).toHaveBeenCalledWith('also handle errors');

      controls.resolve(0);
    });

    it('interrupts, waits for the turn to settle, then resumes', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const interrupt = jest.fn(async () => {
        // A real interrupt ends the current run: its `done` settles, which is
        // what moves the record out of `running`.
        controls.resolve(1);
      });
      Object.assign(controls.handle, {
        supportsInterrupt: () => true,
        interrupt,
      });

      const agentId = await spawnWithHandle(controls.handle);
      const outcome = await manager.sendToAgent(
        agentId,
        'change direction',
        'now',
        undefined,
        true,
      );

      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(outcome.mode).toBe('interrupt-resume');
      // The resume really happened on the same handle, and it did NOT come back
      // as `busy` — that is the whole point of currentTurnDone.
      expect(controls.continueCallCount()).toBe(1);
      expect(controls.continueMessages).toEqual(['change direction']);
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'running');
    });

    it('reports unsupported (not interrupt-resume) when interrupt rejects', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      Object.assign(controls.handle, {
        supportsInterrupt: () => true,
        interrupt: jest.fn().mockRejectedValue(new Error('cancel failed')),
      });

      const agentId = await spawnWithHandle(controls.handle);
      const outcome = await manager.sendToAgent(
        agentId,
        'change direction',
        'now',
        undefined,
        true,
      );

      expect(outcome.mode).toBe('unsupported');
      expect(outcome.detail).toContain('operation failed');
      expect(outcome.detail).not.toContain('cancel failed');
      expect(controls.continueCallCount()).toBe(0);

      controls.resolve(0);
    });

    it('queues a message for a continuation-only agent mid-turn and flushes it on exit', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);

      const outcome = await manager.sendToAgent(agentId, 'next turn please');

      expect(outcome.mode).toBe('queue-next-turn');
      expect(controls.continueCallCount()).toBe(0);

      controls.resolve(0);
      await settle();

      expect(controls.continueCallCount()).toBe(1);
      expect(controls.continueMessages).toEqual(['next turn please']);
    });

    it('starts a new turn immediately for a completed-but-alive agent', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);

      controls.resolve(0);
      await settle();
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');

      const outcome = await manager.sendToAgent(agentId, 'a brand new turn');

      expect(outcome.mode).toBe('start-turn');
      expect(outcome.detail).toMatch(/new turn/i);
      expect(controls.continueMessages).toEqual(['a brand new turn']);
    });

    it('prepends a held budget warning to one later parent message', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);
      controls.resolve(0);
      await settle();
      const tracked = manager.getMessageRoutableAgent(agentId);
      if (!tracked) throw new Error('Expected tracked lane');
      Object.assign(tracked, {
        heldBudgetWarning: 'Budget warning: finish work.',
      });

      await manager.sendToAgent(agentId, 'first message');
      expect(controls.continueMessages).toEqual([
        'Budget warning: finish work.\n\nfirst message',
      ]);
      expect(logger.info).toHaveBeenCalledWith(
        '[LaneBudgetTelemetry] Held budget warning delivered with parent message',
        { agentId, mode: 'start-turn' },
      );
      controls.resolveContinue(0);
      await settle();
      await manager.sendToAgent(agentId, 'second message');
      expect(controls.continueMessages[1]).toBe('second message');
    });

    it('sends the parent no completion for a completed raw /command turn, and one for the next real turn', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);
      controls.resolve(0);
      await settle();
      const afterSpawnTurn = laneCompletion.signal.mock.calls.length;

      await manager.sendToAgent(
        agentId,
        '/context',
        'queue',
        undefined,
        false,
        { rawBody: '/context', noSteer: true },
      );
      controls.resolveContinue(0);
      await settle();
      expect(laneCompletion.signal.mock.calls.length).toBe(afterSpawnTurn);

      await manager.sendToAgent(
        agentId,
        '[Ptah message m2 from the user]\n\nnow do the work',
        'queue',
        undefined,
        false,
        { rawBody: 'now do the work' },
      );
      controls.resolveContinue(0);
      await settle();
      expect(laneCompletion.signal.mock.calls.length).toBe(afterSpawnTurn + 1);
    });

    it('keeps a held budget warning off a raw /command and sends it with the next message (D6)', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);
      controls.resolve(0);
      await settle();
      const tracked = manager.getMessageRoutableAgent(agentId);
      if (!tracked) throw new Error('Expected tracked lane');
      Object.assign(tracked, {
        heldBudgetWarning: 'Budget warning: finish work.',
      });

      await manager.sendToAgent(
        agentId,
        '/skill-design-principles',
        'queue',
        undefined,
        false,
        { rawBody: '/skill-design-principles', noSteer: true },
      );
      expect(controls.continueMessages).toEqual(['/skill-design-principles']);
      controls.resolveContinue(0);
      await settle();
      await manager.sendToAgent(agentId, 'next message');
      expect(controls.continueMessages[1]).toBe(
        'Budget warning: finish work.\n\nnext message',
      );
    });

    it('refuses with unsupported when the handle offers no mechanism at all', async () => {
      const capabilities = sdkAdapter.capabilities();
      sdkAdapter.capabilities.mockReturnValue({
        ...capabilities,
        messaging: {
          ...capabilities.messaging,
          steer: { state: 'unsupported' },
          interrupt: { state: 'unsupported' },
          continuation: { state: 'unsupported' },
          resume: { state: 'unsupported' },
        },
      });
      const agentId = await spawnWithHandle(sdkControls.handle);

      const outcome = await manager.sendToAgent(agentId, 'anything');

      expect(outcome.mode).toBe('unsupported');
      expect(outcome.detail).toContain('codex');
      expect(outcome.detail).toMatch(/[Nn]othing was delivered/);

      sdkControls.resolve(0);
    });

    it('refuses over the pending-queue cap instead of dropping the message', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);

      for (let i = 0; i < 8; i++) {
        const queued = await manager.sendToAgent(agentId, `message ${i}`);
        expect(queued.mode).toBe('queue-next-turn');
      }

      const refused = await manager.sendToAgent(agentId, 'one too many');

      expect(refused.mode).toBe('unsupported');
      expect(refused.detail).toContain('8');

      // The refused message was never queued: the first flush delivers the
      // oldest accepted one, not the rejected one.
      controls.resolve(0);
      await settle();
      expect(controls.continueMessages).toEqual(['message 0']);
    });

    it('throws not_found for an id this host holds no record of', async () => {
      await expect(
        manager.sendToAgent('missing-agent', 'hi'),
      ).rejects.toMatchObject({ code: 'not_found' });
    });

    it('throws restored for a record rebuilt from persisted session state', async () => {
      const restoredId = 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff';
      manager.restoreAgents(
        [
          {
            cliSessionId: 'sess-1',
            cli: 'codex',
            agentId: restoredId as unknown as CliSessionReference['agentId'],
            task: 'old work',
            startedAt: new Date().toISOString(),
            status: 'completed',
          },
        ],
        '/workspace/root',
      );

      await expect(manager.sendToAgent(restoredId, 'hi')).rejects.toMatchObject(
        { code: 'restored' },
      );
    });

    it('throws not_running, naming the status, for a finished agent with no continuation', async () => {
      const agentId = await spawnWithHandle(sdkControls.handle);
      sdkControls.resolve(0);
      await settle();

      await expect(manager.sendToAgent(agentId, 'hi')).rejects.toMatchObject({
        code: 'not_running',
        message: expect.stringContaining('status: completed'),
      });
    });

    it('logs the selected mode with the agent id and the CLI', async () => {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      const agentId = await spawnWithHandle(controls.handle);

      await manager.sendToAgent(agentId, 'next turn please');

      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Message routed'),
        expect.objectContaining({
          agentId,
          cli: 'codex',
          mode: 'queue-next-turn',
        }),
      );

      controls.resolve(0);
    });
  });

  describe('disposeAll() with SDK agents', () => {
    it('should stop all running SDK agents', async () => {
      await manager.spawn({
        task: 'Task 1',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      const abortSpy = jest.spyOn(sdkControls.abortController, 'abort');

      const disposePromise = manager.disposeAll();

      // The abort should trigger the SDK to resolve
      sdkControls.resolve(1);
      // agents. Advance past it so the awaited timeout actually fires.
      jest.advanceTimersByTime(600);
      await Promise.resolve();

      await disposePromise;

      expect(abortSpy).toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('agents disposed'),
      );
    });
  });

  describe('concurrent limit includes SDK agents', () => {
    it('should count SDK agents towards the concurrent limit', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 1 });

      // First SDK agent spawns successfully
      await manager.spawn({
        task: 'Task 1',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      // Second spawn should fail due to concurrent limit
      await expect(
        manager.spawn({
          task: 'Task 2',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        }),
      ).rejects.toThrow(/Maximum concurrent agent limit/);
    });

    it('should allow new spawn after SDK agent completes', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 1 });

      // First SDK agent
      await manager.spawn({
        task: 'Task 1',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      // Complete it
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      // Create a new SDK handle for the second spawn
      const sdkControls2 = createMockSdkHandle();
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(sdkControls2.handle);

      // Second spawn should succeed now
      const result2 = await manager.spawn({
        task: 'Task 2',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      expect(result2.status).toBe('running');
      sdkControls2.resolve(0);
    });
  });

  describe('getPreferredCli() auto-detect', () => {
    it('should auto-detect codex when no preference is set', async () => {
      setupVscodeConfig({ preferredAgentOrder: [] });

      const result = await manager.spawn({
        task: 'Task without explicit CLI',
        workingDirectory: '/workspace/root',
      });

      // Since our mock detection returns codex as installed, it should be chosen
      expect(result.cli).toBe('codex');
    });

    // Regression: the system-CLI allowlist used to be a hard-coded
    // ['codex','copilot','cursor'] triple, so every other system CLI was
    // silently skipped when preferred and the manager fell through to
    // auto-detect. It now derives from SYSTEM_CLI_TYPES, and so does this
    // list: every CLI except the three covered above, so the next adapter is
    // included automatically. The mocked detection reports every CLI installed.
    it.each(
      SYSTEM_CLI_TYPES.filter(
        (cli) => cli !== 'codex' && cli !== 'copilot' && cli !== 'cursor',
      ),
    )('honours %s as a preferred CLI', async (cli) => {
      setupVscodeConfig({ preferredAgentOrder: [cli] });
      if (cli === 'codex-api')
        Object.assign(sdkControls.handle, { providerId: cli });

      const result = await manager.spawn({
        task: 'Task without explicit CLI',
        workingDirectory: '/workspace/root',
      });

      expect(result.cli).toBe(cli);
    });

    it('skips a preferred CLI that is disabled', async () => {
      setupVscodeConfig({
        preferredAgentOrder: ['antigravity'],
        disabledClis: ['antigravity'],
      });

      const result = await manager.spawn({
        task: 'Task without explicit CLI',
        workingDirectory: '/workspace/root',
      });

      // Falls through to auto-detect, which the mock reports as codex.
      expect(result.cli).toBe('codex');
    });
  });

  describe('continueConversation()', () => {
    let continuableControls: MockSdkHandleControls;

    const spawnContinuable = async (
      prepareContinuation?: SdkHandle['prepareContinuation'],
    ): Promise<string> => {
      continuableControls = createMockSdkHandle({ supportsContinuation: true });
      if (prepareContinuation) {
        Object.assign(continuableControls.handle, { prepareContinuation });
      }
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(
        continuableControls.handle,
      );
      const result = await manager.spawn({
        task: 'Initial task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      return result.agentId;
    };

    const completeTurn1 = async (): Promise<void> => {
      continuableControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(3100);
      await Promise.resolve();
    };

    it('throws not_found for an unknown agent', async () => {
      await expect(
        manager.continueConversation('missing-agent', 'hello'),
      ).rejects.toMatchObject({ code: 'not_found' });
    });

    it('throws unsupported when the handle does not support continuation', async () => {
      const result = await manager.spawn({
        task: 'No continuation',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      await expect(
        manager.continueConversation(result.agentId, 'hello'),
      ).rejects.toMatchObject({ code: 'unsupported' });

      sdkControls.resolve(0);
    });

    it('throws busy when the agent is still running', async () => {
      const agentId = await spawnContinuable();

      await expect(
        manager.continueConversation(agentId, 'hello'),
      ).rejects.toMatchObject({ code: 'busy' });

      continuableControls.resolve(0);
    });

    it('continues a completed turn with a historical budget stop reason', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();
      const tracked = (
        Reflect.get(manager, 'agents') as Map<
          string,
          { info: AgentProcessInfo }
        >
      ).get(agentId);
      expect(tracked?.info).toHaveProperty('status', 'completed');
      Object.assign(tracked?.info ?? {}, { stopReason: 'budget' });

      await manager.continueConversation(agentId, 'another turn');
      expect(continuableControls.continueCallCount()).toBe(1);
      expect(manager.getStatus(agentId)).toMatchObject({
        status: 'running',
        stopReason: undefined,
      });
    });

    it('emits agent:spawned with supportsContinuation in the info payload', async () => {
      const spawnedInfos: Array<{ supportsContinuation?: boolean }> = [];
      manager.events.on('agent:spawned', (info) => spawnedInfos.push(info));

      await spawnContinuable();

      expect(spawnedInfos[0]).toMatchObject({ supportsContinuation: true });

      continuableControls.resolve(0);
    });

    it('keeps the settled turn intact when provider input preflight refuses a raw skill', async () => {
      const reason = 'This Codex skill is no longer available or enabled.';
      const prepare = jest.fn(async () => {
        throw new LaneTurnInputRefusal(reason);
      });
      const agentId = await spawnContinuable(prepare);
      await completeTurn1();
      const previous = { ...manager.getStatus(agentId) };

      await expect(
        manager.continueConversation(agentId, '/session-handoff'),
      ).rejects.toMatchObject({
        code: 'unsupported',
        receiptReason: 'turn-input-unsupported',
        message: reason,
      });
      expect(manager.getStatus(agentId)).toEqual(previous);
      expect(continuableControls.continueCallCount()).toBe(0);
    });

    it('stores the sdkHandle and reaches the continued turn via the same handle', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');

      await manager.continueConversation(agentId, 'follow-up message');

      expect(releaseLaneFailure).toHaveBeenCalledWith(agentId);

      expect(continuableControls.continueCallCount()).toBe(1);
      expect(continuableControls.continueMessages).toEqual([
        'follow-up message',
      ]);
    });

    it('stamps a turn boundary before the continuation can emit', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      const stamps: Array<{ id: string; continuesSoFar: number }> = [];
      jest
        .spyOn(outputBuffer, 'markTurnBoundary')
        .mockImplementation((id: string) => {
          stamps.push({
            id,
            continuesSoFar: continuableControls.continueCallCount(),
          });
        });
      const continueBefore = continuableControls.continueCallCount();

      await manager.continueConversation(agentId, 'second turn');

      // The stamp lands while the continuation has not been started yet, so no
      // segment of the new turn can reach the bucket the old turn is in.
      expect(stamps).toEqual([{ id: agentId, continuesSoFar: continueBefore }]);
      expect(continuableControls.continueCallCount()).toBe(continueBefore + 1);
    });

    it('re-opens the agent to running and re-emits agent:spawned with the same id', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      const spawnedIds: string[] = [];
      manager.events.on('agent:spawned', (info: { agentId: string }) =>
        spawnedIds.push(info.agentId),
      );

      await manager.continueConversation(agentId, 'continue please');

      expect(spawnedIds).toEqual([agentId]);
      const status = manager.getStatus(agentId) as { status: string };
      expect(status.status).toBe('running');
    });

    it('does not double-fire handleExit across turn1 -> continue -> turn2', async () => {
      const agentId = await spawnContinuable();

      const exitInfos: AgentProcessInfo[] = [];
      manager.events.on('agent:exited', (info) => exitInfos.push(info));

      await completeTurn1();
      expect(exitInfos).toHaveLength(1);

      await manager.continueConversation(agentId, 'second turn');
      continuableControls.resolveContinue(0);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(3100);
      await Promise.resolve();

      expect(exitInfos).toHaveLength(2);
      expect(exitInfos.map((info) => info.turnSeq)).toEqual([1, 2]);
      expect((manager.getStatus(agentId) as AgentProcessInfo).turnSeq).toBe(2);
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');
    });

    it('re-attaches a fresh exit handler so a failing continued turn marks failed', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      await manager.continueConversation(agentId, 'turn that fails');
      continuableControls.resolveContinue(1);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(3100);
      await Promise.resolve();

      expect(manager.getStatus(agentId)).toHaveProperty('status', 'failed');
    });

    it('exposes a typed AgentContinueError', async () => {
      await manager
        .continueConversation('missing-agent', 'hello')
        .catch((error: unknown) => {
          expect(error).toBeInstanceOf(AgentContinueError);
        });
    });

    it('arms a cleanup timer on turn1 completion that removes the agent after TTL', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');

      jest.advanceTimersByTime(COMPLETED_AGENT_TTL);

      expect(() => manager.getStatus(agentId)).toThrow(/not found/i);
    });

    it('announces the TTL removal so the UI can stop offering a continuation', async () => {
      const agentId = await spawnContinuable();
      const expired: string[] = [];
      manager.events.on('agent:expired', (payload: { agentId: string }) =>
        expired.push(payload.agentId),
      );
      await completeTurn1();

      expect(expired).toEqual([]);

      jest.advanceTimersByTime(COMPLETED_AGENT_TTL);

      // Without this the card keeps a live-looking follow-up box wired to an id
      // the manager can only answer `not_found` for.
      expect(expired).toEqual([agentId]);
    });

    it('does not announce an expiry for an agent kept alive by continue', async () => {
      const agentId = await spawnContinuable();
      const expired: string[] = [];
      manager.events.on('agent:expired', (payload: { agentId: string }) =>
        expired.push(payload.agentId),
      );
      await completeTurn1();
      await manager.continueConversation(agentId, 'keep me alive');

      jest.advanceTimersByTime(COMPLETED_AGENT_TTL);

      expect(expired).toEqual([]);
    });

    it('clears the cleanup timer on continue so TTL no longer removes the agent', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      await manager.continueConversation(agentId, 'keep me alive');

      jest.advanceTimersByTime(COMPLETED_AGENT_TTL);

      expect(manager.getStatus(agentId)).toHaveProperty('status', 'running');
    });

    it('re-arms the inactivity ask on continue without ending the continued turn', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      await manager.continueConversation(agentId, 'long-running follow-up');

      jest.advanceTimersByTime(DEFAULT_INACTIVITY_TIMEOUT);
      await Promise.resolve();
      await Promise.resolve();

      const info = manager.getStatus(agentId) as AgentProcessInfo;
      expect(info.status).toBe('running');
      expect(info.actionNotice).toEqual(
        expect.objectContaining({
          action: 'asked-handoff',
          reason: 'lane-inactive',
        }),
      );
    });
    it('fires the abort path when stopping a continued (re-running) agent', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      const abortSpy = jest.spyOn(continuableControls.abortController, 'abort');

      await manager.continueConversation(agentId, 'second turn');
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'running');

      const stopPromise = manager.stop(agentId);
      continuableControls.resolveContinue(1);
      jest.advanceTimersByTime(600);
      const info = await stopPromise;

      expect(abortSpy).toHaveBeenCalled();
      expect(info.status).toBe('stopped');
    });

    it('succeeds even when the concurrent limit is occupied (accepted v1 edge case)', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 1 });

      const agentId = await spawnContinuable();
      await completeTurn1();

      const blockerControls = createMockSdkHandle();
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(
        blockerControls.handle,
      );
      const blocker = await manager.spawn({
        task: 'Occupies the only concurrent slot',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      expect(manager.getStatus(blocker.agentId)).toHaveProperty(
        'status',
        'running',
      );

      await expect(
        manager.continueConversation(agentId, 'continue past the limit'),
      ).resolves.toBeUndefined();
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'running');

      blockerControls.resolve(0);
    });

    describe('turn input pre-flight', () => {
      const turnManifest = (): CliAdapterManifest => ({
        messaging: {
          steer: { state: 'unsupported', reason: 'x' },
          interrupt: { state: 'unsupported', reason: 'x' },
          continuation: { state: 'supported' },
          resume: { state: 'supported' },
        },
        roleChannel: 'task-prompt',
        permissionModes: {},
        networkModes: {
          allow: { state: 'supported' },
          deny: { state: 'unsupported', reason: 'x' },
        },
        limitReader: { state: 'no-reliable-source', reason: 'x' },
        mcp: { state: 'unsupported', reason: 'x' },
        turnInput: {
          model: { state: 'supported', appliesAt: 'next-turn' },
          effort: { state: 'supported', appliesAt: 'next-turn' },
          images: {
            state: 'unsupported',
            reason: 'Codex lanes take no images here.',
          },
          files: { state: 'supported', delivery: 'reference' },
          commands: { state: 'supported', blocked: ['always-approve'] },
          skills: { state: 'unsupported', reason: 'x' },
        },
      });
      const trackedOf = (agentId: string) =>
        (
          Reflect.get(manager, 'agents') as Map<
            string,
            { info: AgentProcessInfo }
          >
        ).get(agentId);

      const idleLane = async (): Promise<string> => {
        const agentId = await spawnContinuable();
        await completeTurn1();
        const tracked = trackedOf(agentId);
        if (tracked)
          tracked.info = {
            ...tracked.info,
            potentialCapabilities: turnManifest(),
          };
        return agentId;
      };

      it('refuses formatted text whose rawBody is a blocked command before any state change', async () => {
        const agentId = await idleLane();
        const before = { ...trackedOf(agentId)?.info };
        await expect(
          manager.continueConversation(
            agentId,
            '[Ptah message from user]\n/always-approve on',
            'env-1',
            undefined,
            '/always-approve on',
          ),
        ).rejects.toMatchObject({
          code: 'unsupported',
          message:
            'Ptah does not allow /always-approve in a lane: its approval mode is set at spawn.',
        });
        expect(trackedOf(agentId)?.info.status).toBe(before.status);
        expect(trackedOf(agentId)?.info.turnSeq).toBe(before.turnSeq);
        expect(continuableControls.continueCallCount()).toBe(0);
      });

      it('refuses content the lane cannot take', async () => {
        const agentId = await idleLane();
        await expect(
          manager.continueConversation(agentId, 'look', undefined, {
            images: [{ data: 'aGk=', mediaType: 'image/png' }],
          }),
        ).rejects.toMatchObject({
          code: 'unsupported',
          message: 'Codex lanes take no images here.',
        });
        expect(continuableControls.continueCallCount()).toBe(0);
      });

      it('applies settings before continue, updates the record and passes content', async () => {
        const agentId = await idleLane();
        const order: string[] = [];
        const applyTurnSettings = jest.fn(async () => {
          order.push('apply');
          return {
            model: 'gpt-5',
            reasoningEffort: 'high',
            appliesAt: 'next-turn' as const,
          };
        });
        const handle = continuableControls.handle as {
          -readonly [K in keyof SdkHandle]: SdkHandle[K];
        };
        handle.applyTurnSettings = applyTurnSettings;
        const original = handle.continue;
        const contents: unknown[] = [];
        handle.continue = (message: string, content?: unknown) => {
          order.push('continue');
          contents.push(content);
          if (!original) throw new Error('continuable handle without continue');
          return original(message);
        };
        const spawned: AgentProcessInfo[] = [];
        manager.events.on('agent:spawned', (info) => spawned.push(info));
        await manager.continueConversation(agentId, 'go', undefined, {
          model: 'gpt-5',
          reasoningEffort: 'high',
          files: ['src/a.ts'],
        });
        expect(applyTurnSettings).toHaveBeenCalledWith({
          model: 'gpt-5',
          reasoningEffort: 'high',
        });
        expect(order).toEqual(['apply', 'continue']);
        expect(contents).toEqual([{ files: ['src/a.ts'] }]);
        expect(trackedOf(agentId)?.info).toMatchObject({
          model: 'gpt-5',
          reasoningEffort: 'high',
          status: 'running',
        });
        expect(spawned.at(-1)).toMatchObject({
          model: 'gpt-5',
          reasoningEffort: 'high',
        });
      });

      it('a settings refusal is turn-options-refused and leaves status and turnSeq unchanged', async () => {
        const agentId = await idleLane();
        const handle = continuableControls.handle as {
          -readonly [K in keyof SdkHandle]: SdkHandle[K];
        };
        handle.applyTurnSettings = jest.fn(async () => {
          throw new LaneTurnSettingRefusal(
            'model',
            'Codex did not accept the model gpt-x.',
          );
        });
        const before = { ...trackedOf(agentId)?.info };
        await expect(
          manager.continueConversation(agentId, 'go', undefined, {
            model: 'gpt-x',
          }),
        ).rejects.toMatchObject({
          code: 'turn-options-refused',
          message: 'Codex did not accept the model gpt-x.',
        });
        expect(trackedOf(agentId)?.info).toMatchObject({
          status: before.status,
          turnSeq: before.turnSeq,
          model: before.model,
        });
        expect(continuableControls.continueCallCount()).toBe(0);
      });

      it('keeps a grant refusal of a settings change unchanged, so the message can be held', async () => {
        const agentId = await idleLane();
        const handle = continuableControls.handle as {
          -readonly [K in keyof SdkHandle]: SdkHandle[K];
        };
        const refusal = Object.assign(new Error('desktop grant active'), {
          errorCode: 'DESKTOP_GRANT_ACTIVE',
        });
        handle.applyTurnSettings = jest.fn(async () => {
          throw refusal;
        });
        await expect(
          manager.continueConversation(agentId, 'go', undefined, {
            model: 'gpt-x',
          }),
        ).rejects.toBe(refusal);
        expect(continuableControls.continueCallCount()).toBe(0);
      });

      it('refuses a second concurrent settings change on one lane as busy', async () => {
        const agentId = await idleLane();
        const handle = continuableControls.handle as {
          -readonly [K in keyof SdkHandle]: SdkHandle[K];
        };
        let release: (() => void) | undefined;
        const applyTurnSettings = jest.fn(
          () =>
            new Promise<{ model: string; appliesAt: 'next-turn' }>(
              (resolve) => {
                release = () =>
                  resolve({ model: 'gpt-5', appliesAt: 'next-turn' });
              },
            ),
        );
        handle.applyTurnSettings = applyTurnSettings;
        const first = manager.continueConversation(agentId, 'one', undefined, {
          model: 'gpt-5',
        });
        for (
          let tick = 0;
          tick < 50 && applyTurnSettings.mock.calls.length === 0;
          tick += 1
        )
          await Promise.resolve();
        expect(applyTurnSettings).toHaveBeenCalledTimes(1);
        await expect(
          manager.continueConversation(agentId, 'two', undefined, {
            model: 'gpt-6',
          }),
        ).rejects.toMatchObject({ code: 'busy' });
        release?.();
        await first;
        expect(applyTurnSettings).toHaveBeenCalledTimes(1);
        expect(trackedOf(agentId)?.info).toMatchObject({ model: 'gpt-5' });
      });

      it('refuses a second text-only continuation that races the first on one idle lane', async () => {
        const agentId = await idleLane();
        const before = trackedOf(agentId)?.info.turnSeq ?? 1;
        const results = await Promise.allSettled([
          manager.continueConversation(agentId, 'one'),
          manager.continueConversation(agentId, 'two'),
        ]);
        expect(results.map((result) => result.status).sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const rejected = results.find(
          (result) => result.status === 'rejected',
        ) as PromiseRejectedResult;
        expect(rejected.reason).toMatchObject({ code: 'busy' });
        expect(continuableControls.continueCallCount()).toBe(1);
        expect(trackedOf(agentId)?.info.turnSeq).toBe(before + 1);
      });

      it('refuses the turn when the subprocess is released while settings apply', async () => {
        const agentId = await idleLane();
        const handle = continuableControls.handle as {
          -readonly [K in keyof SdkHandle]: SdkHandle[K];
        };
        let release: (() => void) | undefined;
        handle.applyTurnSettings = jest.fn(
          () =>
            new Promise<{ model: string; appliesAt: 'next-turn' }>(
              (resolve) => {
                release = () =>
                  resolve({ model: 'gpt-5', appliesAt: 'next-turn' });
              },
            ),
        );
        const spawned: AgentProcessInfo[] = [];
        manager.events.on('agent:spawned', (info) => spawned.push(info));
        const pending = manager.continueConversation(agentId, 'go', undefined, {
          model: 'gpt-5',
        });
        for (let tick = 0; tick < 50 && !release; tick += 1)
          await Promise.resolve();
        const tracked = (
          Reflect.get(manager, 'agents') as Map<
            string,
            { subprocessReleased: boolean; info: AgentProcessInfo }
          >
        ).get(agentId);
        if (tracked) tracked.subprocessReleased = true;
        const statusBefore = tracked?.info.status;
        release?.();
        await expect(pending).rejects.toMatchObject({ code: 'released' });
        expect(continuableControls.continueCallCount()).toBe(0);
        expect(tracked?.info.status).toBe(statusBefore);
        expect(spawned).toHaveLength(0);
      });

      it('prepareInterruptTurn applies settings while the turn runs; a refusal leaves it running (M4)', async () => {
        const agentId = await idleLane();
        const tracked = trackedOf(agentId);
        if (tracked) tracked.info = { ...tracked.info, status: 'running' };
        const handle = continuableControls.handle as {
          -readonly [K in keyof SdkHandle]: SdkHandle[K];
        };
        handle.applyTurnSettings = jest.fn(async () => ({
          model: 'gpt-5',
          appliesAt: 'next-turn' as const,
        }));
        await manager.prepareInterruptTurn(
          agentId,
          'go',
          { model: 'gpt-5' },
          undefined,
        );
        expect(trackedOf(agentId)?.info).toMatchObject({
          model: 'gpt-5',
          status: 'running',
        });

        handle.applyTurnSettings = jest.fn(async () => {
          throw new LaneTurnSettingRefusal(
            'model',
            'Codex did not accept the model gpt-x.',
          );
        });
        await expect(
          manager.prepareInterruptTurn(
            agentId,
            'go',
            { model: 'gpt-x' },
            undefined,
          ),
        ).rejects.toMatchObject({ code: 'turn-options-refused' });
        expect(trackedOf(agentId)?.info).toMatchObject({
          model: 'gpt-5',
          status: 'running',
        });
        expect(continuableControls.continueCallCount()).toBe(0);
      });

      it('skips applyTurnSettings when the settings equal the record', async () => {
        const agentId = await idleLane();
        const tracked = trackedOf(agentId);
        if (tracked) tracked.info = { ...tracked.info, model: 'gpt-5' };
        const handle = continuableControls.handle as {
          -readonly [K in keyof SdkHandle]: SdkHandle[K];
        };
        handle.applyTurnSettings = jest.fn();
        await manager.continueConversation(agentId, 'go', undefined, {
          model: 'gpt-5',
        });
        expect(handle.applyTurnSettings).not.toHaveBeenCalled();
        expect(continuableControls.continueMessages).toEqual(['go']);
      });
    });
  });

  /**
   * TASK_2026_323 B11 — a finished agent must not keep its process.
   *
   * A continuation-capable handle deliberately outlives its turn: on the
   * ptah-cli path `query()` is fed a prompt mailbox whose generator returns only
   * once the mailbox is closed, and it closes only on abort. `handleExit` marked
   * the agent completed and aborted nothing, and `scheduleCleanup` then deleted
   * the last reference to that abort controller — so the subprocess lived until
   * the host quit. Measured on the user's machine: 16 idle `claude.exe` at
   * 90-180 MB each, three hours after their tasks finished, memory at 99%.
   */
  describe('idle subprocess release', () => {
    let controls: MockSdkHandleControls;

    it('revokes the lane credential when the idle subprocess is released', async () => {
      getMcpPort.mockReturnValue(51821);
      const agentId = await spawnContinuable();
      await completeTurn1();
      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS);
      await settleRelease();
      expect(mcpCredentials.revokeSubject).toHaveBeenCalledWith(agentId);
    });

    it('signals timeout before killing a lane stopped at a deadline', async () => {
      const agentId = await spawnContinuable();
      const stopping = manager.stop(agentId, 'deadline');
      expect(laneCompletion.signal).toHaveBeenCalledWith(
        expect.objectContaining({ agentId, status: 'timeout' }),
        expect.any(Object),
      );
      await jest.advanceTimersByTimeAsync(600);
      await expect(stopping).resolves.toMatchObject({ status: 'timeout' });
    });

    it('refuses a continuation while a deadline stop tears the lane down', async () => {
      const agentId = await spawnContinuable();
      const stopping = manager.stop(agentId, 'deadline');
      await expect(
        manager.continueConversation(agentId, 'late turn'),
      ).rejects.toThrow('stopped');
      expect(manager.getStatus(agentId)).toMatchObject({ status: 'timeout' });
      await jest.advanceTimersByTimeAsync(600);
      await expect(stopping).resolves.toMatchObject({ status: 'timeout' });
    });

    it('revokes the lane credential when a running lane is stopped', async () => {
      getMcpPort.mockReturnValue(51821);
      const agentId = await spawnContinuable();
      mcpCredentials.revokeSubject.mockClear();
      const stopping = manager.stop(agentId);
      await jest.advanceTimersByTimeAsync(600);
      await stopping;
      expect(mcpCredentials.revokeSubject).toHaveBeenCalledWith(agentId);
    });

    it('keeps a continuation policy file after turn settlement until subprocess release', async () => {
      const remove = jest.fn().mockResolvedValue(undefined);
      Reflect.set(manager, 'instructionFiles', { remove });
      const agentId = await spawnContinuable();
      controls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(remove).not.toHaveBeenCalled();
      await manager.stop(agentId);
      expect(remove).toHaveBeenCalledWith(agentId);
    });

    it('still completes the stop bookkeeping when the instruction cleanup fails', async () => {
      // A rejected remove must not skip the terminal bookkeeping around it
      // (4332578869): the stop still settles, the failure is logged at warn,
      // and the record stays readable.
      const remove = jest.fn().mockRejectedValue(new Error('remove failed'));
      Reflect.set(manager, 'instructionFiles', { remove });
      const agentId = await spawnContinuable();
      controls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      await expect(manager.stop(agentId)).resolves.toMatchObject({
        status: 'completed',
      });
      expect(remove).toHaveBeenCalledWith(agentId);
      expect(manager.getStatus(agentId)).toMatchObject({ status: 'completed' });
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentProcessManager] Lane instruction cleanup failed',
        expect.objectContaining({ agentId, error: 'remove failed' }),
      );
    });

    it('still settles a live stop and emits its exit event when the instruction cleanup fails', async () => {
      // 4332578869, running branch. The test above locks the settled-release
      // path; this one keeps the turn in flight so `stop` takes the
      // running-stop branch, where a rejected remove must not skip the
      // terminal tail: the timers, the buffers, the TTL and `agent:exited`.
      const remove = jest.fn().mockRejectedValue(new Error('remove failed'));
      Reflect.set(manager, 'instructionFiles', { remove });
      const agentId = await spawnContinuable();
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'running');

      const exits: unknown[] = [];
      manager.events.on('agent:exited', (info: unknown) => exits.push(info));

      const stopPromise = manager.stop(agentId);
      // The abort inside `stop` is what ends the in-flight turn: completion
      // is not faked before the stop.
      controls.resolve(0);
      jest.advanceTimersByTime(600);
      const info = await stopPromise;

      expect(info).toMatchObject({ status: 'stopped' });
      expect(manager.getStatus(agentId)).toMatchObject({ status: 'stopped' });
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith(agentId);
      expect(logger.warn).toHaveBeenCalledWith(
        '[AgentProcessManager] Lane instruction cleanup failed',
        expect.objectContaining({ agentId, error: 'remove failed' }),
      );
      // The terminal exit event still carries the stopped record.
      expect(exits).toContainEqual(
        expect.objectContaining({ agentId, status: 'stopped' }),
      );
    });

    const spawnContinuable = async (): Promise<string> => {
      controls = createMockSdkHandle({ supportsContinuation: true });
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(controls.handle);
      const result = await manager.spawn({
        task: 'Initial task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      return result.agentId;
    };

    const completeTurn1 = async (): Promise<void> => {
      controls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(3100);
      await Promise.resolve();
    };

    /** Let the release's post-abort settle (killProcess' 500 ms wait) finish. */
    const settleRelease = async (): Promise<void> => {
      jest.advanceTimersByTime(600);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };

    it('aborts the handle exactly once after the idle window, keeping the record readable', async () => {
      const agentId = await spawnContinuable();
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      controls.emitOutput('work in progress\n');
      await completeTurn1();

      expect(abortSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS);
      await settleRelease();

      // Exactly once: the record is deliberately kept, so every later caller
      // (TTL cleanup, stop, disposeAll) walks the same release path and must
      // find it already done rather than issuing a second abort + tree-kill.
      expect(abortSpy).toHaveBeenCalledTimes(1);

      // The record and its buffered output survive the process. This is what
      // keeps `ptah_agent_read` answering until COMPLETED_AGENT_TTL — releasing
      // the process must not look, to a reader, like the agent never ran.
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');
      expect(manager.readOutput(agentId).stdout).toContain('work in progress');
    });

    it('defers idle release and TTL expiry while the SDK root is busy', async () => {
      let busy = true;
      const agentId = await spawnContinuable();
      controls.handle.isRootBusy = () => busy;
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      await completeTurn1();

      jest.advanceTimersByTime(COMPLETED_AGENT_TTL);
      expect(abortSpy).not.toHaveBeenCalled();
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');

      busy = false;
      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS);
      await settleRelease();
      expect(abortSpy).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(COMPLETED_AGENT_TTL);
      expect(() => manager.getStatus(agentId)).toThrow(/not found/i);
    });

    it('rejects a continuation with `released` and names the resume path', async () => {
      const agentId = await spawnContinuable();
      await completeTurn1();

      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS);
      await settleRelease();

      const error = await manager
        .continueConversation(agentId, 'follow up')
        .then(
          () => null,
          (err: unknown) => err,
        );

      expect(error).toBeInstanceOf(AgentContinueError);
      expect(error).toMatchObject({ code: 'released' });
      // The caller's recovery is a session resume, so the message has to name
      // the parameter that performs it — a bare "released" tells the agent
      // holding this handle nothing it can act on.
      expect((error as Error).message).toContain('resume_session_id');
      expect(controls.continueCallCount()).toBe(0);
    });

    it('keeps the process alive for a follow-up sent inside the idle window', async () => {
      const agentId = await spawnContinuable();
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      await completeTurn1();

      // Comfortably inside the window — `completeTurn1` has already burnt the
      // 3.1 s graceful-exit delay off the clock the release timer runs on.
      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS - 60_000);
      await manager.continueConversation(agentId, 'quick follow-up');

      // The continuation is the reason the process was held — arming a release
      // and then letting it fire mid-turn would kill a live run.
      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS * 2);
      await Promise.resolve();

      expect(abortSpy).not.toHaveBeenCalled();
      expect(controls.continueCallCount()).toBe(1);
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'running');
    });

    it('re-arms the idle window when the continued turn ends', async () => {
      const agentId = await spawnContinuable();
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      await completeTurn1();
      await manager.continueConversation(agentId, 'second turn');

      controls.resolveContinue(0);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(3100);
      await Promise.resolve();

      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS);
      await settleRelease();

      expect(abortSpy).toHaveBeenCalledTimes(1);
    });

    it('announces the release so the card stops offering a continuation', async () => {
      const released: Array<{ agentId: string; reason: string }> = [];
      const agentId = await spawnContinuable();
      manager.events.on('agent:released', (payload) => released.push(payload));
      await completeTurn1();

      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS);
      await settleRelease();

      expect(released).toEqual([
        expect.objectContaining({ agentId, reason: 'idle' }),
      ]);
    });

    it('honours a configured idle window', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 3, sdkIdleReleaseMs: 20_000 });
      const agentId = await spawnContinuable();
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      await completeTurn1();

      // 3.1 s of the 20 s window is already gone (graceful-exit delay).
      jest.advanceTimersByTime(10_000);
      expect(abortSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(15_000);
      await settleRelease();

      expect(abortSpy).toHaveBeenCalledTimes(1);
      expect(() => manager.getStatus(agentId)).not.toThrow();
    });

    // -----------------------------------------------------------------------
    // TASK_2026_326 — the manifest declares `"minimum": 10000` for
    // `sdkIdleReleaseMs`, but that minimum is enforced only by the VS Code
    // settings UI. A hand-edited settings.json, `~/.ptah/settings.json`, or the
    // Electron/CLI stores all deliver the number unchecked.
    // -----------------------------------------------------------------------

    it('raises a configured window below the declared minimum to the floor', async () => {
      setupVscodeConfig({ maxConcurrentAgents: 3, sdkIdleReleaseMs: 500 });
      await spawnContinuable();
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      await completeTurn1();

      // 3.1 s of the window is already gone (graceful-exit delay). Past the
      // configured 500 ms many times over, and still held — the floor, not the
      // setting, is what the countdown is running on.
      jest.advanceTimersByTime(6_000);
      expect(abortSpy).not.toHaveBeenCalled();

      // Past MIN_SDK_IDLE_RELEASE_MS (3.1 s + 6 s + 1.5 s), and NOT anywhere
      // near the five-minute default — a too-small value is clamped, not
      // discarded.
      jest.advanceTimersByTime(1_500);
      await settleRelease();

      expect(abortSpy).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a non-number', 'soon' as unknown as number],
      ['zero', 0],
      ['a negative number', -1],
      ['NaN', Number.NaN],
    ])('falls back to the default window for %s', async (_label, value) => {
      setupVscodeConfig({
        maxConcurrentAgents: 3,
        sdkIdleReleaseMs: value,
      });
      await spawnContinuable();
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      await completeTurn1();

      // Well past the floor: an unusable value is not a preference to clamp.
      jest.advanceTimersByTime(MIN_SDK_IDLE_RELEASE_MS * 2);
      expect(abortSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(SDK_IDLE_RELEASE_MS);
      await settleRelease();

      expect(abortSpy).toHaveBeenCalledTimes(1);
    });

    it('releases at TTL for a handle that never supported continuation', async () => {
      // No idle timer is armed for these — nothing about them is meant to
      // outlive the turn — so the cleanup sweep is their only backstop, and
      // deleting the record without aborting first is what made an orphan
      // permanent: after the delete nothing holds the controller.
      const abortSpy = jest.spyOn(sdkControls.abortController, 'abort');
      const result = await manager.spawn({
        task: 'One shot',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(3100);
      await Promise.resolve();

      expect(abortSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(COMPLETED_AGENT_TTL);
      await settleRelease();

      expect(abortSpy).toHaveBeenCalledTimes(1);
      expect(() => manager.getStatus(result.agentId)).toThrow(/not found/i);
    });

    it('reclaims a completed agent on stop() without relabelling its status', async () => {
      const agentId = await spawnContinuable();
      const abortSpy = jest.spyOn(controls.abortController, 'abort');
      await completeTurn1();

      const stopped = await (async () => {
        const pending = manager.stop(agentId);
        await settleRelease();
        return pending;
      })();

      expect(abortSpy).toHaveBeenCalledTimes(1);
      // `ptah_agent_stop` on a finished agent is a memory request, not a
      // cancellation — reporting `stopped` would relabel a successful run.
      expect(stopped.status).toBe('completed');
      expect(manager.getStatus(agentId)).toHaveProperty('status', 'completed');
    });

    it('releases every agent on disposeAll, running or not', async () => {
      const finishedId = await spawnContinuable();
      const finishedControls = controls;
      const finishedAbort = jest.spyOn(
        finishedControls.abortController,
        'abort',
      );
      await completeTurn1();

      const runningControls = createMockSdkHandle({
        supportsContinuation: true,
      });
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(
        runningControls.handle,
      );
      const running = await manager.spawn({
        task: 'Still going',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      const runningAbort = jest.spyOn(runningControls.abortController, 'abort');

      const disposePromise = manager.disposeAll();
      await settleRelease();
      await disposePromise;

      // The COMPLETED one is the whole point: the old shutdown filtered to
      // `status === 'running'` and walked straight past every orphan.
      expect(finishedAbort).toHaveBeenCalledTimes(1);
      expect(runningAbort).toHaveBeenCalledTimes(1);
      expect(() => manager.getStatus(finishedId)).toThrow(/not found/i);
      expect(() => manager.getStatus(running.agentId)).toThrow(/not found/i);
    });
  });

  /**
   * TASK_2026_295 — `''` is not a tab id.
   *
   * The loop matched `record.parentSessionId === tabId` with no guard, so one
   * call with an empty tabId re-parented EVERY agent whose parent was also
   * empty — agents from unrelated sessions, or from none — onto whichever
   * session happened to resolve first.
   */
  describe('resolveParentSessionId()', () => {
    const spawnWithParent = async (
      parentSessionId: string | undefined,
      timeout?: number,
    ): Promise<string> => {
      const controls = createMockSdkHandle();
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(controls.handle);
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        parentSessionId,
        timeout,
      });
      return result.agentId;
    };

    const parentOf = (agentId: string): string | undefined =>
      (manager.getStatus(agentId) as { parentSessionId?: string })
        .parentSessionId;

    it('does not re-parent unrelated agents when the tab id is empty', async () => {
      const orphan = await spawnWithParent('');
      const real = await spawnWithParent(
        '11111111-2222-4333-8444-555555555555',
      );

      manager.resolveParentSessionId(
        '',
        'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      );

      expect(parentOf(orphan)).toBe('');
      expect(parentOf(real)).toBe('11111111-2222-4333-8444-555555555555');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('blank id'),
        expect.anything(),
      );
    });

    it('does not rewrite a parent to an empty real session id', async () => {
      const tabId = 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111';
      const agentId = await spawnWithParent(tabId);

      manager.resolveParentSessionId(tabId, '');

      expect(parentOf(agentId)).toBe(tabId);
    });

    it('still remaps matching agents for a real tab id', async () => {
      const tabId = 'aaaaaaaa-bbbb-4ccc-8ddd-222222222222';
      const realSessionId = '11111111-2222-4333-8444-555555555555';
      const matching = await spawnWithParent(tabId);
      const other = await spawnWithParent('');

      manager.resolveParentSessionId(tabId, realSessionId);

      expect(parentOf(matching)).toBe(realSessionId);
      expect(parentOf(other)).toBe('');
    });

    it('uses a Codex session id resolved before the lane spawns', async () => {
      const tabId = 'aaaaaaaa-bbbb-4ccc-8ddd-333333333333';
      const realSessionId = '11111111-2222-4333-8444-666666666666';
      manager.resolveParentSessionId(tabId, realSessionId);

      const agentId = await spawnWithParent(tabId);

      expect(parentOf(agentId)).toBe(realSessionId);
    });

    it('replaces a tab mapping when the tab resolves a new session', async () => {
      const tabId = 'aaaaaaaa-bbbb-4ccc-8ddd-333333333333';
      const firstSessionId = '11111111-2222-4333-8444-666666666666';
      const nextSessionId = '11111111-2222-4333-8444-777777777777';
      manager.resolveParentSessionId(tabId, firstSessionId);
      manager.resolveParentSessionId(tabId, nextSessionId);

      expect(parentOf(await spawnWithParent(tabId))).toBe(nextSessionId);
    });

    it('evicts the oldest tab mapping after the fixed cap', async () => {
      const oldestTab = 'oldest-tab';
      manager.resolveParentSessionId(oldestTab, 'first-session');
      for (let index = 0; index < 256; index += 1) {
        manager.resolveParentSessionId(`tab-${index}`, `session-${index}`);
      }

      expect(parentOf(await spawnWithParent(oldestTab))).toBe(oldestTab);
      expect(parentOf(await spawnWithParent('tab-255'))).toBe('session-255');
    });

    it('keeps a re-resolved tab newer than other mappings', async () => {
      manager.resolveParentSessionId('refreshed-tab', 'first-session');
      manager.resolveParentSessionId('older-tab', 'older-session');
      manager.resolveParentSessionId('refreshed-tab', 'new-session');
      for (let index = 0; index < 255; index += 1) {
        manager.resolveParentSessionId(`tab-${index}`, `session-${index}`);
      }

      expect(parentOf(await spawnWithParent('older-tab'))).toBe('older-tab');
      expect(parentOf(await spawnWithParent('refreshed-tab'))).toBe(
        'new-session',
      );
    });

    it('uses the resolved parent for an SDK handle lane and its spawn event', async () => {
      const tabId = 'aaaaaaaa-bbbb-4ccc-8ddd-999999999999';
      const realSessionId = '11111111-2222-4333-8444-999999999999';
      const spawned: AgentProcessInfo[] = [];
      manager.events.on('agent:spawned', (info: AgentProcessInfo) =>
        spawned.push(info),
      );
      manager.resolveParentSessionId(tabId, realSessionId);

      const { agentId } = await manager.spawnFromSdkHandle(
        createMockSdkHandle().handle,
        {
          task: 'Task',
          cli: 'ptah-cli',
          workingDirectory: '/workspace/root',
          parentSessionId: tabId,
          expectsMcp: false,
        },
      );

      expect(parentOf(agentId)).toBe(realSessionId);
      expect(spawned[0]?.parentSessionId).toBe(realSessionId);
    });
  });

  /** `ptah_session_handoff`: the new session adopts the caller's running lanes. */
  describe('adoptLanes()', () => {
    const OLD_TAB = 'aaaaaaaa-bbbb-4ccc-8ddd-333333333333';
    const OLD_SDK = '11111111-2222-4333-8444-666666666666';
    const OTHER = '11111111-2222-4333-8444-777777777777';
    const NEW_TAB = 'aaaaaaaa-bbbb-4ccc-8ddd-444444444444';
    const NEW_SDK = '11111111-2222-4333-8444-888888888888';

    const spawnWithParent = async (
      parentSessionId: string | undefined,
      timeout?: number,
    ): Promise<{ agentId: string; controls: MockSdkHandleControls }> => {
      const controls = createMockSdkHandle();
      (sdkAdapter.runSdk as jest.Mock).mockResolvedValue(controls.handle);
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        parentSessionId,
        timeout,
      });
      return { agentId: result.agentId, controls };
    };

    const infoOf = (agentId: string) =>
      manager.getStatus(agentId) as {
        parentSessionId?: string;
        status: string;
      };

    it('moves running lanes of either caller id to the new session and returns their ids', async () => {
      const byTab = await spawnWithParent(OLD_TAB);
      const bySdk = await spawnWithParent(OLD_SDK);

      const adopted = manager.adoptLanes([OLD_TAB, OLD_SDK], NEW_TAB);

      expect(adopted).toEqual([byTab.agentId, bySdk.agentId]);
      expect(infoOf(byTab.agentId).parentSessionId).toBe(NEW_TAB);
      expect(infoOf(bySdk.agentId).parentSessionId).toBe(NEW_TAB);
    });

    it('leaves finished lanes and other sessions’ lanes alone', async () => {
      const finished = await spawnWithParent(OLD_TAB);
      finished.controls.resolve(0);
      await finished.controls.handle.done;
      for (let i = 0; i < 20; i++) {
        if (infoOf(finished.agentId).status !== 'running') break;
        await Promise.resolve();
      }
      expect(infoOf(finished.agentId).status).not.toBe('running');
      const other = await spawnWithParent(OTHER);
      const orphan = await spawnWithParent(undefined);

      const adopted = manager.adoptLanes([OLD_TAB, OLD_SDK], NEW_TAB);

      expect(adopted).toEqual([]);
      expect(infoOf(finished.agentId).parentSessionId).toBe(OLD_TAB);
      expect(infoOf(other.agentId).parentSessionId).toBe(OTHER);
      expect(infoOf(orphan.agentId).parentSessionId).toBeUndefined();
    });

    it('ignores blank ids', async () => {
      const lane = await spawnWithParent(OLD_TAB);

      expect(manager.adoptLanes(['', '  '], NEW_TAB)).toEqual([]);
      expect(manager.adoptLanes([OLD_TAB], ' ')).toEqual([]);
      expect(infoOf(lane.agentId).parentSessionId).toBe(OLD_TAB);
    });

    it('lets the tab → SDK id remap follow the new session', async () => {
      const lane = await spawnWithParent(OLD_TAB);
      manager.adoptLanes([OLD_TAB], NEW_TAB);

      manager.resolveParentSessionId(NEW_TAB, NEW_SDK);

      expect(infoOf(lane.agentId).parentSessionId).toBe(NEW_SDK);
    });

    const finish = async (lane: {
      agentId: string;
      controls: MockSdkHandleControls;
    }): Promise<void> => {
      lane.controls.resolve(0);
      await lane.controls.handle.done;
      for (let i = 0; i < 20; i++) {
        if (infoOf(lane.agentId).status !== 'running') break;
        await Promise.resolve();
      }
      expect(infoOf(lane.agentId).status).not.toBe('running');
    };

    const signalsFor = (agentId: string) =>
      laneCompletion.signal.mock.calls.filter(
        ([info]) => info.agentId === agentId,
      );

    it('holds the completion signal of a lane that ends while the adoption is pending, then sends it to the new session', async () => {
      const lane = await spawnWithParent(OLD_TAB);
      manager.adoptLanes([OLD_TAB], NEW_TAB);

      await finish(lane);
      expect(signalsFor(lane.agentId)).toHaveLength(0);

      manager.settleLaneAdoption([lane.agentId], 'kept');

      expect(signalsFor(lane.agentId)).toHaveLength(1);
      expect(signalsFor(lane.agentId)[0][0].parentSessionId).toBe(NEW_TAB);
      expect(infoOf(lane.agentId).parentSessionId).toBe(NEW_TAB);
    });

    it('keeps the settled pause notice while waiting for parent adoption to resolve', async () => {
      const lane = await spawnWithParent(OLD_TAB, 5000);
      manager.adoptLanes([OLD_TAB], NEW_TAB);
      jest.advanceTimersByTime(10000);
      await finish(lane);
      expect(manager.getStatus(lane.agentId)).not.toHaveProperty(
        'actionNotice',
      );
      expect(signalsFor(lane.agentId)).toHaveLength(0);

      manager.settleLaneAdoption([lane.agentId], 'kept');

      expect(signalsFor(lane.agentId)[0][0]).toEqual(
        expect.objectContaining({
          parentSessionId: NEW_TAB,
          actionNotice: expect.objectContaining({
            action: 'paused',
            reason: 'lane-inactive',
          }),
        }),
      );
    });

    it('gives the lane its previous parent back on revert and sends the held signal there', async () => {
      const lane = await spawnWithParent(OLD_SDK);
      manager.adoptLanes([OLD_TAB, OLD_SDK], NEW_TAB);
      await finish(lane);

      manager.settleLaneAdoption([lane.agentId], 'reverted');

      expect(infoOf(lane.agentId).parentSessionId).toBe(OLD_SDK);
      expect(signalsFor(lane.agentId)).toHaveLength(1);
      expect(signalsFor(lane.agentId)[0][0].parentSessionId).toBe(OLD_SDK);
    });

    it('emits agent:reparented once when the adoption is kept and leaves the lane running', async () => {
      const lane = await spawnWithParent(OLD_TAB);
      const other = await spawnWithParent(OLD_SDK);
      const events: Array<{ agentIds: string[]; parentSessionId: string }> = [];
      manager.events.on(
        'agent:reparented',
        (payload: { agentIds: string[]; parentSessionId: string }) => {
          events.push(payload);
        },
      );

      const adopted = manager.adoptLanes([OLD_TAB, OLD_SDK], NEW_TAB);
      manager.settleLaneAdoption(adopted, 'kept');

      expect(events).toEqual([{ agentIds: adopted, parentSessionId: NEW_TAB }]);
      expect(infoOf(lane.agentId).status).toBe('running');
      expect(infoOf(other.agentId).status).toBe('running');
      expect(infoOf(lane.agentId).parentSessionId).toBe(NEW_TAB);
    });

    it('does not emit agent:reparented when the adoption is reverted', async () => {
      const lane = await spawnWithParent(OLD_TAB);
      const events: unknown[] = [];
      manager.events.on('agent:reparented', (payload: unknown) => {
        events.push(payload);
      });
      manager.adoptLanes([OLD_TAB], NEW_TAB);
      manager.settleLaneAdoption([lane.agentId], 'reverted');
      expect(events).toEqual([]);
      expect(infoOf(lane.agentId).status).toBe('running');
      expect(infoOf(lane.agentId).parentSessionId).toBe(OLD_TAB);
    });

    it('signals normally once settled; a second settle is a no-op', async () => {
      const lane = await spawnWithParent(OLD_TAB);
      manager.adoptLanes([OLD_TAB], NEW_TAB);
      manager.settleLaneAdoption([lane.agentId], 'kept');
      manager.settleLaneAdoption([lane.agentId], 'reverted');

      expect(infoOf(lane.agentId).parentSessionId).toBe(NEW_TAB);
      expect(signalsFor(lane.agentId)).toHaveLength(0);
      await finish(lane);

      expect(signalsFor(lane.agentId)).toHaveLength(1);
      expect(signalsFor(lane.agentId)[0][0].parentSessionId).toBe(NEW_TAB);
    });
  });

  /**
   * TASK_2026_323 B1 — the stdout buffer trim.
   *
   * The trim used to remove only the OVERFLOW, so a buffer that reached 1 MB
   * stayed pinned at 1 MB: it dropped one line and copied the surviving
   * megabyte on EVERY subsequent chunk. On the ptah-cli path a chunk is one
   * token, which made a chatty agent copy a megabyte per token on the Electron
   * main thread. The trim now cuts back to a low-water mark, so the copy is
   * amortized.
   */
  describe('output buffer trimming (TASK_2026_323 B1)', () => {
    /** Exactly 1 KB including the trailing newline, so line boundaries are exact. */
    const LINE = `${'x'.repeat(1023)}\n`;

    const spawnAgent = async (): Promise<string> => {
      const result = await manager.spawn({
        task: 'Chatty task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      return result.agentId;
    };

    it('cuts back to the low-water mark on the first trim, not to the cap', async () => {
      const agentId = await spawnAgent();

      // 1024 x 1 KB lands the buffer on exactly MAX_BUFFER_SIZE, which does not
      // trim. Line 1025 is the first append that crosses it, so exactly one
      // trim has run when the loop ends.
      for (let i = 0; i < 1025; i++) {
        sdkControls.emitOutput(LINE);
      }

      const output = manager.readOutput(agentId, 2048);

      // This is the assertion the whole fix is about. The overflow-only trim
      // left ~1 MB here — still saturated, so the next chunk copied it again.
      expect(output.stdout.length).toBeLessThanOrEqual(BUFFER_LOW_WATER_SIZE);
      expect(output.stdout.length).toBeGreaterThanOrEqual(
        BUFFER_LOW_WATER_SIZE - LINE.length,
      );
      expect(output.truncated).toBe(true);
    });

    it('keeps a saturated buffer between the low-water mark and the cap', async () => {
      const agentId = await spawnAgent();

      // 2 MB — twice the cap, so the trim runs several times.
      for (let i = 0; i < 2048; i++) {
        sdkControls.emitOutput(LINE);
      }

      const output = manager.readOutput(agentId, 2048);

      expect(output.stdout.length).toBeLessThanOrEqual(MAX_BUFFER_SIZE);
      // A trim cuts to the low-water mark and then forward to the next line
      // boundary, so it can undershoot by at most one line.
      expect(output.stdout.length).toBeGreaterThanOrEqual(
        BUFFER_LOW_WATER_SIZE - LINE.length,
      );
      expect(output.truncated).toBe(true);
    });

    it('counts lines exactly while the buffer is below the cap', async () => {
      const agentId = await spawnAgent();

      sdkControls.emitOutput('alpha\nbeta\n');
      sdkControls.emitOutput('gamma\n');

      const output = manager.readOutput(agentId);
      expect(output.lineCount).toBe(3);
      expect(output.truncated).toBe(false);
    });

    it('reports the lines still in the buffer after a trim, not the lines ever seen', async () => {
      const agentId = await spawnAgent();
      const linesEmitted = 2048;

      for (let i = 0; i < linesEmitted; i++) {
        sdkControls.emitOutput(LINE);
      }

      const output = manager.readOutput(agentId);

      // The invariant that matters: the counter and the buffer agree.
      expect(output.lineCount).toBe(countNewlines(output.stdout));
      expect(output.lineCount).toBeGreaterThan(0);
      expect(output.lineCount).toBeLessThan(linesEmitted);
    });

    // -----------------------------------------------------------------------
    // TASK_2026_326 — `lineCount` describes the strings THIS CALL RETURNS.
    // It used to be read straight off the buffer counters, so the two callers
    // that surface it (`agent-tool.dispatcher`, the MCP formatter's `**Lines:**`
    // row) printed the buffer's thousands next to a twenty-line tail.
    // -----------------------------------------------------------------------

    it('counts the tail it returns, not the buffer behind it', async () => {
      const agentId = await spawnAgent();

      for (let i = 0; i < 50; i++) {
        sdkControls.emitOutput(`line ${i}\n`);
      }

      const tailed = manager.readOutput(agentId, 5);

      // The tail budget excludes the trailing empty split element.
      expect(tailed.lineCount).toBe(countNewlines(tailed.stdout));
      expect(tailed.lineCount).toBeLessThan(6);

      // The full read still reports all 50 — the tail shrank the answer, not
      // the buffer.
      expect(manager.readOutput(agentId).lineCount).toBe(50);
    });

    it('counts what the adapter parsed out, not the raw bytes', async () => {
      // A real adapter's `parseOutput` strips protocol framing; every dropped
      // line was being counted as if the reader could see it.
      (sdkAdapter.parseOutput as jest.Mock).mockImplementation((raw: string) =>
        raw
          .split('\n')
          .filter((line) => !line.startsWith('#'))
          .join('\n'),
      );
      const agentId = await spawnAgent();

      sdkControls.emitOutput('#framing\nreal one\n#framing\nreal two\n');

      const output = manager.readOutput(agentId);

      expect(output.lineCount).toBe(countNewlines(output.stdout));
      expect(output.lineCount).toBe(2);
    });

    describe('append cost past saturation', () => {
      beforeEach(() => {
        // The measurement below needs a real clock, and jest's modern fake
        // timers fake `performance` alongside `setTimeout`.
        jest.useFakeTimers({ doNotFake: ['performance'] });
      });

      it('stays cheap for many small chunks once the buffer is saturated', async () => {
        const agentId = await spawnAgent();

        // Saturate first, in 1 KB lines, so the measured loop starts at the cap.
        for (let i = 0; i < 1024; i++) {
          sdkControls.emitOutput(LINE);
        }

        const chunk = `${'y'.repeat(99)}\n`; // 100 B
        const chunkCount = 10_000; // ~1 MB, so the trim runs ~4 times

        const startedAt = performance.now();
        for (let i = 0; i < chunkCount; i++) {
          sdkControls.emitOutput(chunk);
        }
        const elapsedMs = performance.now() - startedAt;

        // With the overflow-only trim this loop copied ~1 MB per chunk — 10 GB
        // of string copying, tens of seconds. With the low-water trim it copies
        // ~768 KB roughly four times. The bound is two orders of magnitude
        // above the fixed cost and two below the broken one, so it separates
        // the two without being a wall-clock coin flip.
        expect(elapsedMs).toBeLessThan(500);
        expect(manager.readOutput(agentId).stdout.length).toBeLessThanOrEqual(
          MAX_BUFFER_SIZE,
        );
      });
    });
  });

  /**
   * TASK_2026_323 B9 — every per-agent timer must be unref'd.
   *
   * These are watchdogs and housekeeping ticks: they must fire IF the process
   * is alive, and must never be the reason it stays alive. Ref'd, one spawned
   * agent pinned the event loop for up to an hour and a completed one for a
   * further thirty minutes. Same defect class as commit 5dc525f02.
   */
  describe("agent timers are unref'd (TASK_2026_323 B9)", () => {
    interface TimerBearingAgent {
      timeoutHandle: NodeJS.Timeout;
      cleanupHandle?: NodeJS.Timeout;
      exitEmitHandle?: NodeJS.Timeout;
    }

    const trackedAgent = (agentId: string): TimerBearingAgent => {
      const agents = (
        manager as unknown as { agents: Map<string, TimerBearingAgent> }
      ).agents;
      const tracked = agents.get(agentId);
      if (!tracked) throw new Error(`No tracked agent for ${agentId}`);
      return tracked;
    };

    const flushTimerFor = (agentId: string): NodeJS.Timeout | undefined =>
      (
        outputBuffer as unknown as { flushTimers: Map<string, NodeJS.Timeout> }
      ).flushTimers.get(agentId);

    it('does not hold the loop open with the spawn timeout or the output flush timer', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      expect(trackedAgent(result.agentId).timeoutHandle.hasRef()).toBe(false);

      sdkControls.emitOutput('some output\n');

      const flushTimer = flushTimerFor(result.agentId);
      expect(flushTimer).toBeDefined();
      expect(flushTimer?.hasRef()).toBe(false);
    });

    it('does not hold the loop open with the deferred exit emit or the TTL cleanup timer', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      const tracked = trackedAgent(result.agentId);
      expect(tracked.exitEmitHandle).toBeDefined();
      expect(tracked.exitEmitHandle?.hasRef()).toBe(false);
      expect(tracked.cleanupHandle).toBeDefined();
      expect(tracked.cleanupHandle?.hasRef()).toBe(false);
    });
  });

  /**
   * TASK_2026_326 — the post-abort settle wait is a timer too.
   *
   * `killProcess` tree-kills by PID when the handle exposes one. The ptah-cli
   * handle does not: `query()` owns the `claude` child and reaps it from the
   * same abort we fire, so there is nothing to kill and only the unwind to wait
   * for. That wait used to be a bare `setTimeout(resolve, 500)` — the one timer
   * in this file that skipped `unrefTimer`, on the exact path a host takes on
   * its way out.
   */
  describe("killProcess settle wait is unref'd (TASK_2026_326)", () => {
    it("arms no ref'd timer for a handle that exposes no PID", async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      // The shape this test is about: abort, no `getPid`.
      expect(sdkControls.handle.getPid).toBeUndefined();

      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
      try {
        const stopPromise = manager.stop(result.agentId);
        sdkControls.resolve(1);
        jest.advanceTimersByTime(600);
        await stopPromise;

        const armed = setTimeoutSpy.mock.results
          .map((r) => r.value as { hasRef?: () => boolean })
          .filter((timer) => typeof timer?.hasRef === 'function');

        // Guards against a vacuous pass: the stop path really does arm timers,
        // so an empty `armed` would mean the assertion below checked nothing.
        expect(armed.length).toBeGreaterThan(0);
        expect(armed.filter((timer) => timer.hasRef?.() === true)).toEqual([]);
      } finally {
        setTimeoutSpy.mockRestore();
      }
    });

    it('settles on the handle rather than waiting out the full ceiling', async () => {
      const result = await manager.spawn({
        task: 'Task',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });

      // The run is already over before the stop arrives, so `done` is the
      // answer and no clock has to move for the kill to be considered settled.
      sdkControls.resolve(0);
      await Promise.resolve();
      await Promise.resolve();

      await expect(manager.stop(result.agentId)).resolves.toEqual(
        expect.objectContaining({ agentId: result.agentId }),
      );
    });
  });

  /**
   * TASK_2026_323 B10 — the spawn mutex must not serialize whole spawns.
   *
   * The lock is global to the host. It used to wrap the ENTIRE spawn: CLI
   * detection, the working-directory `realpath`, the 1500 ms harness preflight
   * and the SDK process launch. One slow spawn in session A therefore blocked
   * sessions B and C from starting one at all. It now covers only the
   * check-and-reserve against the concurrent cap.
   *
   * Two things have to hold at once, which is why both tests live here: spawns
   * must OVERLAP, and the cap must still be EXACT.
   */
  describe('spawn concurrency (TASK_2026_323 B10)', () => {
    /** Let queued microtasks and promise chains drain. */
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    describe('spawns overlap outside the lock', () => {
      let overlapManager: AgentProcessManager;
      let ensure: jest.Mock<Promise<void>, [string]>;
      let releasePreflight: () => void;

      beforeEach(() => {
        // The overlap is observed across real microtask turns, and the manager
        // under test arms real (unref'd) watchdog timers it never needs to fire.
        jest.useRealTimers();

        let resolveGate: () => void = () => {
          /* replaced below */
        };
        const gate = new Promise<void>((resolve) => {
          resolveGate = () => resolve();
        });
        releasePreflight = resolveGate;
        ensure = jest.fn<Promise<void>, [string]>(() => gate);

        // Each spawn needs its own handle: one shared handle would make the two
        // agents indistinguishable in the manager's map.
        (sdkAdapter.runSdk as jest.Mock).mockImplementation(() =>
          Promise.resolve(createMockSdkHandle().handle),
        );

        setupVscodeConfig({ maxConcurrentAgents: 3 });

        overlapManager = createManager({
          logger,
          cliDetection,
          workspaceProvider: createMockWorkspaceProvider(),
          reasoningSettings: { effort: { get: jest.fn(() => '') } },
          harnessPreflight: { ensure },
          mcpServerStatus: { getPort: jest.fn<number | null, []>(() => null) },
        }).manager;
      });

      afterEach(async () => {
        releasePreflight();
        await flush();
        jest.useFakeTimers();
      });

      it('runs the second session harness preflight while the first is still inside it', async () => {
        const spawnA = overlapManager.spawn({
          task: 'Session A task',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });
        const spawnB = overlapManager.spawn({
          task: 'Session B task',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });

        await flush();

        // The assertion the whole fix is about. The gate is still closed, so A
        // is parked inside its preflight. Under the old shape B was still
        // queued behind A on the global mutex and had not reached `ensure` at
        // all, so this read 1.
        expect(ensure).toHaveBeenCalledTimes(2);

        releasePreflight();
        const [resultA, resultB] = await Promise.all([spawnA, spawnB]);

        expect(resultA.status).toBe('running');
        expect(resultB.status).toBe('running');
        expect(resultA.agentId).not.toBe(resultB.agentId);
      });
    });

    describe('the cap stays exact under a burst', () => {
      it.each([2, 3])(
        'admits exactly %i spawns from a 10-way burst and rejects the rest',
        async (max) => {
          setupVscodeConfig({ maxConcurrentAgents: max });
          (sdkAdapter.runSdk as jest.Mock).mockImplementation(() =>
            Promise.resolve(createMockSdkHandle().handle),
          );

          const outcomes = await Promise.allSettled(
            Array.from({ length: 10 }, (_, i) =>
              manager.spawn({
                task: `Burst task ${i}`,
                cli: 'codex',
                workingDirectory: '/workspace/root',
              }),
            ),
          );

          const admitted = outcomes.filter((o) => o.status === 'fulfilled');
          const refused = outcomes.filter((o) => o.status === 'rejected');

          // Shrinking the critical section must not widen the cap: the
          // reservation is taken INSIDE the lock precisely so a burst cannot
          // over-admit.
          expect(admitted).toHaveLength(max);
          expect(refused).toHaveLength(10 - max);
          for (const outcome of refused) {
            expect(outcome.reason).toBeInstanceOf(AgentCapacityError);
            expect(
              ((outcome as PromiseRejectedResult).reason as Error).message,
            ).toContain('Maximum concurrent agent limit reached');
          }
        },
      );
    });
  });

  describe('tool-call summary lifecycle release', () => {
    function makeSegmentHandle(): {
      controls: MockSdkHandleControls;
      handle: SdkHandle;
      emitSegment: (segment: CliOutputSegment) => void;
    } {
      const controls = createMockSdkHandle({ supportsContinuation: true });
      controls.abortController.signal.addEventListener('abort', () => {
        controls.resolve(1);
      });
      let onSeg: ((segment: CliOutputSegment) => void) | undefined;
      const handle: SdkHandle = {
        ...controls.handle,
        onSegment: (cb) => {
          onSeg = cb;
        },
      };
      return {
        controls,
        handle,
        emitSegment: (segment) => onSeg?.(segment),
      };
    }

    it.each(['completed', 'failed', 'stopped'] as const)(
      'releases pending tool-call pairing state on %s while preserving summary counters',
      async (ending) => {
        const { controls, handle, emitSegment } = makeSegmentHandle();
        (sdkAdapter.runSdk as jest.Mock).mockResolvedValueOnce(handle);

        const spawned = await manager.spawn({
          task: 'Tool summary lifecycle',
          cli: 'codex',
          workingDirectory: '/workspace/root',
        });

        emitSegment({
          type: 'tool-call',
          content: '',
          toolCallId: 'pending-1',
          toolName: 'Read',
        });
        const tracked = manager['agents'].get(spawned.agentId);
        expect(tracked?.toolCallSummary).toBeDefined();
        if (!tracked?.toolCallSummary) return;
        expect(pendingToolCallCount(tracked.toolCallSummary)).toBe(1);

        if (ending === 'completed') {
          controls.resolve(0);
          await jest.advanceTimersByTimeAsync(1);
        } else if (ending === 'failed') {
          controls.resolve(1);
          await jest.advanceTimersByTimeAsync(1);
        } else {
          await manager.stop(spawned.agentId);
        }

        expect(pendingToolCallCount(tracked.toolCallSummary)).toBe(0);
        const persisted = manager.readOutputForPersistence(spawned.agentId);
        expect(persisted?.toolCallSummary?.totalCalls).toBe(1);
        expect(persisted?.toolCallSummary?.unknownOutcomes).toBe(1);
      },
    );

    it('releases prior lane pending tool-call state when resumed with a new agentId', async () => {
      const first = makeSegmentHandle();
      const second = makeSegmentHandle();
      (sdkAdapter.runSdk as jest.Mock)
        .mockResolvedValueOnce(first.handle)
        .mockResolvedValueOnce(second.handle);

      const firstSpawn = await manager.spawn({
        task: 'Initial run',
        cli: 'codex',
        workingDirectory: '/workspace/root',
      });
      first.emitSegment({
        type: 'tool-call',
        content: '',
        toolCallId: 'open-1',
        toolName: 'Read',
      });
      first.controls.resolve(0);
      await jest.advanceTimersByTimeAsync(1);

      const trackedFirst = manager['agents'].get(firstSpawn.agentId);
      expect(trackedFirst?.toolCallSummary).toBeDefined();
      if (!trackedFirst?.toolCallSummary) return;

      const resumed = await manager.spawn({
        task: 'Resume run',
        cli: 'codex',
        workingDirectory: '/workspace/root',
        resumedFromAgentId: firstSpawn.agentId,
        resumeSessionId: 'cli-sess-resume-1',
      });

      expect(resumed.agentId).not.toBe(firstSpawn.agentId);
      expect(pendingToolCallCount(trackedFirst.toolCallSummary)).toBe(0);
    });
  });
});
