import { deriveChoiceEvidence } from './matrix/choice-evidence';
import { RotationStore, CHALLENGE_CLOCK_KEY } from './ranking/rotation.store';
import { container } from 'tsyringe';
import { DecisionBriefSchema } from './contracts/decision-brief.schema';
import { decideTrace } from './brief/trace-gate.test-support';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { DECISION_MODEL_TIMEOUT_MIN_MS, DECISION_MODEL_TIMEOUT_SETTING_KEY, ROUTING_RULES_SETTING_KEY } from '@ptah-extension/shared';
import { passThroughGuard } from './decision-model/__fixtures__/pass-through-guard';
import { registerLaneRoutingServices } from './di/register';
import { LANE_ROUTING_TOKENS } from './di/tokens';
import {
  createMockFileSystemProvider,
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import type {
  CliDetectionResult,
  CliType,
  LaneLimitState,
} from '@ptah-extension/shared';

import { GateResultSchema, type LimitEvidence } from './contracts/route-decide-result.schema';
import { HostRoutingSetting } from './scope/host-routing-setting';
import { PreflightReuseCache } from './scope/preflight-reuse-cache';
import { DecisionGuard } from './decision-model/decision-guard';
import type { DecisionPayload } from './decision-model/decision-payload';
import { DecisionModelConfig } from './decision-model/decision-model.config';
import {
  SYSTEM_ONE_CONTROL_PATH,
  type DecisionModelStatusDto,
} from './decision-model/decision-model.types';
import type { StructuredDecisionCompleter } from './decision-model/structured-decision.port';
import {
  SYSTEM_ONE_PATH,
  type SystemOneCallResult,
  type SystemOneClientOptions,
  type SystemOneFetch,
} from './decision-model/system-one.client';
import type { LaneModelListing } from './lane-model-listing.port';
import type { LaneRoutingLogger } from './lane-routing-logger';
import type { PhaseDefinitionReader } from './phase-definition-reader.port';
import { PhaseDefinitionFileReader } from './phase-definition-file.reader';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FAMILY_PROFILE_MODEL } from './matrix/matrix.types';
import { EMPTY_OUTCOME_FIGURES } from './matrix/outcome-figures';
import { rankingMatrixFixture } from './pipeline/ready-ranking-evidence.test-support';
import type { RouteMatrix } from './pipeline/gather';
import { systemOneClientOptions } from './pipeline/model-refine';
import { resolveLaneFamily } from './ranking/candidate.types';
import {
  emptyRotationState,
  type RotationState,
} from './ranking/rotation.store';
import type { RouteCandidateSource } from './route-candidate-source.port';
import {
  RouteDecideService,
  type RouteDecideSeams,
  type RouteDecideDependencies,
} from './route-decide.service';
import {
  DECISION_REQUEST_TIMEOUT_MS,
  GATHER_BUDGET_MS,
  DECISION_QUESTIONS_PER_CALL,
  ROUTE_DEADLINE_MS,
  ROUTE_RETURN_RESERVE_MS,
} from './routing-constants';

const SELECTION_KEY = 'ptah.agentOrchestration.decisionModel';
const OLLAMA = { kind: 'ollama', model: 'nimble' } as const;
const LIVE_DETAIL = 'model "nimble" not found';
const VERSION_PATH = '/api/version';
const GO_NOT_FOUND = { status: 404, body: '404 page not found' };
const VERSION_OK = { status: 200, body: '{"version":"0.40.0"}' };
const MODEL_REQUIRED = { status: 400, body: '{"error":"model is required"}' };

interface FakeRoute {
  readonly status: number;
  readonly body: string;
}

function testLogger(): LaneRoutingLogger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function lane(cli: CliType): CliDetectionResult {
  return { cli, installed: true, messagingMode: 'none' };
}

const THREE = [lane('codex'), lane('grok'), lane('opencode')] as const;

function neutralMatrix(): RouteMatrix {
  return {
    load: async () => ({
      outcomeFigures: EMPTY_OUTCOME_FIGURES,
      reasons: [],
      resolve: (family, model, taskKind) => ({
        family,
        model,
        profileModel: FAMILY_PROFILE_MODEL,
        taskKind,
        cell: { kind: 'unknown' },
        score: 50,
        noProfile: true,
      }),
    }),
  };
}

function memoryRotation(): {
  load(): { state: RotationState; reason: null };
  save(state: RotationState): Promise<{ persisted: boolean }>;
} {
  let state = emptyRotationState();
  return {
    load: () => ({ state, reason: null }),
    save: async (next) => {
      state = next;
      return { persisted: true };
    },
  };
}

function candidateSource(
  rows:
    | readonly CliDetectionResult[]
    | (() => Promise<readonly CliDetectionResult[]>),
  limits?: ReadonlyMap<string, LaneLimitState> | null,
): RouteCandidateSource {
  return {
    rows: typeof rows === 'function' ? rows : async () => rows,
    limits: async () => (limits === undefined ? new Map() : limits),
    roles: async () => [],
  };
}

function listingOf(list: LaneModelListing['list']): LaneModelListing {
  return { list };
}

function fakeFetch(routes: Record<string, FakeRoute>): SystemOneFetch {
  return async (url) => {
    const path = new URL(url).pathname;
    const route = routes[path] ?? GO_NOT_FOUND;
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      text: async () => route.body,
    };
  };
}

const warmResidency = fakeFetch({
  '/api/ps': { status: 200, body: '{"models":[{"name":"nimble:latest"}]}' },
});

function configFor(
  selection: unknown,
  fetchImpl: SystemOneFetch,
  structured?: StructuredDecisionCompleter,
): DecisionModelConfig {
  return new DecisionModelConfig(
    createMockWorkspaceProvider({
      config: selection === undefined ? {} : { [SELECTION_KEY]: selection },
    }),
    createMockSecretStorage(),
    createMockStateStorage(),
    testLogger(),
    structured,
    { fetch: fetchImpl, now: () => 1_000 },
  );
}

function answersFor(
  payload: DecisionPayload,
  choice: (
    key: string,
    index: number,
  ) => { readonly choice: string; readonly confidence?: number },
): SystemOneCallResult {
  const answers: Record<
    string,
    {
      type: 'choice';
      choice: string;
      confidence?: number;
      probabilities?: Record<string, number>;
    }
  > = {};
  Object.keys(payload.questions).forEach((key, index) => {
    const picked = choice(key, index);
    answers[key] = {
      type: 'choice',
      choice: picked.choice,
      ...(picked.confidence !== undefined
        ? { confidence: picked.confidence }
        : {}),
    };
  });
  return {
    ok: true,
    result: {
      model: 'nimble',
      answers,
      usage: { input_tokens: 10, output_tokens: 4 },
    },
  };
}

function harness(options: {
  readonly reuse?: PreflightReuseCache;
  readonly guard?: DecisionGuard;
  readonly selection?: unknown;
  readonly rows?: readonly CliDetectionResult[];
  readonly roles?: readonly string[];
  readonly limits?: ReadonlyMap<string, LaneLimitState> | null;
  readonly limitEvidence?: RouteCandidateSource['limitEvidence'];
  readonly listing?: LaneModelListing;
  readonly structured?: StructuredDecisionCompleter;
  readonly fetchImpl?: SystemOneFetch;
  readonly config?: DecisionModelConfig;
  readonly realSystemOne?: boolean;
  readonly seams?: RouteDecideSeams;
  readonly readPrefillTokensPerSecond?: () => unknown;
  readonly reply?: (
    payload: DecisionPayload,
    index: number,
  ) => SystemOneCallResult;
  readonly rotation?: RouteDecideDependencies['rotation'];
  readonly rotate?: boolean;
  readonly matrix?: RouteMatrix;
  readonly catalog?: RouteDecideDependencies['catalog'];
  readonly performanceRouting?: RouteDecideDependencies['performanceRouting'];
  readonly logger?: LaneRoutingLogger;
  readonly tools?: RouteCandidateSource['tools'];
  readonly phaseDefinitionReader?: PhaseDefinitionReader;
}) {
  const calls: DecisionPayload[] = [];
  const seen: SystemOneClientOptions[] = [];
  const rotation = options.rotation ?? memoryRotation();
  const rows = jest.fn(async () => options.rows ?? [...THREE]);
  const tools = jest.fn(options.tools ?? (async (candidate) => candidate.kind === 'subagent'
    ? ['ptah_browser_navigate'] : []));
  const source: RouteCandidateSource = {
    rows,
    limits: async () =>
      options.limits === undefined ? new Map() : options.limits,
    roles: async () => options.roles ?? [],
    ...(options.limitEvidence === undefined ? {} : { limitEvidence: options.limitEvidence }),
    tools,
  };
  const service = new RouteDecideService({
    reuse: options.reuse,
    guard: options.guard ?? passThroughGuard(),
    readPrefillTokensPerSecond: options.readPrefillTokensPerSecond,
    rotationSetting: { isEnabled: () => options.rotate ?? true },
    config: options.config ?? configFor(
      options.selection === undefined ? OLLAMA : options.selection,
      options.fetchImpl ??
        (async (url) => {
          throw new Error(`unexpected probe ${url}`);
        }),
      options.structured,
    ),
    matrix: options.matrix ?? neutralMatrix(),
    catalog: options.catalog,
    performanceRouting: options.performanceRouting,
    rotation,
    logger: options.logger ?? testLogger(),
    ...(options.phaseDefinitionReader !== undefined ? { phaseDefinitionReader: options.phaseDefinitionReader } : {}),
    listing:
      options.listing ??
      listingOf(async () => [{ id: 'listed', provenance: 'reported' }]),
    ...(options.structured !== undefined
      ? { structured: options.structured }
      : {}),
    seams: {
      listingBudgetMs: options.seams?.listingBudgetMs,
      maxRequestBytes: options.seams?.maxRequestBytes,
      now: options.seams?.now,
      monotonicNow: options.seams?.monotonicNow,
      systemOne: options.realSystemOne ? undefined : (clientOptions) => {
        seen.push(clientOptions);
        if (options.seams?.systemOne !== undefined)
          return options.seams.systemOne(clientOptions);
        return {
          decide: async (payload) => {
            const index = calls.length;
            calls.push(payload);
            return (
              options.reply?.(payload, index) ??
              answersFor(payload, () => ({ choice: 'o1', confidence: 0.9 }))
            );
          },
        };
      },
    },
  });
  return { service, source, calls, seen, rows, rotation, tools };
}

function implement(id = 'build') {
  return {
    stage: 'gate-0.1' as const,
    request: 'ship the change',
    taskType: 'FEATURE' as const,
    depth: 'Full' as const,
    phases: [{ id, kind: 'implement' as const }],
  };
}

const SIX_LANES: readonly CliDetectionResult[] = [
  lane('claude'), lane('codex'), lane('grok'), lane('opencode'), lane('copilot'),
  { ...lane('ptah-cli'), ptahCliId: 'codex-secondary', family: 'codex' },
];

describe('Decision Brief wire (R1, R20.3)', () => {
  const twoPhases = () => ({
    ...implement(),
    phases: [{ id: 'build', kind: 'implement' as const }, { id: 'review', kind: 'review' as const }],
  });

  it('returns the brief by default with no trace field and valid against its schema (R1.1)', async () => {
    const run = harness({ rows: SIX_LANES, rotate: false });
    const brief = await run.service.decide(twoPhases(), run.source);
    if (brief.stage !== 'gate-0.1') throw new Error('expected a gate brief');
    expect(DecisionBriefSchema.safeParse(brief).success).toBe(true);
    expect(brief.detail).toBe('brief');
    expect(brief.phases.map((card) => card.phase)).toEqual(['build', 'review']);
    const text = JSON.stringify(brief);
    for (const key of ['"candidates"', '"explanation"', '"reason"', '"excluded"', '"reasons"', '"trace"', '"option"']) {
      expect(text).not.toContain(key);
    }
    expect(brief.phases[1].reviews?.covers).toEqual(['build']);
    expect(brief.decidedBy.asked).toEqual(expect.arrayContaining(['build']));
  });

  it('stores the same route records for a brief and a trace call, and the same brief values (R1.2, R20.3)', async () => {
    const decideOnce = async (detail?: 'trace') => {
      const run = harness({ rows: SIX_LANES, rotate: false });
      const decided = await run.service.decide({ ...twoPhases(), ...(detail === undefined ? {} : { detail }) }, run.source);
      if (decided.stage !== 'gate-0.1') throw new Error('expected a gate brief');
      const records = ['build', 'review'].map((phaseId) => ({
        facts: run.service.spawnFacts(decided.routeId, phaseId),
        context: run.service.spawnContext(decided.routeId, phaseId),
      }));
      // Each decision has its own id and timestamp.
      const normalise = <T>(value: T): T => JSON.parse(
        JSON.stringify(value, (key, item) => key === 'decidedAt' ? 0 : item).split(decided.routeId).join('ROUTE'),
      );
      return { brief: normalise(decided), records: normalise(records) };
    };
    const plain = await decideOnce();
    const traced = await decideOnce('trace');
    expect(traced.records).toEqual(plain.records);
    const { overallSource: _source, overallConfidence: _confidence, excluded: _excluded, reasons: _reasons, ...rest } = traced.brief;
    const stripped = JSON.parse(JSON.stringify({
      ...rest,
      detail: 'brief',
      usage: { ...rest.usage, costUsd: undefined },
      phases: rest.phases.map(({ trace: _trace, ...card }) => card),
    }));
    expect(stripped).toEqual({ ...JSON.parse(JSON.stringify(plain.brief)), issuedAt: stripped.issuedAt, expiresAt: stripped.expiresAt });
  });
});

it.each([0, 1] as const)('host Gate 0.1 shares budget %i across both passes and defers route publication', async (modelBudget) => {
  const fetchImpl = jest.fn(async () => { throw new Error('Unexpected probe'); });
  const run = harness({ rows: SIX_LANES, fetchImpl });
  const args = {
    ...implement(),
    phases: [{ id: 'build', kind: 'implement' }, { id: 'review', kind: 'review' }],
  };
  const gate = await run.service.decideHostGate(args, run.source, { modelBudget });
  expect(run.calls).toHaveLength(modelBudget);
  if (modelBudget === 0) {
    expect(run.seen).toHaveLength(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  }
  expect(gate.result.roster.map(({ phaseId }) => phaseId)).toEqual(['build', 'review']);
  expect(run.service.spawnFacts(gate.routeId, 'build')).toBeNull();
  const sessionKey = 'live-session';
  gate.publish(sessionKey);
  expect(run.service.spawnFacts(gate.routeId, 'build')).not.toBeNull();
  run.service.clearRouteRecords(sessionKey);
  expect(run.service.spawnFacts(gate.routeId, 'build')).toBeNull();
});

it('batches pre-flight with lane choices and falls back independently on weak depth', async () => {
  const logger = testLogger();
  const run = harness({
    logger,
    reply: (payload) => answersFor(payload, (key) => ({
      choice: 'o1', confidence: key === 'depth' ? 0.25 : 0.9,
    })),
  });
  const gate = await run.service.decideHostGate(implement(), run.source, { modelBudget: 1 });
  expect(run.calls).toHaveLength(1);
  expect(Object.keys(run.calls[0].questions)).toEqual(['build', 'task_type', 'depth']);
  expect(gate.result.usage).toMatchObject({ requests: 1, inputTokens: 10, outputTokens: 4 });
  expect(gate.preflight?.usage.requests).toBe(0);
  expect(logger.info).toHaveBeenCalledTimes(1);
  expect(logger.info).toHaveBeenCalledWith('[lane-routing] route decided', expect.objectContaining({
    stage: 'gate-0.1',
  }));
  expect(gate.result.roster[0].source).toBe('model');
  expect(gate.preflight).toMatchObject({
    taskType: { source: 'model', value: 'FEATURE' },
    depth: { source: 'skill-table', fallbackCause: 'low-confidence', modelProposal: { confidence: 0.25 } },
  });
  const sessionKey = 'batched';
  gate.publish(sessionKey);
  expect(run.service.spawnFacts(gate.routeId, 'build')?.calibration).toMatchObject({
    proposalDepth: 'o1', proposalConfidence: 0.25,
  });
});

it('logs only the gate summary with an unset caller', async () => {
  const logger = testLogger();
  const run = harness({ selection: { kind: 'unset' }, logger });
  await run.service.decideHostGate(implement(), run.source, { modelBudget: 1 });
  expect(logger.info).toHaveBeenCalledTimes(1);
  expect(run.calls).toHaveLength(0);
});

it('preserves payload-too-large on both pre-flight answers without dispatch', async () => {
  const run = harness({ seams: { maxRequestBytes: 1 } });
  const gate = await run.service.decideHostGate(implement(), run.source, { modelBudget: 1 });
  expect(run.calls).toHaveLength(0);
  expect(gate.preflight).toMatchObject({
    taskType: { fallbackCause: 'payload-too-large' }, depth: { fallbackCause: 'payload-too-large' },
    usage: { requests: 0 },
  });
});

it('preserves the outer deadline on batched pre-flight without retrying', async () => {
  jest.useFakeTimers();
  try {
    const decide = jest.fn(() => new Promise<SystemOneCallResult>(() => undefined));
    const run = harness({ seams: { systemOne: () => ({ decide }) } });
    const pending = run.service.decideHostGate(implement(), run.source, { modelBudget: 1 });
    await jest.advanceTimersByTimeAsync(ROUTE_DEADLINE_MS['gate-0.1']);
    const gate = await pending;
    expect(decide).toHaveBeenCalledTimes(1);
    expect(gate.result.usage.requests).toBe(1);
    expect(gate.preflight).toMatchObject({
      taskType: { fallbackCause: 'deadline' }, depth: { fallbackCause: 'deadline' },
      usage: { requests: 0 },
    });
  } finally {
    jest.useRealTimers();
  }
});

function sessionHarness(maxRequestBytes?: number) {
  const config = configFor(OLLAMA, warmResidency);
  const reuse = new PreflightReuseCache(new HostRoutingSetting(createMockWorkspaceProvider({
    config: { 'ptah.agentOrchestration.hostRouting': true },
  }), config));
  reuse.confirmRevision('session', 1);
  return { config, reuse, ...harness({ config, reuse, seams: { maxRequestBytes } }) };
}

it('splits oversized batches only when a second request is available', async () => {
  const probe = harness({});
  await probe.service.decideHostGate(implement(), probe.source, { modelBudget: 1 });
  // The combined payload alone exceeds this budget even before envelope overhead.
  const maxRequestBytes = new TextEncoder().encode(JSON.stringify(probe.calls[0])).length - 1;
  const host = harness({ seams: { maxRequestBytes } });
  const gate = await host.service.decideHostGate(implement(), host.source, { modelBudget: 1 });
  expect(host.calls.map((call) => Object.keys(call.questions))).toEqual([['build']]);
  expect(gate.preflight?.depth.source).toBe('skill-table');
  const session = sessionHarness(maxRequestBytes);
  const result = await decideTrace(session.service, implement(), session.source, { sessionKey: 'session' });
  expect(session.calls.map((call) => Object.keys(call.questions))).toEqual([['build'], ['task_type', 'depth']]);
  expect(result.usage.requests).toBe(2);
});

it('does not cache answers from a caller opened under a different selection', async () => {
  const run = sessionHarness();
  const original = run.config.getSelection();
  const capture = run.reuse.captureMiss.bind(run.reuse);
  jest.spyOn(run.reuse, 'captureMiss').mockImplementation((key, fingerprint) => {
    const save = capture(key, fingerprint);
    jest.spyOn(run.config, 'getSelection').mockReturnValueOnce({ ...OLLAMA, model: 'other' });
    return save;
  });
  await run.service.decide(implement(), run.source, { sessionKey: 'session' });
  expect(run.calls).toHaveLength(1);
  expect(run.reuse.get('session', JSON.stringify(original))).toBeNull();
});

it('discards an in-flight classification when the selection changes before save', async () => {
  const { config, reuse } = sessionHarness();
  const original = config.getSelection();
  const run = harness({
    config, reuse,
    reply: (payload) => {
      jest.spyOn(config, 'getSelection').mockReturnValue({ ...OLLAMA, model: 'other' });
      return answersFor(payload, () => ({ choice: 'o1', confidence: 0.9 }));
    },
  });
  await run.service.decide(implement(), run.source, { sessionKey: 'session' });
  expect(run.calls).toHaveLength(1);
  expect(reuse.get('session', JSON.stringify(original))).toBeNull();
});

it('uses the standalone host pre-flight when every phase is pinned', async () => {
  const run = harness({ rows: SIX_LANES });
  const gate = await run.service.decideHostGate({
    ...implement(), pins: [{ phaseId: 'build', executor: 'codex' }],
  }, run.source, { modelBudget: 1 });
  expect(run.calls).toHaveLength(1);
  expect(Object.keys(run.calls[0].questions)).toEqual(['task_type', 'depth']);
  expect(gate.result.roster[0].source).toBe('pin');
  expect(gate.preflight?.depth.source).toBe('model');
});

it('reuses a batched session classification without charging a second request', async () => {
  const config = configFor(OLLAMA, warmResidency);
  const reuse = new PreflightReuseCache(new HostRoutingSetting(createMockWorkspaceProvider({
    config: { 'ptah.agentOrchestration.hostRouting': true },
  }), config));
  const sessionKey = 'same-turn';
  reuse.confirmRevision(sessionKey, 1);
  const run = harness({ config, reuse });
  await run.service.decide(implement(), run.source, { sessionKey });
  const result = await run.service.decide({
    stage: 'pre-flight', request: implement().request,
  }, run.source, { sessionKey });
  expect(result).toMatchObject({
    stage: 'pre-flight', usage: { requests: 0 },
    taskType: { source: 'model' }, depth: { source: 'model' },
  });
  expect(run.calls).toHaveLength(1);
  expect(Object.keys(run.calls[0].questions)).toEqual(['build', 'task_type', 'depth']);
});

it('separates a colliding phase id from the pre-flight questions within the session budget', async () => {
  const config = configFor(OLLAMA, warmResidency);
  const reuse = new PreflightReuseCache(new HostRoutingSetting(createMockWorkspaceProvider({
    config: { 'ptah.agentOrchestration.hostRouting': true },
  }), config));
  reuse.confirmRevision('collision', 1);
  const run = harness({ config, reuse });
  const gate = await decideTrace(run.service, implement('depth'), run.source, { sessionKey: 'collision' });
  expect(run.calls.map((call) => Object.keys(call.questions))).toEqual([['depth'], ['task_type', 'depth']]);
  expect(gate.usage.requests).toBe(2);
});

it('spends the host dispatch on a timeout and ranks the review pass without retrying', async () => {
  const run = harness({
    rows: SIX_LANES,
    reply: () => ({ ok: false, cause: 'timeout', notFound: false, detail: 'slow' }),
  });
  const gate = await run.service.decideHostGate({
    ...implement(),
    phases: [{ id: 'build', kind: 'implement' }, { id: 'review', kind: 'review' }],
  }, run.source, { modelBudget: 1 });
  expect(run.calls).toHaveLength(1);
  expect(gate.result.roster).toMatchObject([
    { phaseId: 'build', status: 'chosen', source: 'ranking', fallbackCause: 'timeout' },
    { phaseId: 'review', status: 'chosen', source: 'ranking' },
  ]);
});

it('rotates cap-four membership over six tied lanes even with fixed picks and winner rotation disabled', async () => {
  const run = harness({
    rows: SIX_LANES,
    rotate: false,
    reply: (payload) => answersFor(payload, () => ({ choice: 'o2', confidence: 0.9 })),
  });
  const args = { ...implement(), phases: [{ id: 'build', kind: 'implement', role: 'custom-role' }] };
  const seen = new Set<string>();
  for (const _lane of SIX_LANES) {
    const result = GateResultSchema.parse(await decideTrace(run.service, args, run.source));
    const candidates = result.roster[0].candidates ?? [];
    const capped = candidates.filter((candidate) => candidate.cause === 'option-cap');
    const kept = candidates.filter((candidate) => candidate.disposition !== 'excluded');
    expect(capped).toHaveLength(2);
    expect(kept).toHaveLength(4);
    for (const candidate of kept) seen.add(candidate.candidate);
  }
  expect(seen.size).toBe(6);
  expect(run.calls).toHaveLength(6);
});

it('finalizes review proposals in roster order, ignores later authors and never forbids an earlier reviewer (R7.3)', async () => {
  const run = harness({ rows: [lane('claude'), ...THREE], rotate: false });
  const result = GateResultSchema.parse(await decideTrace(run.service, {
    ...implement(),
    phases: [
      { id: 'plan', kind: 'plan', role: 'custom-role' },
      { id: 'document-check', kind: 'document-review', role: 'custom-role' },
      { id: 'code-check', kind: 'review', role: 'custom-role' },
      { id: 'later-build', kind: 'implement', role: 'custom-role' },
    ],
    pins: [{ phaseId: 'plan', executor: 'claude' }, { phaseId: 'later-build', executor: 'codex' }],
  }, run.source));
  expect(run.calls).toHaveLength(1);
  expect(result.roster).toMatchObject([
    { phaseId: 'plan', executor: { family: 'claude' } },
    { phaseId: 'document-check', source: 'model', executor: { family: 'codex' } },
    { phaseId: 'code-check', source: 'model', executor: { family: 'codex' } },
    { phaseId: 'later-build', executor: { family: 'codex' } },
  ]);
  const forbidden = (result.roster[2].candidates ?? [])
    .filter((candidate) => candidate.rule === 'reviewer-family')
    .map((candidate) => candidate.candidate);
  expect(forbidden).toEqual(['claude']);
});

it('keeps a valid review proposal after the earlier review leaves one eligible candidate', async () => {
  const run = harness({
    rows: [lane('claude'), lane('codex'), lane('grok')],
    rotate: false,
    reply: (payload) => answersFor(payload, (phaseId) => ({
      choice: phaseId === 'second' ? 'o2' : 'o1', confidence: 0.9,
    })),
  });
  const result = GateResultSchema.parse(await decideTrace(run.service, {
    ...implement(),
    phases: [
      { id: 'plan', kind: 'plan', role: 'custom-role' },
      { id: 'first', kind: 'document-review', role: 'custom-role' },
      { id: 'second', kind: 'review', role: 'custom-role' },
    ],
    pins: [{ phaseId: 'plan', executor: 'claude' }],
  }, run.source));
  expect(run.calls).toHaveLength(1);
  expect(result.roster[2]).toMatchObject({ source: 'model', executor: { family: 'grok' } });
});

it('accepts a review pin on the family an earlier review picked (R7.3)', async () => {
  const run = harness({ rows: [lane('claude'), ...THREE], rotate: false });
  const result = GateResultSchema.parse(await decideTrace(run.service, {
    ...implement(),
    phases: [
      { id: 'plan', kind: 'plan', role: 'custom-role' },
      { id: 'first', kind: 'document-review', role: 'custom-role' },
      { id: 'second', kind: 'review', role: 'custom-role' },
    ],
    pins: [{ phaseId: 'plan', executor: 'claude' }, { phaseId: 'second', executor: 'codex' }],
  }, run.source));
  expect(run.calls).toHaveLength(1);
  expect(result.roster[1]).toMatchObject({ executor: { family: 'codex' } });
  expect(result.roster[2]).toMatchObject({ source: 'pin', executor: { family: 'codex' } });
});

it('discloses the fallback when every eligible document reviewer shares the plan family', async () => {
  const run = harness({ rows: [lane('claude')] });
  const result = GateResultSchema.parse(await decideTrace(run.service, {
    ...implement(),
    phases: [
      { id: 'plan', kind: 'plan', role: 'custom-role' },
      { id: 'check', kind: 'document-review', role: 'custom-role' },
    ],
  }, run.source));
  expect(result.roster[1]).toMatchObject({
    status: 'unavailable', exclusionReason: 'reviewer-family', needsDisclosedFallback: true,
  });
});

it('pins the nine-phase FEATURE golden for strict caps, independent document review and equal limit evidence', async () => {
  const evidence = new Map<string, LimitEvidence>([
    ['codex', { lookup: 'ok', state: 'confirmed-room', status: null, readAt: null }],
    ['grok', { lookup: 'ok', state: 'unknown', status: 'no-usage-source', readAt: null }],
    ...['claude', 'copilot', 'codex-secondary'].map((id): [string, LimitEvidence] =>
      [id, { lookup: 'ok', state: 'confirmed-room', status: null, readAt: null }]),
  ]);
  const run = harness({
    rows: SIX_LANES,
    rotate: false,
    limitEvidence: async () => evidence,
    tools: async () => ['ptah_browser_navigate'],
  });
  const phases = [
    { id: 'plan', kind: 'plan' },
    { id: 'plan-review', kind: 'document-review' },
    { id: 'research', kind: 'research' },
    { id: 'design', kind: 'design' },
    { id: 'build', kind: 'implement' },
    { id: 'tests', kind: 'tests' },
    { id: 'docs', kind: 'docs' },
    { id: 'visual-review', kind: 'visual-review' },
    { id: 'final-plan', kind: 'plan' },
  ].map((phase) => ({ ...phase, role: 'custom-role' }));
  const result = GateResultSchema.parse(await decideTrace(run.service, {
    ...implement(), phases, pins: [{ phaseId: 'plan', executor: 'claude' }],
  }, run.source));
  expect(result.roster.map((row) => [row.phaseId, row.status])).toEqual([
    ['plan', 'chosen'], ['plan-review', 'chosen'], ['research', 'chosen'],
    ['design', 'chosen'], ['build', 'chosen'], ['tests', 'chosen'],
    ['docs', 'chosen'], ['visual-review', 'chosen'], ['final-plan', 'chosen'],
  ]);
  expect(result.roster[0]).toMatchObject({ executor: { family: 'claude' } });
  expect(result.roster[1]).toMatchObject({ executor: { family: 'codex' } });
  expect(new Set(SIX_LANES.map(resolveLaneFamily))).toHaveProperty('size', 5);
  const research = result.roster[2].candidates ?? [];
  expect(research).toHaveLength(6);
  expect(research.find(({ candidate }) => candidate === 'codex')).toMatchObject({
    total: 55, parts: { limit: 0 }, limitEvidence: { state: 'confirmed-room' },
  });
  expect(research.find(({ candidate }) => candidate === 'grok')).toMatchObject({
    total: 50, parts: { limit: -5 }, limitEvidence: { status: 'no-usage-source' },
  });
  expect(research.find(({ candidate }) => candidate === 'opencode')).toMatchObject({
    total: 50, cause: 'option-cap',
  });
  let capPrunes = 0;
  for (const row of result.roster) {
    const candidates = row.candidates ?? [];
    const kept = candidates.filter((candidate) => candidate.disposition === 'chosen' || candidate.disposition === 'ranked');
    for (const candidate of candidates.filter((entry) => entry.cause === 'option-cap')) {
      expect(candidate.total).not.toBeNull();
      expect(candidate.total).toBeLessThanOrEqual(Math.min(...kept.map((entry) => entry.total ?? -Infinity)));
      capPrunes++;
    }
  }
  expect(capPrunes).toBeGreaterThan(0);
});

it.each([
  [0.3, 0.4, 0.3], [0.2125, 0.45, 0.2125], [0.9, 0.4, 0.4],
  [0.2125, 0.9, 0.2125], [0.9, 0.9, null],
] as const)('records session proposal confidence for task %s and depth %s', async (task, depth, expected) => {
  const config = configFor(OLLAMA, warmResidency);
  const reuse = new PreflightReuseCache(new HostRoutingSetting(createMockWorkspaceProvider({
    config: { 'ptah.agentOrchestration.hostRouting': true },
  }), config));
  const { service, source } = harness({ config, reuse, reply: payload =>
    answersFor(payload, key => ({ choice: key === 'depth' ? 'o2' : 'o1', confidence: key === 'depth' ? depth : task })),
  });
  const sessionKey = 'tab-1';
  reuse.confirmRevision(sessionKey, 1);
  const result = await decideTrace(service, { stage: 'pre-flight', request: 'ship the change' }, source, { sessionKey });
  if (result.stage !== 'pre-flight') throw new Error('expected pre-flight');
  reuse.put(sessionKey, { revision: 1, modelFingerprint: JSON.stringify(config.getSelection()), result });
  const gate = await decideTrace(service, implement(), source, { sessionKey });
  if (gate.stage !== 'gate-0.1' || gate.routeId === undefined) throw new Error('expected stored gate');
  expect(service.spawnFacts(gate.routeId, 'build')?.calibration).toEqual({
    taskType: 'FEATURE', depth: 'Full', proposalTaskType: task < 0.5 ? 'o1' : null,
    proposalDepth: depth < 0.5 ? 'o2' : null, proposalConfidence: expected === null ? null : expect.closeTo(expected),
  });
});

describe('gate route budget', () => {
  it.each([0, -1])('checks the exact request floor with offset %i', async (offset) => {
    const run = harness({ seams: { monotonicNow: () => 100 } });
    const result = await decideTrace(run.service, implement(), run.source, {
      deadlineAtMs: 100 + DECISION_MODEL_TIMEOUT_MIN_MS + ROUTE_RETURN_RESERVE_MS + offset,
    });
    expect(run.calls).toHaveLength(offset === 0 ? 1 : 0);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0].fallbackCause).toBe(offset === 0 ? null : 'deadline');
    if (offset === 0) expect(run.seen[0]?.timeoutMs).toBe(DECISION_MODEL_TIMEOUT_MIN_MS);
  });

  it('skips an estimate above the target timeout and keeps cost off question-cap rows', async () => {
    const run = harness({
      readPrefillTokensPerSecond: () => 100,
      seams: { monotonicNow: () => 100 },
    });
    const result = await decideTrace(run.service, {
      ...implement(),
      request: 'route '.repeat(300),
      phases: [...implement().phases, { id: 'second', kind: 'implement' }, { id: 'third', kind: 'implement' }],
    }, run.source);

    expect(run.seen).toHaveLength(0);
    if (result.stage !== 'gate-0.1') throw new Error('expected gate');
    expect(result.usage.requests).toBe(0);
    for (const row of result.roster.slice(0, 2)) {
      expect(row.fallbackCause).toBe('deadline');
      expect(row.reason).toMatch(/estimated decision model cost \d+ ms exceeds 3000 ms remaining/);
    }
    expect(result.roster[2].fallbackCause).toBe('question-cap');
    expect(result.roster[2].reason).not.toContain('estimated decision model cost');
  });

  it('returns model-busy for an overlapping gate and dispatches after the first aborts', async () => {
    jest.useFakeTimers();
    try {
      const decide = jest.fn((payload: DecisionPayload) =>
        Promise.resolve(answersFor(payload, () => ({ choice: 'o1', confidence: 0.9 }))));
      decide.mockImplementationOnce(() => new Promise(() => undefined));
      const run = harness({
        readPrefillTokensPerSecond: () => 1000,
        seams: { systemOne: () => ({ decide }) },
      });
      const pending = decideTrace(run.service, implement(), run.source, {
        deadlineAtMs: performance.now() + ROUTE_RETURN_RESERVE_MS + 1800,
      });
      await jest.advanceTimersByTimeAsync(0);
      expect(decide).toHaveBeenCalledTimes(1);

      const overlapping = await decideTrace(run.service, implement(), run.source);
      expect(overlapping).toMatchObject({ roster: [{ source: 'ranking', fallbackCause: 'model-busy' }] });
      expect(decide).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1800);
      expect(await pending).toMatchObject({ roster: [{ fallbackCause: 'deadline' }] });

      const recovered = await decideTrace(run.service, implement(), run.source);
      expect(recovered).toMatchObject({ roster: [{ source: 'model', fallbackCause: null }] });
      expect(decide).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('skips the review pass when the first pass consumes its remaining budget', async () => {
    let now = 100;
    const run = harness({
      seams: { monotonicNow: () => now },
      reply: (payload) => {
        now = 3000;
        return answersFor(payload, () => ({ choice: 'o1', confidence: 0.9 }));
      },
    });
    const result = await decideTrace(run.service, {
      ...implement(),
      phases: [...implement().phases, { id: 'check', kind: 'review', reviews: ['build'] }],
    }, run.source, { deadlineAtMs: 4100 });
    expect(run.calls).toHaveLength(1);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[1]).toMatchObject({ status: 'chosen', source: 'ranking', fallbackCause: 'deadline' });
  });

  it('returns an assembled gate result when the rows port hangs', async () => {
    jest.useFakeTimers();
    try {
      const run = harness({});
      const rows = jest.fn(() => new Promise<never>(() => undefined));
      const pending = decideTrace(run.service, implement(), { ...run.source, rows }, {
        deadlineAtMs: performance.now() + ROUTE_RETURN_RESERVE_MS + 200,
      });
      await jest.advanceTimersByTimeAsync(200);
      const result = await pending;
      expect(rows).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ stage: 'gate-0.1', roster: [{ phaseId: 'build' }], usage: { requests: 0 } });
    } finally {
      jest.useRealTimers();
    }
  });

  it('explains the deadline on an unavailable row with a null fallback cause', async () => {
    const run = harness({ seams: { monotonicNow: () => 100 } });
    const result = await decideTrace(run.service, {
      ...implement(),
      pins: [{ phaseId: 'build', executor: 'codex' }],
    }, run.source, { deadlineAtMs: 100 + ROUTE_RETURN_RESERVE_MS });

    expect(run.rows).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      roster: [{ status: 'unavailable', fallbackCause: null, reason: expect.stringContaining('route deadline reached') }],
    });
  });

  it('uses ready priors, outcomes and limits when a lane catalog expires', async () => {
    jest.useFakeTimers();
    try {
      const { source, dependencies, seedReady } = rankingMatrixFixture();
      await seedReady;
      const { service } = harness({ ...dependencies, selection: { kind: 'unset' } });
      const pending = decideTrace(service, implement(), source);
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);
      const result = await pending;
      if (result.stage !== 'gate-0.1') throw new Error('expected gate');
      expect(result.reasons).toContain('models unknown for opencode (timeout)');
      expect(result.reasons.some(reason => reason.startsWith('seed-catalog-unmatched:'))).toBe(false);
      const candidates = result.roster[0]?.candidates ?? [];
      expect(candidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ candidate: 'codex', parts: expect.objectContaining({ prior: expect.any(Number), sampleCount: 5 }),
          limitEvidence: expect.objectContaining({ state: 'confirmed-room', lookup: 'ok' }) }),
        expect.objectContaining({ candidate: 'grok', parts: expect.objectContaining({ prior: expect.any(Number), sampleCount: 5 }),
          limitEvidence: expect.objectContaining({ state: 'near-limit', lookup: 'ok' }) }),
      ]));
      expect(candidates.find(row => row.candidate === 'codex')?.parts?.prior).toBeGreaterThan(50);
      expect(candidates.find(row => row.candidate === 'grok')?.parts?.prior).toBeGreaterThan(50);
    } finally {
      jest.useRealTimers();
    }
  });

  it('attributes a gather rows timeout only to the unavailable pin inside the eight-second gate', async () => {
    jest.useFakeTimers();
    try {
      const run = harness({});
      const pending = decideTrace(run.service, {
        ...implement(),
        phases: [...implement().phases, { id: 'other', kind: 'implement' }],
        pins: [{ phaseId: 'build', executor: 'codex' }],
      }, { ...run.source, rows: () => new Promise(() => undefined) });
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);
      const result = await pending;
      if (result.stage !== 'gate-0.1') throw new Error('expected gate');
      expect(result.roster[0]).toMatchObject({
        status: 'unavailable',
        fallbackCause: null,
        reason: expect.stringContaining('route deadline reached'),
        explanation: expect.stringContaining('route deadline reached'),
      });
      expect(result.roster[1].status).toBe('chosen');
      expect(result.roster[1].reason).not.toContain('route deadline reached');
    } finally {
      jest.useRealTimers();
    }
  });

  it('attributes reviewer-family unavailability to the timed-out rows read', async () => {
    jest.useFakeTimers();
    try {
      const run = harness({ selection: { kind: 'unset' } });
      const pending = decideTrace(run.service, {
        ...implement(),
        phases: [...implement().phases, { id: 'check', kind: 'review', reviews: ['build'] }],
      }, { ...run.source, rows: () => new Promise(() => undefined) });
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);

      expect(await pending).toMatchObject({ roster: [
        { phaseId: 'build', status: 'chosen', executor: { id: 'subagent:implement' } },
        { phaseId: 'check', status: 'unavailable', exclusionReason: 'reviewer-family',
          reason: expect.stringMatching(/; route deadline reached$/),
          explanation: expect.stringMatching(/; route deadline reached$/) },
      ] });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a known missing-capability row independent of another phase’s model deadline', async () => {
    jest.useFakeTimers();
    try {
      const run = harness({
        tools: async () => [],
        seams: { systemOne: () => ({ decide: () => new Promise(() => undefined) }) },
      });
      const pending = decideTrace(run.service, {
        ...implement(),
        phases: [...implement().phases, { id: 'look', kind: 'visual-review' }],
      }, run.source, { deadlineAtMs: performance.now() + ROUTE_RETURN_RESERVE_MS + 1200 });
      await jest.advanceTimersByTimeAsync(1200);
      const result = await pending;
      if (result.stage !== 'gate-0.1') throw new Error('expected gate');
      expect(result.roster[0]).toMatchObject({ phaseId: 'build', fallbackCause: 'deadline' });
      expect(result.roster[1]).toMatchObject({ phaseId: 'look', exclusionReason: 'missing-capability' });
      expect(result.roster[1].reason).not.toContain('route deadline reached');
      expect(result.roster[1].explanation).not.toContain('route deadline reached');
    } finally {
      jest.useRealTimers();
    }
  });

  it('attributes a role-list timeout to the undiscovered custom role pin', async () => {
    jest.useFakeTimers();
    try {
      const run = harness({ selection: { kind: 'unset' } });
      const pending = decideTrace(run.service, {
        ...implement(),
        phases: [{ id: 'build', kind: 'implement', role: 'custom-role' }],
        pins: [{ phaseId: 'build', executor: 'subagent:custom-role' }],
      }, { ...run.source, roles: () => new Promise(() => undefined) });
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);
      expect(await pending).toMatchObject({
        roster: [{ status: 'unavailable', reason: expect.stringContaining('route deadline reached') }],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('attributes a phase-definition timeout to the affected capability fallback', async () => {
    jest.useFakeTimers();
    try {
      const run = harness({
        selection: { kind: 'unset' },
        tools: async () => [],
        phaseDefinitionReader: { read: () => new Promise(() => undefined) },
      });
      const pending = decideTrace(run.service, {
        ...implement(),
        phases: [{ id: 'draw', kind: 'design' }],
      }, run.source);
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);
      expect(await pending).toMatchObject({
        roster: [{ status: 'unavailable', reason: expect.stringContaining('route deadline reached') }],
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['codex', 'grok'])('attributes tool timeouts only to the pinned candidate (%s timed out)', async (timedOut) => {
    jest.useFakeTimers();
    try {
      const run = harness({
        selection: { kind: 'unset' },
        tools: async (candidate) => candidate.id === timedOut
          ? new Promise(() => undefined)
          : [],
      });
      const pending = decideTrace(run.service, {
        ...implement(),
        phases: [{ id: 'look', kind: 'visual-review' }],
        pins: [{ phaseId: 'look', executor: 'codex' }],
      }, run.source);
      await jest.advanceTimersByTimeAsync(GATHER_BUDGET_MS);
      const result = await pending;
      if (result.stage !== 'gate-0.1') throw new Error('expected gate');
      expect(result.roster[0].status).toBe('unavailable');
      expect(result.roster[0].reason.includes('route deadline reached')).toBe(timedOut === 'codex');
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([false, true])('uses only guard residency for pre-flight and gate (resident=%s)', async (resident) => {
    const body = JSON.stringify({ models: resident ? [{ name: 'nimble' }] : [] });
    const guardFetch = jest.fn(fakeFetch({ '/api/ps': { status: 200, body } }));
    const unexpectedFetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected probe'));
    for (const args of [{ stage: 'pre-flight', request: 'describe the change' } as const, implement()]) {
      guardFetch.mockClear();
      const run = harness({ guard: new DecisionGuard(testLogger(), { fetch: guardFetch }) });
      const result = await decideTrace(run.service, args, run.source);
      const fallbackCause = resident ? null : 'model-cold';
      expect(result).toMatchObject(args.stage === 'pre-flight'
        ? { taskType: { fallbackCause }, depth: { fallbackCause } }
        : { roster: [{ fallbackCause }] });
      expect(run.calls).toHaveLength(resident ? 1 : 0);
      expect(guardFetch).toHaveBeenCalledTimes(1);
      expect(unexpectedFetch).not.toHaveBeenCalled();
    }
    unexpectedFetch.mockRestore();
  });

  it.each(['{"models":[]}', '{}'])('skips a local daemon without positive residency (%s)', async (body) => {
    const run = harness({ guard: new DecisionGuard(testLogger(), { fetch: fakeFetch({ '/api/ps': { status: 200, body } }) }) });
    const result = await decideTrace(run.service, implement(), run.source);
    expect(run.calls).toHaveLength(0);
    expect(result).toMatchObject({ roster: [{ status: 'chosen', source: 'ranking', fallbackCause: 'model-cold' }] });
  });

  it.each([Number.NaN, Infinity])('uses the default gate deadline for %s', async (deadlineAtMs) => {
    const run = harness({ seams: { monotonicNow: () => 100 } });
    const result = await decideTrace(run.service, implement(), run.source, { deadlineAtMs });
    expect(run.calls).toHaveLength(1);
    expect(result).toMatchObject({ roster: [{ source: 'model', fallbackCause: null }] });
  });

  it.each(['rejection', 'http error', 'timeout'] as const)('reports a residency probe %s and skips the model', async (failure) => {
    jest.useFakeTimers();
    try {
      const logger = testLogger();
      mockTimeout();
      const residencyFetch: SystemOneFetch = async (_url, init) => {
        if (failure === 'rejection') throw new Error('private endpoint detail');
        if (failure === 'timeout') return new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true }));
        return { ok: false, status: 503, text: async () => 'private response' };
      };
      const run = harness({ logger, guard: new DecisionGuard(logger, { fetch: residencyFetch }) });
      const pending = decideTrace(run.service, implement(), run.source);
      await jest.advanceTimersByTimeAsync(1500);
      expect(await pending).toMatchObject({ roster: [{ fallbackCause: 'model-cold' }] });
      expect(run.calls).toHaveLength(0);
      expect(logger.debug).toHaveBeenCalledWith('[lane-routing] decision guard skipped a request', {
        model: 'nimble', cause: 'model-cold', detail: 'residency unverifiable',
      });
      if (failure !== 'http error') {
        expect(logger.debug).toHaveBeenCalledWith('[lane-routing] decision guard probe failed', { path: '/api/ps', name: 'Error' });
      }
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  function mockTimeout(offsetMs = 0): void {
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((delay) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), delay + offsetMs);
      return controller.signal;
    });
  }

  it.each([-1, 1])('classifies a real System One client abort as deadline with timer offset %i', async (offset) => {
    jest.useFakeTimers();
    mockTimeout(offset);
    const abort = jest.fn();
    const post = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) =>
      new Promise<never>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          abort();
          reject(init.signal?.reason);
        }, { once: true });
      }),
    );
    try {
      const logger = testLogger();
      const config = new DecisionModelConfig(
        createMockWorkspaceProvider({
          config: { [SELECTION_KEY]: OLLAMA, [`ptah.${DECISION_MODEL_TIMEOUT_SETTING_KEY}`]: 15_000 },
        }),
        createMockSecretStorage(), createMockStateStorage(), logger,
      );
      const run = harness({ config, logger, realSystemOne: true });
      const pending = decideTrace(run.service, implement(), run.source, {
        deadlineAtMs: performance.now() + ROUTE_RETURN_RESERVE_MS + 1200,
      });
      await jest.advanceTimersByTimeAsync(1205);
      expect(await pending).toMatchObject({
        roster: [{ fallbackCause: 'deadline' }],
        usage: { requests: 1 },
      });
      expect(post).toHaveBeenCalledTimes(1);
      expect(abort).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.any(String), expect.objectContaining({ cause: 'unreachable' }),
      );
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it('classifies a deadline-capped structured abort before the outer timer as deadline', async () => {
    jest.useFakeTimers();
    mockTimeout(-1);
    try {
      const logger = testLogger();
      const disconnected = Object.assign(new Error(), { name: 'StructuredDecisionError', kind: 'unreachable' });
      const complete = jest.fn<ReturnType<StructuredDecisionCompleter['complete']>, Parameters<StructuredDecisionCompleter['complete']>>(
        async ({ signal }) => new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(disconnected), { once: true });
        }),
      );
      const run = harness({
        logger,
        selection: { kind: 'structured', providerId: 'anthropic', model: 'claude' },
        structured: { complete, isReady: async () => true },
      });
      const pending = decideTrace(run.service, implement(), run.source, {
        deadlineAtMs: performance.now() + ROUTE_RETURN_RESERVE_MS + 1200,
      });
      await jest.advanceTimersByTimeAsync(1199);
      expect(await pending).toMatchObject({ roster: [{ fallbackCause: 'deadline' }], usage: { requests: 1 } });
      expect(AbortSignal.timeout).toHaveBeenCalledWith(1200);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.any(String), expect.objectContaining({ kind: 'unreachable' }),
      );
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it('returns ranking with deadline when opening the caller hangs', async () => {
    jest.useFakeTimers();
    try {
      const config = configFor(OLLAMA, warmResidency);
      jest.spyOn(config, 'resolveSystemOneTarget').mockImplementation(() => new Promise(() => undefined));
      const run = harness({ config });
      const pending = decideTrace(run.service, implement(), run.source, {
        deadlineAtMs: performance.now() + ROUTE_RETURN_RESERVE_MS + 200,
      });
      await jest.advanceTimersByTimeAsync(200);
      expect(await pending).toMatchObject({ roster: [{ fallbackCause: 'deadline' }], usage: { requests: 0 } });
    } finally {
      jest.useRealTimers();
    }
  });

  it('checks residency before dispatching a loopback custom target', async () => {
    const residencyFetch = jest.fn(fakeFetch({ '/api/ps': { status: 200, body: '{"models":[{"name":"custom-model"}]}' } }));
    const run = harness({
      selection: { kind: 'custom', baseUrl: 'http://127.0.0.1:9911', model: 'custom-model' },
      guard: new DecisionGuard(testLogger(), { fetch: residencyFetch }),
    });
    const result = await decideTrace(run.service, implement(), run.source);
    expect(residencyFetch).toHaveBeenCalledTimes(1);
    expect(run.calls).toHaveLength(1);
    expect(result).toMatchObject({ roster: [{ source: 'model', fallbackCause: null }] });
  });

  it('uses the DI prefill setting for a fixed-criteria request and discloses the cost', async () => {
    const workspace = createMockWorkspaceProvider({
      config: {
        [SELECTION_KEY]: { kind: 'custom', baseUrl: 'https://example.test', model: 'nimble' },
        'ptah.agentOrchestration.decisionModelPrefillTokensPerSecond': 1,
      },
    });
    const child = container.createChildContainer();
    child.registerInstance(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, createMockFileSystemProvider());
    child.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, createMockStateStorage());
    child.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, createMockSecretStorage());
    child.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, workspace);
    registerLaneRoutingServices(child, testLogger());
    const service = child.resolve<RouteDecideService>(LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE);
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 500 }));
    try {
      const result = await decideTrace(service, { stage: 'pre-flight', request: 'describe the change' }, candidateSource([]));
      expect(fetch).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        taskType: { fallbackCause: 'deadline' },
        depth: { fallbackCause: 'deadline' },
        reasons: expect.arrayContaining([expect.stringContaining('estimated decision model cost')]),
        usage: { requests: 0 },
      });
    } finally {
      fetch.mockRestore();
    }
  });

  it('reads the DI routing rules once and applies them in both plans', async () => {
    const workspace = createMockWorkspaceProvider({
      config: {
        [`ptah.${ROUTING_RULES_SETTING_KEY}`]: [{
          id: 'skip-codex', match: { kind: ['implement', 'review'] }, set: { exclude: ['codex'] },
        }],
      },
    });
    const read = jest.spyOn(workspace, 'getConfiguration');
    const child = container.createChildContainer();
    child.registerInstance(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, createMockFileSystemProvider());
    child.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, createMockStateStorage());
    child.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, createMockSecretStorage());
    child.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, workspace);
    registerLaneRoutingServices(child, testLogger());
    child.registerInstance(LANE_ROUTING_TOKENS.CAPABILITY_MATRIX_STORE, neutralMatrix());
    const service = child.resolve<RouteDecideService>(LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE);
    const result = await decideTrace(service, {
      ...implement(),
      phases: [...implement().phases, { id: 'check', kind: 'review' }],
    }, candidateSource([...THREE]));
    expect(read.mock.calls.filter(([, key]) => key === ROUTING_RULES_SETTING_KEY)).toHaveLength(1);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    for (const row of result.roster) {
      expect(row.candidates).toEqual(expect.arrayContaining([
        expect.objectContaining({ candidate: 'codex', rule: 'user-rule:skip-codex' }),
      ]));
    }
  });
});

describe('gate phase policy roster', () => {
  it('selects a capable visual review lane when the SDK list is unknown', async () => {
    const run = harness({
      rows: [lane('codex')], rotate: false, selection: { kind: 'unset' },
      tools: async (candidate) => candidate.kind === 'lane' ? ['ptah_browser_navigate'] : null,
    });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'look', kind: 'visual-review' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'chosen', executor: { kind: 'lane', id: 'codex' } });
  });

  it('reports missing browser capability when no candidate has one', async () => {
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' }, tools: async () => [] });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'look', kind: 'visual-review' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'unavailable', exclusionReason: 'missing-capability' });
    expect(result.roster[0].reason).toContain('browser');
  });

  it('requires browser for design when the caller omits machine requirements', async () => {
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' }, tools: async () => [] });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'draw', kind: 'design' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'unavailable', exclusionReason: 'missing-capability' });
    expect(result.roster[0].reason).toContain('browser');
  });

  it('honors an explicit empty machine list over the browser fallback', async () => {
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' }, tools: async () => [] });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'draw', kind: 'design', requiredCapabilities: [] }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'chosen' });
    expect(run.tools).not.toHaveBeenCalled();
  });

  it('names browser when an incapable visual-review candidate is pinned', async () => {
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' }, tools: async () => [] });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'look', kind: 'visual-review' }], pins: [{ phaseId: 'look', executor: 'codex' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'unavailable', exclusionReason: 'pin-unavailable', pinRule: 'missing-capability' });
    expect(result.roster[0].reason).toContain('browser');
  });

  it('uses the active phase definition when the reader is registered', async () => {
    const text = `---\nversion: 2\nkind: design\ninput: [brief]\ndeliverable: [design]\nverdict: [ready]\nacceptanceStep: [review]\nrequiredCapabilities: [design]\nmachineCapabilities: [browser]\ntoolProfile:\n  disallowedTools: []\n  permission: prompt\n---\n## Method\nDesign.\n## Output contract\nDocument.\n## Return value\nReturn.\n## Refusals\nRefuse.\n## Escalation protocol\nEscalate.\n`;
    const reader = jest.fn(async () => text);
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' }, tools: async () => [], phaseDefinitionReader: { read: reader } });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'draw', kind: 'design' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'unavailable', exclusionReason: 'missing-capability' });
    expect(reader).toHaveBeenCalledWith('design');
    expect(run.tools).toHaveBeenCalled();
  });

  it.each([false, true])('keeps browser gating for a version 1 design phase (explicit empty: %s)', async (explicitEmpty) => {
    const text = `---\nversion: 1\nkind: design\ninput: [brief]\ndeliverable: [design]\nverdict: [ready]\nacceptanceStep: [review]\nrequiredCapabilities: [design]\ntoolProfile:\n  disallowedTools: []\n  permission: prompt\n---\n## Method\nDesign.\n## Output contract\nDocument.\n## Return value\nReturn.\n## Refusals\nRefuse.\n## Escalation protocol\nEscalate.\n`;
    const logger = testLogger();
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' }, tools: async () => [], logger, phaseDefinitionReader: { read: async () => explicitEmpty ? text.replace('requiredCapabilities: [design]', 'requiredCapabilities: [design]\nmachineCapabilities: []') : text } });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'draw', kind: 'design' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'unavailable', exclusionReason: 'missing-capability' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('version 1 phase definition'), { kind: 'design' });
  });

  it('reads browser from the shipped visual-review phase during gate-0.1', async () => {
    const reader = new PhaseDefinitionFileReader(
      { exists: async () => false, readFile: (path) => readFile(path, 'utf8') },
      join(resolve(__dirname, '../../../../..'), '.ptah', 'missing-user-skills'),
      join(resolve(__dirname, '../../../../..'), 'plugins'),
    );
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' }, tools: async () => [], phaseDefinitionReader: reader });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'look', kind: 'visual-review' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'unavailable', exclusionReason: 'missing-capability' });
    expect(result.roster[0].reason).toContain('browser');
  });

  it('does not read candidate tools on pre-flight or a capability-free phase', async () => {
    const run = harness({ rotate: false, selection: { kind: 'unset' } });
    await decideTrace(run.service, { stage: 'pre-flight', request: 'ship the change' }, run.source);
    await decideTrace(run.service, implement(), run.source);
    expect(run.tools).not.toHaveBeenCalled();
  });

  it.each(['batch', 'completion'] as const)('routes %s to an eligible lane', async (kind) => {
    const run = harness({ rotate: false, selection: { kind: 'unset' } });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: kind, kind }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'chosen', executor: { id: 'codex' }, taskKind: 'plan' });
  });

  it.each(['batch', 'completion'] as const)('uses the phase subagent with no lane for %s', async (kind) => {
    const run = harness({ rows: [], rotate: false, selection: { kind: 'unset' } });
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: kind, kind }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'chosen', executor: { kind: 'subagent', id: `subagent:${kind}`, phaseKind: kind } });
    expect(result.roster[0].reason).not.toContain('-Infinity');
  });

  it('preserves exclusion detail when a batch lane is unavailable', async () => {
    const run = harness({ rows: [lane('codex')], limits: new Map<string, LaneLimitState>([['codex', 'at-limit']]), rotate: false, selection: { kind: 'unset' } });
    // An unlisted legacy role gives no subagent candidate, so no executor is eligible.
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: 'batch', kind: 'batch', role: 'unlisted-role' }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    const entry = result.roster[0];
    expect(entry).toMatchObject({ status: 'unavailable', exclusionReason: 'no-eligible-candidate' });
    expect(entry.reason).toContain('candidate codex excluded by at-limit');
  });

  it.each(['batch', 'completion'] as const)('accepts an explicit role for %s', async (kind) => {
    const run = harness({ rows: [], roles: ['legacy-role'], rotate: false, selection: { kind: 'unset' } });
    const role = 'legacy-role';
    const result = await decideTrace(run.service, { ...implement(), phases: [{ id: kind, kind, role }] }, run.source);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'chosen', taskKind: 'plan' });
    expect(result.roster[0].reason).not.toContain('No executor; the orchestrator does this phase');
  });
  it('keeps the legacy executor and adds the default policy to its row', async () => {
    const run = harness({ rotate: false, selection: { kind: 'unset' } });
    const result = await decideTrace(run.service, implement(), run.source);
    expect(GateResultSchema.safeParse(result).success).toBe(true);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster).toHaveLength(1);
    expect(result.roster[0]).toMatchObject({
      status: 'chosen',
      executor: { id: 'codex' },
      tier: 'sonnet',
      effort: 'medium',
    });
    expect(result.roster[0].reason).toMatch(
      /; policy R5; tier sonnet, effort medium, shape unset, weight unset$/,
    );
  });

  it('produces the documented R2 review ranking and deciding factor', async () => {
    const run = harness({ rows: [lane('codex')], rotate: false, selection: { kind: 'unset' } });
    const result = await decideTrace(run.service, {
      ...implement(),
      phases: [{ id: 'review', kind: 'review', shape: 'review', role: 'unlisted-role' }],
    }, run.source);
    const docs = await readFile(resolve(
      __dirname, '../../../../../apps/ptah-docs/src/content/docs/agents/agent-orchestration.md',
    ), 'utf8');
    const example = /### Explanations and candidate traces[\s\S]*?```json\r?\n([\s\S]*?)\r?\n```/.exec(docs)?.[1];
    if (example === undefined) throw new Error('expected a documented chosen-row example');
    if (result.stage !== 'gate-0.1') throw new Error('expected gate');
    expect(result.roster).toEqual([JSON.parse(example)]);
  });

  it('applies weighted policy without changing executor eligibility or choice', async () => {
    const phases = [
      { id: 'mechanical', kind: 'implement' as const, shape: 'mechanical' as const, weight: 2000 },
      { id: 'logic', kind: 'implement' as const, shape: 'logic' as const, weight: 9000 },
      { id: 'review', kind: 'review' as const, shape: 'docs' as const, weight: 2000 },
    ];
    const baseline = harness({ rotate: false, selection: { kind: 'unset' } });
    const weighted = harness({ rotate: false, selection: { kind: 'unset' } });
    const baseResult = await decideTrace(baseline.service, 
      { ...implement(), phases: phases.map(({ id, kind }) => ({ id, kind })) }, baseline.source,
    );
    const result = await decideTrace(weighted.service, { ...implement(), phases }, weighted.source);
    expect(GateResultSchema.safeParse(baseResult).success).toBe(true);
    expect(GateResultSchema.safeParse(result).success).toBe(true);
    if (baseResult.stage !== 'gate-0.1' || result.stage !== 'gate-0.1')
      throw new Error('expected gate results');
    expect(result.roster.map((row) => row.executor)).toEqual(
      baseResult.roster.map((row) => row.executor),
    );
    expect(result.roster).toEqual([
      expect.objectContaining({ phaseId: 'mechanical', tier: 'haiku', effort: 'low', reason: expect.stringMatching(/; policy R4; tier haiku, effort low, shape mechanical, weight 2000$/) }),
      expect.objectContaining({ phaseId: 'logic', tier: 'opus', effort: 'xhigh', reason: expect.stringMatching(/; policy R3; tier opus, effort xhigh, shape logic, weight 9000$/) }),
      expect.objectContaining({ phaseId: 'review', tier: 'opus', effort: 'high', reason: expect.stringMatching(/; policy R2; tier opus, effort high, shape docs, weight 2000$/) }),
    ]);
  });

  it('uses a pinned subagent tier while retaining policy effort', async () => {
    const run = harness({ rotate: false, selection: { kind: 'unset' } });
    const result = await decideTrace(run.service, {
      ...implement(),
      phases: [{ id: 'build', kind: 'implement', shape: 'mechanical', weight: 2000 }],
      pins: [{ phaseId: 'build', executor: 'subagent:implement', model: 'sonnet' }],
    }, run.source);
    expect(GateResultSchema.safeParse(result).success).toBe(true);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({
      status: 'chosen', source: 'pin', executor: { id: 'subagent:implement' },
      model: 'sonnet', tier: 'sonnet', effort: 'low', provenance: 'tier',
    });
    expect(result.roster[0].reason).toMatch(/; policy R4; tier sonnet, effort low, shape mechanical, weight 2000$/);
  });

  it('keeps policy fields and fallback text when the decision model times out', async () => {
    const run = harness({ reply: () => ({ ok: false, cause: 'timeout', notFound: false, detail: 'slow' }) });
    const result = await decideTrace(run.service, implement(), run.source);
    expect(GateResultSchema.safeParse(result).success).toBe(true);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'chosen', source: 'ranking', fallbackCause: 'timeout', tier: 'sonnet', effort: 'medium' });
    expect(result.roster[0].reason).toContain('timeout');
    expect(result.roster[0].reason).toMatch(/; policy R5; tier sonnet, effort medium, shape unset, weight unset$/);
  });

  it('keeps policy fields and unavailability text on a null-model row', async () => {
    const limits = new Map<string, LaneLimitState>([
      ['codex', 'at-limit'], ['grok', 'at-limit'], ['opencode', 'at-limit'],
    ]);
    const run = harness({ limits });
    const result = await decideTrace(run.service, {
      ...implement(),
      phases: [{ id: 'build', kind: 'implement', role: 'custom-role', shape: 'logic', weight: 9000 }],
    }, run.source);
    expect(GateResultSchema.safeParse(result).success).toBe(true);
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster[0]).toMatchObject({ status: 'unavailable', model: null, exclusionReason: 'no-eligible-candidate', tier: 'opus', effort: 'xhigh' });
    expect(result.roster[0].reason).toContain('exclusion reason no-eligible-candidate');
    expect(result.roster[0].reason).toMatch(/; policy R3; tier opus, effort xhigh, shape logic, weight 9000$/);
  });
});

describe('route decide outcome figures', () => {
  it('passes only offered lane and phase-kind figures to the captured payload', async () => {
    const matrix: RouteMatrix = {
      load: async (input) => ({
        ...(await neutralMatrix().load(input)),
        outcomeFigures: (laneId, taskKind) => ({
          laneId,
          taskKind,
          delivered: 3,
          failed: 1,
        }),
      }),
    };
    const run = harness({ matrix });
    await decideTrace(run.service, implement(), run.source);
    expect(run.calls).toHaveLength(1);
    const payload = run.calls[0];
    const offered = Object.values(payload.state.availableExecutors).map(
      (executor) => Array.isArray(executor) ? executor[0] : undefined,
    ).filter((id) => id !== 'subagent' && id !== undefined);
    expect(offered.length).toBeGreaterThan(0);
    expect(Object.keys(payload.state.pastOutcomes).sort()).toEqual(
      offered.map((id) => `${id}/implement`).sort(),
    );
    for (const id of offered) {
      expect(payload.state.pastOutcomes[`${id}/implement`]).toEqual([75, 4]);
    }
  });
});

const READY_ROUTES: Record<string, FakeRoute> = {
  [VERSION_PATH]: VERSION_OK,
  [SYSTEM_ONE_PATH]: MODEL_REQUIRED,
  [SYSTEM_ONE_CONTROL_PATH]: GO_NOT_FOUND,
};

const UNSUPPORTED_ROUTES: Record<string, FakeRoute> = {
  [VERSION_PATH]: VERSION_OK,
  [SYSTEM_ONE_PATH]: GO_NOT_FOUND,
  [SYSTEM_ONE_CONTROL_PATH]: GO_NOT_FOUND,
};

function notFoundReply(): SystemOneCallResult {
  return {
    ok: false,
    cause: 'provider-error',
    notFound: true,
    detail: LIVE_DETAIL,
  };
}

describe('route decide gate', () => {
  it('logs one safe gate summary after routing and survives a throwing logger', async () => {
    const logger = testLogger();
    const run = harness({ logger, seams: { now: () => 200 } });
    await decideTrace(run.service, { ...implement(), request: 'SECRET REQUEST' }, run.source);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('[lane-routing] route decided', expect.objectContaining({
      stage: 'gate-0.1', outcome: 'ok', durationMs: 0, requests: 1, outcomeFigures: 0,
      phases: [expect.objectContaining({ phaseId: 'build', status: 'chosen', source: expect.any(String) })],
    }));
    const meta = JSON.stringify((logger.info as jest.Mock).mock.calls[0][1]);
    expect(meta).not.toMatch(/SECRET REQUEST|reasons|excludedBy|apiKey|baseUrl/);

    const broken = testLogger();
    broken.info = jest.fn(() => { throw new Error('secret error'); });
    const next = harness({ logger: broken });
    await expect(decideTrace(next.service, implement(), next.source)).resolves.toMatchObject({ stage: 'gate-0.1' });
    expect(broken.warn).toHaveBeenCalledWith('[lane-routing] route summary failed', { name: expect.any(String) });
  });

  it('logs one error summary and rethrows a gate failure unchanged', async () => {
    const logger = testLogger();
    const failure = new Error('SECRET FAILURE');
    failure.name = 'SECRET NAME';
    logger.warn = jest.fn(() => { throw failure; });
    const run = harness({ logger, seams: { now: () => 200 } });
    const failingSource = {
      ...run.source,
      rows: jest.fn(async () => { throw new Error('source unavailable'); }),
    };

    await expect(decideTrace(run.service, implement(), failingSource)).rejects.toBe(failure);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('[lane-routing] route decided', {
      stage: 'gate-0.1', outcome: 'error', name: 'other', durationMs: 0,
    });
    expect(JSON.stringify((logger.info as jest.Mock).mock.calls)).not.toMatch(/SECRET/);
  });

  it('keeps a ready row when a live notFound is re-checked', async () => {
    const { service, source, config } = probeHarness(READY_ROUTES);
    const mark = jest.spyOn(config, 'markUnsupported');
    const recheck = jest.spyOn(config, 'recheckAfterLiveNotFound');
    const success = jest.spyOn(config, 'recordLiveSuccess');

    const result = await decideTrace(service, implement(), source);
    await recheck.mock.results[0]?.value;
    const status = await config.getStatus();

    expect(recheck).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(status.state).toBe('ready');
    expect(status.detail).toContain(`last call failed: ${LIVE_DETAIL}`);
    expect(result.stage).toBe('gate-0.1');
    expect(GateResultSchema.safeParse(result).success).toBe(true);
  });

  it('returns the gate result while live recheck and rotation save are pending', async () => {
    const { service, source, config, rotation } = probeHarness(READY_ROUTES);
    const pending = () => new Promise<never>(() => undefined);
    const recheck = jest.spyOn(config, 'recheckAfterLiveNotFound').mockImplementation(pending);
    const save = jest.spyOn(rotation, 'save').mockImplementation(pending);

    const result = await decideTrace(service, implement(), source);

    expect(recheck).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ roster: [{ status: 'chosen', source: 'ranking' }] });
  });

  it('releases the rotation queue on timeout and rejection and skips expired queued writes', async () => {
    jest.useFakeTimers();
    try {
      const logger = testLogger();
      const rotation = memoryRotation();
      const saved = Promise.resolve({ persisted: true });
      let rejectLate!: (error: Error) => void;
      const save = jest.spyOn(rotation, 'save')
        .mockImplementationOnce(() => new Promise((_, reject) => { rejectLate = reject; }))
        .mockRejectedValueOnce(new Error('write failed'))
        .mockReturnValue(saved);
      const run = harness({ logger, rotation, selection: { kind: 'unset' } });
      await decideTrace(run.service, implement('first'), run.source);
      await decideTrace(run.service, implement('expired'), run.source, { deadlineAtMs: 500 });
      await decideTrace(run.service, implement('second'), run.source);
      await decideTrace(run.service, implement('third'), run.source);

      expect(save).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1000);
      expect(save.mock.calls.map(([state]) => state.entries[0]?.key)).toEqual([
        'first|implement', 'second|implement', 'third|implement',
      ]);
      rejectLate(new Error('late write failure'));
      await Promise.resolve();
      const warnings = jest.mocked(logger.warn).mock.calls.map(([message]) => message);
      expect(warnings).toEqual([
        '[lane-routing] rotation state save timed out',
        '[lane-routing] rotation state could not be saved',
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('logs a live recheck rejection once without rejecting the gate', async () => {
    const logger = testLogger();
    const { service, source, config } = probeHarness(READY_ROUTES, logger);
    jest.spyOn(config, 'recheckAfterLiveNotFound').mockRejectedValue(new Error('recheck failed'));
    await expect(decideTrace(service, implement(), source)).resolves.toMatchObject({ stage: 'gate-0.1' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('[lane-routing] decision model live recheck failed', { name: 'Error' });
  });

  it('shows unsupported-endpoint when the re-check probe agrees', async () => {
    const { service, source, config } = probeHarness(UNSUPPORTED_ROUTES);
    const mark = jest.spyOn(config, 'markUnsupported');
    const recheck = jest.spyOn(config, 'recheckAfterLiveNotFound');

    await decideTrace(service, implement(), source);
    await recheck.mock.results[0]?.value;
    const status: DecisionModelStatusDto = await config.getStatus();

    expect(recheck).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledTimes(1);
    const markOrder = mark.mock.invocationCallOrder[0];
    const recheckOrder = recheck.mock.invocationCallOrder[0];
    expect(markOrder).toBeGreaterThan(recheckOrder ?? 0);
    expect(status.state).toBe('unsupported-endpoint');
  });

  it('passes the decision timeout to the system one factory', async () => {
    const { service, source, seen } = harness({
      reply: () => ({
        ok: false,
        cause: 'timeout',
        notFound: false,
        detail: 'slow',
      }),
    });
    await decideTrace(service, implement(), source);
    expect(seen[0]?.timeoutMs).toBe(DECISION_REQUEST_TIMEOUT_MS);
    expect(
      systemOneClientOptions({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'nimble',
        probe: 'daemon',
        locality: 'local',
        timeoutMs: DECISION_REQUEST_TIMEOUT_MS,
        timeoutExplicit: false,
      }).timeoutMs,
    ).toBe(DECISION_REQUEST_TIMEOUT_MS);
  });

  it('ranks without a model call when the selection is unset', async () => {
    const { service, source, calls, rows } = harness({
      selection: { kind: 'unset' },
    });
    const result = await decideTrace(service, implement(), source);
    expect(rows).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({
      stage: 'gate-0.1',
      overallSource: 'ranking',
      usage: { requests: 0, costUsd: null },
    });
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'ranking',
      fallbackCause: null,
    });
  });

  it('names the invalid field and does not call the candidate source', async () => {
    const { service, calls } = harness({});
    const unused = candidateSource([]);
    const rows = jest.spyOn(unused, 'rows');
    await expect(
      decideTrace(service, { stage: 'gate-0.1', request: 'x' }, unused),
    ).rejects.toThrow(/invalid route decide args at taskType/);
    expect(rows).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('drops an invented choice and never copies it into the result', async () => {
    const { service, source } = harness({
      reply: () => ({
        ok: true,
        result: {
          model: 'nimble',
          answers: {
            build: {
              type: 'choice',
              choice: 'invented-lane',
              probabilities: { 'invented-model': 0.99 },
            },
          },
        },
      }),
    });
    const result = await decideTrace(service, implement(), source);
    const text = JSON.stringify(result);
    expect(text).not.toContain('invented-lane');
    expect(text).not.toContain('invented-model');
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'ranking',
      fallbackCause: 'bad-output',
      modelProposal: null,
    });
  });

  it.each([
    ['confidence', false, 'model confidence 0.8'],
    ['probability', true, 'model probability 0.8'],
  ] as const)('labels a model %s by its source', async (_kind, withMap, label) => {
    const { service, source } = harness({
      reply: (payload) => {
        const question = payload.questions['build'];
        if (question?.type !== 'choice') throw new Error('expected a choice');
        const labels = Object.keys(question.criteria);
        const probabilities = Object.fromEntries(labels.map((option) =>
          [option, option === 'o2' ? 0.8 : 0.2 / (labels.length - 1)]));
        return {
          ok: true,
          result: {
            model: 'nimble',
            answers: {
              build: {
                type: 'choice', choice: 'o2', confidence: 0.8,
                ...(withMap ? { probabilities } : {}),
              },
            },
          },
        };
      },
    });
    const result = await decideTrace(service, implement(), source);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({ status: 'chosen', source: 'model', confidence: 0.8 });
    expect(entry?.reason).toContain(label);
    expect(entry?.reason.match(/model (?:confidence|probability)/g)).toHaveLength(1);
  });

  it('accepts only an offered option', async () => {
    const { service, source } = harness({
      reply: (payload) =>
        answersFor(payload, () => ({ choice: 'o2', confidence: 0.8 })),
    });
    const result = await decideTrace(service, implement(), source);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'model',
      fallbackCause: null,
      confidence: 0.8,
    });
    if (entry?.status === 'chosen') expect(entry.executor.id).toBe('grok');
  });

  it('rotates equal lanes across three decisions before the subagent', async () => {
    const built = harness({});
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const result = await decideTrace(built.service, implement(), built.source);
      const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
      if (entry?.status !== 'chosen') throw new Error('expected a choice');
      ids.push(entry.executor.id);
    }
    expect(ids).toEqual(['codex', 'grok', 'opencode']);
  });

  it('keeps the first ranking choice and cursor when rotation is off', async () => {
    const built = harness({ rotate: false, selection: { kind: 'unset' } });
    for (let index = 0; index < 2; index += 1) {
      const result = await decideTrace(built.service, implement(), built.source);
      const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
      expect(entry?.status).toBe('chosen');
      if (entry?.status === 'chosen') expect(entry.executor.id).toBe('codex');
    }
    expect(built.rotation.load().state.entries).toMatchObject([{ candidateId: 'codex' }]);
  });

  it('keeps a review off the implementer family, including after request 1 fails', async () => {
    const args = {
      stage: 'gate-0.1' as const,
      request: 'ship the change',
      taskType: 'FEATURE' as const,
      depth: 'Full' as const,
      phases: [
        { id: 'build', kind: 'implement' as const },
        { id: 'check', kind: 'review' as const, reviews: ['build'] },
      ],
    };
    const accepted = harness({
      reply: (payload) =>
        answersFor(payload, () => ({ choice: 'o1', confidence: 0.9 })),
    });
    await decideTrace(accepted.service, args, accepted.source);
    expect(JSON.stringify(accepted.calls[1])).not.toContain('lane codex');

    let attempt = 0;
    const failed = harness({
      reply: (payload) => {
        attempt += 1;
        if (attempt === 1)
          return {
            ok: false,
            cause: 'provider-error',
            notFound: false,
            detail: 'down',
          };
        return answersFor(payload, () => ({ choice: 'o1', confidence: 0.9 }));
      },
    });
    const result = await decideTrace(failed.service, args, failed.source);
    expect(JSON.stringify(failed.calls[1])).not.toContain('lane codex');
    const build = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(build).toMatchObject({ status: 'chosen', source: 'ranking' });
    if (build?.status === 'chosen') expect(build.executor.id).toBe('codex');
  });

  it('reports no eligible candidate when every lane is at limit and the role is not a subagent', async () => {
    const limits = new Map<string, LaneLimitState>([
      ['codex', 'at-limit'],
      ['grok', 'at-limit'],
      ['opencode', 'at-limit'],
    ]);
    const { service, source, calls } = harness({ limits });
    const result = await decideTrace(service, 
      {
        ...implement(),
        phases: [{ id: 'build', kind: 'implement', role: 'custom-role' }],
      },
      source,
    );
    expect(calls).toHaveLength(0);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'unavailable',
      exclusionReason: 'no-eligible-candidate',
      source: 'ranking',
      confidence: null,
    });
    if (entry?.status === 'unavailable') {
      expect(entry.excludedBy.map((item) => item.rule)).toEqual([
        'at-limit',
        'at-limit',
        'at-limit',
      ]);
    }
    expect(
      result.stage === 'gate-0.1' ? result.overallConfidence : 1,
    ).toBeNull();
  });

  it('chooses the phase subagent when every lane is at limit', async () => {
    const limits = new Map<string, LaneLimitState>([
      ['codex', 'at-limit'],
      ['grok', 'at-limit'],
      ['opencode', 'at-limit'],
    ]);
    const { service, source, calls } = harness({ limits });
    const result = await decideTrace(service, implement(), source);
    expect(calls).toHaveLength(0);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'ranking',
      executor: { kind: 'subagent', id: 'subagent:implement' },
    });
    if (entry?.status === 'chosen')
      expect(entry.reason).toContain('only eligible candidate');
  });

  it.each([
    'timeout',
    'unreachable',
    'auth',
    'provider-error',
    'bad-output',
  ] as const)('falls back to ranking on %s', async (cause) => {
    const { service, source } = harness({
      reply: () => ({ ok: false, cause, notFound: false, detail: 'down' }),
    });
    const result = await decideTrace(service, implement(), source);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'ranking',
      fallbackCause: cause,
    });
  });

  it('falls back on low confidence and keeps the offered label as the proposal', async () => {
    const { service, source } = harness({
      reply: (payload) =>
        answersFor(payload, () => ({ choice: 'o1', confidence: 0.2 })),
    });
    const result = await decideTrace(service, implement(), source);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'ranking',
      fallbackCause: 'low-confidence',
      modelProposal: { option: 'o1', confidence: 0.2 },
      confidence: null,
    });
  });

  it('does not send a body that stays over the cap at two options', async () => {
    const { service, source, calls } = harness({
      seams: { maxRequestBytes: 1 },
    });
    const result = await decideTrace(service, implement(), source);
    expect(calls).toHaveLength(0);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      source: 'ranking',
      fallbackCause: 'payload-too-large',
    });
    expect(result.stage === 'gate-0.1' ? result.usage.requests : 1).toBe(0);
  });

  it('caps one System One request at two questions and marks the rest question-cap', async () => {
    const phases = Array.from({ length: 70 }, (_, index) => ({
      id: `p${index}`,
      kind: 'implement' as const,
    }));
    const { service, source, calls } = harness({});
    const result = await decideTrace(service, { ...implement(), phases }, source);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0]?.questions ?? {})).toHaveLength(
      DECISION_QUESTIONS_PER_CALL,
    );
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.roster).toHaveLength(70);
    expect(result.usage.requests).toBeLessThanOrEqual(2);
    expect(result.roster[0]).toMatchObject({
      source: 'model',
      fallbackCause: null,
    });
    expect(result.roster[2]).toMatchObject({
      source: 'ranking',
      fallbackCause: 'question-cap',
    });
    expect(
      result.roster.filter(
        (entry) =>
          entry.status === 'chosen' && entry.fallbackCause === 'question-cap',
      ),
    ).toHaveLength(68);
  });

  it('asks the heaviest phases first in each pass and lists the rest as not asked (R13)', async () => {
    const { service, source, calls } = harness({ rows: SIX_LANES, rotate: false });
    const brief = await service.decide({
      ...implement(),
      phases: [
        { id: 'plan', kind: 'plan' as const, weight: 8000 },
        { id: 'tests', kind: 'tests' as const },
        { id: 'implement', kind: 'implement' as const, weight: 12000 },
        { id: 'design-review', kind: 'review' as const, weight: 1000, reviews: ['tests'] },
        { id: 'plan-review', kind: 'review' as const, reviews: ['plan'] },
        { id: 'code-review', kind: 'review' as const, reviews: ['implement'] },
      ],
    }, source);
    if (brief.stage !== 'gate-0.1') throw new Error('expected a gate brief');
    expect(calls).toHaveLength(2);
    expect(Object.keys(calls[0]?.questions ?? {}).sort()).toHaveLength(DECISION_QUESTIONS_PER_CALL);
    expect(brief.decidedBy.asked).toEqual(['plan', 'implement', 'plan-review', 'code-review']);
    expect(brief.decidedBy.notAsked).toEqual(['tests', 'design-review']);
    for (const phase of brief.decidedBy.notAsked) {
      expect(brief.phases.find((card) => card.phase === phase)?.warnings).toContainEqual({ code: 'question-cap' });
    }
  });

  it('keeps a fast model list when a sibling misses the budget', async () => {
    const listing = listingOf((row, signal) => {
      if (row.cli !== 'codex') {
        return Promise.resolve([
          { id: 'fast-model', provenance: 'configured' },
        ]);
      }
      return new Promise((resolve, reject) => {
        const onAbort = (): void => {
          signal.removeEventListener('abort', onAbort);
          reject(new Error('listing timed out'));
        };
        if (signal.aborted) {
          reject(new Error('listing timed out'));
          return;
        }
        signal.addEventListener('abort', onAbort);
      });
    });
    const { service, source, calls } = harness({
      listing,
      seams: { listingBudgetMs: 30 },
    });
    const result = await decideTrace(service, implement(), source);
    const text = JSON.stringify(calls[0]);
    expect(text).toContain('fast-model');
    expect(text).toContain('lane-default');
    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    // The slow lane is named with its cause; the old global line is gone.
    expect(
      result.reasons.filter((reason) =>
        /^models unknown for \S.* \(timeout\)$/.test(reason),
      ),
    ).toHaveLength(1);
    expect(result.reasons).not.toContain('models unknown');
  });

  it('takes the minimum model confidence and ignores unavailable entries', async () => {
    const both = harness({
      reply: (payload) =>
        answersFor(payload, (_key, index) => ({
          choice: 'o1',
          confidence: index === 0 ? 0.9 : 0.7,
        })),
    });
    const paired = await decideTrace(both.service, 
      {
        ...implement(),
        phases: [
          { id: 'one', kind: 'implement' },
          { id: 'two', kind: 'implement' },
        ],
      },
      both.source,
    );
    expect(paired).toMatchObject({
      overallConfidence: 0.7,
      overallSource: 'model',
    });

    const mixed = harness({
      reply: (payload) =>
        answersFor(payload, () => ({ choice: 'o1', confidence: 0.8 })),
    });
    const withSingle = await decideTrace(mixed.service, 
      {
        ...implement(),
        phases: [
          { id: 'build', kind: 'implement' },
          { id: 'look', kind: 'visual-review' },
        ],
      },
      mixed.source,
    );
    expect(withSingle).toMatchObject({
      overallConfidence: 0.8,
      overallSource: 'mixed',
    });

    const missing = harness({
      reply: (payload) =>
        answersFor(payload, (_key, index) => ({
          choice: 'o1',
          ...(index === 0 ? { confidence: 0.8 } : {}),
        })),
    });
    const withNull = await decideTrace(missing.service, 
      {
        ...implement(),
        phases: [
          { id: 'one', kind: 'implement' },
          { id: 'two', kind: 'implement' },
        ],
      },
      missing.source,
    );
    expect(withNull).toMatchObject({
      overallConfidence: null,
      overallSource: 'model',
    });
  });

  it('leaves structured confidence null and says none was reported', async () => {
    const complete = jest.fn(async () => ({ build: 'o1' }));
    const { service, source, calls } = harness({
      selection: {
        kind: 'structured',
        providerId: 'anthropic',
        model: 'claude',
      },
      structured: { isReady: async () => true, complete },
    });
    const result = await decideTrace(service, implement(), source);
    expect(calls).toHaveLength(0);
    expect(complete).toHaveBeenCalledTimes(1);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'model',
      confidence: null,
      fallbackCause: null,
    });
    expect(result).toMatchObject({ overallConfidence: null });
    if (entry?.status === 'chosen')
      expect(entry.reason).toContain('no confidence reported');
  });

  it('does not call the model when the Jev key is missing', async () => {
    const { service, source, calls } = harness({
      selection: { kind: 'jev', model: 'jev-1.13.0' },
    });
    const result = await decideTrace(service, implement(), source);
    expect(calls).toHaveLength(0);
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({ source: 'ranking', fallbackCause: 'auth' });
  });

  it('does not emit an invalid pin model id', async () => {
    const { service, source, calls } = harness({});
    const result = await decideTrace(service, 
      {
        ...implement(),
        pins: [{ phaseId: 'build', executor: 'grok', model: 'not-a-model' }],
      },
      source,
    );
    expect(calls).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain('not-a-model');
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      source: 'pin',
      model: 'lane-default',
    });
    if (entry?.status === 'chosen') expect(entry.executor.id).toBe('grok');
  });

  it('still offers the built-in subagent when the agent list throws', async () => {
    const rows = jest.fn(async () => {
      throw new Error('agent list down');
    });
    const { service, calls } = harness({});
    const result = await decideTrace(service, implement(), {
      rows,
      limits: async () => new Map(),
      roles: async () => [],
    });
    expect(calls).toHaveLength(0);
    const text = JSON.stringify(result);
    expect(text).not.toContain('agent list down');
    expect(text).toContain('agent-list-unavailable');
    const entry = result.stage === 'gate-0.1' ? result.roster[0] : undefined;
    expect(entry).toMatchObject({
      status: 'chosen',
      executor: { kind: 'subagent', id: 'subagent:implement' },
    });
  });
});

function probeHarness(routes: Record<string, FakeRoute>, logger = testLogger()) {
  const calls: DecisionPayload[] = [];
  const fetchImpl = fakeFetch(routes);
  const config = configFor(OLLAMA, fetchImpl);
  const source = candidateSource([...THREE]);
  const rotation = memoryRotation();
  const service = new RouteDecideService({
    guard: passThroughGuard(),
    config,
    matrix: neutralMatrix(),
    rotation,
    logger,
    listing: listingOf(async () => [{ id: 'listed', provenance: 'reported' }]),
    seams: {
      systemOne: () => ({
        decide: async (payload) => {
          calls.push(payload);
          return notFoundReply();
        },
      }),
    },
  });
  return { service, source, config, calls, rotation };
}

describe('route decide gate: selection and target come from one snapshot (R1-3)', () => {
  const CUSTOM_A = {
    kind: 'custom',
    baseUrl: 'https://a.example',
    model: 'model-a',
  } as const;
  const CUSTOM_B = {
    kind: 'custom',
    baseUrl: 'https://b.example',
    model: 'model-b',
  } as const;
  const SENTINEL = 'sk-r13-sentinel-0c4e';

  function snapshotHarness() {
    const requests: string[] = [];
    const workspace = createMockWorkspaceProvider({
      config: { [SELECTION_KEY]: CUSTOM_A },
    });
    const secrets = createMockSecretStorage();
    const storage = createMockStateStorage();
    const logger = testLogger();
    const config = new DecisionModelConfig(
      workspace,
      secrets,
      storage,
      logger,
      undefined,
      {
        fetch: async (url) => {
          requests.push(url);
          return { ok: false, status: 404, text: async () => 'not found' };
        },
        now: () => 1_000,
      },
    );
    const seen: SystemOneClientOptions[] = [];
    const service = new RouteDecideService({
      guard: passThroughGuard(),
      config,
      matrix: neutralMatrix(),
      rotation: memoryRotation(),
      logger,
      listing: listingOf(async () => [
        { id: 'listed', provenance: 'reported' },
      ]),
      seams: {
        systemOne: (options) => {
          seen.push(options);
          return { decide: async () => notFoundReply() };
        },
      },
    });
    return {
      config,
      service,
      workspace,
      secrets,
      storage,
      logger,
      seen,
      requests,
    };
  }

  it('a selection change between the two reads cannot pair A with the endpoint of B', async () => {
    const h = snapshotHarness();
    jest
      .spyOn(h.config, 'getSelection')
      .mockReturnValueOnce(CUSTOM_A)
      .mockReturnValue(CUSTOM_B);
    const recheck = jest.spyOn(h.config, 'recheckAfterLiveNotFound');

    await decideTrace(h.service, implement(), candidateSource([...THREE]));

    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]).toMatchObject({
      baseUrl: CUSTOM_A.baseUrl,
      model: CUSTOM_A.model,
    });
    expect(recheck).toHaveBeenCalledWith(
      { selection: CUSTOM_A, baseUrl: CUSTOM_A.baseUrl },
      LIVE_DETAIL,
    );
    // The 404 belongs to A, which is no longer current: no probe, no mark.
    expect(h.requests).toEqual([]);
    expect(h.storage.update).not.toHaveBeenCalled();
  });

  it('a selection saved while the key is read does not change the opened target', async () => {
    const h = snapshotHarness();
    // No custom key is stored: the read answers undefined after the save.
    h.secrets.get.mockImplementationOnce(async () => {
      await h.workspace.setConfiguration(
        'ptah',
        'agentOrchestration.decisionModel',
        CUSTOM_B,
      );
      return undefined;
    });
    const recheck = jest.spyOn(h.config, 'recheckAfterLiveNotFound');

    await decideTrace(h.service, implement(), candidateSource([...THREE]));

    expect(h.config.getSelection()).toEqual(CUSTOM_B);
    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]).toMatchObject({
      baseUrl: CUSTOM_A.baseUrl,
      model: CUSTOM_A.model,
    });
    expect(recheck).toHaveBeenCalledWith(
      { selection: CUSTOM_A, baseUrl: CUSTOM_A.baseUrl },
      LIVE_DETAIL,
    );
    expect(h.requests).toEqual([]);
    expect(h.storage.update).not.toHaveBeenCalled();
  });

  it('a key-store rejection naming the key logs a fixed category (R1-1)', async () => {
    const h = snapshotHarness();
    const hostile = Object.assign(new Error('rejected'), {
      code: `Bearer ${SENTINEL}`,
    });
    hostile.name = `Authorization: Bearer ${SENTINEL}`;
    h.secrets.get.mockRejectedValue(hostile);

    await decideTrace(h.service, implement(), candidateSource([...THREE]));

    expect(h.logger.warn).toHaveBeenCalledWith(
      '[lane-routing] decision model target could not be resolved',
      { name: 'other' },
    );
    expect(JSON.stringify(jest.mocked(h.logger.warn).mock.calls)).not.toContain(
      SENTINEL,
    );
    expect(h.seen).toEqual([]);
  });

  it('never logs a code, even a real Node code a key could equal', async () => {
    const h = snapshotHarness();
    const failure = Object.assign(new Error(`open ${SENTINEL}`), {
      code: 'EACCES',
    });
    h.secrets.get.mockRejectedValue(failure);

    await decideTrace(h.service, implement(), candidateSource([...THREE]));

    expect(h.logger.warn).toHaveBeenCalledWith(
      '[lane-routing] decision model target could not be resolved',
      { name: 'Error' },
    );
    expect(JSON.stringify(jest.mocked(h.logger.warn).mock.calls)).not.toContain(
      'EACCES',
    );
  });

  it('drops a code shaped like a Node code that is not on the allowlist (R2-1)', async () => {
    const h = snapshotHarness();
    const secretShaped = 'ESK4LIVE9X2QZ7';
    h.secrets.get.mockRejectedValue(
      Object.assign(new Error('rejected'), { code: secretShaped }),
    );

    await decideTrace(h.service, implement(), candidateSource([...THREE]));

    expect(h.logger.warn).toHaveBeenCalledWith(
      '[lane-routing] decision model target could not be resolved',
      { name: 'Error' },
    );
    expect(JSON.stringify(jest.mocked(h.logger.warn).mock.calls)).not.toContain(
      secretShaped,
    );
  });
});

describe('performance-backed gate routing', () => {
  type CatalogDep = NonNullable<
    ConstructorParameters<typeof RouteDecideService>[0]['catalog']
  >;
  type CatalogEntry = NonNullable<ReturnType<CatalogDep['get']>>;
  type MatrixLoadInput = Parameters<RouteMatrix['load']>[0];

  function catalogEntry(
    laneId: string,
    models: CatalogEntry['models'],
  ): CatalogEntry {
    return {
      laneId,
      models,
      status: 'ok',
      fetchedAt: 1_000,
      lastOkAt: 1_000,
    };
  }

  function mockCatalog(entries: ReadonlyMap<string, CatalogEntry> = new Map()) {
    const get = jest.fn<
      ReturnType<CatalogDep['get']>,
      Parameters<CatalogDep['get']>
    >((laneId) => entries.get(laneId));
    const refresh = jest.fn<
      ReturnType<CatalogDep['refresh']>,
      Parameters<CatalogDep['refresh']>
    >(async (row) => ({
      laneId: row.ptahCliId ?? row.cli,
      models: [],
      status: 'empty',
      fetchedAt: 1_000,
      lastOkAt: null,
    }));
    const refreshIfDue = jest.fn<
      ReturnType<CatalogDep['refreshIfDue']>,
      Parameters<CatalogDep['refreshIfDue']>
    >();
    return { get, refresh, refreshIfDue };
  }

  function pairEvidenceMatrix(
    onLoad: (input: MatrixLoadInput) => void,
  ): RouteMatrix {
    const base = neutralMatrix();
    return {
      load: async (input) => {
        onLoad(input);
        const snapshot = await base.load(input);
        if (input.choice !== true) return snapshot;
        const pairCell = {
          key: {
            family: 'openai',
            model: 'gpt-5.4',
            effort: 'high' as const,
            taskKind: 'implement' as const,
          },
          funnel: {
            spawned: 6,
            completed: 6,
            delivered: 6,
            reviewed: 6,
            approved: 6,
            capacityDropped: 0,
            unverified: 0,
            noDeliverable: 0,
            failed: 0,
            rejected: 0,
            unresolvedRevise: 0,
            reviseRounds: 0,
          },
          aggregates: {
            durationMs: { total: 6_000, count: 6 },
            inputTokens: { total: 6_000, count: 6 },
            outputTokens: { total: 1_200, count: 6 },
            costUsd: { total: 0.6, count: 6 },
          },
          local: {
            kind: 'value' as const,
            score: 90,
            source: 'local' as const,
            sourceRef: 'outcomes',
            asOf: '2026-11-25',
            stale: false,
            sampleCount: 6,
          },
          effortNotSent: 0,
        };
        return {
          ...snapshot,
          evidence: {
            cell: (key) =>
              key.family === 'openai' &&
              key.model === 'gpt-5.4' &&
              key.effort === 'high' &&
              key.taskKind === 'implement'
                ? pairCell
                : undefined,
            cells: () => [pairCell],
            routedRuns: () => 0,
            decisionModels: () => [],
            laneFunnels: () => [],
          },
        };
      },
    };
  }

  function routeService(options: {
    readonly performanceRouting?: { isEnabled(): boolean };
    readonly catalog?: CatalogDep;
    readonly newRouteId?: () => string;
    readonly matrix?: RouteMatrix;
    readonly listing?: LaneModelListing;
    readonly selection?: unknown;
    readonly replyConfidence?: number;
  }): RouteDecideService {
    return new RouteDecideService({
      guard: passThroughGuard(),
      rotationSetting: { isEnabled: () => false },
      ...(options.performanceRouting !== undefined
        ? { performanceRouting: options.performanceRouting }
        : {}),
      ...(options.catalog !== undefined ? { catalog: options.catalog } : {}),
      ...(options.newRouteId !== undefined
        ? { newRouteId: options.newRouteId }
        : {}),
      config: configFor(
        options.selection === undefined ? { kind: 'unset' } : options.selection,
        async (url) => {
          throw new Error(`unexpected probe ${url}`);
        },
      ),
      matrix: options.matrix ?? neutralMatrix(),
    catalog: options.catalog,
    performanceRouting: options.performanceRouting,
      rotation: memoryRotation(),
      logger: testLogger(),
      listing:
        options.listing ??
        listingOf(async () => [{ id: 'listed', provenance: 'reported' }]),
      seams: {
        now: () => 1_000,
        ...(options.replyConfidence !== undefined
          ? {
              systemOne: () => ({
                decide: async (payload) =>
                  answersFor(payload, () => ({
                    choice: 'o1',
                    confidence: options.replyConfidence,
                  })),
              }),
            }
          : {}),
      },
    });
  }

  it('uses the injected newRouteId factory once before scoring to set routeId', async () => {
    const newRouteId = jest.fn(() => 'route-fixed-1');
    const matrixLoad = jest.fn<void, [MatrixLoadInput]>();
    const service = routeService({
      newRouteId,
      matrix: pairEvidenceMatrix(matrixLoad),
    });

    const result = await decideTrace(service, 
      {
        ...implement('build'),
        phases: [
          { id: 'build', kind: 'implement' },
          { id: 'check', kind: 'review', reviews: ['build'] },
        ],
      },
      candidateSource([...THREE]),
    );

    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.routeId).toBe('route-fixed-1');
    expect(newRouteId).toHaveBeenCalledTimes(1);
    expect(newRouteId.mock.invocationCallOrder[0]).toBeLessThan(
      matrixLoad.mock.invocationCallOrder[0],
    );
  });

  it('treats an absent performanceRouting setting as off without reading the catalog', async () => {
    const catalog = mockCatalog(
      new Map([
        [
          'codex',
          catalogEntry('codex', [
            {
              id: 'gpt-5.4',
              provenance: 'reported',
              efforts: {
                provenance: 'native',
                supported: ['medium', 'high'],
                default: 'medium',
              },
            },
          ]),
        ],
      ]),
    );
    const list = jest.fn<
      ReturnType<LaneModelListing['list']>,
      Parameters<LaneModelListing['list']>
    >(async () => [{ id: 'listed-model', provenance: 'reported' }]);
    const matrixLoad = jest.fn<void, [MatrixLoadInput]>();
    const service = routeService({
      catalog,
      listing: listingOf(list),
      matrix: pairEvidenceMatrix(matrixLoad),
    });

    const result = await decideTrace(service, 
      implement(),
      candidateSource([{ ...lane('codex'), family: 'openai' }]),
    );

    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(catalog.get).not.toHaveBeenCalled();
    expect(catalog.refresh).not.toHaveBeenCalled();
    expect(catalog.refreshIfDue).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);
    expect(matrixLoad).toHaveBeenCalledTimes(1);
    expect(matrixLoad.mock.calls[0][0].choice).toBeUndefined();
  });

  it('reads the catalog and chooses model-effort pairs when performanceRouting is enabled', async () => {
    const catalog = mockCatalog(
      new Map([
        [
          'codex',
          catalogEntry('codex', [
            {
              id: 'gpt-5.4',
              provenance: 'reported',
              efforts: {
                provenance: 'native',
                supported: ['medium', 'high'],
                default: 'medium',
              },
            },
          ]),
        ],
      ]),
    );
    const list = jest.fn<
      ReturnType<LaneModelListing['list']>,
      Parameters<LaneModelListing['list']>
    >(async () => [{ id: 'listed-model', provenance: 'reported' }]);
    const matrixLoad = jest.fn<void, [MatrixLoadInput]>();
    const service = routeService({
      performanceRouting: { isEnabled: () => true },
      catalog,
      listing: listingOf(list),
      matrix: pairEvidenceMatrix(matrixLoad),
    });

    const result = await decideTrace(service, 
      implement(),
      candidateSource([{ ...lane('codex'), family: 'openai' }]),
    );

    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(catalog.get).toHaveBeenCalledWith('codex');
    expect(catalog.refreshIfDue).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
    expect(matrixLoad).toHaveBeenCalledWith(
      expect.objectContaining({ choice: true }),
    );
    expect(result.roster[0]).toMatchObject({
      status: 'chosen',
      executor: { kind: 'lane', id: 'codex' },
      model: 'gpt-5.4',
      effort: 'high',
      provenance: 'reported',
      // The raw cell is 90. Delivery adds eight to 50, unknown usage subtracts five.
      score: 53,
      effortCheck: {
        requested: 'high',
        provenance: 'native',
        supported: ['medium', 'high'],
        inList: true,
        expected: 'native-match',
      },
    });
    expect(result.roster[0].candidates?.[0]?.parts).toMatchObject({
      effort: 'high',
      evidence: 'pair',
    });
  });

  it('stores spawn facts for each chosen entry and exposes them via spawnFacts', async () => {
    const service = routeService({
      newRouteId: () => 'route-facts-1',
      selection: OLLAMA,
      replyConfidence: 0.2,
    });

    const result = await decideTrace(service, 
      {
        ...implement('build'),
        phases: [
          { id: 'build', kind: 'implement' },
          { id: 'pinned', kind: 'implement' },
          { id: 'missing', kind: 'implement' },
        ],
        pins: [
          { phaseId: 'pinned', executor: 'codex' },
          { phaseId: 'missing', executor: 'nonexistent' },
        ],
      },
      candidateSource([...THREE]),
    );

    if (result.stage !== 'gate-0.1') throw new Error('expected a gate result');
    expect(result.routeId).toBe('route-facts-1');

    const build = result.roster.find((row) => row.phaseId === 'build');
    const pinned = result.roster.find((row) => row.phaseId === 'pinned');
    const missing = result.roster.find((row) => row.phaseId === 'missing');
    if (build?.status !== 'chosen' || pinned?.status !== 'chosen') {
      throw new Error('expected build and pinned phases to be chosen');
    }
    expect(missing?.status).toBe('unavailable');

    expect(service.spawnFacts('route-facts-1', 'build')).toEqual({
      decisionSnapshot: {
        decidedAt: expect.any(Number),
        chosenIndex: build.candidates?.findIndex(row => row.disposition === 'chosen'),
        candidates: build.candidates?.map(row => expect.objectContaining({ lane: row.candidate })),
      },
      routeId: 'route-facts-1',
      phaseId: 'build',
      laneId: build.executor.id,
      model: build.model,
      effort: build.effort,
      source: 'ranking',
      decisionModel: 'ollama:nimble',
      proposalConfidence: 0.2,
      calibration: { taskType: 'FEATURE', depth: 'Full', proposalTaskType: null, proposalDepth: null, proposalConfidence: null },
    });
    expect(service.spawnFacts('route-facts-1', 'pinned')).toEqual({
      decisionSnapshot: {
        decidedAt: expect.any(Number),
        chosenIndex: pinned.candidates?.findIndex(row => row.disposition === 'chosen'),
        candidates: pinned.candidates?.map(row => expect.objectContaining({ lane: row.candidate })),
      },
      routeId: 'route-facts-1',
      phaseId: 'pinned',
      laneId: 'codex',
      model: pinned.model,
      effort: pinned.effort,
      source: 'pin',
      decisionModel: null,
      proposalConfidence: null,
      calibration: { taskType: 'FEATURE', depth: 'Full', proposalTaskType: null, proposalDepth: null, proposalConfidence: null },
    });
    expect(service.spawnFacts('route-facts-1', 'missing')).toBeNull();
    expect(service.spawnFacts('route-unknown', 'build')).toBeNull();
  });

  it('does not invent a trace for a synthetic spawn pin', async () => {
    const run = harness({ rows: SIX_LANES, rotate: false });
    const result = await run.service.rankForSpawn({ task: 'Implement feature', pin: 'codex' }, run.source);
    if (result.kind === 'unavailable') throw new Error(result.reason);
    expect(result.facts.decisionSnapshot).toBeNull();
  });

  it('reads performanceRouting.isEnabled once per decide call', async () => {
    const isEnabled = jest
      .fn<boolean, []>()
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    const catalog = mockCatalog(
      new Map(
        THREE.map((row) => [
          row.cli,
          catalogEntry(row.cli, [
            {
              id: 'listed',
              provenance: 'reported',
              efforts: {
                provenance: 'native',
                supported: ['medium', 'high'],
                default: 'medium',
              },
            },
          ]),
        ]),
      ),
    );
    const list = jest.fn<
      ReturnType<LaneModelListing['list']>,
      Parameters<LaneModelListing['list']>
    >(async () => [{ id: 'listed', provenance: 'reported' }]);
    const service = routeService({
      performanceRouting: { isEnabled },
      catalog,
      listing: listingOf(list),
    });
    const args = {
      ...implement('build'),
      phases: [
        { id: 'build', kind: 'implement' as const },
        { id: 'check', kind: 'review' as const, reviews: ['build'] },
      ],
    };

    await decideTrace(service, args, candidateSource([...THREE]));
    expect(isEnabled).toHaveBeenCalledTimes(1);
    const catalogReadsAfterOn = catalog.get.mock.calls.length;
    expect(catalogReadsAfterOn).toBe(THREE.length);
    expect(list).not.toHaveBeenCalled();

    await decideTrace(service, args, candidateSource([...THREE]));
    expect(isEnabled).toHaveBeenCalledTimes(2);
    expect(catalog.get).toHaveBeenCalledTimes(catalogReadsAfterOn);
    expect(list).toHaveBeenCalledTimes(THREE.length);
  });
});

describe('challenge publication', () => {
  function fixture(count = 9, alternateScore = 50) {
    const storage = createMockStateStorage();
    const rotation = new RotationStore(storage, testLogger());
    const ready = rotation.saveChallengeClock({ version: 1, sinceLastChallenge: { implement: count } });
    const ctx = harness({
      rotation, performanceRouting: { isEnabled: () => true },
      rows: [lane('codex'), lane('grok')],
      limits: new Map([['codex', 'confirmed-room'], ['grok', 'confirmed-room']]),
      matrix: { load: async () => ({
        reasons: [], evidence: deriveChoiceEvidence([], 0, []), outcomeFigures: EMPTY_OUTCOME_FIGURES,
        resolve: (family, model, taskKind) => {
          const score = family === 'codex' ? 80 : alternateScore;
          return { family, model, taskKind, score, profileModel: model, noProfile: false,
            cell: { kind: 'value', score, source: 'seed', asOf: '2026-10-04', stale: false } };
        },
      }) },
    });
    const preview = (size = 1, modelBudget: 0 | 1 = 0) => ctx.service.decideHostGate({
      ...implement(), depth: 'Partial',
      phases: Array.from({ length: size }, (_, i) => ({ id: 'p' + i, kind: 'implement', shape: 'mechanical' })),
    }, ctx.source, { modelBudget });
    return { ...ctx, preview, ready, rotation, storage };
  }

  it('skips refinement only for the due pick inside the ordinary band', async () => {
    const due = fixture(9, 78);
    const ordinary = fixture(0, 78);
    await Promise.all([due.ready, ordinary.ready]);
    await ordinary.preview(1, 1);
    expect(ordinary.calls).toHaveLength(1);
    expect(Object.keys(ordinary.calls[0].questions)).toEqual(['p0', 'task_type', 'depth']);
    const gate = await due.preview(1, 1);
    // No lane refinement for the due pick; the host budget still classifies the task.
    expect(due.calls.map((call) => Object.keys(call.questions))).toEqual([['task_type', 'depth']]);
    expect(gate.result.roster[0]).toMatchObject({
      executor: { id: 'grok' }, reason: 'challenger grok, n=0, cold-lane',
    });
  });

  it('rechecks concurrent previews, publishes once and stores the final ordinary fallback', async () => {
    const { ready, preview, rotation, service, storage } = fixture();
    await ready;
    expect(storage.get(CHALLENGE_CLOCK_KEY)).toBeDefined();
    const [a, b] = await Promise.all([preview(), preview()]);
    expect(rotation.loadChallengeClock()?.sinceLastChallenge.implement).toBe(9);
    for (const gate of [a, b]) {
      expect(gate.result.roster[0]).toMatchObject({
        executor: { id: 'grok' }, reason: 'challenger grok, n=0, cold-lane',
        candidates: expect.arrayContaining([expect.objectContaining({
          candidate: 'grok', disposition: 'chosen', parts: expect.objectContaining({ explore: true }),
        })]),
      });
    }
    a.publish(a.routeId);
    a.publish(a.routeId);
    expect(rotation.loadChallengeClock()?.sinceLastChallenge.implement).toBe(0);
    b.publish(b.routeId);
    expect(b.result.roster[0]).toMatchObject({ executor: { id: 'codex' } });
    expect(service.spawnFacts(b.routeId, 'p0')?.laneId).toBe('codex');
    expect(rotation.loadChallengeClock()?.sinceLastChallenge.implement).toBe(1);
  });

  it('projects a gate in order and reserves at most one slot even when due twice', async () => {
    const { ready, preview, rotation } = fixture(8);
    await ready;
    const gate = await preview(12);
    gate.publish(gate.routeId);
    expect(gate.result.roster.filter(row => row.reason.includes('challenger')).map(row => row.phaseId)).toEqual(['p1']);
    expect(rotation.loadChallengeClock()?.sinceLastChallenge.implement).toBe(9);
  });
});

it('unlocks only the validated card fallback after dispatch of the owning lane primary', async () => {
  const { service, source } = harness({});
  const brief = await service.decide(implement(), source, { sessionKey: 'owner' });
  if (brief.stage !== 'gate-0.1') throw new Error('expected gate');
  const [card] = brief.phases;
  const fallback = card.fallbacks.find((entry) => entry.do.tool === 'ptah_agent_spawn')?.do;
  if (fallback?.tool !== 'ptah_agent_spawn') throw new Error('expected lane fallback');
  const route = brief.routeId;
  const primary = service.spawnContext(route, card.phase, 'owner')?.executor;
  if (primary?.kind !== 'lane') throw new Error('expected primary');
  const executor = primary.selector;
  expect(service.markPrimaryDispatched(route, card.phase, 'other', executor)).toBe(false);
  expect(service.markPrimaryDispatched(route, card.phase, 'owner', { cli: 'wrong' })).toBe(false);
  expect(service.fallbackAllowed(route, card.phase, 'owner', fallback.args)).toBe(false);
  expect(service.markPrimaryDispatched(route, card.phase, 'owner', executor)).toBe(true);
  expect(service.fallbackAllowed(route, card.phase, 'owner', fallback.args)).toBe(true);
  expect(service.fallbackAllowed(route, card.phase, 'other', fallback.args)).toBe(false);
  for (const change of [{ model: 'different' }, { effort: 'different' }, { ptahCliId: 'different' }]) {
    expect(service.fallbackAllowed(route, card.phase, 'owner', { ...fallback.args, ...change })).toBe(false);
  }
});
