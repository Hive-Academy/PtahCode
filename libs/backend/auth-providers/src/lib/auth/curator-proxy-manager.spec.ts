import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import { CuratorProxyManager } from './curator-proxy-manager';
import { TranslationProxyBase } from '../translation';
import type { ITranslationProxy } from '../translation';
import { OPENROUTER_PROXY_TOKEN_PLACEHOLDER } from '../providers/openrouter';

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

class StubTranslationProxy extends TranslationProxyBase {
  constructor(logger: Logger) {
    super(logger, {
      name: 'Stub',
      modelPrefix: '',
      completionsPath: '/chat/completions',
    });
  }
  protected async getApiEndpoint(): Promise<string> {
    return 'http://127.0.0.1:9';
  }
  protected async getHeaders(): Promise<Record<string, string>> {
    return { authorization: 'Bearer stub' };
  }
  protected async onAuthFailure(): Promise<boolean> {
    return false;
  }
  protected getProviderId(): string {
    return 'stub-provider';
  }
}

/** Waits on real I/O: the fake clock does not move it. */
async function waitUntil(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++)
    await new Promise<void>((resolve) => setImmediate(resolve));
}

function createIdleProxy(): jest.Mocked<ITranslationProxy> {
  return {
    start: jest
      .fn<Promise<{ port: number; url: string }>, []>()
      .mockResolvedValue({ port: 0, url: '' }),
    stop: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    isRunning: jest.fn<boolean, []>().mockReturnValue(false),
    getUrl: jest.fn<string | undefined, []>().mockReturnValue(undefined),
  };
}

describe('CuratorProxyManager', () => {
  let logger: MockLogger;
  let openRouterProxy: StubTranslationProxy;
  let manager: CuratorProxyManager;

  beforeEach(() => {
    logger = createMockLogger();
    openRouterProxy = new StubTranslationProxy(asLogger(logger));
    manager = new CuratorProxyManager(
      asLogger(logger),
      openRouterProxy,
      createIdleProxy(),
      50,
    );
  });

  afterEach(async () => {
    await manager.disposeAll();
  });

  it('ensureProxy starts a proxy on a real OS port and returns its url + token', async () => {
    const handle = await manager.ensureProxy('openrouter');
    expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(handle.token).toBe(OPENROUTER_PROXY_TOKEN_PLACEHOLDER);
    expect(openRouterProxy.isRunning()).toBe(true);
  });

  it('rejects a Codex proxy request with a coded native-runtime error', async () => {
    await expect(manager.ensureProxy('openai-codex')).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'openai-codex',
      message: 'Codex chat requires a host with the native Codex runtime.',
    });
  });

  it('reuses the same running proxy on the second ensureProxy call', async () => {
    const startSpy = jest.spyOn(openRouterProxy, 'start');
    const first = await manager.ensureProxy('openrouter');
    const second = await manager.ensureProxy('openrouter');
    expect(second.url).toBe(first.url);
    expect(startSpy).toHaveBeenCalledTimes(1);
  });

  // Only the idle timer is faked, so a slow runner cannot change the order of
  // the steps. The proxy itself still starts and stops on a real port.
  const fakeIdleTimer = (): void => {
    jest.useFakeTimers({
      doNotFake: [
        'Date',
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
      ],
    });
  };

  it('idle-disposes the proxy after the TTL elapses', async () => {
    fakeIdleTimer();
    try {
      await manager.ensureProxy('openrouter');
      expect(openRouterProxy.isRunning()).toBe(true);
      await jest.advanceTimersByTimeAsync(60);
      await waitUntil(() => !openRouterProxy.isRunning());
      expect(openRouterProxy.isRunning()).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('getRunningProxy returns null without starting anything (#1715)', async () => {
    // This is what lets `ProviderEnvResolver.resolve()` stay pure with
    // respect to the network: it asks, it does not start.
    const startSpy = jest.spyOn(openRouterProxy, 'start');
    expect(manager.getRunningProxy('openrouter')).toBeNull();
    expect(startSpy).not.toHaveBeenCalled();
    expect(openRouterProxy.isRunning()).toBe(false);
  });

  it('getRunningProxy returns the live handle once one is bound', async () => {
    const started = await manager.ensureProxy('openrouter');
    expect(manager.getRunningProxy('openrouter')).toEqual({
      url: started.url,
      token: OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
    });
  });

  it('getRunningProxy is null for a provider with no curator proxy', () => {
    expect(manager.getRunningProxy('anthropic')).toBeNull();
  });

  it('getRunningProxy rearms the idle timer, so use keeps a proxy alive', async () => {
    // Review finding: without rearming, the 10-minute idle TTL disposes a
    // proxy that every spawn is still resolving against, leaving callers
    // holding a dead 127.0.0.1:<port>. The TTL here is 50 ms.
    fakeIdleTimer();
    try {
      await manager.ensureProxy('openrouter');
      for (let i = 0; i < 5; i++) {
        await jest.advanceTimersByTimeAsync(30);
        expect(manager.getRunningProxy('openrouter')).not.toBeNull();
      }
      // Total elapsed is well past the TTL, yet it is still up because each
      // lookup counted as activity.
      expect(openRouterProxy.isRunning()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('disposeAll stops every running curator proxy', async () => {
    await manager.ensureProxy('openrouter');
    expect(openRouterProxy.isRunning()).toBe(true);
    await manager.disposeAll();
    expect(openRouterProxy.isRunning()).toBe(false);
  });

  it('rejects providers that are not proxy-class', async () => {
    await expect(manager.ensureProxy('anthropic')).rejects.toThrow();
  });

  it('coexists with the chat proxy: the chat teardown cannot stop the curator instance', async () => {
    const chatProxy = new StubTranslationProxy(asLogger(logger));
    await chatProxy.start();

    await manager.ensureProxy('openrouter');
    expect(openRouterProxy.isRunning()).toBe(true);
    expect(chatProxy.isRunning()).toBe(true);

    await stopProxyIfRunning(chatProxy);

    expect(chatProxy.isRunning()).toBe(false);
    expect(openRouterProxy.isRunning()).toBe(true);
    expect(chatProxy).not.toBe(openRouterProxy);
  });
});

async function stopProxyIfRunning(proxy: {
  isRunning(): boolean;
  stop(): Promise<void>;
}): Promise<void> {
  if (proxy.isRunning()) {
    await proxy.stop();
  }
}
