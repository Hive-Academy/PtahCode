import 'reflect-metadata';
import { container as root, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS, type SessionMetadata } from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  SessionChildRegistry,
} from '@ptah-extension/cli-agent-runtime';
import { resolveCodexChatThreadLimits } from './codex-chat-thread-limits';

type Stored = Pick<SessionMetadata, 'childLimit' | 'isChildSession'>;

describe('resolveCodexChatThreadLimits', () => {
  let container: DependencyContainer;
  const readMetadata = jest.fn<Promise<Stored | null>, [string]>();

  const compaction = (config: {
    enabled: boolean;
    contextTokenThreshold: number | null;
  }) =>
    container.register(SDK_TOKENS.SDK_COMPACTION_CONFIG_PROVIDER, {
      useValue: {
        getConfig: () => ({ ...config, toolOutputBudgetTokens: 2_500 }),
      },
    });

  beforeEach(() => {
    container = root.createChildContainer();
    readMetadata.mockReset().mockResolvedValue(null);
    compaction({ enabled: true, contextTokenThreshold: null });
  });
  afterEach(() => container.dispose());

  it('limits a top-level chat and keeps its sub-agents', async () => {
    await expect(
      resolveCodexChatThreadLimits({ container, readMetadata, tabId: 'tab' }),
    ).resolves.toEqual({ autoCompactTokens: 127_500, toolOutputTokens: 2_500 });
    expect(readMetadata).not.toHaveBeenCalled();
  });

  it('uses the compaction size that the user set', async () => {
    compaction({ enabled: true, contextTokenThreshold: 200_000 });
    await expect(
      resolveCodexChatThreadLimits({ container, readMetadata, tabId: 'tab' }),
    ).resolves.toMatchObject({ autoCompactTokens: 200_000 });
  });

  it('sets no compaction size when the user turned compaction off', async () => {
    compaction({ enabled: false, contextTokenThreshold: 200_000 });
    await expect(
      resolveCodexChatThreadLimits({ container, readMetadata, tabId: 'tab' }),
    ).resolves.toEqual({ toolOutputTokens: 2_500 });
  });

  it.each(['tab', 'session'])(
    'removes the sub-agents of a live child known by its %s id',
    async (known) => {
      container.register(SessionChildRegistry, {
        useValue: { isChild: (id: string) => id === known } as never,
      });
      await expect(
        resolveCodexChatThreadLimits({
          container,
          readMetadata,
          tabId: 'tab',
          sessionId: 'session',
        }),
      ).resolves.toMatchObject({ nativeSubagents: false });
    },
  );

  it('removes the sub-agents of a child that only the spawner knows', async () => {
    container.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, {
      useValue: { isChildSession: (id: string) => id === 'tab' },
    });
    await expect(
      resolveCodexChatThreadLimits({ container, readMetadata, tabId: 'tab' }),
    ).resolves.toMatchObject({ nativeSubagents: false });
  });

  it.each<[string, Stored]>([
    ['child flag', { isChildSession: true }],
    ['child limit', { childLimit: {} as SessionMetadata['childLimit'] }],
  ])('recognizes a resumed child by its stored %s', async (_name, stored) => {
    readMetadata.mockResolvedValue(stored);
    await expect(
      resolveCodexChatThreadLimits({
        container,
        readMetadata,
        sessionId: 'session',
      }),
    ).resolves.toMatchObject({ nativeSubagents: false });
    expect(readMetadata).toHaveBeenCalledWith('session');
  });
});
