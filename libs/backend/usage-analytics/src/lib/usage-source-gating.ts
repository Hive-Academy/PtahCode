import type { UsageImportStatus } from '@ptah-extension/persistence-sqlite';
import { IMPORT_STATUS_PROVIDER_IDS, type ImportCollectorId, type ImportProviderId } from './collectors';
import {
  ROOT_LISTED_PROVIDER_SOURCE_IDS,
  type RootListedProvider,
  type RootListedSourceId,
} from './collectors/import-collector-ids';
import type { CodexImportCoverage, UsageImportHealthState } from './usage-reconciliation.types';

/**
 * Per-provider read planning for the usage summary. Whether a provider
 * has ever caught up decides where its totals come from; its current state
 * and the import health only add notes. The planner is pure: no I/O, no clock.
 */

/** The live tail re-reads this much before the import watermark; the turn check drops what the ledger holds. */
export const TAIL_OVERLAP_MS = 10 * 60_000;
/** A watermark older than this adds the `stale` note. */
export const STALE_IMPORT_MS = 24 * 3_600_000;

/** Imported providers that also have a dated live reader, and so can be gated. */
export const GATED_PROVIDER_IDS = ['opencode', 'grok', 'kimi-cli'] as const;
export type GatedProviderId = (typeof GATED_PROVIDER_IDS)[number];

/** Import status rows, or why they could not be read. */
export type ImportStatusRead = readonly UsageImportStatus[] | 'aborted' | 'failed';

export const IMPORT_NOTES = {
  live: 'Import in progress; showing live totals',
  statusUnreadable: 'Import status could not be read; showing live totals',
  retrying: 'Import retrying; imported totals shown, newer usage read live',
  // A tail turn timed only by its file's mtime is left to the import, so while the
  // import is stopped such turns are missing; the note must not claim they are read.
  notRunning: 'Background usage import is not running; newer usage read live, except turns without their own timestamp',
  stale: (watermarkMs: number): string => `Imported through ${new Date(watermarkMs).toISOString()}; newer usage read live`,
} as const;

/**
 * - `live`: the provider never completed an import cycle. Its live reader
 *   covers `[since, until)` and its replay rows are left out of every ledger read.
 * - `ledger`: all of its ledger rows count. When `tail` is set, its live
 *   reader also reads `[tail.since, until)` and each row is kept only if no
 *   billable ledger row of the provider holds the same turn.
 */
export type ProviderReadPlan =
  | { readonly mode: 'live'; readonly since: number; readonly notes: readonly string[] }
  | { readonly mode: 'ledger'; readonly tail: { readonly since: number } | null; readonly notes: readonly string[] };

export interface ProviderReadPlans {
  readonly providers: Readonly<Record<ImportProviderId, ProviderReadPlan>>;
  /** Canonical ids of the live-mode providers, for the repository read filter. */
  readonly excludeReplayProviders: readonly GatedProviderId[];
}

export function isGatedProvider(providerId: string): providerId is GatedProviderId {
  return (GATED_PROVIDER_IDS as readonly string[]).includes(providerId);
}

/** Import status rows keyed by provider id; a row of an unknown collector is ignored. */
export function importStatusesByProvider(rows: readonly UsageImportStatus[]): Map<ImportProviderId, UsageImportStatus> {
  const byProvider = new Map<ImportProviderId, UsageImportStatus>();
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(IMPORT_STATUS_PROVIDER_IDS, row.sourceId)) {
      byProvider.set(IMPORT_STATUS_PROVIDER_IDS[row.sourceId as ImportCollectorId], row);
    }
  }
  return byProvider;
}

/**
 * Plans each imported provider's reads for the window `[since, until)` at `now`.
 * A failed or aborted status read puts every gated provider in live mode:
 * without the row nothing shows the provider ever caught up.
 */
export function planProviderReads(
  statuses: ImportStatusRead,
  health: UsageImportHealthState,
  since: number,
  until: number,
  now: number,
): ProviderReadPlans {
  const rows = typeof statuses === 'string' ? null : importStatusesByProvider(statuses);
  const providers = {} as Record<ImportProviderId, ProviderReadPlan>;
  const excludeReplayProviders: GatedProviderId[] = [];
  for (const providerId of Object.values(IMPORT_STATUS_PROVIDER_IDS)) {
    const row = rows?.get(providerId);
    if (!isGatedProvider(providerId)) {
      // Antigravity has no dated live reader: ledger only, never a tail.
      const watermark = row && row.caughtUpAtMs !== null ? importWatermark(row) : null;
      providers[providerId] = { mode: 'ledger', tail: null,
        notes: watermark !== null && now - watermark > STALE_IMPORT_MS ? [IMPORT_NOTES.stale(watermark)] : [] };
      continue;
    }
    if (!row || row.caughtUpAtMs === null) {
      excludeReplayProviders.push(providerId);
      providers[providerId] = { mode: 'live', since, notes: [rows ? IMPORT_NOTES.live : IMPORT_NOTES.statusUnreadable] };
      continue;
    }
    providers[providerId] = ledgerPlan(row, health, since, until, now);
  }
  return { providers, excludeReplayProviders };
}

/**
 * The time after which every source file was visited: the last completed
 * cycle's start, or the first cycle's start when no later cycle recorded one.
 * Null when neither is known; the tail then covers the whole window.
 */
function importWatermark(row: UsageImportStatus): number | null {
  return row.lastPassAtMs ?? row.firstPassStartedAtMs;
}

function ledgerPlan(row: UsageImportStatus, health: UsageImportHealthState, since: number, until: number, now: number): ProviderReadPlan {
  const watermark = importWatermark(row);
  const tailSince = watermark === null ? since : Math.max(since, watermark - TAIL_OVERLAP_MS);
  const notes: string[] = [];
  if (row.state === 'error') notes.push(IMPORT_NOTES.retrying);
  if (health === 'backing-off' || health === 'failed') notes.push(IMPORT_NOTES.notRunning);
  if (watermark !== null && now - watermark > STALE_IMPORT_MS) notes.push(IMPORT_NOTES.stale(watermark));
  return { mode: 'ledger', tail: tailSince < until ? { since: tailSince } : null, notes };
}

/**
 * Coverage of the root-listed providers (Claude and Codex), carried by provider
 * name. They are gated apart from the import collectors, so their coverage is
 * never looked up by collector index. A provider left out is complete.
 * It only adds statuses; it never changes which replay rows a read keeps.
 */
export type RootListedCoverage = Readonly<Partial<Record<RootListedProvider, CodexImportCoverage>>>;

/** `'partial'` when either side is partial: one incomplete listing makes the whole cycle partial. */
export function mergeCoverage(a: CodexImportCoverage | undefined, b: CodexImportCoverage | undefined): CodexImportCoverage {
  return a === 'partial' || b === 'partial' ? 'partial' : 'complete';
}

/** Coverage keyed by summary source id (`claude-ledger`, `codex`), every root-listed provider present. */
export function rootListedCoverageBySourceId(coverage: RootListedCoverage | undefined): ReadonlyMap<RootListedSourceId, CodexImportCoverage> {
  const bySourceId = new Map<RootListedSourceId, CodexImportCoverage>();
  for (const [provider, sourceId] of Object.entries(ROOT_LISTED_PROVIDER_SOURCE_IDS) as [RootListedProvider, RootListedSourceId][]) {
    bySourceId.set(sourceId, coverage?.[provider] ?? 'complete');
  }
  return bySourceId;
}
