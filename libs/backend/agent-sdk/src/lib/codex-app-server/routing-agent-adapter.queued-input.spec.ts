import {
  SessionId,
  type IAgentAdapter,
  type SessionRuntimeIdentity,
} from '@ptah-extension/shared';
import {
  ChatRuntimeAdmissionError,
  RoutingAgentAdapter,
  type NativeChatAdapter,
} from './routing-agent-adapter';

const id = SessionId.from('44444444-4444-4444-8444-444444444444');

interface Counted {
  owns: jest.Mock;
  queuedInputCount?: jest.Mock;
}

function stub(counted: Counted): NativeChatAdapter {
  return counted as unknown as NativeChatAdapter;
}

function router(options: {
  legacy?: Counted;
  native?: Counted | null;
  providerSessions?: Counted | null;
  identity?: SessionRuntimeIdentity;
}): RoutingAgentAdapter {
  return new RoutingAgentAdapter(
    {
      lookup: jest
        .fn()
        .mockReturnValue(
          options.identity ? { persisted: options.identity } : undefined,
        ),
    },
    (options.legacy ?? { owns: jest.fn() }) as unknown as IAgentAdapter,
    options.native ? stub(options.native) : null,
    { servingProviderId: jest.fn() },
    { nativeCodex: true },
    options.providerSessions ? stub(options.providerSessions) : null,
  );
}

describe('RoutingAgentAdapter.queuedInputCount', () => {
  it('asks the native Codex adapter that owns the session', () => {
    const native = {
      owns: jest.fn().mockReturnValue(true),
      queuedInputCount: jest.fn().mockReturnValue(2),
    };
    expect(router({ native }).queuedInputCount(id)).toBe(2);
    expect(native.queuedInputCount).toHaveBeenCalledWith(id);
  });

  it('asks the provider-session adapter that owns the session', () => {
    const native = { owns: jest.fn().mockReturnValue(false) };
    const providerSessions = {
      owns: jest.fn().mockReturnValue(true),
      queuedInputCount: jest.fn().mockReturnValue(1),
    };
    expect(router({ native, providerSessions }).queuedInputCount(id)).toBe(1);
  });

  it('asks the legacy adapter when no native adapter owns the session', () => {
    const legacy = {
      owns: jest.fn(),
      queuedInputCount: jest.fn().mockReturnValue(3),
    };
    expect(router({ legacy }).queuedInputCount(id)).toBe(3);
  });

  it('returns 0 when the owner has no queuedInputCount', () => {
    const native = { owns: jest.fn().mockReturnValue(true) };
    expect(router({ native }).queuedInputCount(id)).toBe(0);
  });

  it('returns 0, and does not throw, when the stored runtime is not served here', () => {
    const identity: SessionRuntimeIdentity = {
      version: 1,
      sessionId: id,
      providerId: 'openai-codex',
      workspaceId: '/workspace',
      runtime: 'codex-app-server',
      codex: { normalizedHome: '/home' },
    };
    // The identity names native Codex, but this host has no native adapter:
    // `adapter()` throws ChatRuntimeAdmissionError, and the count is 0.
    const routing = router({ identity });
    expect(routing.queuedInputCount(id)).toBe(0);
    expect(() => routing.endSession(id)).toThrow(ChatRuntimeAdmissionError);
  });
});
