import { DecisionBriefSchema, type BriefCard } from '../contracts/decision-brief.schema';
import { BRIEF_WHY_MAX } from '../routing-constants';
import { assembleDecisionBrief } from './assemble-brief';
import type { BriefOption } from './brief.types';
import {
  REFERENCE_NOW_MS,
  REFERENCE_ROUTE_ID,
  referenceRouteBrief,
  referenceRouteBriefInput,
} from './__fixtures__/reference-route';

const card = (cards: readonly BriefCard[], phase: string): BriefCard => {
  const found = cards.find((entry) => entry.phase === phase);
  if (found === undefined) throw new Error(`no card ${phase}`);
  return found;
};

describe('assembleDecisionBrief - reference route', () => {
  const brief = referenceRouteBrief();

  it('fits the 12,288-byte budget minified (R1.5)', () => {
    const bytes = Buffer.byteLength(JSON.stringify(brief), 'utf8');
    expect({ bytes, fits: bytes <= 12_288 }).toEqual({ bytes, fits: true });
  });

  it('passes the brief schema and carries one card per phase in order', () => {
    expect(DecisionBriefSchema.safeParse(brief).success).toBe(true);
    expect(brief.phases.map((entry) => entry.phase)).toEqual([
      'plan', 'plan-review', 'architecture', 'architecture-review', 'design', 'design-review',
      'implement', 'tests', 'code-review',
    ]);
    expect(brief.routeId).toBe(REFERENCE_ROUTE_ID);
    expect(brief.issuedAt).toBe(new Date(REFERENCE_NOW_MS).toISOString());
  });

  it('carries no trace field in brief mode (R1.1)', () => {
    const text = JSON.stringify(brief);
    for (const key of ['"candidates"', '"explanation"', '"reason"', '"excluded"', '"reasons"', '"trace"', '"option"']) {
      expect(text).not.toContain(key);
    }
  });

  it('keeps every brief value identical in trace mode and adds the trace (R1.2)', () => {
    const trace = referenceRouteBrief('trace');
    expect(DecisionBriefSchema.safeParse(trace).success).toBe(true);
    const { overallSource, overallConfidence, excluded, reasons, ...rest } = trace;
    expect({ overallSource, overallConfidence, hasExcluded: excluded !== undefined, reasons })
      .toEqual({ overallSource: 'mixed', overallConfidence: 0.8, hasExcluded: true, reasons: ['fixture route'] });
    const stripped = {
      ...rest,
      detail: 'brief',
      usage: { ...rest.usage, costUsd: undefined },
      phases: rest.phases.map(({ trace: row, ...entry }) => {
        expect(row?.phaseId).toBe(entry.phase);
        return entry;
      }),
    };
    expect(JSON.parse(JSON.stringify(stripped))).toEqual(JSON.parse(JSON.stringify(brief)));
  });

  it('names the decisive factor in every why within 160 characters (R3)', () => {
    for (const entry of brief.phases) {
      expect(entry.why.length).toBeLessThanOrEqual(BRIEF_WHY_MAX);
      expect(entry.confidence).not.toBeNull();
      expect(entry.why).toContain(entry.confidence?.decidedBy ?? '#');
    }
    expect(card(brief.phases, 'plan').why).toBe(
      'evidence: codex 63 vs kimi 55 (+8), n=6; effort held at policy xhigh',
    );
  });

  it('derives the band from n, margin, limit and decidedBy (R4)', () => {
    const bands = Object.fromEntries(brief.phases.map((entry) => [entry.phase, entry.confidence]));
    expect(bands['plan-review']).toEqual({ band: 'high', n: 18, margin: 8, limit: 'unknown', decidedBy: 'evidence' });
    expect(bands['plan']).toMatchObject({ band: 'low', limit: 'near' });
    expect(bands['architecture-review']).toMatchObject({ band: 'low', decidedBy: 'tie-break', margin: 0, limit: 'room' });
    expect(bands['design']).toMatchObject({ decidedBy: 'policy-override', margin: 45 });
    expect(bands['design-review']).toMatchObject({ decidedBy: 'model-choice', band: 'low' });
    expect(bands['implement']).toMatchObject({ decidedBy: 'evidence', band: 'low', n: 11 });
    expect(bands['tests']).toMatchObject({ decidedBy: 'rotation', band: 'low' });
  });

  it('is deterministic over two runs (R4.4)', () => {
    expect(referenceRouteBrief()).toEqual(brief);
  });

  it('lists whole-executor exclusions once and never the partially limited lane (R8)', () => {
    expect(brief.unavailable).toEqual([
      { executor: 'claude', state: 'disabled' },
      { executor: 'copilot', state: 'not-installed' },
      { executor: 'cursor', state: 'not-installed' },
      { executor: 'pi', state: 'not-installed' },
    ]);
    for (const phase of ['design', 'design-review']) {
      expect(card(brief.phases, phase).warnings).toContainEqual({ code: 'partial-limit', lane: 'antigravity' });
    }
  });

  it('builds the lane ledger and the concentration warning (R9)', () => {
    expect(brief.lanes[0]).toEqual({
      lane: 'codex', phases: ['plan', 'architecture', 'implement'], limit: 'near-limit',
      window: { name: 'weekly', usedPct: 91, resetsAt: '2026-12-08T00:00:00.000Z' }, projectedBurn: null,
    });
    expect(brief.lanes.find((entry) => entry.lane === 'antigravity')).toMatchObject({
      phases: ['design-review'], modelsAtLimit: { models: ['claude-gpt'], window: 'Claude/GPT' },
    });
    expect(brief.warnings).toEqual([
      { code: 'near-limit-concentration', lane: 'codex', detail: '3 primaries at weekly 91%' },
      { code: 'seed-unmatched' },
      { code: 'usage-unreported' },
    ]);
    expect(brief.usage).toEqual({ requests: 2, inputTokens: 2140, outputTokens: null });
  });

  it('reports cold pairs and never suggests a review experiment (R10)', () => {
    expect(brief.evidence.cold).toEqual(expect.arrayContaining([
      { lane: 'subagent:design', taskKind: 'docs', n: 0 },
      { lane: 'opencode', taskKind: 'tests', n: 1 },
    ]));
    expect(brief.evidence.next).toMatchObject({ phase: 'tests', try: { executor: 'kimi', model: 'kimi-k3' } });
    const reviewIds = brief.phases.filter((entry) => entry.reviews !== undefined).map((entry) => entry.phase);
    expect(reviewIds).not.toContain(brief.evidence.next?.phase);
  });

  it('prefills the report and the learning contract (R11)', () => {
    expect(card(brief.phases, 'implement').report).toEqual({
      kind: 'deliverables', taskKind: 'implement', routingSource: 'model',
    });
    expect(card(brief.phases, 'code-review').report).toEqual({ kind: 'review' });
    expect(brief.learn.onFallback).toEqual({ routingSource: 'pin' });
  });

  it('carries route identity, lifetime and the decision model (R12)', () => {
    expect(brief.expiresAt).toBe(new Date(REFERENCE_NOW_MS + 30 * 60_000).toISOString());
    expect(brief.refreshIf).toEqual(['expired', 'host-restarted', 'lane-state-changed', 'route-evicted']);
    expect(brief.decidedBy).toEqual({
      mode: 'mixed', decisionModel: 'system-one:claude-haiku-5',
      asked: ['implement', 'code-review'], notAsked: ['architecture-review', 'tests'],
    });
    for (const phase of brief.decidedBy.notAsked) {
      expect(card(brief.phases, phase).warnings).toContainEqual({ code: 'question-cap' });
    }
  });

  it('shows review coverage and reviewer family (R7.5)', () => {
    expect(card(brief.phases, 'code-review').reviews).toEqual({
      covers: ['implement', 'tests'], authorFamilies: ['codex', 'opencode'], reviewerFamily: 'grok',
    });
    expect(card(brief.phases, 'design-review').reviews).toEqual({
      covers: ['design'], authorFamilies: ['claude'], reviewerFamily: 'antigravity',
    });
  });

  it('caps expiresAt at the reset of a chosen near-limit lane (R12.2)', () => {
    const input = referenceRouteBriefInput();
    const soon = REFERENCE_NOW_MS + 5 * 60_000;
    const lanes = input.lanes.map((entry) => entry.id === 'codex'
      ? { ...entry, limitWindow: { name: 'weekly', usedPct: 91, resetsAt: soon } }
      : entry);
    const phases = input.phases.map((facts) => {
      const swap = <T extends { candidate: { id: string } }>(entry: T): T =>
        entry.candidate.id === 'codex' ? { ...entry, candidate: lanes.find((laneEntry) => laneEntry.id === 'codex') } : entry;
      return { ...facts, chosen: facts.chosen === null ? null : swap(facts.chosen), ranked: facts.ranked.map(swap) };
    });
    expect(assembleDecisionBrief({ ...input, lanes, phases }).expiresAt).toBe(new Date(soon).toISOString());
  });
});

describe('assembleDecisionBrief - unavailable card (R3.3, R8.3)', () => {
  it('projects an unavailable row with exclusion counts and no action', () => {
    const input = referenceRouteBriefInput();
    const phases = input.phases.map((facts) => facts.phaseId !== 'code-review' ? facts : {
      ...facts,
      chosen: null,
      ranked: [],
      row: {
        phaseId: 'code-review', status: 'unavailable' as const, executor: 'unavailable' as const,
        exclusionReason: 'reviewer-family' as const, excludedBy: [], pinRule: null, needsDisclosedFallback: true,
        source: 'ranking' as const, model: null, tier: 'opus' as const, effort: 'xhigh' as const, provenance: null,
        score: null, confidence: null, fallbackCause: null, reason: 'no eligible reviewer',
      },
    });
    const brief = assembleDecisionBrief({ ...input, phases });
    expect(DecisionBriefSchema.safeParse(brief).success).toBe(true);
    expect(card(brief.phases, 'code-review')).toEqual({
      phase: 'code-review', kind: 'review', status: 'unavailable', source: 'ranking', do: null,
      why: 'reviewer-family: 1 disabled, 3 not-installed, 2 reviewer-family', confidence: null, fallbacks: [],
      warnings: [], exclusion: { reason: 'reviewer-family', needsDisclosedFallback: true },
      reviews: { covers: ['implement', 'tests'], authorFamilies: ['codex', 'opencode'], reviewerFamily: null },
    });
  });
});

describe('assembleDecisionBrief - card warnings (R6, R7)', () => {
  it('warns on an ignored reviews id, a weakened independence and a rejected proposal', () => {
    const input = referenceRouteBriefInput();
    const phases = input.phases.map((facts) => facts.phaseId !== 'code-review' ? facts : {
      ...facts,
      coverage: { covers: ['implement'], authorFamilies: ['grok'], ignored: ['later-phase'] },
      proposal: { value: 'kimi/kimi-k3', confidence: 0.2 },
    });
    const warnings = card(assembleDecisionBrief({ ...input, phases }).phases, 'code-review').warnings;
    expect(warnings).toEqual(expect.arrayContaining([
      { code: 'independence-weakened' },
      { code: 'reviews-ignored', detail: 'later-phase' },
      { code: 'model-proposal-rejected', detail: 'kimi/kimi-k3 at 0.2' },
    ]));
  });

  it('names the effort not sent and the lane default model', () => {
    const brief = referenceRouteBrief();
    expect(card(brief.phases, 'design-review').warnings).toContainEqual({ code: 'effort-not-sent' });
    expect(card(brief.phases, 'tests').warnings).toEqual(expect.arrayContaining([
      { code: 'lane-default-model' }, { code: 'cold-evidence' }, { code: 'decided-by-rotation' },
      { code: 'effort-not-sent' }, { code: 'limit-unknown', lane: 'opencode', detail: 'no usage source' },
    ]));
  });
});

describe('assembleDecisionBrief - recent usage-limit lane (R21.1)', () => {
  const recentGrok = (option: BriefOption): BriefOption =>
    option.candidate.kind === 'lane' && option.candidate.id === 'grok'
      ? { ...option, candidate: { ...option.candidate, limitState: 'near-limit', recentLimit: {
          usageLimitFailures: 1, lastUsageLimitAt: REFERENCE_NOW_MS - 10 * 60_000,
          resetsAt: REFERENCE_NOW_MS + 5 * 60_000, resetEstimated: true,
        } } }
      : option;
  const input = referenceRouteBriefInput();
  const brief = assembleDecisionBrief({
    ...input,
    phases: input.phases.map((facts) => ({
      ...facts,
      chosen: facts.chosen === null ? null : recentGrok(facts.chosen),
      ranked: facts.ranked.map(recentGrok),
    })),
  });

  it('names the lane in a recent-usage-limit warning and bands the card low', () => {
    const planReview = card(brief.phases, 'plan-review');
    expect(planReview.do?.tool).toBe('ptah_agent_spawn');
    expect(planReview.warnings).toContainEqual({
      code: 'recent-usage-limit', lane: 'grok', detail: 'usage-limit failure 10 min ago, reset estimated',
    });
    expect(planReview.warnings.some((entry) => entry.code === 'limit-unknown' && entry.lane === 'grok')).toBe(false);
    expect(planReview.confidence).toMatchObject({ limit: 'near', band: 'low' });
  });
});
