import 'reflect-metadata';
import {
  ROUTE_DEADLINE_MS,
  type BriefCard,
  type CandidateTrace,
  type DecisionBrief,
  type SpawnDo,
} from '@ptah-extension/lane-routing';
import { referenceRouteBrief } from '@ptah-extension/lane-routing/testing';
import { handleRouteToolCall } from './route-tool-handlers';
import type { RouteNamespace } from '../namespace-builders/route-namespace.builder';
import { compactRouteWire } from './route-result-compaction';
import { ROUTE_DECIDE_RESULT_BUDGET } from './tool-result-budget';

type Row = NonNullable<BriefCard['trace']>;

const MAX_CHARS = ROUTE_DECIDE_RESULT_BUDGET.chars;
const GATE_ARGS = {
  stage: 'gate-0.1', request: 'staff it', taskType: 'FEATURE', depth: 'Full',
  phases: [{ id: 'build', kind: 'implement' }],
};
const TRACE_FIELDS = ['overallSource', 'overallConfidence', 'excluded', 'reasons'] as const;

const traceBase = referenceRouteBrief('trace');
const template = traceBase.phases.find((card) => card.status === 'chosen' && card.trace !== undefined);
if (template === undefined) throw new Error('reference brief has no chosen traced card');

const row: Row = {
  phaseId: 'build', status: 'unavailable', executor: 'unavailable',
  exclusionReason: 'no-eligible-candidate', excludedBy: [], pinRule: null,
  needsDisclosedFallback: false, source: 'ranking', model: null, tier: 'sonnet',
  effort: 'medium', provenance: null, score: null, confidence: null,
  fallbackCause: null, reason: 'No eligible candidate',
};

function traceWith(entry: Row): DecisionBrief {
  return {
    ...traceBase,
    phases: [{ ...template, phase: entry.phaseId, status: entry.status, trace: entry } as BriefCard],
    reasons: [''],
  };
}

function reply(result: DecisionBrief, now?: () => number, decide?: RouteNamespace['decide']) {
  return handleRouteToolCall(GATE_ARGS, { decide: decide ?? (async () => result) }, { warn: jest.fn() }, undefined, now);
}

/** The brief part of a trace result: what rung (a) returns. */
function briefOnly(result: DecisionBrief): Record<string, unknown> {
  const { overallSource: _s, overallConfidence: _c, excluded: _e, reasons: _r, traceOmitted: _t, ...brief } = result;
  const { costUsd: _cost, ...usage } = result.usage;
  return {
    ...brief,
    usage,
    phases: result.phases.map(({ trace: _trace, ...card }) => card),
    traceOmitted: result.phases.filter((card) => card.trace !== undefined).length,
  };
}

/** Fill the exact character budget of the compacted row with tokenizer-light text. */
async function compact(original: Row, expected: Row): Promise<Row | undefined> {
  const ideal = traceWith(expected);
  const result = traceWith(original);
  const padding = MAX_CHARS - JSON.stringify(ideal).length;
  const word = ' routing';
  (result.reasons as string[])[0] = word.repeat(Math.ceil(padding / word.length)).slice(0, padding);
  expect(JSON.stringify(result).length).toBeGreaterThan(MAX_CHARS);
  const answer = await reply(result);
  if (answer.isError) throw new Error(answer.text);
  return (JSON.parse(answer.text) as DecisionBrief).phases[0].trace;
}

describe('trace mode ladder on card.trace rows (R1.4)', () => {
  it('omits empty candidate arrays before dropping the explanation', async () => {
    const expected = { ...row, explanation: 'No options matched' };
    await expect(compact({ ...expected, candidates: [] }, expected)).resolves.toEqual(expected);
  });

  it('shortens an explanation on a code-point boundary', async () => {
    const prefix = 'x'.repeat(94);
    const expected = { ...row, explanation: `${prefix}…` };
    const original = { ...row, explanation: `${prefix}😀${' more'.repeat(20)}` };
    await expect(compact(original, expected)).resolves.toEqual(expected);
  });

  const excluded: CandidateTrace = {
    candidate: 'claude', displayName: 'Claude', total: null, disposition: 'excluded', rule: 'at-limit',
  };

  it('compacts an unavailable row with only hard exclusions', async () => {
    const expected = { ...row, explanation: 'One candidate is at limit', traceOmitted: 1 };
    const original = { ...row, explanation: expected.explanation, candidates: [excluded] };
    await expect(compact(original, expected)).resolves.toEqual(expected);
  });

  it('keeps omission counts when even the shortened explanation overflows', async () => {
    const original = { ...row, explanation: 'No eligible candidate. '.repeat(12), candidates: [excluded] };
    const expected = { ...row, traceOmitted: 1 };
    await expect(compact(original, expected)).resolves.toEqual(expected);
  });

  it('keeps the ranked runner-up ahead of an equally scored pruned candidate', async () => {
    const chosen: CandidateTrace = { candidate: 'codex', displayName: 'Codex', total: 80, disposition: 'chosen' };
    const ranked: CandidateTrace = { candidate: 'grok', displayName: 'Grok', total: 75, disposition: 'ranked' };
    const pruned: CandidateTrace = {
      candidate: 'opencode', displayName: 'OpenCode', total: 75,
      disposition: 'excluded', rule: 'pruned', cause: 'option-cap',
    };
    const expected: Row = {
      phaseId: 'build', status: 'chosen',
      executor: { kind: 'lane', id: 'codex', cli: 'codex', family: 'openai' },
      model: 'gpt-5', tier: 'sonnet', effort: 'medium', provenance: 'reported',
      score: 80, source: 'model', taskKind: 'implement', confidence: 0.9,
      fallbackCause: null, modelProposal: null, reason: 'Codex chosen',
      explanation: 'Runner-up Grok', candidates: [chosen, ranked], traceOmitted: 1,
    };
    const original = { ...expected, candidates: [chosen, ranked, pruned], traceOmitted: undefined };
    await expect(compact(original, expected)).resolves.toEqual(expected);
  });

  it('drops every trace field, keeps every brief field and sets traceOmitted (rung a, R1.2)', async () => {
    const result: DecisionBrief = { ...traceBase, reasons: [' routing'.repeat(MAX_CHARS / 8)] };
    const answer = await reply(result);

    expect(answer.isError).toBe(false);
    const parsed = JSON.parse(answer.text) as Record<string, unknown>;
    for (const key of TRACE_FIELDS) expect(parsed).not.toHaveProperty(key);
    expect(parsed).toEqual(briefOnly(result));
    expect(parsed['traceOmitted']).toBe(traceBase.phases.length);
    expect(answer.text).not.toContain('"truncated"');
  });

  it('returns the over-budget error when the brief alone exceeds the budget, never a cut brief', async () => {
    const result: DecisionBrief = {
      ...traceBase,
      decidedBy: { ...traceBase.decidedBy, asked: [' routing'.repeat(MAX_CHARS / 8)] },
    };
    expect(traceBase.phases.some((card) => card.fallbacks.length > 0)).toBe(true);
    expect(compactRouteWire(result, Number.POSITIVE_INFINITY, () => 0)).toBeNull();

    const answer = await reply(result);
    expect(answer).toMatchObject({ isError: true, text: expect.stringContaining('result exceeds the') });
  });
});

describe('trace mode deadline guard', () => {
  /** Every case enters the handler at 100 ms. */
  const DEADLINE_AT = 100 + ROUTE_DEADLINE_MS['gate-0.1'];
  const excluded: CandidateTrace = {
    candidate: 'claude', displayName: 'Claude', total: null, disposition: 'excluded', rule: 'at-limit',
  };

  it('returns a fitting full result with its trace after the deadline passed', async () => {
    const result = traceWith({ ...row, explanation: 'No eligible candidate', candidates: [excluded] });
    let time = 100;
    const answer = await reply(result, () => time, async () => {
      time = DEADLINE_AT + 1;
      return result;
    });

    expect(answer.isError).toBe(false);
    expect(JSON.parse(answer.text)).toEqual(result);
  });

  it.each([
    { timeLeft: 0, overflow: false, attempts: 2 },
    { timeLeft: 2, overflow: false, attempts: 3 },
    { timeLeft: 2, overflow: true, attempts: 3 },
  ])('uses only $attempts serialization attempts with $timeLeft ms left (brief overflow: $overflow)', async ({
    timeLeft, overflow, attempts,
  }) => {
    const original = traceWith({ ...row, explanation: 'No eligible candidate', candidates: [excluded] });
    // Rung (a)'s output is exactly at the budget, or one character over it.
    const asked = [...original.decidedBy.asked, ''];
    const padded: DecisionBrief = {
      ...original,
      reasons: [' routing'.repeat(64)],
      decidedBy: { ...original.decidedBy, asked },
    };
    const extra = MAX_CHARS + Number(overflow) - JSON.stringify(briefOnly(padded)).length;
    asked[asked.length - 1] = ' routing'.repeat(Math.ceil(extra / 8)).slice(0, extra);
    let time = 100;
    const serializeLearn = jest.fn(() => {
      time += 1;
      return original.learn;
    });
    const result = { ...padded, learn: Object.assign({ ...original.learn }, { toJSON: serializeLearn }) };
    const route: RouteNamespace = {
      decide: async (_args, context) => {
        expect(context?.deadlineAtMs).toBe(DEADLINE_AT);
        time = DEADLINE_AT - timeLeft;
        return result;
      },
    };

    const answer = await handleRouteToolCall(GATE_ARGS, route, { warn: jest.fn() }, undefined, () => time);

    expect(serializeLearn).toHaveBeenCalledTimes(attempts);
    expect(answer.isError).toBe(overflow);
    if (overflow) {
      expect(answer.text).toContain('result exceeds the');
    } else {
      const parsed = JSON.parse(answer.text) as DecisionBrief;
      expect(parsed.traceOmitted).toBe(1);
      expect(parsed.phases[0]).not.toHaveProperty('trace');
      expect(parsed.phases[0].fallbacks).toEqual(original.phases[0].fallbacks);
      expect(parsed.phases[0].warnings).toEqual(original.phases[0].warnings);
      expect(parsed.phases[0]).not.toHaveProperty('truncated');
    }
  });
});

describe('brief mode size bounds (R1.6)', () => {
  const ROUTE_ID = '0b6f1c4e-8a35-4c0e-9d0a-5f7e2b1c3a90';

  function laneDo(cli: string, phaseId: string): SpawnDo {
    return {
      tool: 'ptah_agent_spawn',
      args: {
        cli, model: 'gpt-5.1-codex-max', effort: 'high', taskKind: 'implement',
        route: { routeId: ROUTE_ID, phaseId },
      },
    };
  }

  function card(index: number, idChars: number): BriefCard {
    const phase = `p${index}-`.padEnd(idChars, 'x');
    return {
      phase, kind: 'implement', status: 'chosen', source: 'ranking',
      do: laneDo('codex', phase),
      why: 'evidence: codex 72 vs grok 66 (+6), n=12'.padEnd(160, ' qualifier'),
      confidence: { band: 'medium', n: 12, margin: 6, limit: 'room', decidedBy: 'evidence' },
      fallbacks: [
        { on: ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed'], do: laneDo('grok', phase) },
        { on: ['at-limit', 'spawn-failed', 'spawn-refused', 'run-failed'], do: laneDo('opencode', phase) },
      ],
      warnings: [
        { code: 'cold-evidence', lane: 'grok', detail: 'grok implement n=2' },
        { code: 'near-limit', lane: 'codex', detail: 'weekly 91%' },
      ],
      report: { kind: 'deliverables', taskKind: 'implement', routingSource: 'ranking' },
    };
  }

  const briefBase = referenceRouteBrief();

  function synthetic(phases: number, idChars: number): DecisionBrief {
    return {
      ...briefBase,
      routeId: ROUTE_ID,
      phases: Array.from({ length: phases }, (_, index) => card(index, idChars)),
    };
  }

  function compactedBrief(result: DecisionBrief): DecisionBrief | null {
    const text = compactRouteWire(result, Number.POSITIVE_INFINITY, () => 0);
    return text === null ? null : (JSON.parse(text) as DecisionBrief);
  }

  it('fits 40 phases with 32-character ids and 2 fallbacks untruncated', () => {
    const result = synthetic(40, 32);
    const size = JSON.stringify(result).length;
    expect(size).toBeGreaterThan(40_000);
    const compacted = compactedBrief(result);
    expect(compacted).toEqual(result);
    expect(JSON.stringify(compacted)).not.toContain('"truncated"');
  });

  it('fits 75 phases by cutting fallbacks then warnings from trailing cards only', () => {
    const result = synthetic(75, 32);
    expect(JSON.stringify(result).length).toBeGreaterThan(MAX_CHARS);
    const compacted = compactedBrief(result);
    if (compacted === null) throw new Error('75-phase brief should fit after rung (b)');

    const cut = compacted.phases.map((entry) => entry.truncated !== undefined);
    const firstCut = cut.indexOf(true);
    expect(firstCut).toBeGreaterThan(0);
    expect(cut.slice(firstCut).every(Boolean)).toBe(true);
    compacted.phases.forEach((entry, index) => {
      const original = result.phases[index];
      for (const key of ['do', 'why', 'confidence', 'reviews', 'report', 'phase'] as const) {
        expect(entry[key]).toEqual(original[key]);
      }
      if (entry.truncated === undefined) {
        expect(entry).toEqual(original);
      } else {
        expect(entry.truncated[0]).toBe('fallbacks');
        expect(entry.fallbacks).toEqual([]);
        if (entry.truncated.includes('warnings')) expect(entry.warnings).toEqual([]);
        else expect(entry.warnings).toEqual(original.warnings);
      }
    });
  });

  it('returns the over-budget error for 100 phases with 64-character ids and never a card without do', async () => {
    const result = synthetic(100, 64);
    expect(compactedBrief(result)).toBeNull();
    const answer = await reply(result);
    expect(answer).toMatchObject({ isError: true, text: expect.stringContaining('result exceeds the') });
  });

  it('ignores the deadline in brief mode: rung (b) still runs after it passed', async () => {
    const result = synthetic(75, 32);
    let time = 0;
    const answer = await reply(result, () => time, async () => {
      time = 1_000_000;
      return result;
    });
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain('"truncated":["fallbacks"');
  });
});
