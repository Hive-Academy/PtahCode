import 'reflect-metadata';
import type { UsageImportStatus } from '@ptah-extension/persistence-sqlite';
import { ROOT_LISTED_PROVIDER_SOURCE_IDS, type RootListedSourceId } from './collectors/import-collector-ids';
import { mergeCoverage, planProviderReads, rootListedCoverageBySourceId } from './usage-source-gating';
import { PARTIAL_COVERAGE_REASON, rootListedProviderStatus } from './usage-summary-status';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-07T12:00:00Z');

const row = (sourceId: string, fields: Partial<UsageImportStatus> = {}): UsageImportStatus => ({
  sourceId, state: 'caught-up', windowStartMs: NOW - 90 * DAY, firstPassStartedAtMs: NOW - 10 * DAY,
  caughtUpAtMs: NOW - 9 * DAY, lastPassAtMs: NOW - 60_000, lastError: null,
  cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: NOW, ...fields,
});

const sourceIds = Object.values(ROOT_LISTED_PROVIDER_SOURCE_IDS) as RootListedSourceId[];

describe.each(sourceIds)('rootListedProviderStatus for %s', (sourceId) => {
  it('renders a covered caught-up cycle complete', () => {
    expect(rootListedProviderStatus(sourceId, row(sourceId), true, 'complete')).toMatchObject({ sourceId, status: 'complete' });
  });

  it('does not render partial coverage complete, even with a previous caught-up timestamp and no malformed rows', () => {
    const status = rootListedProviderStatus(sourceId, row(sourceId, { state: 'importing' }), true, 'partial');
    expect(status).toMatchObject({
      sourceId, status: 'partial', reason: PARTIAL_COVERAGE_REASON, reasonCode: 'importing', severity: 'actionable',
    });
    expect(status).not.toHaveProperty('malformedRecords');
  });

  it('renders the same row complete once a fully covered cycle finished', () => {
    expect(rootListedProviderStatus(sourceId, row(sourceId, { state: 'importing' }), true, 'complete'))
      .toMatchObject({ status: 'complete' });
  });

  it('keeps partial coverage over a caught-up row and reports its malformed records', () => {
    expect(rootListedProviderStatus(sourceId, row(sourceId, { malformedRecords: 2 }), true, 'partial')).toMatchObject({
      status: 'partial', reason: PARTIAL_COVERAGE_REASON, malformedRecords: 2,
    });
  });

  it('never reports a partial cycle as missing', () => {
    expect(rootListedProviderStatus(sourceId, row(sourceId, { state: 'missing' }), false, 'partial'))
      .toMatchObject({ status: 'partial', reasonCode: 'importing' });
  });

  it('keeps the stored error reason over partial coverage', () => {
    expect(rootListedProviderStatus(sourceId, row(sourceId, { state: 'error', lastError: 'locked' }), true, 'partial'))
      .toMatchObject({ status: 'partial', reason: 'locked', reasonCode: 'source-unreadable' });
  });

  it('reports a first cycle as importing whatever the coverage', () => {
    for (const coverage of ['complete', 'partial'] as const) {
      expect(rootListedProviderStatus(sourceId, undefined, false, coverage)).toMatchObject({ status: 'partial', reasonCode: 'importing' });
    }
  });
});

describe('root-listed coverage', () => {
  it('maps coverage by provider name to the summary source ids, independently', () => {
    expect([...rootListedCoverageBySourceId({ codex: 'partial' })]).toEqual([['claude-ledger', 'complete'], ['codex', 'partial']]);
    expect([...rootListedCoverageBySourceId({ claude: 'partial' })]).toEqual([['claude-ledger', 'partial'], ['codex', 'complete']]);
    expect([...rootListedCoverageBySourceId(undefined)]).toEqual([['claude-ledger', 'complete'], ['codex', 'complete']]);
  });

  it('merges coverage so one partial listing makes the cycle partial', () => {
    expect(mergeCoverage('complete', 'complete')).toBe('complete');
    expect(mergeCoverage(undefined, undefined)).toBe('complete');
    expect(mergeCoverage('complete', 'partial')).toBe('partial');
    expect(mergeCoverage('partial', undefined)).toBe('partial');
  });

  it('does not change replay filtering: Claude and Codex are never gated', () => {
    const plans = planProviderReads([], 'running', NOW - 7 * DAY, NOW, NOW);
    expect([...plans.excludeReplayProviders].sort()).toEqual(['grok', 'kimi-cli', 'opencode']);
    expect(Object.keys(plans.providers).sort()).toEqual(['antigravity', 'grok', 'kimi-cli', 'opencode']);
  });
});
