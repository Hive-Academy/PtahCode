import type { StreamingState } from '@ptah-extension/chat-types';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import { liveOpenings, OpeningLedger } from './live-opening';

type Spec =
  | { text: string; block?: number; parent?: string }
  | { tool: string; parent?: string };

/** A streaming state whose current message carries these events in order. */
function stateOf(events: Spec[], messageId = 'm1'): StreamingState {
  const list = events.map((spec, index): FlatStreamEventUnion => {
    const base = {
      id: `e${index}`,
      timestamp: index,
      messageId,
      ...('parent' in spec && spec.parent
        ? { parentToolUseId: spec.parent }
        : {}),
    };
    return 'text' in spec
      ? ({
          ...base,
          eventType: 'text_delta',
          delta: spec.text,
          blockIndex: spec.block ?? 0,
        } as FlatStreamEventUnion)
      : ({
          ...base,
          eventType: 'tool_start',
          toolCallId: spec.tool,
          toolName: 'Bash',
          isTaskTool: false,
        } as FlatStreamEventUnion);
  });
  return {
    currentMessageId: messageId,
    messageEventIds: [messageId],
    eventsByMessage: new Map([[messageId, list]]),
  } as unknown as StreamingState;
}

describe('liveOpenings', () => {
  it('returns the block written before the first tool call', () => {
    const state = stateOf([
      { text: '<!-- spoken: I will check ' },
      { text: 'the build. --> Checking.' },
      { tool: 't1' },
      { text: '<!-- spoken: Passed. -->' },
    ]);
    expect(liveOpenings(state)).toEqual({
      messageId: 'm1',
      blocks: ['I will check the build.'],
    });
  });

  it('gives nothing while no tool call has started', () => {
    expect(
      liveOpenings(
        stateOf([{ text: '<!-- spoken: The answer is 4. --> Four.' }]),
      ),
    ).toBeNull();
  });

  it('never gives an unclosed block', () => {
    expect(
      liveOpenings(
        stateOf([{ text: '<!-- spoken: I will check and' }, { tool: 't1' }]),
      ),
    ).toBeNull();
  });

  it('lets a complete block replace the streamed deltas of the same block', () => {
    const complete = {
      id: 'c',
      eventType: 'text_delta',
      timestamp: 1.5,
      messageId: 'm1',
      blockIndex: 0,
      source: 'complete',
      delta: '<!-- spoken: Plan. -->',
    };
    const state = stateOf([{ text: '<!-- spoken: Plan. -->' }, { tool: 't1' }]);
    const events = state.eventsByMessage.get('m1') as unknown[];
    events.splice(1, 0, complete);
    expect(liveOpenings(state)?.blocks).toEqual(['Plan.']);
  });

  it('never counts a block that is completed after the first tool call started', () => {
    const state = stateOf([
      { text: '<!-- spoken: I will check' },
      { tool: 't1' },
      { text: ' the build. -->' },
    ]);
    expect(liveOpenings(state)).toBeNull();
  });

  it('ignores a quoted example inside a code fence', () => {
    const fenced = '```\n<!-- spoken: Fake example. -->\n```';
    expect(
      liveOpenings(stateOf([{ text: fenced }, { tool: 't1' }])),
    ).toBeNull();
  });

  it('ignores text and tools that belong to a sub-agent', () => {
    const state = stateOf([
      { text: '<!-- spoken: Hidden. -->', parent: 'toolu_1' },
      { tool: 't0', parent: 'toolu_1' },
      { text: '<!-- spoken: Real opening. -->' },
      { tool: 't1' },
    ]);
    expect(liveOpenings(state)?.blocks).toEqual(['Real opening.']);
  });

  it('keeps the safety rules for an opening', () => {
    const state = stateOf([
      { text: '<!-- spoken: I will edit libs/app/src/main.ts now. -->' },
      { tool: 't1' },
    ]);
    const spoken = liveOpenings(state)?.blocks.join(' ') ?? '';
    expect(spoken).not.toContain('libs/app');
  });

  it('reads blocks across text segments in order', () => {
    const state = stateOf([
      { text: '<!-- spoken: Second. -->', block: 1 },
      { text: '<!-- spoken: First. -->', block: 0 },
      { tool: 't1' },
    ]);
    expect(liveOpenings(state)?.blocks).toEqual(['First.', 'Second.']);
  });

  it('handles a missing state', () => {
    expect(liveOpenings(null)).toBeNull();
    expect(
      liveOpenings({ currentMessageId: null } as StreamingState),
    ).toBeNull();
  });
});

describe('OpeningLedger', () => {
  const state = stateOf([{ text: '<!-- spoken: Plan. -->' }, { tool: 't1' }]);
  const open = (ledger: OpeningLedger, tab = 'tab') => {
    const found = ledger.pending(tab, state, true);
    if (found)
      for (const block of found.blocks)
        ledger.record(tab, found.messageId, block);
    return found;
  };

  it('offers a block once, even for a new session of the same tab', () => {
    const ledger = new OpeningLedger();
    expect(open(ledger)?.blocks).toEqual(['Plan.']);
    expect(ledger.pending('tab', state, true)).toBeNull();
    expect(ledger.spokenFor('tab')).toEqual(['Plan.']);
  });

  it('offers nothing for a tab that does not stream, such as a restored transcript', () => {
    const ledger = new OpeningLedger();
    expect(ledger.pending('tab', state, false)).toBeNull();
  });

  it('never opens again for later messages of the same running turn', () => {
    const ledger = new OpeningLedger();
    open(ledger);
    const later = stateOf(
      [{ text: '<!-- spoken: Next step. -->' }, { tool: 't2' }],
      'm2',
    ) as unknown as { messageEventIds: string[] };
    later.messageEventIds = ['m1', 'm2'];
    expect(
      ledger.pending('tab', later as unknown as StreamingState, true),
    ).toBeNull();
  });

  it('opens a new turn once the previous stream settled', () => {
    const ledger = new OpeningLedger();
    open(ledger);
    ledger.pending('tab', state, false);
    const next = stateOf(
      [{ text: '<!-- spoken: Plan. -->' }, { tool: 't2' }],
      'm2',
    );
    expect(ledger.pending('tab', next, true)?.blocks).toEqual(['Plan.']);
  });

  it('never speaks an opening that was written before a session or turn began', () => {
    const ledger = new OpeningLedger();
    ledger.skipCurrent('tab', state, true);
    expect(ledger.pending('tab', state, true)).toBeNull();
    expect(ledger.spokenFor('tab')).toEqual(['Plan.']);
  });

  it('lets a new session take over a turn that nobody settled', () => {
    const ledger = new OpeningLedger();
    open(ledger);
    const next = stateOf(
      [{ text: '<!-- spoken: Plan two. -->' }, { tool: 't2' }],
      'm2',
    );
    ledger.skipCurrent('tab', next, true);
    expect(ledger.pending('tab', next, true)).toBeNull();
    expect(ledger.spokenFor('tab')).toEqual(['Plan two.']);
  });

  it('opens a new turn that began with a user message while the stream never settled', () => {
    const ledger = new OpeningLedger();
    open(ledger);
    const next = stateOf(
      [{ text: '<!-- spoken: Plan two. -->' }, { tool: 't2' }],
      'm3',
    );
    const withUser = next as unknown as {
      messageEventIds: string[];
      eventsByMessage: Map<string, unknown[]>;
    };
    withUser.messageEventIds = ['m1', 'u2', 'm3'];
    withUser.eventsByMessage.set('u2', [
      { eventType: 'message_start', role: 'user', id: 'u2', messageId: 'u2' },
    ]);
    expect(ledger.pending('tab', next, true)?.blocks).toEqual(['Plan two.']);
  });

  it('opens a new turn when the message of the old entry is gone from the state', () => {
    const ledger = new OpeningLedger();
    open(ledger);
    const next = stateOf(
      [{ text: '<!-- spoken: Plan two. -->' }, { tool: 't2' }],
      'm9',
    );
    expect(ledger.pending('tab', next, true)?.blocks).toEqual(['Plan two.']);
  });

  it('keeps a current message the state never listed in the running turn', () => {
    const ledger = new OpeningLedger();
    open(ledger);
    const later = stateOf(
      [{ text: '<!-- spoken: Next step. -->' }, { tool: 't2' }],
      'm2',
    ) as unknown as { messageEventIds: string[] };
    later.messageEventIds = [];
    expect(
      ledger.pending('tab', later as unknown as StreamingState, true),
    ).toBeNull();
  });

  it('finds a tool call after events were evicted and new ones arrived', () => {
    const ledger = new OpeningLedger();
    const text = Array.from({ length: 5 }, (_, i) => ({
      text: i === 0 ? '<!-- spoken: Plan. -->' : ` more ${i}`,
    }));
    expect(ledger.pending('tab', stateOf(text), true)).toBeNull();
    // Older events are evicted, newer ones arrive, a tool call among them.
    const later = stateOf([...text.slice(2), { text: 'x' }, { tool: 't1' }]);
    // The opening text itself was evicted: nothing to speak, nothing lost later.
    expect(ledger.pending('tab', later, true)).toBeNull();
    const kept = stateOf([...text, { text: 'x' }, { tool: 't1' }], 'm1');
    const fresh = new OpeningLedger();
    expect(fresh.pending('tab', stateOf(text), true)).toBeNull();
    expect(fresh.pending('tab', kept, true)?.blocks).toEqual(['Plan.']);
  });

  it('forgets a turn when it ends or is abandoned', () => {
    const ledger = new OpeningLedger();
    open(ledger);
    ledger.clear('tab');
    expect(ledger.spokenFor('tab')).toEqual([]);
    open(ledger, 'a');
    ledger.clearAll();
    expect(ledger.spokenFor('a')).toEqual([]);
  });
});
