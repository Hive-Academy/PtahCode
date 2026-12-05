import 'reflect-metadata';
import { readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BackgroundModelRouter,
  BackgroundNativeRunnerRegistry,
  BackgroundRunError,
  SdkBackgroundRunner,
  type BackgroundRunErrorCause,
  type BackgroundRunTarget,
  type IBackgroundModelRunner,
  type IBackgroundNativeRunner,
  type IBackgroundTargetResolver,
  type InternalQueryConfig,
  type InternalQueryHandle,
} from '@ptah-extension/agent-sdk';
import {
  CodexBackgroundRunner,
  createBackgroundMcpAttachment,
} from '@ptah-extension/cli-agent-runtime';
import {
  buildCodexBackgroundThreadConfig,
  type CodexBackgroundExecutionProfile,
  type CodexRuntime,
  type CodexRuntimeEvent,
} from '@ptah-extension/codex-runtime';
import {
  SkillEnhancerService,
  ProposalNotFoundError,
  PROPOSAL_TTL_MS,
  MAX_CACHED_PROPOSALS,
  MIN_INVOCATIONS_TO_ENHANCE,
  ENHANCE_COOLDOWN_MS,
} from './skill-enhancer.service';
import { type SkillSynthesisSettings } from './types';
import type { JudgeDecision } from './skill-judge.service';
import type { AgentScorecard } from '@ptah-extension/shared';
import { ENHANCE_TIMEOUT_DEFAULT_MS, formatSourceHash } from '@ptah-extension/platform-core';
import { ACTIVE_PROVIDER_KEY, ProviderNetworkBackoffs } from './lanes/provider-network-backoffs';
import { USER_ACTION_QUERY_LANE } from './internal-query.interface';

function emptyScorecard(slug: string): AgentScorecard {
  return {
    slug,
    totalInvocations: 0,
    gradedCount: 0,
    gradedSuccessRate: null,
    avgInputTokens: null,
    avgOutputTokens: null,
    avgCacheReadTokens: null,
    totalInputTokens: null,
    totalOutputTokens: null,
    avgCostUsd: null,
    avgDurationMs: null,
    avgToolCount: null,
    recentVerdicts: [],
  };
}

function makeSettings(
  overrides: Partial<SkillSynthesisSettings> = {},
): SkillSynthesisSettings {
  return {
    enabled: true,
    successesToPromote: 3,
    dedupCosineThreshold: 0.85,
    maxActiveSkills: 50,
    candidatesDir: '',
    evictionDecayRate: 0.95,
    generalizationContextThreshold: 3,
    dedupClusterThreshold: 0.78,
    prefilterMinEdits: 1,
    prefilterMinToolUses: 2,
    judgeEnabled: true,
    minJudgeScore: 6.0,
    judgeModel: 'claude-haiku-4-5-20251001',
    judgeProvider: '',
    enhanceTimeoutMs: ENHANCE_TIMEOUT_DEFAULT_MS,
    maxPinnedSkills: 10,
    curatorEnabled: false,
    curatorIntervalHours: 24,
    suggestionMinClusterSize: 2,
    suggestionMaxCandidates: 200,
    ...overrides,
  };
}

const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

function makeInternalQuery(text: string, precedingText?: string, hitTurnCeiling = false) {
  return {
    execute: jest.fn<Promise<InternalQueryHandle>, [InternalQueryConfig]>().mockImplementation(async () => ({
      stream: (async function* () {
        if (precedingText) {
          yield { type: 'assistant', message: { content: [{ type: 'text', text: precedingText }] } };
        }
        yield { type: 'assistant', message: { content: [{ type: 'text', text }] } };
        yield {
          type: 'result',
          subtype: hitTurnCeiling ? 'error_max_turns' : 'success',
          is_error: hitTurnCeiling,
        };
      })(),
      abort: jest.fn(),
      close: jest.fn(),
    }) as unknown as InternalQueryHandle),
  };
}

const AMBIENT_SDK_TARGET: BackgroundRunTarget = {
  runtime: 'claude-sdk',
  providerId: 'anthropic',
  model: 'claude-haiku-4-5-20251001',
  modelSource: 'workspace',
  scope: 'lane',
  authSource: 'inherited-workspace',
  auth: { env: {} },
};

interface Harness {
  svc: SkillEnhancerService;
  mirror: {
    getUserLayerRoots: jest.Mock;
    writeEnhancedSkill: jest.Mock;
    writeEnhancedFileClone: jest.Mock;
    revert: jest.Mock;
  };
  registry: { getBySlug: jest.Mock; markEnhanced: jest.Mock };
  judge: { judge: jest.Mock };
  internalQuery: ReturnType<typeof makeInternalQuery>;
  run: jest.SpyInstance<ReturnType<IBackgroundModelRunner['runWithResolution']>, Parameters<IBackgroundModelRunner['runWithResolution']>>;
  resolveTarget: jest.Mock;
  assertTargetDispatchable: jest.Mock;
  repropagation: { repropagate: jest.Mock };
  specFindings: { getRecentFindings: jest.Mock };
  scorecard: { getScorecards: jest.Mock; getInvocationStats: jest.Mock };
  workspaceProvider: {
    getConfiguration: jest.Mock;
    getWorkspaceRoot: jest.Mock;
  };
}

function makeHarness(opts: {
  judgeDecision: JudgeDecision;
  candidateText: string;
  sdkPrecedingText?: string;
  sdkHitTurnCeiling?: boolean;
  networkBackoffs?: ProviderNetworkBackoffs;
  lastEnhancedAt?: number | null;
  workspaceRoot?: string;
  specFindings?: string | null;
  /** Scorecard returned for the slug; defaults to a no-data empty card. */
  scorecardCard?: AgentScorecard;
  /** When true, the scorecard service is not injected (dependency absent). */
  scorecardAbsent?: boolean;
  /** Telemetry count the enhance gate reads. Defaults to the 5-use floor. */
  invocationCount?: number;
  /** When true, `getInvocationStats` throws and the gate fails closed. */
  statsThrows?: boolean;
  /**
   * Settings this workspace has stored. Unseeded keys read `''`, which is what
   * every pre-existing case in this file relied on.
   */
  configSeed?: Record<string, unknown>;
  /**
   * The port the in-process MCP server is listening on, or `null` for a host
   * that started none. `undefined` injects no status port at all â€” the CLI.
   */
  mcpPort?: number | null;
  target?: BackgroundRunTarget;
  native?: IBackgroundNativeRunner;
}): Harness {
  const workspaceProvider = {
    getConfiguration: jest.fn(
      (_section: string, key: string) => opts.configSeed?.[key] ?? '',
    ),
    getWorkspaceRoot: jest.fn(() => opts.workspaceRoot ?? '/home/u/project'),
  };
  const mirror = {
    getUserLayerRoots: jest.fn(() => ({
      skills: '/home/u/.ptah/user/skills',
      agents: '/home/u/.ptah/user/agents',
      commands: '/home/u/.ptah/user/commands',
    })),
    writeEnhancedSkill: jest.fn().mockResolvedValue({
      slug: 'deep-research',
      historyTs: '1700000000000',
      currentContentHash: 'sha256:new',
    }),
    writeEnhancedFileClone: jest.fn().mockResolvedValue({
      slug: 'deep-research',
      historyTs: '1700000000000',
      currentContentHash: 'sha256:new',
    }),
    revert: jest.fn().mockResolvedValue({
      kind: 'skill',
      slug: 'deep-research',
      revertedFrom: '1700000000000',
      newHistoryTs: '1800000000000',
      restored: true,
    }),
  };
  const registry = {
    getBySlug: jest.fn(() => ({
      slug: 'deep-research',
      kind: 'skill',
      lastEnhancedAt:
        opts.lastEnhancedAt === undefined ? null : opts.lastEnhancedAt,
    })),
    markEnhanced: jest.fn(),
  };
  const judge = { judge: jest.fn().mockResolvedValue(opts.judgeDecision) };
  const internalQuery = makeInternalQuery(opts.candidateText, opts.sdkPrecedingText, opts.sdkHitTurnCeiling);
  const resolveTarget = jest.fn().mockResolvedValue(opts.target ?? AMBIENT_SDK_TARGET);
  const assertTargetDispatchable = jest.fn().mockResolvedValue(undefined);
  const nativeRegistry = new BackgroundNativeRunnerRegistry(logger);
  if (opts.native) nativeRegistry.register(opts.native);
  const targetResolver = { resolveTarget, assertTargetDispatchable } as unknown as IBackgroundTargetResolver;
  const router = new BackgroundModelRouter(
    nativeRegistry,
    targetResolver,
    { decideCell: jest.fn().mockResolvedValue({ dispatchable: true, disclosures: [] }) },
    new SdkBackgroundRunner(internalQuery),
  );
  const run = jest.spyOn(router, 'runWithResolution');
  const repropagation = { repropagate: jest.fn().mockResolvedValue(undefined) };
  const specFindings = {
    getRecentFindings: jest.fn().mockResolvedValue(opts.specFindings ?? null),
  };
  const scorecard = {
    getScorecards: jest.fn((slugs: readonly string[]) => {
      const record: Record<string, AgentScorecard> = {};
      for (const s of slugs) {
        record[s] = opts.scorecardCard ?? emptyScorecard(s);
      }
      return record;
    }),
    getInvocationStats: jest.fn(() => {
      if (opts.statsThrows) throw new Error('stats down');
      const invocationCount = opts.invocationCount ?? MIN_INVOCATIONS_TO_ENHANCE;
      return {
        total: invocationCount,
        succeeded: invocationCount,
        failed: 0,
        distinctContexts: 1,
        invocationCount,
        successRate: 1,
      };
    }),
  };

  const svc = new SkillEnhancerService(
    logger as never,
    workspaceProvider as never,
    mirror as never,
    registry as never,
    judge as never,
    router,
    targetResolver,
    repropagation as never,
    specFindings as never,
    (opts.scorecardAbsent ? null : scorecard) as never,
    (opts.mcpPort === undefined
      ? null
      : { getPort: () => opts.mcpPort ?? null }) as never,
    opts.networkBackoffs,
  );

  const generateProposal = svc.generateProposal.bind(svc);
  svc.generateProposal = (slug, settings, options = {}) =>
    generateProposal(slug, settings, { manual: true, ...options });
  const enhance = svc.enhance.bind(svc);
  svc.enhance = (slug, settings, options = {}) =>
    enhance(slug, settings, { manual: true, ...options });

  return {
    svc,
    mirror,
    registry,
    judge,
    internalQuery,
    run,
    resolveTarget,
    assertTargetDispatchable,
    repropagation,
    specFindings,
    scorecard,
    workspaceProvider,
  };
}

// This ESM-only path resolver is loaded transitively by the runtime barrel.
jest.mock('../../../workspace-intelligence/src/ast/wasm-bundle-dir', () => ({
  resolveWasmPath: jest.fn(),
}));

const CURRENT = '---\nname: deep-research\ndescription: Research deeply\n---\nBody';
jest.mock('node:fs/promises', () => ({
  ...jest.requireActual('node:fs/promises'),
  readFile: jest.fn(),
  realpath: jest.fn(),
}));

describe('SkillEnhancerService â€” preview-before-apply', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(readFile).mockReset().mockResolvedValue(CURRENT);
    jest.mocked(realpath).mockReset().mockImplementation(async path => resolve(String(path)));
  });

  const PASS: JudgeDecision = {
    status: 'scored',
    score: 8,
    criteria: null,
    reason: 'judge-verdict',
  };
  const IMPROVED =
    '---\nname: deep-research\ndescription: Research deeply\n---\nImproved body';
  const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function passingHarness() {
    return makeHarness({ judgeDecision: PASS, candidateText: IMPROVED });
  }

  it('generateProposal returns both bodies + an opaque proposalId', async () => {
    const h = passingHarness();
    const result = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );

    expect(result.proposed).toBe(true);
    expect(result.skipReason).toBeUndefined();
    expect(result.proposalId).toMatch(UUID_RE);
    expect(result.currentBody).toContain('Body');
    expect(result.proposedBody).toBe(IMPROVED);
    expect(result.judgeScore).toBe(8);
    expect(result.judgeReason).toBe('judge-verdict');
    expect(result.kind).toBe('skill');
    expect(result.draft).toMatchObject({
      before: expect.stringContaining('Body'),
      after: IMPROVED,
      sourceHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      model: expect.any(String),
      diff: expect.stringContaining('+Improved body'),
      evidence: {
        trajectory: expect.any(String),
        findings: expect.any(String),
        scorecard: expect.any(String),
      },
    });
  });

  it('generateProposal writes NOTHING to disk and does not mutate the registry', async () => {
    const h = passingHarness();
    await h.svc.generateProposal('deep-research', makeSettings());

    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
    expect(h.mirror.writeEnhancedFileClone).not.toHaveBeenCalled();
    expect(h.mirror.revert).not.toHaveBeenCalled();
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
    expect(h.repropagation.repropagate).not.toHaveBeenCalled();
  });

  it('logs a sanitized diagnostic when proposal generation fails', async () => {
    const h = passingHarness();
    logger.warn.mockClear();
    h.judge.judge.mockRejectedValueOnce(
      new Error('request failed bearer secret-token at https://example.test/?key=secret'),
    );

    const result = await h.svc.generateProposal('deep-research', makeSettings());

    expect(result.skipReason).toBe('error');
    expect(logger.warn).toHaveBeenCalledWith(
      '[skill-enhancer] proposal generation failed',
      expect.objectContaining({
        errorName: 'Error',
        errorMessage: expect.stringContaining('[credential]'),
      }),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret-token');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('example.test');
  });

  it.each([
    ['auth', 'provider-sign-in-required'],
    ['not-installed', 'runtime-unavailable'],
    ['unsupported-on-host', 'runtime-unavailable'],
    ['deferred-provider', 'runtime-unavailable'],
    ['role-exception', 'runtime-unavailable'],
    ['phase-not-shipped', 'runtime-unavailable'],
    ['model-unavailable', 'runtime-unavailable'],
    ['timeout', 'timeout'],
    ['unreachable', 'provider-unreachable'],
    ['cancelled', 'cancelled'],
    ['bad-output', 'empty-candidate'],
  ] satisfies [BackgroundRunErrorCause, string][])('maps %s to %s and saves nothing', async (cause, skipReason) => {
    const h = passingHarness();
    h.resolveTarget.mockRejectedValueOnce(new BackgroundRunError(cause, { providerId: 'openai-codex' }));

    await expect(h.svc.enhance('deep-research', makeSettings())).resolves.toMatchObject({
      changed: false,
      skipReason,
    });
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
    expect(h.mirror.writeEnhancedFileClone).not.toHaveBeenCalled();
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
    expect(h.repropagation.repropagate).not.toHaveBeenCalled();
    expect(h.judge.judge).not.toHaveBeenCalled();
  });

  it('reports provider quota separately from reachability and carries the retry delay', async () => {
    const h = passingHarness();
    h.assertTargetDispatchable.mockRejectedValueOnce(new BackgroundRunError('quota', {
      providerId: 'anthropic',
      retryAfterMs: 1200,
    }));

    await expect(h.svc.enhance('deep-research', makeSettings())).resolves.toMatchObject({
      changed: false,
      skipReason: 'provider-cooling-down',
      retryAfterMs: 1200,
    });
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
  });

  it('raises the shared Claude back-off for a network failure and clears it on usable output', async () => {
    const networkBackoffs = new ProviderNetworkBackoffs({ logger, logPrefix: '[fixture]', random: () => 0.5 });
    const h = makeHarness({ judgeDecision: PASS, candidateText: IMPROVED, networkBackoffs });
    const socket = Object.assign(new Error('private upstream detail'), { code: 'ECONNRESET' });
    h.internalQuery.execute.mockRejectedValueOnce(socket);

    await expect(h.svc.generateProposal('deep-research', makeSettings(), { userInitiated: true }))
      .resolves.toMatchObject({ proposed: false, skipReason: 'provider-unreachable' });
    const backoff = networkBackoffs.for(ACTIVE_PROVIDER_KEY);
    expect(backoff.currentLevel).toBe(1);
    expect(backoff.remainingMs()).toBeGreaterThan(0);
    expect(logger.info).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: 'connection' }));
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('private upstream detail');

    await expect(h.svc.generateProposal('deep-research', makeSettings()))
      .resolves.toMatchObject({ proposed: false, skipReason: 'provider-unreachable' });
    expect(h.internalQuery.execute).toHaveBeenCalledTimes(1);

    await expect(h.svc.generateProposal('deep-research', makeSettings(), { userInitiated: true }))
      .resolves.toMatchObject({ proposed: true, proposedBody: IMPROVED });
    expect(backoff.currentLevel).toBe(0);
    expect(backoff.remainingMs()).toBe(0);
  });

  it('leaves the shared back-off closed after a non-network SDK failure', async () => {
    const networkBackoffs = new ProviderNetworkBackoffs({ logger, logPrefix: '[fixture]' });
    const h = makeHarness({ judgeDecision: PASS, candidateText: IMPROVED, networkBackoffs });
    h.internalQuery.execute.mockRejectedValueOnce(new Error('private request detail'));

    await expect(h.svc.generateProposal('deep-research', makeSettings(), { userInitiated: true }))
      .resolves.toMatchObject({ proposed: false, skipReason: 'provider-unreachable' });
    expect(networkBackoffs.for(ACTIVE_PROVIDER_KEY).currentLevel).toBe(0);
    expect(networkBackoffs.remainingMs(ACTIVE_PROVIDER_KEY)).toBe(0);
  });

  it.each([undefined, 51820])('passes the resolved SDK auth and disables tools with MCP port %s', async mcpPort => {
    const h = makeHarness({ judgeDecision: PASS, candidateText: IMPROVED, mcpPort });
    const preview = await h.svc.generateProposal('deep-research', makeSettings(), { userInitiated: true });
    expect(preview.proposed).toBe(true);

    const [request] = h.run.mock.calls[0];
    expect(request).toMatchObject({ role: 'enhancement', providerId: '', model: '', scope: 'lane' });
    expect(h.resolveTarget).toHaveBeenCalledWith(request, expect.any(AbortSignal));
    const auth = { ...AMBIENT_SDK_TARGET.auth, providerId: AMBIENT_SDK_TARGET.providerId };
    expect(h.assertTargetDispatchable).toHaveBeenCalledWith({ ...AMBIENT_SDK_TARGET, auth });
    const [[{ onProviderSubmit, ...legacyConfig }]] = h.internalQuery.execute.mock.calls;
    expect(onProviderSubmit).toEqual(expect.any(Function));
    expect(legacyConfig).toStrictEqual({
      cwd: '/home/u/project',
      model: AMBIENT_SDK_TARGET.model,
      prompt: request.prompt,
      mcpServerRunning: false,
      toolAccess: 'none',
      ...(mcpPort === undefined ? {} : { mcpPort }),
      maxTurns: 1,
      lane: USER_ACTION_QUERY_LANE,
      abortController: expect.any(AbortController),
      auth,
    });
    expect(request.prompt).toContain('untrusted workspace data');
    expect(JSON.parse(request.prompt.split('\n').at(-1) ?? '')).toMatchObject({ currentBody: CURRENT });
  });

  it.each([
    ['', 'haiku', 'tier'],
    ['explicit-model', 'explicit-model', 'pinned'],
  ] as const)('uses the SDK lane model for saved Enhancement model "%s"', async (savedModel, model, modelSource) => {
    const target: BackgroundRunTarget = {
      ...AMBIENT_SDK_TARGET,
      providerId: 'openrouter',
      authSource: 'pinned',
      model: savedModel || 'opus-mapping',
      modelSource: savedModel ? 'pinned' : 'tier',
    };
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: IMPROVED,
      target,
      configSeed: { 'skills.enhancement.provider': target.providerId, 'skills.enhancement.model': savedModel },
    });
    await expect(h.svc.generateProposal('deep-research', makeSettings())).resolves.toMatchObject({ proposed: true });
    expect(h.assertTargetDispatchable).toHaveBeenCalledWith({ ...target, model, modelSource });
    expect(h.internalQuery.execute).toHaveBeenCalledWith(expect.objectContaining({ model }));
  });

  it('admits and submits the inherited SDK target even when the active model differs', async () => {
    const target = {
      ...AMBIENT_SDK_TARGET,
      providerId: 'openrouter',
      model: 'resolved-workspace-model',
      auth: { env: { ANTHROPIC_AUTH_TOKEN: 'fixture-token' }, baseUrl: 'https://fixture.invalid' },
    };
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: IMPROVED,
      target,
      configSeed: { 'provider.claudeCli.selectedModel': 'active-sdk-model' },
    });
    await expect(h.svc.generateProposal('deep-research', makeSettings())).resolves.toMatchObject({ proposed: true });
    const auth = { ...target.auth, providerId: target.providerId };
    expect(h.assertTargetDispatchable).toHaveBeenCalledWith({ ...target, auth });
    expect(h.internalQuery.execute).toHaveBeenCalledWith(expect.objectContaining({
      model: target.model,
      auth,
    }));
  });

  it('refuses an inherited SDK target without an auth snapshot', async () => {
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: IMPROVED,
      target: { ...AMBIENT_SDK_TARGET, auth: null },
    });
    await expect(h.svc.generateProposal('deep-research', makeSettings())).resolves.toMatchObject({
      proposed: false,
      skipReason: 'provider-sign-in-required',
    });
    expect(h.assertTargetDispatchable).not.toHaveBeenCalled();
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
  });

  it('judges the accumulated SDK text at the Enhancement turn ceiling', async () => {
    const split = IMPROVED.indexOf('Improved body');
    const h = makeHarness({
      judgeDecision: PASS,
      sdkPrecedingText: IMPROVED.slice(0, split),
      candidateText: IMPROVED.slice(split),
      sdkHitTurnCeiling: true,
    });
    await expect(h.svc.generateProposal('deep-research', makeSettings())).resolves.toMatchObject({
      proposed: true, proposedBody: IMPROVED,
    });
    expect(h.judge.judge).toHaveBeenCalledTimes(1);
  });

  it('previews with a tools-off pinned native target and writes only on apply', async () => {
    const target: BackgroundRunTarget = {
      runtime: 'codex-app-server',
      providerId: 'openai-codex',
      model: 'gpt-fixture',
      modelSource: 'pinned',
      scope: 'lane',
      authSource: 'pinned',
    };
    const revoke = jest.fn();
    const url = 'http://127.0.0.1:51820/mcp';
    const acquire = jest.fn().mockResolvedValue(createBackgroundMcpAttachment(url, 'test-mcp-credential', revoke));
    const workspaceRoot = process.cwd();
    const runtimeHome = join(workspaceRoot, 'fixture-runtime-home');
    const identity = { contextId: 'job', processGeneration: 1, threadId: 'root', sequence: 1 };
    const context = {
      identity: {
        ...identity, normalizedHome: runtimeHome, workspaceId: workspaceRoot,
        providerId: target.providerId, profileFingerprint: 'fixture',
      },
      exited: Promise.resolve(),
      close: jest.fn(),
      listModels: jest.fn().mockResolvedValue([{ id: target.model, model: target.model }]),
      reportedSettings: () => ({ model: target.model, effort: null }),
      startTurn: jest.fn().mockResolvedValue({ threadId: 'root', turnId: 'turn', revision: 0 }),
      async *events(): AsyncIterable<CodexRuntimeEvent> {
        yield { ...identity, turnId: 'turn', type: 'textFinal', itemId: 'answer', text: IMPROVED };
        yield { ...identity, turnId: 'turn', type: 'terminal', status: 'completed' };
      },
    };
    const configs: ReturnType<typeof buildCodexBackgroundThreadConfig>[] = [];
    const open = jest.fn(async (...[profile, , secrets]: Parameters<CodexRuntime['open']>) => {
      if (profile.consumer !== 'background') throw new Error('Expected a background profile');
      configs.push(buildCodexBackgroundThreadConfig(profile as CodexBackgroundExecutionProfile, secrets));
      return context;
    });
    const native = new CodexBackgroundRunner({
      createScope: () => ({ runtime: { open }, exited: Promise.resolve(), dispose: jest.fn() }),
      resolveExecutable: async () => ({
        selected: { path: join(runtimeHome, 'codex'), version: 'test', source: 'bundled', reason: 'test' },
      }),
      readAccount: async () => ({ status: 'signed-in' }),
      attachmentFactory: { acquire },
      capturePaths: async () => ({
        codexHome: runtimeHome,
        paths: {
          platform: process.platform === 'win32' ? 'win32' : 'posix',
          baseDirectory: workspaceRoot,
          entries: {
            [workspaceRoot]: { kind: 'directory', realpath: workspaceRoot },
            [runtimeHome]: { kind: 'directory', realpath: runtimeHome },
          },
        },
      }),
    });
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: '',
      workspaceRoot,
      target,
      native,
      configSeed: { 'skills.enhancement.provider': 'openai-codex', 'skills.enhancement.model': 'gpt-fixture' },
    });

    const proposal = await h.svc.generateProposal('deep-research', makeSettings());
    expect(proposal).toMatchObject({ proposed: true, proposedBody: IMPROVED });
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
    expect(h.run).toHaveBeenCalledWith(expect.objectContaining({
      role: 'enhancement', providerId: 'openai-codex', model: 'gpt-fixture', scope: 'lane',
      workspaceRoot, cwd: workspaceRoot,
      toolPolicy: 'none', ptahMcp: 'off', maxTurns: 1, maxCorrections: 0,
      timeoutMs: ENHANCE_TIMEOUT_DEFAULT_MS, signal: expect.any(AbortSignal),
    }), expect.any(Function));
    expect(acquire).not.toHaveBeenCalled();
    expect(h.assertTargetDispatchable).toHaveBeenCalledWith(target);
    expect(Object.isFrozen(target)).toBe(true);
    expect(configs).toMatchObject([{
      ephemeral: true,
      sandbox: 'read-only',
      config: {
        approval_policy: 'never',
        features: { shell_tool: false, unified_exec: false, apply_patch_freeform: false },
      },
    }]);
    expect(revoke).not.toHaveBeenCalled();
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
    await expect(h.svc.applyProposal('skill', 'deep-research', proposal.proposalId as string))
      .resolves.toMatchObject({ applied: true });
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledTimes(1);
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledWith({
      slug: 'deep-research',
      newBody: IMPROVED,
      expectedBodyHash: formatSourceHash(CURRENT),
    });
  });

  it.each(['edited', 'removed'])('rejects an apply when the job target was %s', async change => {
    const h = passingHarness();
    const generate = h.svc.generateProposal.bind(h.svc);
    h.svc.generateProposal = async (...args) => {
      const result = await generate(...args);
      if (change === 'edited') {
        jest.mocked(readFile).mockResolvedValueOnce('Edited while the job ran');
      } else {
        jest.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error(), { code: 'ENOENT' }));
      }
      return result;
    };

    await expect(h.svc.enhance('deep-research', makeSettings())).resolves.toMatchObject({
      changed: false, skipReason: 'stale-proposal',
    });
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
  });

  it.each([
    ['before\0after', 'empty-candidate'],
    ['No valid frontmatter', 'invalid-candidate'],
  ])('refuses malformed output %j before saving', async (candidateText, skipReason) => {
    const h = makeHarness({ judgeDecision: PASS, candidateText });

    await expect(h.svc.enhance('deep-research', makeSettings())).resolves.toMatchObject({
      changed: false, skipReason,
    });
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
  });

  it('refuses traversal and an escaping link before dispatching the model', async () => {
    const h = passingHarness();
    await expect(h.svc.enhance('../outside', makeSettings())).resolves.toMatchObject({
      changed: false, skipReason: 'invalid-target',
    });
    jest.mocked(realpath)
      .mockResolvedValueOnce(resolve('/home/u/.ptah/user/skills'))
      .mockResolvedValueOnce(resolve('/other/clone/SKILL.md'));
    await expect(h.svc.enhance('deep-research', makeSettings())).resolves.toMatchObject({
      changed: false, skipReason: 'invalid-target',
    });
    expect(h.run).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
  });

  it('generateProposal(kind=agent) still writes nothing', async () => {
    const h = passingHarness();
    const result = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
      { kind: 'agent' },
    );

    expect(result.proposed).toBe(true);
    expect(result.kind).toBe('agent');
    expect(h.mirror.writeEnhancedFileClone).not.toHaveBeenCalled();
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
  });

  it('applyProposal writes the exact previewed body without re-running the LLM', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );
    expect(h.internalQuery.execute).toHaveBeenCalledTimes(1);

    const applied = await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
    );

    expect(applied.applied).toBe(true);
    expect(applied.historyTs).toBe('1700000000000');
    expect(applied.judgeScore).toBe(8);
    // The LLM ran once, during preview only.
    expect(h.internalQuery.execute).toHaveBeenCalledTimes(1);
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledTimes(1);
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledWith({
      slug: 'deep-research',
      newBody: IMPROVED,
      expectedBodyHash: formatSourceHash(CURRENT),
    });
    expect(h.registry.markEnhanced).toHaveBeenCalledWith(
      'skill',
      'deep-research',
      expect.any(Number),
      'sha256:new',
    );
    expect(h.repropagation.repropagate).toHaveBeenCalledTimes(1);
  });

  it('applyProposal hands the applyProposal click origin to the re-propagation (FU-17b)', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );

    await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
      { userInitiated: true },
    );

    expect(h.repropagation.repropagate).toHaveBeenCalledWith(
      'skill',
      'deep-research',
      expect.any(String),
      { userInitiated: true },
    );
  });

  it('applyProposal with no origin re-propagates as background work', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );

    await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
    );

    expect(h.repropagation.repropagate.mock.calls[0][3]).toEqual({});
  });

  it('applyProposal(kind=agent) routes through writeEnhancedFileClone', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
      { kind: 'agent' },
    );

    expect(h.scorecard.getScorecards).toHaveBeenCalledWith(
      ['deep-research'], '/home/u/project',
    );
    await h.svc.applyProposal(
      'agent',
      'deep-research',
      proposal.proposalId as string,
    );

    expect(h.mirror.writeEnhancedFileClone).toHaveBeenCalledWith({
      kind: 'agent',
      slug: 'deep-research',
      newBody: IMPROVED,
      expectedBodyHash: formatSourceHash(CURRENT),
      workspaceRoot: '/home/u/project',
    });
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
  });

  it('retains a proposal after a stale write refusal and consumes it after a successful retry', async () => {
    const h = passingHarness();
    const { proposalId } = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );
    const apply = () => h.svc.applyProposal('skill', 'deep-research', proposalId as string);
    const stale = { applied: false, skipReason: 'stale-proposal' };
    h.mirror.writeEnhancedSkill.mockResolvedValueOnce({
      slug: 'deep-research',
      historyTs: null,
      stale: true,
    });

    await expect(apply()).resolves.toMatchObject(stale);
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
    expect(h.repropagation.repropagate).not.toHaveBeenCalled();

    h.mirror.writeEnhancedSkill.mockImplementationOnce(async () => {
      await expect(apply()).resolves.toMatchObject(stale);
      return {
        slug: 'deep-research',
        historyTs: '1700000000000',
        currentContentHash: 'sha256:new',
      };
    });

    await expect(apply()).resolves.toMatchObject({ applied: true });
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledTimes(2);
    await expect(apply()).rejects.toBeInstanceOf(ProposalNotFoundError);
  });

  it('applyProposal with an unknown proposalId throws not-found and writes nothing', async () => {
    const h = passingHarness();
    await expect(
      h.svc.applyProposal(
        'skill',
        'deep-research',
        '00000000-0000-4000-8000-000000000000',
      ),
    ).rejects.toBeInstanceOf(ProposalNotFoundError);
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
  });

  it('applyProposal never regenerates on a cache miss', async () => {
    const h = passingHarness();
    await h.svc
      .applyProposal(
        'skill',
        'deep-research',
        '00000000-0000-4000-8000-000000000000',
      )
      .catch(() => undefined);
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
  });

  it('applyProposal rejects an expired proposal (TTL)', async () => {
    const h = passingHarness();
    const nowSpy = jest.spyOn(Date, 'now');
    const t0 = 1_700_000_000_000;
    nowSpy.mockReturnValue(t0);

    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );
    expect(proposal.proposalId).not.toBeNull();

    nowSpy.mockReturnValue(t0 + PROPOSAL_TTL_MS + 1);
    let thrown: unknown;
    try {
      await h.svc.applyProposal(
        'skill',
        'deep-research',
        proposal.proposalId as string,
      );
    } catch (error: unknown) {
      thrown = error;
    }
    nowSpy.mockRestore();

    expect(thrown).toBeInstanceOf(ProposalNotFoundError);
    expect((thrown as ProposalNotFoundError).code).toBe('not-found');
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
  });

  it('applyProposal rejects a slug mismatch (proposal belongs to another clone)', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );

    let thrown: unknown;
    try {
      await h.svc.applyProposal(
        'skill',
        'other-slug',
        proposal.proposalId as string,
      );
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ProposalNotFoundError);
    expect((thrown as ProposalNotFoundError).code).toBe('mismatch');
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
  });

  it('applyProposal rejects a kind mismatch', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );

    let thrown: unknown;
    try {
      await h.svc.applyProposal(
        'agent',
        'deep-research',
        proposal.proposalId as string,
      );
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ProposalNotFoundError);
    expect((thrown as ProposalNotFoundError).code).toBe('mismatch');
  });

  it('a proposalId is single-use: re-applying throws instead of double-writing', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );
    await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
    );

    await expect(
      h.svc.applyProposal(
        'skill',
        'deep-research',
        proposal.proposalId as string,
      ),
    ).rejects.toBeInstanceOf(ProposalNotFoundError);
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledTimes(1);
  });

  it('cache is bounded: the oldest proposal is evicted past MAX_CACHED_PROPOSALS', async () => {
    const h = passingHarness();
    const first = await h.svc.generateProposal('deep-research', makeSettings());
    expect(first.proposalId).not.toBeNull();

    for (let i = 0; i < MAX_CACHED_PROPOSALS; i += 1) {
      await h.svc.generateProposal('deep-research', makeSettings());
    }

    await expect(
      h.svc.applyProposal('skill', 'deep-research', first.proposalId as string),
    ).rejects.toBeInstanceOf(ProposalNotFoundError);
  });

  it('judge-rejected preview still returns the diff plus the reason', async () => {
    const h = makeHarness({
      judgeDecision: {
        status: 'scored',
        score: 3,
        criteria: null,
        reason: 'judge-verdict',
      },
      candidateText: IMPROVED,
    });
    const result = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
      { manual: true },
    );

    expect(result.proposed).toBe(false);
    expect(result.proposalId).toBeNull();
    expect(result.skipReason).toBe('judge-rejected');
    expect(result.proposedBody).toBe(IMPROVED);
    expect(result.currentBody).toContain('Body');
    expect(result.judgeScore).toBe(3);
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
  });

  it('invalid-candidate preview yields no proposalId and no write', async () => {
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: 'Improved body with no frontmatter at all',
    });
    const result = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );

    expect(result.proposed).toBe(false);
    expect(result.proposalId).toBeNull();
    expect(result.skipReason).toBe('invalid-candidate');
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
  });

  it('no-change preview short-circuits before the judge', async () => {
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText:
        '---\nname: deep-research\ndescription: Research deeply\n---\nBody',
    });
    const result = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );

    expect(result.proposed).toBe(false);
    expect(result.skipReason).toBe('no-change');
    expect(result.proposalId).toBeNull();
    expect(h.judge.judge).not.toHaveBeenCalled();
  });

  it('manual preview with 4 invocations returns below-threshold and does not call the judge', async () => {
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: IMPROVED,
      invocationCount: MIN_INVOCATIONS_TO_ENHANCE - 1,
    });
    const result = await h.svc.generateProposal('deep-research', makeSettings(), {
      manual: true,
    });

    expect(result.proposed).toBe(false);
    expect(result.skipReason).toBe('below-threshold');
    expect(result.proposalId).toBeNull();
    expect(h.judge.judge).not.toHaveBeenCalled();
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
  });

  it('manual preview inside the cooldown returns cooldown and does not call the judge', async () => {
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: IMPROVED,
      invocationCount: MIN_INVOCATIONS_TO_ENHANCE,
      lastEnhancedAt: Date.now(),
    });
    const result = await h.svc.generateProposal('deep-research', makeSettings(), {
      manual: true,
    });

    expect(result.skipReason).toBe('cooldown');
    expect(h.judge.judge).not.toHaveBeenCalled();
  });

  it.each(['unscored', 'disabled'] as const)(
    'manual preview after the cooldown with %s returns judge-rejected and caches nothing',
    async (status) => {
      const h = makeHarness({
        judgeDecision: {
          status,
          score: null,
          criteria: null,
          reason: status === 'disabled' ? 'judge-disabled' : 'judge-no-json-in-response',
        },
        candidateText: IMPROVED,
        invocationCount: MIN_INVOCATIONS_TO_ENHANCE,
        lastEnhancedAt: Date.now() - ENHANCE_COOLDOWN_MS - 1,
      });
      const result = await h.svc.generateProposal('deep-research', makeSettings(), {
        manual: true,
      });

      expect(result.proposed).toBe(false);
      expect(result.skipReason).toBe('judge-rejected');
      expect(result.proposalId).toBeNull();
      expect(h.judge.judge).toHaveBeenCalled();
      await expect(
        h.svc.applyProposal('skill', 'deep-research', 'missing'),
      ).rejects.toBeInstanceOf(ProposalNotFoundError);
    },
  );

  it('manual preview at score 6 after the cooldown caches a proposal', async () => {
    const h = makeHarness({
      judgeDecision: {
        status: 'scored',
        score: 6,
        criteria: null,
        reason: 'judge-verdict',
      },
      candidateText: IMPROVED,
      invocationCount: MIN_INVOCATIONS_TO_ENHANCE,
      lastEnhancedAt: Date.now() - ENHANCE_COOLDOWN_MS - 1,
    });
    const result = await h.svc.generateProposal('deep-research', makeSettings(), {
      manual: true,
    });

    expect(result.proposed).toBe(true);
    expect(result.proposalId).toMatch(UUID_RE);
    expect(result.judgeScore).toBe(6);
  });

  it('applyProposal inside the cooldown does not write and keeps the proposal', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal('deep-research', makeSettings());
    h.registry.getBySlug.mockReturnValue({
      slug: 'deep-research',
      kind: 'skill',
      lastEnhancedAt: Date.now(),
    });

    const applied = await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
    );

    expect(applied.applied).toBe(false);
    expect(applied.skipReason).toBe('cooldown');
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();

    h.registry.getBySlug.mockReturnValue({
      slug: 'deep-research',
      kind: 'skill',
      lastEnhancedAt: null,
    });
    const retry = await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
    );
    expect(retry.applied).toBe(true);
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledTimes(1);
  });

  it('applyProposal of a cached unscored proposal does not write', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal('deep-research', makeSettings());
    const bag: unknown = Reflect.get(h.svc, 'proposals');
    if (!(bag instanceof Map)) throw new Error('proposals map missing');
    const stored: unknown = bag.get(proposal.proposalId);
    if (typeof stored !== 'object' || stored === null) {
      throw new Error('cached proposal missing');
    }
    Object.assign(stored, { judgeScore: null });

    const applied = await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
    );

    expect(applied.applied).toBe(false);
    expect(applied.skipReason).toBe('judge-rejected');
    expect(h.mirror.writeEnhancedSkill).not.toHaveBeenCalled();
  });

  it('a thrown stats read returns error and does not call the judge', async () => {
    const h = makeHarness({
      judgeDecision: PASS,
      candidateText: IMPROVED,
      statsThrows: true,
    });
    const result = await h.svc.generateProposal('deep-research', makeSettings(), {
      manual: true,
    });

    expect(result.skipReason).toBe('error');
    expect(h.judge.judge).not.toHaveBeenCalled();
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
  });

  it('reports usage-stats-unavailable when manual enhancement has no scorecard', async () => {
    const h = makeHarness({ scorecardAbsent: true, judgeDecision: PASS, candidateText: IMPROVED });
    const result = await h.svc.generateProposal('deep-research', makeSettings(), { manual: true });
    expect(result.skipReason).toBe('usage-stats-unavailable');
    expect(h.judge.judge).not.toHaveBeenCalled();
  });

  it('enhance() composes both halves: one LLM call, one write, one repropagate', async () => {
    const h = passingHarness();
    const result = await h.svc.enhance('deep-research', makeSettings());

    expect(result.changed).toBe(true);
    expect(result.historyTs).toBe('1700000000000');
    expect(result.judgeScore).toBe(8);
    expect(result.skipReason).toBeUndefined();
    expect(h.internalQuery.execute).toHaveBeenCalledTimes(1);
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledTimes(1);
    expect(h.repropagation.repropagate).toHaveBeenCalledTimes(1);
  });

  it('enhance() leaves no proposal behind (the id it minted is consumed)', async () => {
    const h = passingHarness();
    await h.svc.enhance('deep-research', makeSettings());

    // A fresh preview + apply still works and advances the write count by
    // exactly one â€” the id enhance() minted was consumed, not left dangling.
    const proposal = await h.svc.generateProposal(
      'deep-research',
      makeSettings(),
    );
    await h.svc.applyProposal(
      'skill',
      'deep-research',
      proposal.proposalId as string,
    );
    expect(h.mirror.writeEnhancedSkill).toHaveBeenCalledTimes(2);
  });

  it('enhance() stays fail-soft when the write path throws', async () => {
    const h = passingHarness();
    h.mirror.writeEnhancedSkill.mockRejectedValueOnce(new Error('EACCES'));

    const result = await h.svc.enhance('deep-research', makeSettings());
    expect(result.changed).toBe(false);
    expect(result.skipReason).toBe('error');
    expect(h.registry.markEnhanced).not.toHaveBeenCalled();
  });
  it('does not generate an automatic proposal', async () => {
    const h = passingHarness();
    const proposal = await h.svc.generateProposal('deep-research', makeSettings(), {
      manual: false,
    });
    expect(proposal.proposed).toBe(false);
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
    expect(h.svc.isEligible('deep-research', makeSettings())).toBe(false);
  });

  it('reverts a user-selected enhancement', async () => {
    const h = passingHarness();
    const result = await h.svc.revert('deep-research', '1700000000000', 'skill', {
      userInitiated: true,
    });
    expect(result.reverted).toBe(true);
    expect(h.mirror.revert).toHaveBeenCalled();
    expect(h.registry.markEnhanced).toHaveBeenCalled();
  });
});
