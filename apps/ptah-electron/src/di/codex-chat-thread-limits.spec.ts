import 'reflect-metadata';
import { container as root, type DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  type CodexChatAdapterPorts,
  type SessionMetadata,
} from '@ptah-extension/agent-sdk';
import { SessionId } from '@ptah-extension/shared';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  SessionChildRegistry,
} from '@ptah-extension/cli-agent-runtime';
import {
  resolveCodexChatThreadLimits,
  withCodexChatThreadLimits,
} from './codex-chat-thread-limits';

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

  it.each([
    ['tab', undefined],
    ['session', 'session'],
  ])(
    'removes the sub-agents of a live child known by its %s id',
    async (known, sessionId) => {
      container.register(SessionChildRegistry, {
        useValue: { isChild: (id: string) => id === known } as never,
      });
      await expect(
        resolveCodexChatThreadLimits({
          container,
          readMetadata,
          tabId: 'tab',
          sessionId,
        }),
      ).resolves.toMatchObject({ nativeSubagents: false });
    },
  );

  it('keeps the sub-agents of a chat that resumes in the tab of an old child', async () => {
    const isTab = (id: string) => id === 'tab';
    container.register(SessionChildRegistry, {
      useValue: { isChild: isTab } as never,
    });
    container.register(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, {
      useValue: { isChildSession: isTab },
    });
    container.register(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, {
      useValue: {
        sessionState: (ref: { tabId?: string }) =>
          ref.tabId === 'tab' ? { kind: 'child' } : undefined,
      },
    });
    await expect(
      resolveCodexChatThreadLimits({
        container,
        readMetadata,
        tabId: 'tab',
        sessionId: 'session',
      }),
    ).resolves.toEqual({ autoCompactTokens: 127_500, toolOutputTokens: 2_500 });
  });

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

  it('keeps the sub-agents of a new chat in the tab of an old child', async () => {
    container.register(SessionChildRegistry, {
      useValue: { isChild: () => true } as never,
    });
    container.register(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, {
      useValue: { sessionState: () => ({ kind: 'chat' }) },
    });
    await expect(
      resolveCodexChatThreadLimits({ container, readMetadata, tabId: 'tab' }),
    ).resolves.toEqual({ autoCompactTokens: 127_500, toolOutputTokens: 2_500 });
  });

  it.each([
    ['child', { nativeSubagents: false }],
    ['chat', {}],
  ])(
    'reads a handoff successor of kind %s from delegate-first',
    async (kind, expected) => {
      container.register(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, {
        useValue: {
          sessionState: (ref: { tabId?: string }) =>
            ref.tabId === 'tab' ? { kind } : undefined,
        },
      });
      await expect(
        resolveCodexChatThreadLimits({ container, readMetadata, tabId: 'tab' }),
      ).resolves.toEqual({
        autoCompactTokens: 127_500,
        toolOutputTokens: 2_500,
        ...expected,
      });
    },
  );

  describe('withCodexChatThreadLimits', () => {
    const sessionId = SessionId.from('11111111-1111-4111-8111-111111111111');
    const releasePtahCredential = jest.fn();
    const inner = jest.fn();
    const config = { tabId: 'tab' } as Parameters<
      CodexChatAdapterPorts['profile']
    >[0];
    const wrap = () =>
      withCodexChatThreadLimits(inner as CodexChatAdapterPorts['profile'], {
        container,
        readMetadata,
        logger: { info: jest.fn() },
      });
    beforeEach(() =>
      inner.mockReset().mockResolvedValue({ releasePtahCredential }),
    );

    it('adds the limits and keeps the prepared open', async () => {
      await expect(wrap()(config)).resolves.toEqual({
        releasePtahCredential,
        threadLimits: { autoCompactTokens: 127_500, toolOutputTokens: 2_500 },
      });
      expect(inner).toHaveBeenCalledWith(config, undefined);
    });

    it('passes the session id, so a stored child is recognized', async () => {
      readMetadata.mockResolvedValue({
        childLimit: {} as SessionMetadata['childLimit'],
      });
      await expect(wrap()(config, sessionId)).resolves.toMatchObject({
        threadLimits: { nativeSubagents: false },
      });
      expect(readMetadata).toHaveBeenCalledWith(sessionId);
      expect(inner).toHaveBeenCalledWith(config, sessionId);
    });

    it('fails before the profile issues a credential', async () => {
      readMetadata.mockRejectedValue(new Error('unreadable'));
      await expect(wrap()(config, sessionId)).rejects.toThrow('unreadable');
      expect(inner).not.toHaveBeenCalled();
    });
  });
});
