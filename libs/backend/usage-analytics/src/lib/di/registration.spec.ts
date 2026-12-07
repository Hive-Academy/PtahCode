import 'reflect-metadata';
import { container } from 'tsyringe';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers';
import { TOKENS } from '@ptah-extension/vscode-core';
import { UsagePricingService } from '../usage-pricing.service';
import {
  USAGE_RECONCILIATION_TOKENS,
  UsageReconciliationService,
  type ImportCollector,
  type ReconciliationCollector,
} from '../usage-reconciliation.service';
import { IMPORT_STATUS_PROVIDER_IDS } from '../collectors';
import { registerUsageAnalytics } from './registration';

/** Stands in for the host OpenRouter pricing singleton: one catalog fetch per warmup. */
class FakeHostPricing {
  fetches = 0;
  private inFlight: Promise<boolean> | null = null;
  private finish: (hydrated: boolean) => void = () => undefined;
  warmup(): void {
    if (this.inFlight) return;
    this.fetches += 1;
    this.inFlight = new Promise<boolean>((resolve) => { this.finish = resolve; });
  }
  readonly ensureHydrated = jest.fn(async (): Promise<boolean> => {
    this.warmup();
    return this.inFlight ?? false;
  });
  readonly getPricing = jest.fn(async () => null);
  complete(): void { this.finish(true); }
}

describe('registerUsageAnalytics', () => {
  it('prices through the host SDK_OPENROUTER_PRICING singleton and joins its in-flight warmup', async () => {
    const child = container.createChildContainer();
    const host = new FakeHostPricing();
    child.register(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PRICING, { useValue: host });
    registerUsageAnalytics(child);

    // Host startup warmup resolves the token and starts the catalog fetch.
    child.resolve<FakeHostPricing>(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PRICING).warmup();
    const priced = child.resolve(UsagePricingService).price({
      key: 'k', timestampMs: Date.now(), providerId: 'kimi-cli', modelId: 'kimi-for-coding',
      inputUncachedTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 2, sourceId: 'test',
    });
    host.complete();
    await priced;

    expect(host.ensureHydrated).toHaveBeenCalledTimes(1);
    expect(host.fetches).toBe(1);
  });

  it('registers the four import collectors in fixed order with mapped provider ids', () => {
    const child = container.createChildContainer();
    registerUsageAnalytics(child);

    const imports = child.resolve<readonly ImportCollector[]>(USAGE_RECONCILIATION_TOKENS.IMPORT_COLLECTORS);

    expect(imports.map((collector) => collector.sourceId)).toEqual([
      'grok-updates', 'kimi-wire', 'opencode-db', 'antigravity-transcript',
    ]);
    expect(imports.map((collector) => IMPORT_STATUS_PROVIDER_IDS[collector.sourceId as keyof typeof IMPORT_STATUS_PROVIDER_IDS]))
      .toEqual(['grok', 'kimi-cli', 'opencode', 'antigravity']);
    for (const collector of imports) {
      expect(typeof collector.listRoots).toBe('function');
      expect(typeof collector.listFiles).toBe('function');
    }
  });

  it('resolves the reconciliation service with the registered import collectors', () => {
    const child = container.createChildContainer();
    const hostCollector = (sourceId: string): ReconciliationCollector => ({
      sourceId,
      collect: jest.fn(),
    } as unknown as ReconciliationCollector);
    child.register(USAGE_RECONCILIATION_TOKENS.CLAUDE_COLLECTOR, { useValue: hostCollector('claude-jsonl') });
    child.register(USAGE_RECONCILIATION_TOKENS.CODEX_COLLECTOR, { useValue: hostCollector('codex-rollout') });
    child.register(USAGE_RECONCILIATION_TOKENS.SOURCES, { useValue: {} });
    child.register(USAGE_RECONCILIATION_TOKENS.CURSOR_STORE, { useValue: {} });
    child.register(TOKENS.LOGGER, { useValue: { debug: jest.fn(), warn: jest.fn(), error: jest.fn() } });
    registerUsageAnalytics(child);

    expect(child.resolve(UsageReconciliationService)).toBeInstanceOf(UsageReconciliationService);
  });
});
