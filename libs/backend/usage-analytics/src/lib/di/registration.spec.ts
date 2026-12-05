import 'reflect-metadata';
import { container } from 'tsyringe';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers';
import { UsagePricingService } from '../usage-pricing.service';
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
});
