/**
 * Fits a `ptah_route_decide` wire result into the tool-result budget
 * (TASK_2026_2404_442d, R1.2, R1.4, R1.6).
 *
 * The ladder depends on the mode the result was decided in:
 * - trace (`detail: 'trace'`): shorten and drop `card.trace` rows, then
 *   rung (a) drops every trace field and sets top-level `traceOmitted`. Trace
 *   mode never removes or shortens a brief field.
 * - brief (default): rung (b) drops `fallbacks`, then `warnings`, from the
 *   last card backwards and names each cut in `card.truncated`. `do`, `why`,
 *   `confidence`, `reviews` and `report` are never cut.
 * Rung (c) is `null`: the caller returns the over-budget tool error.
 *
 * Deadline guard: past the deadline trace mode jumps to rung (a); brief mode
 * has no step before rung (b). No trace path reaches rung (b).
 */
import type {
  BriefCard,
  CandidateTrace,
  DecisionBrief,
  RouteDecideWire,
} from '@ptah-extension/lane-routing';
import { countTokensPiecewise } from '@ptah-extension/tool-output-reducers';
import { ROUTE_DECIDE_RESULT_BUDGET } from './tool-result-budget';

type TraceRow = NonNullable<BriefCard['trace']>;
type Truncatable = NonNullable<BriefCard['truncated']>[number];

/** Brief cuts in rung (b) order, per card. */
const BRIEF_CUTS: readonly Truncatable[] = ['fallbacks', 'warnings'];

/**
 * Whether the budget step (`applyOutputBudget`) returns `text` byte-for-byte:
 * the same two checks it makes, chars first, then the piecewise token count
 * against {@link ROUTE_DECIDE_RESULT_BUDGET}. A text that fails either would
 * be cut and spooled under a success flag, so the caller makes it an error.
 */
export function returnedWhole(text: string): boolean {
  const { chars, tokens } = ROUTE_DECIDE_RESULT_BUDGET;
  return text.length <= chars && countTokensPiecewise(text, tokens) <= tokens;
}

function fits(value: unknown): string | null {
  const text = JSON.stringify(value);
  return returnedWhole(text) ? text : null;
}

function shortlistTrace(row: TraceRow): TraceRow {
  if (row.candidates === undefined) return row;
  if (row.candidates.length === 0) return { ...row, candidates: undefined };
  let chosen: CandidateTrace | undefined;
  let alternative: CandidateTrace | undefined;
  for (const candidate of row.candidates) {
    if (candidate.disposition === 'chosen') {
      chosen = candidate;
    } else if (
      (candidate.disposition === 'ranked' || candidate.rule === 'pruned') &&
      (alternative === undefined || (candidate.total ?? -Infinity) > (alternative.total ?? -Infinity))
    ) {
      alternative = candidate;
    }
  }
  const candidates = [chosen, alternative].filter((entry) => entry !== undefined);
  const omitted = row.candidates.length - candidates.length;
  return omitted === 0 ? row : {
    ...row,
    candidates: candidates.length > 0 ? candidates : undefined,
    traceOmitted: (row.traceOmitted ?? 0) + omitted,
  };
}

function shortenExplanation(text: string | undefined, maxChars: number): string | undefined {
  if (text === undefined || text.length <= maxChars) return text;
  const end = maxChars - 1;
  const last = text.charCodeAt(end - 1);
  const splitsPair = last >= 0xD800 && last <= 0xDBFF;
  return `${text.slice(0, splitsPair ? end - 1 : end)}…`;
}

function withTraces(
  result: DecisionBrief,
  traces: readonly (TraceRow | undefined)[],
): string | null {
  return fits({
    ...result,
    phases: result.phases.map((card, index) => ({ ...card, trace: traces[index] })),
  });
}

/**
 * Rung (a): the brief with every trace field dropped. `traceOmitted` counts
 * the phases whose trace was dropped (R1.2). Brief fields are untouched.
 */
function traceDropped(result: DecisionBrief): string | null {
  const {
    overallSource: _overallSource,
    overallConfidence: _overallConfidence,
    excluded: _excluded,
    reasons: _reasons,
    traceOmitted: _traceOmitted,
    ...brief
  } = result;
  const { costUsd: _costUsd, ...usage } = result.usage;
  return fits({
    ...brief,
    usage,
    phases: result.phases.map((card) => ({ ...card, trace: undefined })),
    traceOmitted: result.phases.filter((card) => card.trace !== undefined).length,
  });
}

function compactTrace(
  result: DecisionBrief,
  expired: () => boolean,
): string | null {
  const rows: (TraceRow | undefined)[] = result.phases.map((card) => card.trace);
  const hasRowTrace = rows.some((row) =>
    row?.candidates !== undefined || row?.traceOmitted !== undefined || row?.explanation !== undefined,
  );
  if (!hasRowTrace || expired()) return traceDropped(result);

  const traces = rows.map((row) => (row === undefined ? undefined : shortlistTrace(row)));
  if (expired()) return traceDropped(result);
  const shortlisted = withTraces(result, traces);
  if (expired()) return traceDropped(result);
  if (shortlisted !== null) return shortlisted;

  // Visit each row once per round, largest serialized trace first. Check in
  // batches to bound repeat serialization and tokenization across 100 phases.
  const maxChecksPerRound = 4;
  for (let round = 0; round < 2; round++) {
    const largest: { index: number; size: number }[] = [];
    for (const [index, row] of traces.entries()) {
      if (expired()) return traceDropped(result);
      if (row?.candidates?.length) {
        largest.push({ index, size: JSON.stringify(row.candidates).length });
      }
    }
    largest.sort((a, b) => b.size - a.size);
    const batchSize = Math.ceil(largest.length / maxChecksPerRound);
    for (const [position, { index }] of largest.entries()) {
      const row = traces[index];
      if (row === undefined) continue;
      const remaining = row.candidates?.slice(0, -1);
      traces[index] = {
        ...row,
        candidates: remaining?.length ? remaining : undefined,
        traceOmitted: (row.traceOmitted ?? 0) + 1,
      };
      if ((position + 1) % batchSize === 0 || position + 1 === largest.length) {
        if (expired()) return traceDropped(result);
        const compacted = withTraces(result, traces);
        if (expired()) return traceDropped(result);
        if (compacted !== null) return compacted;
      }
    }
  }

  if (expired()) return traceDropped(result);
  const maxExplanationChars = 96;
  const shortened = withTraces(result, traces.map((row) => row && ({
    ...row,
    explanation: shortenExplanation(row.explanation, maxExplanationChars),
  })));
  if (expired()) return traceDropped(result);
  if (shortened !== null) return shortened;

  const countsOnly = withTraces(result, traces.map((row) => row && ({
    ...row, candidates: undefined, explanation: undefined,
  })));
  if (expired()) return traceDropped(result);
  if (countsOnly !== null) return countsOnly;

  return traceDropped(result);
}

/** Rung (b): drop fallbacks, then warnings, from the last card backwards. */
function compactBrief(result: DecisionBrief): string | null {
  const phases: BriefCard[] = [...result.phases];
  for (let index = phases.length - 1; index >= 0; index--) {
    for (const cut of BRIEF_CUTS) {
      const card = phases[index];
      if (card[cut].length === 0) continue;
      phases[index] = { ...card, [cut]: [], truncated: [...(card.truncated ?? []), cut] };
      const text = fits({ ...result, phases });
      if (text !== null) return text;
    }
  }
  return null;
}

/**
 * The wire text that fits the budget, or `null` (rung (c)) when the result
 * cannot fit without cutting a field its mode must keep. Pre-flight results
 * are returned whole or not at all.
 */
export function compactRouteWire(
  result: RouteDecideWire,
  deadlineAtMs: number,
  now: () => number,
): string | null {
  // A full result that already fits costs nothing more to return, even past the deadline.
  const full = fits(result);
  if (full !== null || result.stage !== 'gate-0.1') return full;
  if (result.detail === 'trace') {
    return compactTrace(result, () => now() >= deadlineAtMs);
  }
  return compactBrief(result);
}
