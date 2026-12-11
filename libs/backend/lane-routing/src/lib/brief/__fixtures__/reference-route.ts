/**
 * The reference 9-phase route (task-description "Worked example"): lane states
 * of context.md at 17:05Z and the worked example's picks. It is the size oracle
 * for R1.5 and the shared input of the brief specs and of the MCP schema-compat
 * spec (`@ptah-extension/lane-routing/testing`). Totals and `n` are
 * illustrative; ids are unabbreviated.
 */
import type {
  CliType,
  OutcomeTaskKind,
  PhaseKind,
} from '@ptah-extension/shared';
import type { DecisionBrief } from '../../contracts/decision-brief.schema';
import type {
  ChosenEntry,
  GateResult,
  ModelEffort,
  ModelTier,
  ScoreParts,
} from '../../contracts/route-decide-result.schema';
import { type LaneCandidate, type RoutingCandidate, type SubagentCandidate, defaultLaneFacts } from '../../ranking/candidate.types';
import { assembleDecisionBrief } from '../assemble-brief';
import type { BriefInput, BriefOption, BriefPhaseFacts } from '../brief.types';

export const REFERENCE_ROUTE_ID = '7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37';
export const REFERENCE_NOW_MS = Date.parse('2026-12-05T17:20:04Z');

type LaneState = LaneCandidate['limitState'];

function lane(id: CliType, limitState: LaneState, extra: Partial<LaneCandidate> = {}): LaneCandidate {
  return {
    kind: 'lane',
    id,
    cli: id,
    family: id,
    installed: true,
    facts: defaultLaneFacts(), disabled: false,
    limitState,
    ...extra,
  };
}

const noUsageSource = { state: 'unknown', lookup: 'ok', status: 'no-usage-source', readAt: null } as const;
const antigravityOwner = {
  key: 'antigravity#account:fixture', providerId: 'antigravity', identityKind: 'account', label: 'Antigravity account',
} as const;

export const REFERENCE_LANES = {
  codex: lane('codex', 'near-limit', {
    limitEvidence: { state: 'near-limit', lookup: 'ok', status: 'available', readAt: REFERENCE_NOW_MS },
    limitWindow: { name: 'weekly', usedPct: 91, resetsAt: Date.parse('2026-12-08T00:00:00Z') },
  }),
  kimi: lane('kimi', 'confirmed-room', {
    limitEvidence: { state: 'confirmed-room', lookup: 'ok', status: 'available', readAt: REFERENCE_NOW_MS },
  }),
  grok: lane('grok', 'unknown', { limitEvidence: noUsageSource }),
  opencode: lane('opencode', 'unknown', { limitEvidence: noUsageSource }),
  antigravity: lane('antigravity', 'unknown', {
    modelLimits: {
      owner: antigravityOwner,
      snapshot: {
        owner: antigravityOwner, status: 'available', windowSetEstablished: true, windows: [], ownerEvidence: [],
      },
      context: { now: REFERENCE_NOW_MS, nearLimitPercent: 80, freshnessMs: 600_000 },
      pools: [
        { key: 'claude-gpt', label: 'Claude/GPT', state: 'at-limit' },
        { key: 'gemini', label: 'Gemini', state: 'unknown' },
      ],
    },
  }),
  claude: lane('claude', 'unknown', { family: 'claude', disabled: true }),
  copilot: lane('copilot', 'unknown', { installed: false }),
  cursor: lane('cursor', 'unknown', { installed: false }),
  pi: lane('pi', 'unknown', { installed: false }),
  anubis: lane('ptah-cli', 'unknown', { id: 'anubis-code', ptahCliId: 'anubis-code', family: 'anthropic-api' }),
} as const;

const L = REFERENCE_LANES;
const ALL_LANES: readonly LaneCandidate[] = Object.values(L);
const UNAVAILABLE = [
  { candidate: 'claude', rule: 'disabled' },
  { candidate: 'copilot', rule: 'not-installed' },
  { candidate: 'cursor', rule: 'not-installed' },
  { candidate: 'pi', rule: 'not-installed' },
] as const;

function subagent(phaseKind: PhaseKind): SubagentCandidate {
  return { kind: 'subagent', id: `subagent:${phaseKind}`, phaseKind, family: 'claude' };
}

interface OptionSpec {
  readonly model?: string;
  readonly effort?: ModelEffort;
  readonly effortSent?: boolean;
  readonly parts?: Partial<ScoreParts>;
}

function option(candidate: RoutingCandidate, total: number, n: number, spec: OptionSpec = {}): BriefOption {
  const model = spec.model ?? (candidate.kind === 'lane' ? 'lane-default' : 'opus');
  return {
    candidate,
    model,
    laneDefault: model === 'lane-default',
    effort: spec.effort ?? 'high',
    effortSent: spec.effortSent ?? true,
    total,
    n,
    parts: { prior: total, learned: 0, preference: 0, limit: 0, sampleCount: n, ...spec.parts },
  };
}

function executorOf(candidate: RoutingCandidate): ChosenEntry['executor'] {
  switch (candidate.kind) {
    case 'lane':
      return {
        kind: 'lane', id: candidate.id, family: candidate.family,
        ...(candidate.ptahCliId === undefined ? { cli: candidate.cli } : { ptahCliId: candidate.ptahCliId }),
      };
    case 'subagent':
      return { kind: 'subagent', id: candidate.id, family: candidate.family, phaseKind: candidate.phaseKind };
    case 'child-session':
      return { kind: 'child-session', id: 'child-session', family: candidate.family };
  }
}

interface PhaseSpec {
  readonly id: string;
  readonly kind: PhaseKind;
  readonly taskKind: OutcomeTaskKind;
  readonly tier: ModelTier;
  readonly policyEffort: ModelEffort;
  readonly effortFloor: boolean;
  readonly source: 'model' | 'ranking';
  readonly ranked: readonly BriefOption[];
  readonly modelRefined?: boolean;
  readonly rotation?: boolean;
  readonly covers?: readonly string[];
  readonly authorFamilies?: readonly string[];
  readonly reviewerFamilyExcluded?: readonly string[];
}

function phase(spec: PhaseSpec): BriefPhaseFacts {
  // A rotation turn picks the second pair inside the band.
  const picked = spec.rotation === true ? spec.ranked[1] : spec.ranked[0];
  const row: ChosenEntry = {
    phaseId: spec.id,
    status: 'chosen',
    executor: executorOf(picked.candidate),
    model: picked.model,
    tier: spec.tier,
    effort: picked.effort,
    provenance: picked.laneDefault ? 'lane-default' : 'reported',
    score: picked.total,
    source: spec.source,
    taskKind: spec.taskKind,
    confidence: spec.source === 'model' ? 0.8 : null,
    fallbackCause: null,
    modelProposal: null,
    reason: `${spec.source} pick for ${spec.id}`,
  };
  const candidates: RoutingCandidate[] = [...ALL_LANES, subagent(spec.kind)];
  return {
    phaseId: spec.id,
    kind: spec.kind,
    taskKind: spec.taskKind,
    tier: spec.tier,
    policyEffort: spec.policyEffort,
    effortFloor: spec.effortFloor,
    row,
    chosen: picked,
    modelRefined: spec.modelRefined === true,
    ranked: spec.ranked,
    rotationChangedChoice: spec.rotation === true,
    preferenceChangedChoice: false,
    cause: null,
    proposal: null,
    ...(spec.covers === undefined ? {} : {
      coverage: { covers: spec.covers, authorFamilies: spec.authorFamilies ?? [], ignored: [] },
    }),
    candidateIds: candidates.map((candidate) => candidate.id),
    excluded: [
      ...UNAVAILABLE,
      ...(spec.reviewerFamilyExcluded ?? []).map((candidate) => ({ candidate, rule: 'reviewer-family' })),
    ],
  };
}

const GPT = 'gpt-6.2-sol';
const KIMI = 'kimi-k3';
const GROK = 'grok-5';
const GEMINI = 'gemini-4-hydrogen-high';

function referencePhases(): BriefPhaseFacts[] {
  return [
    phase({
      id: 'plan', kind: 'plan', taskKind: 'plan', tier: 'opus', policyEffort: 'xhigh', effortFloor: true, source: 'ranking',
      ranked: [
        option(L.codex, 63, 6, { model: GPT, effort: 'xhigh' }),
        option(L.kimi, 55, 4, { model: KIMI }),
        option(subagent('plan'), 50, 0),
      ],
    }),
    phase({
      id: 'plan-review', kind: 'review', taskKind: 'review', tier: 'opus', policyEffort: 'high', effortFloor: true,
      source: 'ranking', covers: ['plan'], authorFamilies: ['codex'], reviewerFamilyExcluded: ['codex'],
      ranked: [option(L.grok, 68, 18, { model: GROK }), option(L.kimi, 60, 4, { model: KIMI })],
    }),
    phase({
      id: 'architecture', kind: 'architecture', taskKind: 'plan', tier: 'opus', policyEffort: 'xhigh', effortFloor: true,
      source: 'ranking',
      ranked: [
        option(L.codex, 63, 6, { model: GPT, effort: 'xhigh' }),
        option(L.kimi, 55, 4, { model: KIMI }),
        option(subagent('architecture'), 50, 0),
      ],
    }),
    phase({
      id: 'architecture-review', kind: 'review', taskKind: 'review', tier: 'opus', policyEffort: 'high', effortFloor: true,
      source: 'ranking', covers: ['architecture'], authorFamilies: ['codex'], reviewerFamilyExcluded: ['codex'],
      ranked: [option(L.kimi, 60, 4, { model: KIMI }), option(L.grok, 60, 18, { model: GROK })],
    }),
    phase({
      id: 'design', kind: 'design', taskKind: 'docs', tier: 'opus', policyEffort: 'high', effortFloor: false,
      source: 'ranking',
      ranked: [
        option(subagent('design'), 100, 0, { parts: { override: 45, overrideLabel: 'builtin design override' } }),
        option(L.antigravity, 55, 0, { model: GEMINI, effortSent: false }),
      ],
    }),
    phase({
      id: 'design-review', kind: 'review', taskKind: 'review', tier: 'opus', policyEffort: 'high', effortFloor: true,
      source: 'model', modelRefined: true, covers: ['design'], authorFamilies: ['claude'],
      reviewerFamilyExcluded: ['anubis-code', 'subagent:review'],
      ranked: [option(L.antigravity, 60, 0, { model: GEMINI, effortSent: false }), option(L.grok, 60, 18, { model: GROK })],
    }),
    phase({
      id: 'implement', kind: 'implement', taskKind: 'implement', tier: 'opus', policyEffort: 'high', effortFloor: false,
      source: 'model',
      ranked: [
        option(L.codex, 80, 11, { model: GPT, effort: 'max' }),
        option(subagent('implement'), 62, 3),
        option(L.kimi, 58, 5, { model: KIMI }),
      ],
    }),
    phase({
      id: 'tests', kind: 'tests', taskKind: 'tests', tier: 'sonnet', policyEffort: 'medium', effortFloor: false,
      source: 'ranking', rotation: true,
      ranked: [
        option(L.kimi, 55, 0, { model: KIMI, effort: 'medium' }),
        option(L.opencode, 55, 1, { effort: 'medium', effortSent: false }),
        option(subagent('tests'), 50, 0),
      ],
    }),
    phase({
      id: 'code-review', kind: 'review', taskKind: 'review', tier: 'opus', policyEffort: 'xhigh', effortFloor: true,
      source: 'model', covers: ['implement', 'tests'], authorFamilies: ['codex', 'opencode'],
      reviewerFamilyExcluded: ['codex', 'opencode'],
      ranked: [
        option(L.grok, 68, 18, { model: GROK, effort: 'xhigh' }),
        option(L.kimi, 60, 6, { model: KIMI, effort: 'xhigh' }),
        option(subagent('review'), 55, 0),
      ],
    }),
  ];
}

/** The assembler input of the reference route, in brief or trace mode. */
export function referenceRouteBriefInput(detail: BriefInput['detail'] = 'brief'): BriefInput {
  const phases = referencePhases();
  const result: GateResult = {
    stage: 'gate-0.1',
    routeId: REFERENCE_ROUTE_ID,
    roster: phases.map((facts) => facts.row),
    overallSource: 'mixed',
    overallConfidence: 0.8,
    excluded: phases.flatMap((facts) => facts.excluded
      .filter((entry) => entry.rule === 'reviewer-family')
      .map((entry) => ({ phaseId: facts.phaseId, candidate: entry.candidate, rule: 'reviewer-family' as const }))),
    reasons: ['fixture route'],
    usage: { requests: 2, inputTokens: 2140, outputTokens: 0, costUsd: null },
  };
  return {
    detail,
    result,
    routeId: REFERENCE_ROUTE_ID,
    nowMs: REFERENCE_NOW_MS,
    phases,
    lanes: ALL_LANES,
    modelListFailures: [],
    seed: { unmatched: true, stale: false },
    passes: { asked: ['implement', 'code-review'], notAsked: ['architecture-review', 'tests'] },
    decisionModel: 'system-one:claude-haiku-5',
    usageUnreported: true,
    namedAccountParent: false,
  };
}

/** The reference route's Decision Brief. */
export function referenceRouteBrief(detail: BriefInput['detail'] = 'brief'): DecisionBrief {
  return assembleDecisionBrief(referenceRouteBriefInput(detail));
}
