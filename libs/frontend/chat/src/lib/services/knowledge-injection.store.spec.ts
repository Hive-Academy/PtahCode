/**
 * The `knowledge:injected` intake behind the "Knowledge used" strip (U9 limit 5).
 *
 * What this suite pins:
 *   - Only `knowledge:injected` is handled, and a payload with no passages is
 *     dropped: an empty strip is a worse answer than no strip.
 *   - Injections are attributed to a turn by ARRIVAL TIME, because the payload
 *     carries no turn id. A live turn's window stays open; a turn with no known
 *     start gets nothing rather than everything.
 *   - Both maps are bounded, so a long session cannot grow them without limit.
 */
import { TestBed } from '@angular/core/testing';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { KnowledgeInjectionStore } from './knowledge-injection.store';

const passage = (chunkId = 'c1') => ({
  chunkId,
  conceptSlug: 'billing-model',
  heading: 'Charging per seat',
  excerpt: 'Seats are counted at the end of the period.',
  score: 0.8,
  vendors: [],
  classes: [],
  citation: {
    kind: 'document' as const,
    chunkId,
    title: 'Pricing',
    url: null,
    relativePath: 'docs/pricing.md',
    anchor: null,
    startLine: null,
    endLine: null,
    commitSha: null,
    language: null,
    origin: 'user-authored' as const,
    extractedAt: 1,
  },
});

const payload = (overrides: Record<string, unknown> = {}) => ({
  sessionId: 's1',
  baseId: 'b1',
  decisionArea: 'billing-model',
  toolName: 'AskUserQuestion',
  passages: [passage()],
  tokenCount: 120,
  injectedAt: 1_000,
  ...overrides,
});

describe('KnowledgeInjectionStore', () => {
  let store: KnowledgeInjectionStore;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [KnowledgeInjectionStore] });
    store = TestBed.inject(KnowledgeInjectionStore);
  });

  const send = (body: Record<string, unknown>) =>
    store.handleMessage({
      type: MESSAGE_TYPES.KNOWLEDGE_INJECTED,
      payload: body,
    });

  it('declares the one message type it handles', () => {
    expect(store.handledMessageTypes).toEqual([MESSAGE_TYPES.KNOWLEDGE_INJECTED]);
  });

  it('records an injection against its session', () => {
    send(payload());

    const records = store.forSession('s1');
    expect(records).toHaveLength(1);
    expect(records[0].baseId).toBe('b1');
    expect(records[0].passages[0].heading).toBe('Charging per seat');
    expect(store.sessionIds()).toEqual(['s1']);
  });

  it('keeps sessions apart', () => {
    send(payload());
    send(payload({ sessionId: 's2', baseId: 'b2' }));

    expect(store.forSession('s1')).toHaveLength(1);
    expect(store.forSession('s2')[0].baseId).toBe('b2');
  });

  it('answers an unknown session and a null session with nothing', () => {
    expect(store.forSession('nope')).toEqual([]);
    expect(store.forSession(null)).toEqual([]);
  });

  it('ignores another message type', () => {
    store.handleMessage({ type: 'knowledge:progress', payload: payload() });

    expect(store.forSession('s1')).toEqual([]);
  });

  it('ignores a payload with no session id or no payload at all', () => {
    store.handleMessage({ type: MESSAGE_TYPES.KNOWLEDGE_INJECTED });
    send({ ...payload(), sessionId: 7 });

    expect(store.sessionIds()).toEqual([]);
  });

  it('drops an injection with no passages', () => {
    // The host announces only what it actually put into the turn, so this
    // should not happen; an empty strip would be a worse answer than no strip.
    send(payload({ passages: [] }));
    send(payload({ passages: 'not an array' }));

    expect(store.forSession('s1')).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Turn attribution
  // -------------------------------------------------------------------------

  it('attributes an injection to the turn window it arrived in', () => {
    send(payload({ injectedAt: 500 }));
    send(payload({ injectedAt: 1_500 }));
    send(payload({ injectedAt: 2_500 }));

    const inWindow = store.forTurn('s1', 1_000, 2_000);

    expect(inWindow.map((record) => record.injectedAt)).toEqual([1_500]);
  });

  it('leaves a live turn window open-ended', () => {
    send(payload({ injectedAt: 1_500 }));
    send(payload({ injectedAt: 9_999 }));

    expect(store.forTurn('s1', 1_000, null)).toHaveLength(2);
  });

  it('includes an injection on either boundary', () => {
    send(payload({ injectedAt: 1_000 }));
    send(payload({ injectedAt: 2_000 }));

    expect(store.forTurn('s1', 1_000, 2_000)).toHaveLength(2);
  });

  it('gives a turn with no known start nothing, rather than everything', () => {
    send(payload({ injectedAt: 1_500 }));

    expect(store.forTurn('s1', null, null)).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Bounds and forgetting
  // -------------------------------------------------------------------------

  it('keeps at most 100 injections per session, dropping the oldest', () => {
    for (let i = 0; i < 105; i += 1) {
      send(payload({ injectedAt: i, passages: [passage(`c${i}`)] }));
    }

    const records = store.forSession('s1');
    expect(records).toHaveLength(100);
    expect(records[0].injectedAt).toBe(5);
    expect(records[99].injectedAt).toBe(104);
  });

  it('keeps at most 32 sessions, dropping the oldest', () => {
    for (let i = 0; i < 40; i += 1) {
      send(payload({ sessionId: `s${i}` }));
    }

    expect(store.sessionIds()).toHaveLength(32);
    expect(store.forSession('s0')).toEqual([]);
    expect(store.forSession('s39')).toHaveLength(1);
  });

  it('forgets one session and leaves the others alone', () => {
    send(payload());
    send(payload({ sessionId: 's2' }));

    store.forgetSession('s1');

    expect(store.forSession('s1')).toEqual([]);
    expect(store.forSession('s2')).toHaveLength(1);
  });

  it('forgetting an unknown session changes nothing', () => {
    send(payload());
    const before = store.forSession('s1');

    store.forgetSession('nope');

    expect(store.forSession('s1')).toBe(before);
  });
});
