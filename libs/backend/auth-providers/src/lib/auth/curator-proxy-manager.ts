import { inject, injectable } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import { codexNativeRuntimeRequired } from './codex-native-runtime-refusal';
import { providerSessionNativeRuntimeRequired } from './provider-session-runtime-refusal';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { ITranslationProxy } from '../translation';
import { OPENROUTER_PROXY_TOKEN_PLACEHOLDER } from '../providers/openrouter';
import { LOCAL_PROXY_TOKEN_PLACEHOLDER } from '../providers/local';
import { isCodexConnectionId, isProviderSessionProviderId } from '@ptah-extension/shared';

export interface CuratorProxyHandle {
  readonly url: string;
  readonly token: string;
}

interface CuratorProxyEntry {
  readonly proxy: ITranslationProxy;
  readonly token: string;
}

const DEFAULT_IDLE_TTL_MS = 10 * 60 * 1000;

@injectable()
export class CuratorProxyManager {
  private readonly entries: ReadonlyMap<string, CuratorProxyEntry>;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastResolvedProviderId: string | null = null;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_OPENROUTER_PROXY)
    openRouterProxy: ITranslationProxy,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_LM_STUDIO_PROXY)
    lmStudioProxy: ITranslationProxy,
    private readonly idleTtlMs: number = DEFAULT_IDLE_TTL_MS,
  ) {
    this.entries = new Map<string, CuratorProxyEntry>([
      [
        'openrouter',
        { proxy: openRouterProxy, token: OPENROUTER_PROXY_TOKEN_PLACEHOLDER },
      ],
      [
        'lm-studio',
        { proxy: lmStudioProxy, token: LOCAL_PROXY_TOKEN_PLACEHOLDER },
      ],
    ]);
  }

  isProxyProvider(providerId: string): boolean {
    return this.entries.has(providerId);
  }

  /**
   * The handle of a proxy that is **already running**, or `null`.
   *
   * Starts nothing and awaits nothing. This is what lets
   * `ProviderEnvResolver.resolve()` be pure with respect to the network: a
   * spawn path asks whether a proxy is bound and is refused with a named
   * reason when it is not, rather than opening a socket on a hot path. Only
   * the configure path calls {@link ensureProxy}.
   */
  getRunningProxy(providerId: string): CuratorProxyHandle | null {
    const entry = this.entries.get(providerId);
    if (!entry || !entry.proxy.isRunning()) return null;
    const url = entry.proxy.getUrl();
    if (!url) return null;
    // Handing out the URL IS use of the proxy, so it counts as activity.
    // Without this the idle TTL could dispose a proxy that every spawn is
    // still resolving against, leaving callers holding a dead
    // `127.0.0.1:<port>` and the next resolution refusing outright.
    this.rearmIdleTimer();
    return { url, token: entry.token };
  }

  async ensureProxy(providerId: string): Promise<CuratorProxyHandle> {
    if (isCodexConnectionId(providerId)) {
      throw codexNativeRuntimeRequired(undefined, providerId);
    }
    if (isProviderSessionProviderId(providerId)) {
      throw providerSessionNativeRuntimeRequired(providerId);
    }
    const entry = this.entries.get(providerId);
    if (!entry) {
      throw new Error(
        `[CuratorProxyManager] No curator proxy for provider: ${providerId}`,
      );
    }

    if (
      this.lastResolvedProviderId !== null &&
      this.lastResolvedProviderId !== providerId
    ) {
      await this.disposeProvider(this.lastResolvedProviderId);
    }
    this.lastResolvedProviderId = providerId;

    let url: string;
    if (entry.proxy.isRunning()) {
      const running = entry.proxy.getUrl();
      if (running) {
        url = running;
      } else {
        const started = await entry.proxy.start();
        url = started.url;
      }
    } else {
      const started = await entry.proxy.start();
      url = started.url;
      this.logger.info(
        `[CuratorProxyManager] Started curator proxy for ${providerId} at ${url}`,
      );
    }

    this.rearmIdleTimer();
    return { url, token: entry.token };
  }

  async disposeAll(): Promise<void> {
    this.clearIdleTimer();
    this.lastResolvedProviderId = null;
    for (const [providerId, entry] of this.entries) {
      await this.stopProxy(providerId, entry.proxy);
    }
  }

  private async disposeProvider(providerId: string): Promise<void> {
    const entry = this.entries.get(providerId);
    if (!entry) {
      return;
    }
    await this.stopProxy(providerId, entry.proxy);
  }

  private async stopProxy(
    providerId: string,
    proxy: ITranslationProxy,
  ): Promise<void> {
    if (!proxy.isRunning()) {
      return;
    }
    try {
      await proxy.stop();
      this.logger.info(
        `[CuratorProxyManager] Stopped curator proxy for ${providerId}`,
      );
    } catch (error: unknown) {
      this.logger.warn(
        `[CuratorProxyManager] Failed to stop curator proxy for ${providerId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private rearmIdleTimer(): void {
    this.clearIdleTimer();
    const timer = setTimeout(() => {
      void this.disposeAll();
    }, this.idleTtlMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.idleTimer = timer;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}
