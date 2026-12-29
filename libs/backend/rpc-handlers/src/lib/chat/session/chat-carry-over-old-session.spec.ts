import 'reflect-metadata';

// The agent-sdk barrel reaches the workspace-intelligence barrel, whose
// `import.meta.url` ts-jest cannot parse.
jest.mock('@ptah-extension/workspace-intelligence', () => ({}));

import type { SessionId } from '@ptah-extension/shared';
import { ChatCarryOverOldSession } from './chat-carry-over-old-session';

const OLD = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const NEW = '1e5d4a1f-7b62-4d66-8b9f-3e4a9d2c8b21' as SessionId;
const TAB = '5b0f6c2e-1d7a-4f3b-8e9c-a1b2c3d4e5f6';

const record = (extra: object = {}) => ({
  tabId: TAB,
  realSessionId: OLD as string | null,
  token: 'old-token',
  turnInFlight: false,
  nativeTurnActive: false,
  messageQueue: [] as unknown[],
  ...extra,
});

/** A native adapter that finds by session or tab id, as the real ones do. */
function native(
  live: { sessionId: SessionId; tabId: string }[],
  idle = true,
  queued = 0,
) {
  return {
    findLiveChatSessions: (id: string) =>
      live.filter((entry) => entry.sessionId === id || entry.tabId === id),
    canSendFollowUp: () => idle,
    queuedInputCount: () => queued,
    closeSession: jest.fn(async () => undefined),
  };
}

function harness({
  records = [] as ReturnType<typeof record>[],
  codex = native([]),
  provider = native([]),
} = {}) {
  const endSessionIfTokenMatches = jest.fn(async () => true);
  const detached = { reattach: jest.fn(), ended: jest.fn() };
  const detachTab = jest.fn(() => detached);
  const listeners = new Set<(observation: object) => void>();
  const onTurnState = (listener: (observation: object) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const turn = (sessionId: SessionId, phase: string, retirementOnly = false) =>
    listeners.forEach((listener) =>
      listener({ tabId: 'any', sessionId, event: { phase, retirementOnly } }),
    );
  const service = new ChatCarryOverOldSession(
    {
      findMatches: (id: string) =>
        records.filter(
          (entry) => entry.tabId === id || entry.realSessionId === id,
        ),
    } as never,
    { endSessionIfTokenMatches } as never,
    { detachTab, onTurnState } as never,
    codex as never,
    provider as never,
  );
  return {
    service,
    endSessionIfTokenMatches,
    detachTab,
    detached,
    codex,
    provider,
    turn,
    listeners,
  };
}

const onTab = (sessionId: SessionId, tabId = TAB) => ({ sessionId, tabId });

describe('ChatCarryOverOldSession', () => {
  it('ends the old Claude record by its own token, without a cleanup by tab id', async () => {
    const old = record();
    const h = harness({ records: [old], provider: native([onTab(NEW)]) });
    await h.service.release(OLD, TAB);
    expect(h.endSessionIfTokenMatches.mock.calls).toEqual([
      [OLD, 'old-token', 'internal-abort'],
    ]);
    expect(old).toMatchObject({ tabHandedOver: true });
    expect(h.provider.closeSession).not.toHaveBeenCalled();
  });

  it('closes an old Codex session by its id only, next to a new session of the tab', async () => {
    const h = harness({
      codex: native([onTab(OLD)]),
      records: [record({ realSessionId: null, token: 'new-token' })],
      provider: native([onTab(NEW)]),
    });
    await h.service.release(OLD, TAB);
    expect(h.codex.closeSession.mock.calls).toEqual([[OLD]]);
    expect(h.provider.closeSession).not.toHaveBeenCalled();
    expect(h.endSessionIfTokenMatches).not.toHaveBeenCalled();
  });

  it('closes an old provider session', async () => {
    const h = harness({ provider: native([onTab(OLD), onTab(NEW)]) });
    await h.service.release(OLD, TAB);
    expect(h.provider.closeSession.mock.calls).toEqual([[OLD]]);
  });

  it.each([
    [
      'another tab holds it',
      record({ tabId: 'other' }),
      native([onTab(OLD, 'other')]),
    ],
    [
      'the tab holds a new Claude chat',
      record({ realSessionId: NEW }),
      native([]),
    ],
    [
      'the new Claude chat has no id yet',
      record({ realSessionId: null }),
      native([]),
    ],
  ])('ends nothing when %s', async (_label, live, codex) => {
    const h = harness({ records: [live], codex });
    await h.service.release(OLD, TAB);
    expect(h.endSessionIfTokenMatches).not.toHaveBeenCalled();
    expect(h.codex.closeSession).not.toHaveBeenCalled();
    expect(h.service.isBusy(OLD)).toBe(false);
  });

  it.each([
    ['a Claude turn', { records: [record({ turnInFlight: true })] }],
    ['queued Claude input', { records: [record({ messageQueue: [{}] })] }],
    ['a Codex turn', { codex: native([onTab(OLD)], false) }],
    ['queued Codex input', { codex: native([onTab(OLD)], true, 1) }],
    ['a provider turn', { provider: native([onTab(OLD)], false) }],
    ['queued provider input', { provider: native([onTab(OLD)], true, 1) }],
  ])(
    'is busy with %s, and a release ends it all the same',
    async (_label, options) => {
      const h = harness(options);
      expect(h.service.isBusy(OLD)).toBe(true);
      await h.service.release(OLD, TAB);
      expect(
        h.endSessionIfTokenMatches.mock.calls.length +
          h.codex.closeSession.mock.calls.length +
          h.provider.closeSession.mock.calls.length,
      ).toBe(1);
    },
  );

  it.each([
    ['Claude', { records: [record({ tabId: 'other', turnInFlight: true })] }],
    ['Codex', { codex: native([onTab(OLD, 'other')], false) }],
    ['a provider session', { provider: native([onTab(OLD, 'other')], false) }],
  ])(
    'a turn that another tab sent to %s is busy, and a release keeps it',
    async (_label, options) => {
      const h = harness(options);
      expect(h.service.isBusy(OLD)).toBe(true);
      await h.service.release(OLD, TAB);
      expect(h.endSessionIfTokenMatches).not.toHaveBeenCalled();
      expect(h.codex.closeSession).not.toHaveBeenCalled();
      expect(h.provider.closeSession).not.toHaveBeenCalled();
    },
  );

  it('reports a turn of the old session that started and ended during the watch', () => {
    const h = harness();
    h.turn(OLD, 'generating');
    const watch = h.service.watchTurns(OLD);
    h.turn(NEW, 'generating');
    h.turn(OLD, 'awaiting-background');
    expect(watch.started()).toBe(false);
    h.turn(OLD, 'generating');
    h.turn(OLD, 'idle');
    expect(watch.started()).toBe(true);
    watch.stop();
    expect(h.listeners.size).toBe(0);
  });

  it('reports a turn that failed at once and published only its end', () => {
    const h = harness();
    const watch = h.service.watchTurns(OLD);
    h.turn(OLD, 'failed');
    expect(watch.started()).toBe(true);
  });

  it('reports an end without a start, but not a retired prompt', () => {
    const h = harness();
    const watch = h.service.watchTurns(OLD);
    h.turn(OLD, 'idle', true);
    expect(watch.started()).toBe(false);
    h.turn(OLD, 'idle');
    expect(watch.started()).toBe(true);
  });

  it('is busy when any Claude record of the session runs a turn', () => {
    const own = record();
    const h = harness({
      records: [record({ tabId: 'other', turnInFlight: true }), own],
    });
    expect(h.service.isBusy(OLD)).toBe(true);
    const reversed = harness({
      records: [record({ tabId: 'other' }), record({ turnInFlight: true })],
    });
    expect(reversed.service.isBusy(OLD)).toBe(true);
  });

  it('detaches the old session of this tab', () => {
    const h = harness();
    expect(h.service.detach(OLD, TAB)).toBe(h.detached);
    expect(h.detachTab.mock.calls).toEqual([[TAB, OLD]]);
  });

  it('is idle after a turn that failed, for example on a usage limit', () => {
    // The CLI said it is idle; the turn's own flag can still be set.
    const failed = record({ rootSessionState: 'idle', nativeTurnActive: true });
    expect(harness({ records: [failed] }).service.isBusy(OLD)).toBe(false);
    expect(harness({ codex: native([onTab(OLD)]) }).service.isBusy(OLD)).toBe(
      false,
    );
  });
});
