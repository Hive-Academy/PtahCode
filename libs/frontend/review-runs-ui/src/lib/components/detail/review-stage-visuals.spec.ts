import type { ReviewUsageTotal, StageRecord } from '@ptah-extension/review-contracts';
import {
  compactTokensDisplay, familyPair, formatStageDuration, STAGE_STATUS, stageLabel, stageMeterTone, stageStatusNode,
} from './review-stage-visuals';

const usage = (overrides: Partial<ReviewUsageTotal>): ReviewUsageTotal => ({
  inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1234,
  costUsd: 0.5, tokensPartial: false, costPartial: false, runs: 1, ...overrides,
});
const record = (overrides: Partial<StageRecord>): StageRecord =>
  ({ name: 'lenses', status: 'succeeded', scope: null, family: null, durationMs: null, error: null, artifactPath: null, ...overrides });

describe('compactTokensDisplay', () => {
  it.each([
    [1_071_682, '1.07M', '1,071,682 tokens'],
    [634_326, '634K', '634,326 tokens'],
    [999, '999', '999 tokens'],
    [0, '0', '0 tokens'],
  ])('shortens %d to %s and keeps the exact sentence for screen readers', (totalTokens, text, srText) => {
    expect(compactTokensDisplay(usage({ totalTokens }))).toEqual({ text, srText, partial: false });
  });

  it.each<[number, string]>([
    [634_500, '≥ 634K'],
    [999_500, '≥ 999K'],
    [1_079_999, '≥ 1.07M'],
    [999, '≥ 999'],
  ])('rounds a lower bound of %d down so it never overstates the reported count (%s)', (totalTokens, text) => {
    expect(compactTokensDisplay(usage({ totalTokens, tokensPartial: true })).text).toBe(text);
  });

  it('rounds an exact total to the nearest compact value (999,500 -> 1M)', () => {
    expect(compactTokensDisplay(usage({ totalTokens: 999_500 })).text).toBe('1M');
  });

  it('keeps the lower-bound marker and the partial sentence', () => {
    expect(compactTokensDisplay(usage({ totalTokens: 634_326, tokensPartial: true }))).toEqual({
      text: '≥ 634K', srText: 'At least 634,326 tokens; some stages did not report all usage', partial: true,
    });
  });

  it.each([null, undefined, usage({ totalTokens: null }), usage({ totalTokens: null, tokensPartial: true })])(
    'leaves an unknown total as a dash, never 0 (%#)',
    (value) => {
      expect(compactTokensDisplay(value)).toEqual({ text: '—', srText: 'Token usage unknown', partial: false });
    },
  );
});

describe('familyPair', () => {
  it('marks different families as cross-family', () => {
    expect(familyPair('claude', 'gpt')).toEqual({
      variant: 'cross', text: 'claude → gpt', srText: 'Lane family claude, verifier family gpt',
    });
  });

  it('marks identical family ids as the same family, ignoring surrounding spaces', () => {
    expect(familyPair('claude', ' claude ')).toEqual({
      variant: 'same', text: 'claude → claude', srText: 'Lane family claude, verifier family claude; same family',
    });
  });

  it('compares family ids exactly, as the verification stage does', () => {
    expect(familyPair('Codex', 'codex')).toEqual({
      variant: 'cross', text: 'Codex → codex', srText: 'Lane family Codex, verifier family codex',
    });
  });

  it.each([[null], [undefined], ['  ']])('prints the verifier family and "Unavailable" for a missing lane family (%j)', (lane) => {
    expect(familyPair(lane, 'gpt')).toEqual({
      variant: 'missing', text: 'lane family Unavailable → gpt', srText: 'Lane family Unavailable, verifier family gpt',
    });
  });

  it.each([[null], [undefined], ['']])('prints the lane family and "Unavailable" for a missing verifier family (%j)', (verifier) => {
    expect(familyPair('claude', verifier)).toEqual({
      variant: 'missing', text: 'claude → verifier Unavailable', srText: 'Lane family claude, verifier family Unavailable',
    });
  });

  it('never compares when both families are missing', () => {
    expect(familyPair(null, null)).toEqual({
      variant: 'missing', text: 'Families unavailable', srText: 'Lane family Unavailable, verifier family Unavailable',
    });
  });
});

describe('stage status mapping', () => {
  it.each<[StageRecord['status'], string, string, boolean, string]>([
    ['succeeded', 'completed', 'text-state-done', false, 'ok'],
    ['running', 'running', 'text-state-run', true, 'neutral'],
    ['queued', 'queued', 'text-state-idle', false, 'neutral'],
    ['skipped', 'pending', 'text-state-idle', false, 'neutral'],
    ['partial', 'needs-review', 'text-state-need', false, 'warn'],
    ['interrupted', 'warning', 'text-state-need', false, 'warn'],
    ['superseded', 'warning', 'text-state-need', false, 'warn'],
    ['failed', 'failed', 'text-state-err', false, 'err'],
  ])('maps %s to status %s, ink %s, spin %s and meter %s', (status, shared, toneClass, spin, meter) => {
    expect(STAGE_STATUS[status]).toBe(shared);
    expect(stageStatusNode(status)).toMatchObject({ toneClass, spin });
    expect(stageMeterTone(status)).toBe(meter);
  });
});

describe('stageLabel', () => {
  it('uses the lens scope for a lens and a prefixed scope for an earlier try', () => {
    expect(stageLabel(record({ scope: 'security' }))).toBe('security');
    expect(stageLabel(record({ name: 'lens-attempt', scope: 'security' }))).toBe('Earlier lens try (security)');
  });

  it.each([
    ['discovery', 'Discovery'], ['verification', 'Verification'], ['lens-attempt', 'Earlier lens try'], ['lenses', 'Lenses'],
  ] as const)('names a scope-less %s stage %s', (name, label) => {
    expect(stageLabel(record({ name }))).toBe(label);
  });
});

describe('formatStageDuration', () => {
  it('rounds to seconds, then shows minutes with optional seconds', () => {
    expect([0, 499, 500, 59_400, 59_600, 60_000, 182_000, 900_000].map(formatStageDuration))
      .toEqual(['0s', '0s', '1s', '59s', '1m', '1m', '3m 2s', '15m']);
  });
});
