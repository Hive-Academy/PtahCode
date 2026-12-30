import type { StreamingState } from '@ptah-extension/chat-types';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import * as spokenText from '../engine/spoken-text';
import { SpeechStreamLedger } from './live-speech';

type EventSpec =
  | {
      text: string;
      block?: number;
      parent?: string;
      source?: 'stream' | 'complete' | 'history';
      id?: string;
    }
  | { tool: string; parent?: string; id?: string };

function makeState(
  messages: Array<{
    id: string;
    role?: 'user' | 'assistant';
    events?: EventSpec[];
  }>,
  currentMessageId: string | null = messages.at(-1)?.id ?? null,
  messageEventIds: string[] = messages.map((m) => m.id),
  messageRevisions?: Map<string, number>,
): StreamingState {
  const eventsByMessage = new Map<string, FlatStreamEventUnion[]>();
  let seq = 0;
  for (const msg of messages) {
    const list: FlatStreamEventUnion[] = [];
    if (msg.role) {
      list.push({
        id: `start-${msg.id}`,
        timestamp: seq++,
        messageId: msg.id,
        eventType: 'message_start',
        role: msg.role,
      } as FlatStreamEventUnion);
    }
    for (const spec of msg.events ?? []) {
      const base = {
        id: spec.id ?? `e${seq}`,
        timestamp: seq++,
        messageId: msg.id,
        ...('parent' in spec && spec.parent
          ? { parentToolUseId: spec.parent }
          : {}),
      };
      if ('text' in spec) {
        list.push({
          ...base,
          eventType: 'text_delta',
          delta: spec.text,
          blockIndex: spec.block ?? 0,
          ...(spec.source ? { source: spec.source } : {}),
        } as FlatStreamEventUnion);
      } else {
        list.push({
          ...base,
          eventType: 'tool_start',
          toolCallId: spec.tool,
          toolName: 'Bash',
          isTaskTool: false,
        } as FlatStreamEventUnion);
      }
    }
    eventsByMessage.set(msg.id, list);
  }
  return {
    currentMessageId,
    messageEventIds,
    eventsByMessage,
    ...(messageRevisions ? { messageRevisions } : {}),
  } as unknown as StreamingState;
}

function singleMessageState(
  events: EventSpec[],
  messageId = 'm1',
): StreamingState {
  return makeState([{ id: messageId, role: 'assistant', events }], messageId);
}

describe('SpeechStreamLedger', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('streams English sentences in small deltas and closes on the marker', () => {
    const ledger = new SpeechStreamLedger();
    const parts = [
      '<!-- spoken: ',
      'First sentence ',
      'is ready. ',
      'Second sentence ',
      'follows now.',
      ' -->',
    ];
    const collected: Array<{
      blockKey: string;
      text: string;
      closesBlock: boolean;
    }> = [];
    const accumulated: EventSpec[] = [];

    for (const part of parts) {
      accumulated.push({ text: part });
      const res = ledger.pending('tab', singleMessageState(accumulated), true);
      if (res) collected.push(...res.chunks);
    }

    expect(collected).toEqual([
      {
        blockKey: 'm1:0',
        text: 'First sentence is ready.',
        closesBlock: false,
      },
      {
        blockKey: 'm1:0',
        text: 'Second sentence follows now.',
        closesBlock: true,
      },
    ]);
    expect(
      ledger.pending('tab', singleMessageState(accumulated), true),
    ).toBeNull();
  });

  it('streams Arabic sentences in small deltas', () => {
    const ledger = new SpeechStreamLedger();
    const parts = [
      '<!-- spoken: ',
      'تم فحص الملفات بنجاح. ',
      'هل هذا التقدم مناسب؟ ',
      'نعم بالتأكيد!',
      ' -->',
    ];
    const collected: Array<{
      blockKey: string;
      text: string;
      closesBlock: boolean;
    }> = [];
    const accumulated: EventSpec[] = [];

    for (const part of parts) {
      accumulated.push({ text: part });
      const res = ledger.pending('tab', singleMessageState(accumulated), true);
      if (res) collected.push(...res.chunks);
    }

    expect(collected).toEqual([
      {
        blockKey: 'm1:0',
        text: 'تم فحص الملفات بنجاح.',
        closesBlock: false,
      },
      {
        blockKey: 'm1:0',
        text: 'هل هذا التقدم مناسب؟',
        closesBlock: false,
      },
      {
        blockKey: 'm1:0',
        text: 'نعم بالتأكيد!',
        closesBlock: true,
      },
    ]);
  });

  it('handles a single block split across many tiny character-sized deltas', () => {
    const ledger = new SpeechStreamLedger();
    const full =
      '<!-- spoken: Checking the configuration files now. All checks passed cleanly. -->';
    const collected: string[] = [];
    const events: EventSpec[] = [];

    for (let i = 0; i < full.length; i += 3) {
      events.push({ text: full.slice(i, i + 3) });
      const res = ledger.pending('tab', singleMessageState(events), true);
      if (res) collected.push(...res.chunks.map((c) => c.text));
    }

    expect(collected).toEqual([
      'Checking the configuration files now.',
      'All checks passed cleanly.',
    ]);
  });

  it('streams a reply without any tools', () => {
    const ledger = new SpeechStreamLedger();
    const s1 = singleMessageState([
      { text: '<!-- spoken: The build is green. ' },
    ]);
    expect(ledger.pending('tab', s1, true)).toBeNull();

    const s1b = singleMessageState([
      { text: '<!-- spoken: The build is green. ' },
      { text: 'No ' },
    ]);
    expect(ledger.pending('tab', s1b, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'The build is green.',
          closesBlock: false,
        },
      ],
    });

    const s2 = singleMessageState([
      { text: '<!-- spoken: The build is green. ' },
      { text: 'No ' },
      { text: 'errors found. -->\n\nFull report below.' },
    ]);
    expect(ledger.pending('tab', s2, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'No errors found.',
          closesBlock: true,
        },
      ],
    });
  });

  it('streams mid-turn blocks between tool calls and across root messages of the same turn', () => {
    const ledger = new SpeechStreamLedger();

    const step1 = singleMessageState([
      { text: '<!-- spoken: Checking build. -->', block: 0 },
      { tool: 't1' },
    ]);
    expect(ledger.pending('tab', step1, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'Checking build.', closesBlock: true },
      ],
    });

    const step2 = singleMessageState([
      { text: '<!-- spoken: Checking build. -->', block: 0 },
      { tool: 't1' },
      { text: '<!-- spoken: Build passed, running lint. Almost ', block: 1 },
    ]);
    expect(ledger.pending('tab', step2, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:1',
          text: 'Build passed, running lint.',
          closesBlock: false,
        },
      ],
    });

    const step3 = singleMessageState([
      { text: '<!-- spoken: Checking build. -->', block: 0 },
      { tool: 't1' },
      { text: '<!-- spoken: Build passed, running lint. Almost ', block: 1 },
      { text: 'done. -->', block: 1 },
      { tool: 't2' },
    ]);
    expect(ledger.pending('tab', step3, true)).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:1', text: 'Almost done.', closesBlock: true }],
    });

    // A second assistant message in the same turn (no user message in between).
    const step4 = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [
            { text: '<!-- spoken: Checking build. -->', block: 0 },
            { tool: 't1' },
            {
              text: '<!-- spoken: Build passed, running lint. Almost done. -->',
              block: 1,
            },
            { tool: 't2' },
          ],
        },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Everything succeeded. -->' }],
        },
      ],
      'm2',
    );
    expect(ledger.pending('tab', step4, true)).toEqual({
      messageId: 'm2',
      chunks: [
        {
          blockKey: 'm2:0',
          text: 'Everything succeeded.',
          closesBlock: true,
        },
      ],
    });
  });

  it.each([
    ['fence', '```\n<!-- spoken: Quoted fence. -->\n```'],
    ['tilde fence', '~~~\n<!-- spoken: Quoted tilde. -->\n~~~'],
    ['inline code', 'Use `<!-- spoken: Quoted inline. -->` in replies.'],
    ['blockquote', '> <!-- spoken: Quoted blockquote. -->'],
    ['prose', 'Write <!-- spoken: Quoted prose. --> at the top.'],
  ])(
    'never speaks a quoted marker in %s (even during streaming)',
    (_, text) => {
      const ledger = new SpeechStreamLedger();
      for (let i = 3; i <= text.length; i += 4) {
        expect(
          ledger.pending(
            'tab',
            singleMessageState([{ text: text.slice(0, i) }]),
            true,
          ),
        ).toBeNull();
      }
      expect(
        ledger.pending('tab', singleMessageState([{ text }]), true),
      ).toBeNull();
    },
  );

  it('holds text inside an open code fence or open inline code until closed', () => {
    const ledger = new SpeechStreamLedger();

    // 1. Open code fence inside an authored block
    const s1 = singleMessageState([
      {
        text: '<!-- spoken: Intro ready. Before the code. \n```ts\nconst x = 1. ',
      },
    ]);
    expect(ledger.pending('tab', s1, true)).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: 'Intro ready.', closesBlock: false }],
    });

    const s2 = singleMessageState([
      {
        text: '<!-- spoken: Intro ready. Before the code. \n```ts\nconst x = 1. ',
      },
      { text: 'console.log("hi.");\n' },
    ]);
    expect(ledger.pending('tab', s2, true)).toBeNull();

    const s3 = singleMessageState([
      {
        text: '<!-- spoken: Intro ready. Before the code. \n```ts\nconst x = 1. ',
      },
      { text: 'console.log("hi.");\n' },
      { text: '```\nAfter the code. -->' },
    ]);
    expect(ledger.pending('tab', s3, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'Before the code. After the code.',
          closesBlock: true,
        },
      ],
    });

    // 2. Open inline code inside an authored block
    const ledger2 = new SpeechStreamLedger();
    const i1 = singleMessageState([
      { text: '<!-- spoken: First sentence is fine. Running `helper.run. ' },
    ]);
    expect(ledger2.pending('tab', i1, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'First sentence is fine.',
          closesBlock: false,
        },
      ],
    });

    const i2 = singleMessageState([
      { text: '<!-- spoken: First sentence is fine. Running `helper.run. ' },
      { text: 'now()` succeeded. -->' },
    ]);
    expect(ledger2.pending('tab', i2, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'Running succeeded.',
          closesBlock: true,
        },
      ],
    });
  });

  it('applies safety sanitization to streamed chunks (paths, secrets, code)', () => {
    const ledger = new SpeechStreamLedger();
    const fakeKey = ['sk', 'live', '1234567890'.repeat(3)].join('_');
    const state = singleMessageState([
      {
        text: `<!-- spoken: Edited libs/app/src/main.ts and kept ${fakeKey} private. -->`,
      },
    ]);
    const res = ledger.pending('tab', state, true);
    expect(res?.chunks[0].text).toBe('Edited and kept private.');
    expect(res?.chunks[0].text).not.toContain('libs/app');
    expect(res?.chunks[0].text).not.toContain('sk_live_');
  });

  it('does not repeat or skip when a complete or history event replaces deltas', () => {
    const ledger = new SpeechStreamLedger();
    const streamed = singleMessageState([
      { text: '<!-- spoken: First sentence is done. Second ' },
    ]);
    expect(ledger.pending('tab', streamed, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'First sentence is done.',
          closesBlock: false,
        },
      ],
    });

    // Complete event appended replacing streamed deltas of block 0
    const withComplete = singleMessageState([
      { text: '<!-- spoken: First sentence is done. Second ' },
      {
        text: '<!-- spoken: First sentence is done. Second sentence is complete. -->',
        source: 'complete',
      },
    ]);
    expect(ledger.pending('tab', withComplete, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'Second sentence is complete.',
          closesBlock: true,
        },
      ],
    });

    // History event replacing the entire events array (e.g. reconnect)
    const ledger2 = new SpeechStreamLedger();
    expect(ledger2.pending('tab', streamed, true)?.chunks[0].text).toBe(
      'First sentence is done.',
    );
    const historyReplaced = singleMessageState([
      {
        id: 'h1',
        source: 'history',
        text: '<!-- spoken: First sentence is done. Second sentence from history. -->',
      },
    ]);
    expect(ledger2.pending('tab', historyReplaced, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'Second sentence from history.',
          closesBlock: true,
        },
      ],
    });
  });

  it('detects divergence when replaced text no longer starts with offered prefix and stops that block', () => {
    const ledger = new SpeechStreamLedger();
    const streamed = singleMessageState([
      { text: '<!-- spoken: First sentence is done. Second ' },
    ]);
    expect(ledger.pending('tab', streamed, true)?.chunks[0].text).toBe(
      'First sentence is done.',
    );

    const divergedState = singleMessageState([
      {
        id: 'c1',
        source: 'complete',
        text: '<!-- spoken: Different opening. Second sentence. -->',
      },
      {
        id: 'b1',
        block: 1,
        text: '<!-- spoken: Next block is unaffected. -->',
      },
    ]);
    const res = ledger.pending('tab', divergedState, true);
    expect(res).toEqual({
      messageId: 'm1',
      diverged: true,
      chunks: [
        {
          blockKey: 'm1:0',
          text: '',
          closesBlock: true,
        },
        {
          blockKey: 'm1:1',
          text: 'Next block is unaffected.',
          closesBlock: true,
        },
      ],
    });

    // Subsequent calls do not repeat the diverged block or spam diverged.
    expect(ledger.pending('tab', divergedState, true)).toBeNull();

    // Divergence on the only block reports diverged: true and closes the open group once.
    const ledger2 = new SpeechStreamLedger();
    ledger2.pending('tab', streamed, true);
    const onlyDiverged = singleMessageState([
      {
        id: 'c1',
        source: 'complete',
        text: '<!-- spoken: Totally different. -->',
      },
    ]);
    expect(ledger2.pending('tab', onlyDiverged, true)).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: '', closesBlock: true }],
      diverged: true,
    });
    expect(ledger2.pending('tab', onlyDiverged, true)).toBeNull();
  });

  it('consumes written sentences silently on skipCurrent and supports wholeMessage', () => {
    const ledger = new SpeechStreamLedger();
    const beforeVoice = singleMessageState([
      {
        text: '<!-- spoken: Already done. -->\n<!-- spoken: Step one finished. Step two ',
      },
    ]);
    ledger.skipCurrent('tab', beforeVoice, true);

    // Same state yields nothing
    expect(ledger.pending('tab', beforeVoice, true)).toBeNull();

    // Completing the open sentence after voice turns on speaks only Step two.
    const afterVoice = singleMessageState([
      {
        text: '<!-- spoken: Already done. -->\n<!-- spoken: Step one finished. Step two ',
      },
      { text: 'is ready. -->' },
    ]);
    expect(ledger.pending('tab', afterVoice, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:1', text: 'Step two is ready.', closesBlock: true },
      ],
    });

    // wholeMessage also suppresses later blocks of that message.
    const ledger2 = new SpeechStreamLedger();
    ledger2.skipCurrent(
      'tab',
      singleMessageState([{ text: '<!-- spoken: Working on it. -->' }], 'm1'),
      true,
      { wholeMessage: true },
    );
    const laterSameMsg = singleMessageState(
      [
        { text: '<!-- spoken: Working on it. -->' },
        { text: '<!-- spoken: Should stay silent. -->', block: 1 },
      ],
      'm1',
    );
    expect(ledger2.pending('tab', laterSameMsg, true)).toBeNull();

    // Next turn's message still speaks.
    const nextTurn = makeState(
      [
        { id: 'm1', role: 'assistant', events: [{ text: 'old' }] },
        { id: 'u2', role: 'user' },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: '<!-- spoken: New turn speaks. -->' }],
        },
      ],
      'm2',
    );
    expect(ledger2.pending('tab', nextTurn, true)).toEqual({
      messageId: 'm2',
      chunks: [
        {
          blockKey: 'm2:0',
          text: 'New turn speaks.',
          closesBlock: true,
        },
      ],
    });
  });

  it('computes remainderAtTurnEnd for fully, partly, and unseen blocks and tracks heardAny', () => {
    const ledger = new SpeechStreamLedger();
    const state = singleMessageState([
      {
        text: [
          '<!-- spoken: First block done. -->',
          '<!-- spoken: Part one is spoken. Part two ',
        ].join('\n'),
      },
    ]);
    expect(ledger.pending('tab', state, true)?.chunks).toEqual([
      { blockKey: 'm1:0', text: 'First block done.', closesBlock: true },
      { blockKey: 'm1:1', text: 'Part one is spoken.', closesBlock: false },
    ]);

    const finalReply = [
      '<!-- spoken: First block done. -->',
      '<!-- spoken: Part one is spoken. Part two was added. -->',
      '<!-- spoken: Third block was never seen live. -->',
    ].join('\n');

    expect(ledger.remainderAtTurnEnd('tab', finalReply)).toEqual({
      blocks: ['Part two was added.', 'Third block was never seen live.'],
      heardAny: true,
    });

    ledger.clear('tab');
    expect(ledger.remainderAtTurnEnd('tab', finalReply)).toEqual({
      blocks: [
        'First block done.',
        'Part one is spoken. Part two was added.',
        'Third block was never seen live.',
      ],
      heardAny: false,
    });
  });

  it('handles clearAll and empty/fenced-fallback remainderAtTurnEnd', () => {
    const ledger = new SpeechStreamLedger();
    ledger.pending(
      'a',
      singleMessageState([{ text: '<!-- spoken: Spoken on A. -->' }]),
      true,
    );
    ledger.clearAll();
    expect(
      ledger.remainderAtTurnEnd('a', '```\n<!-- spoken: Fenced only. -->\n```'),
    ).toEqual({
      blocks: ['Fenced only.'],
      heardAny: false,
    });
  });

  it('ignores sub-agent text and sub-agent tools', () => {
    const ledger = new SpeechStreamLedger();
    const state = singleMessageState([
      { text: '<!-- spoken: Sub-agent secret. -->', parent: 'toolu_sub' },
      { tool: 't_sub', parent: 'toolu_sub' },
      { text: '<!-- spoken: Root speech. -->' },
    ]);
    expect(ledger.pending('tab', state, true)).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: 'Root speech.', closesBlock: true }],
    });
  });

  it('starts a new turn when a user message follows or after settling', () => {
    const ledger = new SpeechStreamLedger();
    const turn1 = makeState(
      [
        { id: 'u1', role: 'user' },
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Turn one. -->' }],
        },
      ],
      'm1',
    );
    expect(ledger.pending('tab', turn1, true)?.chunks[0].text).toBe(
      'Turn one.',
    );

    // User message follows without streaming dropping to false
    const turn2 = makeState(
      [
        { id: 'u1', role: 'user' },
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Turn one. -->' }],
        },
        { id: 'u2', role: 'user' },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Turn two. -->' }],
        },
      ],
      'm2',
    );
    expect(ledger.pending('tab', turn2, true)).toEqual({
      messageId: 'm2',
      chunks: [{ blockKey: 'm2:0', text: 'Turn two.', closesBlock: true }],
    });

    // Settling (streaming = false) also allows a new message to start a new turn
    expect(ledger.pending('tab', turn2, false)).toBeNull();
    const turn3 = singleMessageState(
      [{ text: '<!-- spoken: Turn three. -->' }],
      'm3',
    );
    expect(ledger.pending('tab', turn3, true)).toEqual({
      messageId: 'm3',
      chunks: [{ blockKey: 'm3:0', text: 'Turn three.', closesBlock: true }],
    });
  });

  it('avoids rescanning unchanged events across many deltas', () => {
    const ledger = new SpeechStreamLedger();
    const events: EventSpec[] = [
      { text: '<!-- spoken: Opening sentence. -->' },
    ];
    const initialState = singleMessageState(events);
    expect(ledger.pending('tab', initialState, true)?.chunks[0].text).toBe(
      'Opening sentence.',
    );

    const existingEvents = initialState.eventsByMessage.get('m1') ?? [];
    let textEventReads = 0;
    const watchedEvents = existingEvents.map((ev, index) =>
      index === 1
        ? new Proxy(ev, {
            get(target, prop, receiver) {
              textEventReads++;
              return Reflect.get(target, prop, receiver);
            },
          })
        : ev,
    );
    const directiveSpy = jest.spyOn(spokenText, 'authoredSpokenDirectives');

    for (let i = 0; i < 500; i++) {
      watchedEvents.push({
        id: `sub-${i}`,
        timestamp: 100 + i,
        messageId: 'm1',
        eventType: 'tool_start',
        toolCallId: `t${i}`,
        toolName: 'Bash',
        isTaskTool: false,
        parentToolUseId: 'sub',
      } as FlatStreamEventUnion);
      const state = {
        currentMessageId: 'm1',
        messageEventIds: ['m1'],
        eventsByMessage: new Map([['m1', watchedEvents]]),
      } as unknown as StreamingState;
      expect(ledger.pending('tab', state, true)).toBeNull();
    }
    // `events[1]` is touched once on the first append to verify `lastEventId`, never on the next 499 appends.
    expect(textEventReads).toBe(1);
    expect(directiveSpy).toHaveBeenCalledTimes(0);

    watchedEvents.push({
      id: 'closing-text',
      timestamp: 999,
      messageId: 'm1',
      eventType: 'text_delta',
      delta: '<!-- spoken: Closing sentence. -->',
      blockIndex: 1,
    } as FlatStreamEventUnion);
    const finalState = {
      currentMessageId: 'm1',
      messageEventIds: ['m1'],
      eventsByMessage: new Map([['m1', watchedEvents]]),
    } as unknown as StreamingState;
    expect(ledger.pending('tab', finalState, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:1', text: 'Closing sentence.', closesBlock: true },
      ],
    });
    expect(textEventReads).toBe(1);
    expect(directiveSpy).toHaveBeenCalledTimes(1);
  });

  it('never speaks closed inline code, tool tags, or bracket links cut mid-construct', () => {
    const cases = [
      {
        raw: 'Run `export K. hunter2`',
        forbidden: ['`', 'export', 'K.', 'hunter2'],
        expected: 'Run',
      },
      {
        raw: '<tool_result>the password is hunter. more</tool_result>',
        forbidden: ['<', '>', 'tool_result', 'password', 'hunter', 'more'],
        expected: '',
      },
      {
        raw: 'تم التشغيل `echo. password`',
        forbidden: ['`', 'echo', 'password'],
        expected: 'تم التشغيل',
      },
      {
        raw: '[the docs. here](url)',
        forbidden: ['[', ']', '(', ')', 'url'],
        expected: 'the docs. here',
      },
    ];

    // Deterministic PRNG for small random-size deltas (1..4 chars)
    let seed = 1337;
    const nextSize = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed % 4) + 1;
    };

    for (const { raw, forbidden, expected } of cases) {
      const full = `<!-- spoken: ${raw} -->`;

      // 1. Char-by-char streaming
      const ledgerChar = new SpeechStreamLedger();
      const charEvents: EventSpec[] = [];
      const charEmitted: string[] = [];
      for (let i = 0; i < full.length; i++) {
        charEvents.push({ text: full[i] });
        const res = ledgerChar.pending(
          'tab',
          singleMessageState(charEvents),
          true,
        );
        if (res) {
          for (const chunk of res.chunks) {
            for (const bad of forbidden) {
              expect(chunk.text).not.toContain(bad);
            }
            if (chunk.text) charEmitted.push(chunk.text);
          }
        }
      }
      expect(charEmitted.join(' ')).toBe(expected);

      // 2. Small random-size delta streaming
      const ledgerRand = new SpeechStreamLedger();
      const randEvents: EventSpec[] = [];
      const randEmitted: string[] = [];
      for (let i = 0; i < full.length;) {
        const size = nextSize();
        randEvents.push({ text: full.slice(i, i + size) });
        i += size;
        const res = ledgerRand.pending(
          'tab',
          singleMessageState(randEvents),
          true,
        );
        if (res) {
          for (const chunk of res.chunks) {
            for (const bad of forbidden) {
              expect(chunk.text).not.toContain(bad);
            }
            if (chunk.text) randEmitted.push(chunk.text);
          }
        }
      }
      expect(randEmitted.join(' ')).toBe(expected);
    }
  });

  it('property: no prefix of tricky blocks emits backticks, tags, links, paths, or stripped artifacts', () => {
    const fakeKey = ['sk', 'live', '1234567890'.repeat(3)].join('_');
    const trickyBlocks = [
      'Run `export K. hunter2` now. Done.',
      'Checking <tool_result>the password is hunter. more</tool_result> finished. Done.',
      'Calling <tool_call>secret. command</tool_call> now. Done.',
      'تم التشغيل `echo. password` بنجاح. تم.',
      'See [the docs. here](https://example.com/secret/path) for details. Done.',
      'See ![alt. text](https://example.com/my img.png) now. Done.',
      'Check "./my folder/secret. file.ts" first. Done.',
      'Before <!-- unclosed hidden comment. secret',
      'Intro.\n```ts\nconst secret = 1.\nconsole.log("hi.");\n```\nAfter. Done.',
      'Intro.\nTool result: secret value. more\nAfter. Done.',
      'Intro.\nCalling tool: secret. tool\nAfter. Done.',
      'Intro.\ndiff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old. line\n+new. line\n\nAfter. Done.',
      'Intro.\nconst x = 1. let y = 2.\nAfter. Done.',
      `Edited libs/app/src/main.ts and kept ${fakeKey} at https://example.com/a/b private. Done.`,
      'Read [ref. link][r1] next. Done.\n[r1]: https://example.com/ref',
    ];

    for (const body of trickyBlocks) {
      const full = `<!-- spoken: ${body} -->`;
      const wholeClean = spokenText.cleanSpokenChunk(body);
      const ledger = new SpeechStreamLedger();
      const emitted: string[] = [];

      for (let len = 1; len <= full.length; len++) {
        const res = ledger.pending(
          'tab',
          singleMessageState([{ text: full.slice(0, len) }]),
          true,
        );
        if (!res) continue;
        for (const chunk of res.chunks) {
          expect(chunk.text).not.toMatch(/[`<>[\]]/);
          expect(chunk.text).not.toMatch(
            /hunter|password|secret|sk_live_|example\.com|libs\/app|main\.ts|tool_result|tool_call|Tool result|Calling tool|diff --git/,
          );
          if (chunk.text) emitted.push(chunk.text);
        }
      }
      expect(emitted.join(' ')).toBe(wholeClean);
    }
  });

  it('holds the trailing sentence until the next sentence starts and recovers post-match tail on divergence', () => {
    const ledger = new SpeechStreamLedger();
    // Trailing sentence held when no next sentence has started
    expect(
      ledger.pending(
        'tab',
        singleMessageState([{ text: '<!-- spoken: Tests passed. ' }]),
        true,
      ),
    ).toBeNull();

    // Once the next sentence starts, "Tests passed." is offered
    expect(
      ledger.pending(
        'tab',
        singleMessageState([{ text: '<!-- spoken: Tests passed. The ' }]),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: 'Tests passed.', closesBlock: false }],
    });

    // Next sentence completes and "Bye " starts, so "Please approve it." is offered
    expect(
      ledger.pending(
        'tab',
        singleMessageState([
          {
            text: '<!-- spoken: Tests passed. The budget pause record was written, please approve it. Bye ',
          },
        ]),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'Please approve it.', closesBlock: false },
      ],
    });

    // Complete event rewrites the opening sentence but keeps "Please approve it." and "Bye now."
    expect(
      ledger.pending(
        'tab',
        singleMessageState([
          {
            id: 'c1',
            source: 'complete',
            text: '<!-- spoken: All checks passed. The budget pause record was written, please approve it. Bye now. -->',
          },
        ]),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      diverged: true,
      chunks: [{ blockKey: 'm1:0', text: 'Bye now.', closesBlock: true }],
    });

    // Also recovers remainderAtTurnEnd for a block that diverged while still open
    const ledger2 = new SpeechStreamLedger();
    ledger2.pending(
      'tab',
      singleMessageState([
        {
          text: '<!-- spoken: Tests passed. The budget pause record was written, please approve it. Bye ',
        },
      ]),
      true,
    );
    expect(
      ledger2.pending(
        'tab',
        singleMessageState([
          {
            id: 'c1',
            source: 'complete',
            text: '<!-- spoken: Tests passed. Please confirm the budget pause. Bye now. More ',
          },
        ]),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      chunks: [],
      diverged: true,
    });
    expect(
      ledger2.remainderAtTurnEnd(
        'tab',
        '<!-- spoken: Tests passed. Please confirm the budget pause. Bye now. More soon. -->',
      ),
    ).toEqual({
      blocks: ['Please confirm the budget pause. Bye now. More soon.'],
      heardAny: true,
    });
  });

  it('rebuilds when revision changes even if event length and last event id are unchanged', () => {
    const ledger = new SpeechStreamLedger();
    const s1 = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [
            { id: 'd0', text: '<!-- spoken: First sentence. Second ' },
            { id: 't1', tool: 'tool-1' },
          ],
        },
      ],
      'm1',
      ['m1'],
      new Map([['m1', 1]]),
    );
    expect(ledger.pending('tab', s1, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'First sentence.', closesBlock: false },
      ],
    });

    // Same event count (message_start + 2 events = 3) and same last event id ('t1'),
    // but d0 was replaced by a complete event and messageRevisions bumped to 2.
    const s2 = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [
            {
              id: 'c0',
              source: 'complete',
              text: '<!-- spoken: First sentence. Second sentence is ready. -->',
            },
            { id: 't1', tool: 'tool-1' },
          ],
        },
      ],
      'm1',
      ['m1'],
      new Map([['m1', 2]]),
    );
    expect(ledger.pending('tab', s2, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'Second sentence is ready.',
          closesBlock: true,
        },
      ],
    });
  });

  it('does not trim a newer unstreamed final message when an earlier message offered "Done."', () => {
    const ledger = new SpeechStreamLedger();
    expect(
      ledger.pending(
        'tab',
        singleMessageState([{ text: '<!-- spoken: Done. -->' }], 'm1'),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: 'Done.', closesBlock: true }],
    });

    // Final message m2 never streamed, and happens to start its block with "Done."
    expect(
      ledger.remainderAtTurnEnd(
        'tab',
        '<!-- spoken: Done. Here is the full final answer. -->',
      ),
    ).toEqual({
      blocks: ['Done. Here is the full final answer.'],
      heardAny: true,
    });

    // Also when m2 streamed non-spoken prose (0 blocks) after m1
    const ledger2 = new SpeechStreamLedger();
    const s = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Done. -->' }],
        },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: 'Working through the final summary.' }],
        },
      ],
      'm2',
    );
    ledger2.pending('tab', s, true);
    expect(ledger2.remainderAtTurnEnd('tab', '<!-- spoken: Done. -->')).toEqual(
      {
        blocks: ['Done.'],
        heardAny: true,
      },
    );
  });

  it('skips settled message ids when a new turn starts without a user message', () => {
    const ledger = new SpeechStreamLedger();
    const turn1 = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Turn one done. -->' }],
        },
      ],
      'm1',
    );
    expect(ledger.pending('tab', turn1, true)).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: 'Turn one done.', closesBlock: true }],
    });
    expect(ledger.pending('tab', turn1, false)).toBeNull();

    // New turn begins on m2 while m1 remains in state without a user message between them
    const turn2 = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Turn one done. -->' }],
        },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Turn two starts. -->' }],
        },
      ],
      'm2',
    );
    expect(ledger.pending('tab', turn2, true)).toEqual({
      messageId: 'm2',
      chunks: [
        { blockKey: 'm2:0', text: 'Turn two starts.', closesBlock: true },
      ],
    });
  });

  it('skips directive scanning until message text contains "<!--"', () => {
    const ledger = new SpeechStreamLedger();
    const directiveSpy = jest.spyOn(spokenText, 'authoredSpokenDirectives');
    const events: EventSpec[] = [];

    for (let i = 0; i < 50; i++) {
      events.push({ text: `Prose chunk ${i}. ` });
      expect(
        ledger.pending('tab', singleMessageState(events), true),
      ).toBeNull();
    }
    expect(directiveSpy).toHaveBeenCalledTimes(0);

    // Split "<!--" across two deltas at the start of a new line
    events.push({ text: '\n<!' });
    expect(ledger.pending('tab', singleMessageState(events), true)).toBeNull();
    expect(directiveSpy).toHaveBeenCalledTimes(0);

    events.push({ text: '-- spoken: Now it speaks. -->' });
    expect(ledger.pending('tab', singleMessageState(events), true)).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: 'Now it speaks.', closesBlock: true }],
    });
    expect(directiveSpy).toHaveBeenCalledTimes(1);
    directiveSpy.mockRestore();
  });

  it('emits an empty closesBlock chunk when a block closes after its last sentence was offered', () => {
    const ledger = new SpeechStreamLedger();
    expect(
      ledger.pending(
        'tab',
        singleMessageState([{ text: '<!-- spoken: First sentence. The ' }]),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'First sentence.', closesBlock: false },
      ],
    });

    expect(
      ledger.pending(
        'tab',
        singleMessageState([
          { text: '<!-- spoken: First sentence. The ' },
          { text: 'budget pause record was written. -->' },
        ]),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: '', closesBlock: true }],
    });
    expect(
      ledger.pending(
        'tab',
        singleMessageState([
          { text: '<!-- spoken: First sentence. The ' },
          { text: 'budget pause record was written. -->' },
        ]),
        true,
      ),
    ).toBeNull();
  });

  it('skipCurrent consumes the newest complete sentence when followed by trailing whitespace and no further sentence', () => {
    const ledger = new SpeechStreamLedger();
    const beforeVoice = singleMessageState([
      { text: '<!-- spoken: Old sentence one. Old sentence two. ' },
    ]);
    ledger.skipCurrent('tab', beforeVoice, true);
    expect(ledger.pending('tab', beforeVoice, true)).toBeNull();

    const closed = singleMessageState([
      { text: '<!-- spoken: Old sentence one. Old sentence two. ' },
      { text: '-->' },
    ]);
    expect(ledger.pending('tab', closed, true)).toBeNull();
    expect(
      ledger.remainderAtTurnEnd(
        'tab',
        '<!-- spoken: Old sentence one. Old sentence two. -->',
      ),
    ).toEqual({ blocks: [], heardAny: false });
  });

  it('skipCurrent consumes the newest complete sentence before later text arrives', () => {
    const ledger = new SpeechStreamLedger();
    const beforeVoice = singleMessageState([
      { text: '<!-- spoken: Old sentence one. Old sentence two. ' },
    ]);
    ledger.skipCurrent('tab', beforeVoice, true);

    const moreText = singleMessageState([
      { text: '<!-- spoken: Old sentence one. Old sentence two. ' },
      { text: 'New sentence starts. More ' },
    ]);
    expect(ledger.pending('tab', moreText, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'New sentence starts.',
          closesBlock: false,
        },
      ],
    });

    const closed = singleMessageState([
      { text: '<!-- spoken: Old sentence one. Old sentence two. ' },
      { text: 'New sentence starts. More ' },
      { text: 'text here. -->' },
    ]);
    expect(ledger.pending('tab', closed, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'More text here.', closesBlock: true },
      ],
    });

    // Also when pending() held the trailing sentence before skipCurrent() ran on the same state
    const ledger2 = new SpeechStreamLedger();
    expect(ledger2.pending('tab', beforeVoice, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'Old sentence one.', closesBlock: false },
      ],
    });
    ledger2.skipCurrent('tab', beforeVoice, true);
    expect(ledger2.pending('tab', moreText, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'New sentence starts.',
          closesBlock: false,
        },
      ],
    });
    expect(ledger2.pending('tab', closed, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'More text here.', closesBlock: true },
      ],
    });

    // When pending() opened a group and skipCurrent() drains the held sentence, closing still emits closesBlock
    const ledger3 = new SpeechStreamLedger();
    expect(ledger3.pending('tab', beforeVoice, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'Old sentence one.', closesBlock: false },
      ],
    });
    ledger3.skipCurrent('tab', beforeVoice, true);
    const closedRightAfter = singleMessageState([
      { text: '<!-- spoken: Old sentence one. Old sentence two. ' },
      { text: '-->' },
    ]);
    expect(ledger3.pending('tab', closedRightAfter, true)).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: '', closesBlock: true }],
    });
  });

  it('remainderAtTurnEnd does not repeat a fully heard reply when blank blocks or leading newlines differ', () => {
    const cases: Array<{
      name: string;
      events: EventSpec[];
      finalReply: string;
    }> = [
      {
        name: 'newline-only first block',
        events: [
          { text: '\n\n', block: 0 },
          { text: '<!-- spoken: All done here. -->', block: 1 },
        ],
        finalReply: '<!-- spoken: All done here. -->',
      },
      {
        name: 'empty first block',
        events: [
          { text: '', block: 0 },
          { text: '<!-- spoken: All done here. -->', block: 1 },
        ],
        finalReply: '<!-- spoken: All done here. -->',
      },
      {
        name: 'leading newline against trimmed reply',
        events: [{ text: '\n<!-- spoken: All done here. -->', block: 0 }],
        finalReply: '<!-- spoken: All done here. -->',
      },
    ];

    for (const testCase of cases) {
      const ledger = new SpeechStreamLedger();
      expect(
        ledger.pending('tab', singleMessageState(testCase.events), true),
      ).toEqual({
        messageId: 'm1',
        chunks: [
          { blockKey: 'm1:0', text: 'All done here.', closesBlock: true },
        ],
      });
      expect(ledger.remainderAtTurnEnd('tab', testCase.finalReply)).toEqual({
        blocks: [],
        heardAny: true,
      });
    }

    // Still rejects an earlier message when non-spoken prose differs from an unstreamed final message
    const ledger2 = new SpeechStreamLedger();
    expect(
      ledger2.pending(
        'tab',
        singleMessageState(
          [{ text: 'First prose.\n<!-- spoken: Done. -->' }],
          'm1',
        ),
        true,
      ),
    ).toEqual({
      messageId: 'm1',
      chunks: [{ blockKey: 'm1:0', text: 'Done.', closesBlock: true }],
    });
    expect(
      ledger2.remainderAtTurnEnd(
        'tab',
        'Second prose.\n<!-- spoken: Done. -->',
      ),
    ).toEqual({
      blocks: ['Done.'],
      heardAny: true,
    });
  });

  it('skipCurrent with wholeMessage skips later messages of the running turn until a user message_start or settle', () => {
    const ledger = new SpeechStreamLedger();
    const m0 = makeState(
      [
        {
          id: 'm0',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Running backend start. -->' }],
        },
      ],
      'm0',
    );
    ledger.skipCurrent('tab', m0, true, { wholeMessage: true });

    // A later message of the same running backend turn (no user message_start) is also skipped.
    const m1 = makeState(
      [
        {
          id: 'm0',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Running backend start. -->' }],
        },
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Running backend next. -->' }],
        },
      ],
      'm1',
    );
    expect(ledger.pending('tab', m1, true)).toBeNull();

    // Once a user message_start arrives, the subsequent assistant message speaks.
    const m2 = makeState(
      [
        {
          id: 'm0',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Running backend start. -->' }],
        },
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Running backend next. -->' }],
        },
        { id: 'u1', role: 'user' },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: '<!-- spoken: New user reply. -->' }],
        },
      ],
      'm2',
    );
    expect(ledger.pending('tab', m2, true)).toEqual({
      messageId: 'm2',
      chunks: [
        { blockKey: 'm2:0', text: 'New user reply.', closesBlock: true },
      ],
    });

    // Settling (streaming = false) also ends the skipped turn so a new message speaks.
    const ledger2 = new SpeechStreamLedger();
    ledger2.skipCurrent('tab', m0, true, { wholeMessage: true });
    expect(ledger2.pending('tab', m1, true)).toBeNull();
    expect(ledger2.pending('tab', m1, false)).toBeNull();
    const afterSettle = makeState(
      [
        {
          id: 'm0',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Running backend start. -->' }],
        },
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Running backend next. -->' }],
        },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: '<!-- spoken: After settle reply. -->' }],
        },
      ],
      'm2',
    );
    expect(ledger2.pending('tab', afterSettle, true)).toEqual({
      messageId: 'm2',
      chunks: [
        { blockKey: 'm2:0', text: 'After settle reply.', closesBlock: true },
      ],
    });
  });

  it('tracks a current message never listed in messageEventIds and starts a new turn when an old message is gone from state', () => {
    const ledger = new SpeechStreamLedger();
    const first = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: First part. -->' }],
        },
      ],
      'm1',
      ['m1'],
    );
    expect(ledger.pending('tab', first, true)?.chunks).toEqual([
      { blockKey: 'm1:0', text: 'First part.', closesBlock: true },
    ]);

    // Current message m2 is never listed in messageEventIds (stays ['m1']): still part of the running turn.
    const unlistedCurrent = makeState(
      [
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: First part. -->' }],
        },
        {
          id: 'm2',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Unlisted continuation. -->' }],
        },
      ],
      'm2',
      ['m1'],
    );
    expect(ledger.pending('tab', unlistedCurrent, true)).toEqual({
      messageId: 'm2',
      chunks: [
        { blockKey: 'm2:0', text: 'Unlisted continuation.', closesBlock: true },
      ],
    });

    // Old message m2 is gone from messageEventIds while current m3 is listed: starts a new turn.
    const oldGone = makeState(
      [
        {
          id: 'm3',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Fresh turn. -->' }],
        },
      ],
      'm3',
      ['m3'],
    );
    expect(ledger.pending('tab', oldGone, true)).toEqual({
      messageId: 'm3',
      chunks: [{ blockKey: 'm3:0', text: 'Fresh turn.', closesBlock: true }],
    });
  });

  it('allows a new session to take over an unsettled turn without repeating heard sentences', () => {
    const ledger = new SpeechStreamLedger();
    const part1 = singleMessageState([
      { text: '<!-- spoken: Already spoken. Still ' },
    ]);
    // Unsettled turn: skipCurrent consumes what the prior session or pre-voice stream wrote.
    ledger.skipCurrent('tab', part1, true);
    expect(ledger.pending('tab', part1, true)).toBeNull();

    const part2 = singleMessageState([
      { text: '<!-- spoken: Already spoken. Still ' },
      { text: 'continuing live. -->' },
    ]);
    expect(ledger.pending('tab', part2, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'Still continuing live.', closesBlock: true },
      ],
    });
    expect(
      ledger.remainderAtTurnEnd(
        'tab',
        '<!-- spoken: Already spoken. Still continuing live. -->',
      ),
    ).toEqual({ blocks: [], heardAny: true });
  });

  it('speaks a new turn after a settled baseline', () => {
    const ledger = new SpeechStreamLedger();
    const oldTurn = singleMessageState(
      [{ text: '<!-- spoken: Old settled reply. -->' }],
      'm0',
    );
    ledger.skipCurrent('tab', oldTurn, false);

    const newTurn = makeState(
      [
        {
          id: 'm0',
          role: 'assistant',
          events: [{ text: '<!-- spoken: Old settled reply. -->' }],
        },
        {
          id: 'm1',
          role: 'assistant',
          events: [{ text: '<!-- spoken: New turn speaks. -->' }],
        },
      ],
      'm1',
    );
    expect(ledger.pending('tab', newTurn, true)).toEqual({
      messageId: 'm1',
      chunks: [
        { blockKey: 'm1:0', text: 'New turn speaks.', closesBlock: true },
      ],
    });
  });

  it('does not let a quoted open marker at the baseline swallow a later authored block', () => {
    const ledger = new SpeechStreamLedger();
    const baseline = singleMessageState([
      { text: 'Use `<!-- spoken: example` or\n> <!-- spoken: quoted' },
    ]);
    ledger.skipCurrent('tab', baseline, true);

    const after = singleMessageState([
      { text: 'Use `<!-- spoken: example` or\n> <!-- spoken: quoted' },
      { text: '\n<!-- spoken: Authored after quote. -->' },
    ]);
    expect(ledger.pending('tab', after, true)).toEqual({
      messageId: 'm1',
      chunks: [
        {
          blockKey: 'm1:0',
          text: 'Authored after quote.',
          closesBlock: true,
        },
      ],
    });
  });

  it('handles missing or null state safely', () => {
    const ledger = new SpeechStreamLedger();
    expect(ledger.pending('tab', null, true)).toBeNull();
    expect(ledger.pending('tab', undefined, true)).toBeNull();
    expect(ledger.pending('tab', null, false)).toBeNull();
    expect(() => ledger.skipCurrent('tab', null, true)).not.toThrow();
    expect(() =>
      ledger.skipCurrent('tab', undefined, true, { wholeMessage: true }),
    ).not.toThrow();
    expect(
      ledger.pending(
        'tab',
        {
          currentMessageId: null,
          eventsByMessage: new Map(),
        } as unknown as StreamingState,
        true,
      ),
    ).toBeNull();
    expect(ledger.remainderAtTurnEnd('tab', '<!-- spoken: Reply. -->')).toEqual(
      {
        blocks: ['Reply.'],
        heardAny: false,
      },
    );
  });

  it('remainderWithKeysAtTurnEnd keys tracked remainder entries by messageId:ordinal', () => {
    const ledger = new SpeechStreamLedger();
    const state = singleMessageState([
      {
        text: '<!-- spoken: First spoken. Held ',
      },
    ]);
    expect(ledger.pending('tab', state, true)?.chunks).toEqual([
      { blockKey: 'm1:0', text: 'First spoken.', closesBlock: false },
    ]);
    expect(
      ledger.remainderWithKeysAtTurnEnd(
        'tab',
        '<!-- spoken: First spoken. Held tail. -->\n<!-- spoken: Second block. -->',
      ),
    ).toEqual({
      blocks: ['Held tail.', 'Second block.'],
      heardAny: true,
      entries: [
        { blockKey: 'm1:0', text: 'Held tail.' },
        { blockKey: 'm1:1', text: 'Second block.' },
      ],
    });
  });
});
