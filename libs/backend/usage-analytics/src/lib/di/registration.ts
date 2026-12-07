import type { DependencyContainer } from 'tsyringe';
import { ClaudeLedgerSource } from '../sources/claude-ledger.source';
import { UsagePricingService } from '../usage-pricing.service';
import { UsageAnalyticsService } from '../usage-summary.service';
import {
  USAGE_RECONCILIATION_TOKENS,
  UsageReconciliationService,
  type ImportCollector,
} from '../usage-reconciliation.service';
import {
  AntigravityTranscriptCollector,
  GrokUpdatesCollector,
  KimiWireCollector,
  OpenCodeDbCollector,
} from '../collectors';
import { USAGE_ANALYTICS_TOKENS } from './tokens';

/**
 * Background import collectors, appended after Claude and Codex.
 *
 * The collectors have no dependencies by design and are built with `new`, so a
 * worker thread can compose them without a DI container.
 *
 * The order is a persisted contract: the service indexes collectors from
 * `FIRST_IMPORT_INDEX`, and the stored discovery key records that index as its
 * `source`. Reordering or removing an entry invalidates stored keys; the service
 * then discards the key and starts a fresh discovery cycle.
 */
export function createImportCollectors(): readonly ImportCollector[] {
  return [
    new GrokUpdatesCollector(),
    new KimiWireCollector(),
    new OpenCodeDbCollector(),
    new AntigravityTranscriptCollector(),
  ];
}

export function registerUsageAnalytics(container: DependencyContainer): void {
  container.registerSingleton(ClaudeLedgerSource);
  container.registerSingleton(UsagePricingService);
  container.registerSingleton(UsageAnalyticsService);
  container.register(USAGE_RECONCILIATION_TOKENS.IMPORT_COLLECTORS, { useValue: createImportCollectors() });
  container.registerSingleton(UsageReconciliationService);
  container.register(USAGE_ANALYTICS_TOKENS.USAGE_ANALYTICS_SERVICE, { useToken: UsageAnalyticsService });
}
