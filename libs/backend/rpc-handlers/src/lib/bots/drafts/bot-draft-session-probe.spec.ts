import 'reflect-metadata';
import type { CaptureOwnerResolution } from '@ptah-extension/memory-contracts';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { BotDraftSessionProbe } from './bot-draft-session-probe';

function setup(overrides?: {
  assertNotBotOwned?: jest.Mock;
  resolveForSession?: jest.Mock<CaptureOwnerResolution>;
  parents?: Record<string, string | null>;
}) {
  const assertNotBotOwned =
    overrides?.assertNotBotOwned ?? jest.fn(async () => undefined);
  const resolveForSession =
    overrides?.resolveForSession ?? jest.fn(() => ({ kind: 'none' as const }));
  const parents = overrides?.parents ?? {};

  const probe = new BotDraftSessionProbe({
    resolveOwnershipGuard: () => ({ assertNotBotOwned }),
    resolveMemoryOwnerResolver: () => ({ resolveForSession }),
    getParentSessionId: (id) => parents[id] ?? null,
  });

  return { probe, assertNotBotOwned, resolveForSession };
}

describe('BotDraftSessionProbe', () => {
  it('returns false for an ordinary top-level session', async () => {
    const { probe, assertNotBotOwned, resolveForSession } = setup();
    await expect(probe.isBotOrBotChild('session-1')).resolves.toBe(false);
    expect(assertNotBotOwned).toHaveBeenCalledWith({ sessionId: 'session-1' });
    expect(resolveForSession).toHaveBeenCalledWith('session-1', null);
  });

  it('returns true for a bot session flagged by ownership guard or memory owner resolver', async () => {
    const guardOwned = setup({
      assertNotBotOwned: jest.fn(async () => {
        throw new RpcUserError('Owned by bot.', 'BOT_SESSION_OWNED');
      }),
    });
    await expect(guardOwned.probe.isBotOrBotChild('bot-sess')).resolves.toBe(
      true,
    );

    const resolverOwned = setup({
      resolveForSession: jest.fn(() => ({
        kind: 'bot',
        access: {} as never,
      })),
    });
    await expect(
      resolverOwned.probe.isBotOrBotChild('bot-sess-2'),
    ).resolves.toBe(true);
  });

  it('returns true for a child of a bot session', async () => {
    const { probe } = setup({
      parents: { 'child-1': 'bot-parent' },
      resolveForSession: jest.fn((id: string) =>
        id === 'bot-parent'
          ? { kind: 'bot', access: {} as never }
          : { kind: 'none' },
      ),
    });
    await expect(probe.isBotOrBotChild('child-1')).resolves.toBe(true);
  });

  it('re-throws BOT_POLICY_UNAVAILABLE and resolver errors so the caller gate fails closed', async () => {
    const policyUnavailable = setup({
      assertNotBotOwned: jest.fn(async () => {
        throw new RpcUserError(
          'Bot session ownership could not be verified.',
          'BOT_POLICY_UNAVAILABLE',
        );
      }),
    });
    await expect(
      policyUnavailable.probe.isBotOrBotChild('session-1'),
    ).rejects.toMatchObject({ errorCode: 'BOT_POLICY_UNAVAILABLE' });

    const resolverThrows = setup({
      resolveForSession: jest.fn(() => {
        throw new Error('MEMORY_UNAVAILABLE');
      }),
    });
    await expect(
      resolverThrows.probe.isBotOrBotChild('session-1'),
    ).rejects.toThrow('MEMORY_UNAVAILABLE');
  });

  it('returns true on a parent cycle or when ancestor depth reaches cap 8', async () => {
    const cycle = setup({
      parents: { a: 'b', b: 'a' },
    });
    await expect(cycle.probe.isBotOrBotChild('a')).resolves.toBe(true);

    const deepParents: Record<string, string | null> = {
      s0: 's1',
      s1: 's2',
      s2: 's3',
      s3: 's4',
      s4: 's5',
      s5: 's6',
      s6: 's7',
      s7: 's8',
      s8: null,
    };
    const deep = setup({ parents: deepParents });
    await expect(deep.probe.isBotOrBotChild('s0')).resolves.toBe(true);
  });
});
