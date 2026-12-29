import 'reflect-metadata';

// The agent-sdk barrel reaches the workspace-intelligence barrel, whose
// `import.meta.url` ts-jest cannot parse.
jest.mock('@ptah-extension/workspace-intelligence', () => ({}));

import { PROVIDER_HISTORY_GAP } from '@ptah-extension/agent-sdk';
import type { CarryOverTranscript } from './chat-carry-over-transcript';
import { mergeVisibleTurns } from './chat-carry-over-visible-turns';

type Said = readonly [who: 'u' | 'a', text: string];

const visible = (...said: Said[]) =>
  said.map(([who, text]) => ({
    role: who === 'u' ? ('user' as const) : ('assistant' as const),
    text,
  }));
const host = (...said: Said[]): CarryOverTranscript => ({
  turns: visible(...said).map((turn) => ({
    ...turn,
    compactionSummary: false,
  })),
  windowCoversWholeHistory: true,
  startsAtCompactionSummary: false,
});
const texts = (transcript: CarryOverTranscript) =>
  transcript.turns.map((turn) => turn.text);

describe('mergeVisibleTurns', () => {
  const FIRST: Said[] = [
    ['u', 'Fix the parser'],
    ['a', 'Fixed it.'],
  ];

  it.each<[string, Said[], Said[]]>([
    ['the same turns', FIRST, FIRST],
    [
      'host-only lines, other whitespace and merged messages',
      [
        ['u', '[image omitted]\n\nFix  the\r\nparser'],
        ['a', 'Let me look.\n\n[tool: Bash]\n\nFixed\nit.'],
        ['u', 'Thanks\n\nNow the lexer'],
        ['a', 'Done.'],
      ],
      [
        ['u', 'Fix the\nparser'],
        ['a', 'Let me look.'],
        ['a', 'Fixed it.'],
        ['u', 'Thanks'],
        ['u', 'Now the lexer'],
        ['a', 'Done.'],
      ],
    ],
    [
      'a tab that shows only the newest turns',
      [...FIRST, ['u', 'Next'], ['a', 'Yes']],
      [
        ['u', 'Next'],
        ['a', 'Yes'],
      ],
    ],
    [
      'an older answer worded differently',
      [...FIRST, ['u', 'Next'], ['a', 'Yes']],
      [
        ['u', 'Fix the parser'],
        ['a', 'I fixed it'],
        ['u', 'Next'],
        ['a', 'Yes'],
      ],
    ],
    [
      'repeated texts that are all there',
      [
        ['u', 'continue'],
        ['a', 'One'],
        ['u', 'continue'],
        ['a', 'Two'],
      ],
      [
        ['u', 'continue'],
        ['a', 'One'],
        ['u', 'continue'],
        ['a', 'Two'],
      ],
    ],
    ['no visible turns', FIRST, []],
    [
      'an older answer in two host messages, one of them only its start',
      [
        ['u', 'Go'],
        ['a', 'Step 1.'],
        ['a', 'Step 2.'],
        ['u', 'Next'],
        ['a', 'Yes'],
      ],
      [
        ['u', 'Go'],
        ['a', 'Step 1. Step 2.'],
        ['u', 'Next'],
        ['a', 'Yes'],
      ],
    ],
  ])('changes nothing for a complete host: %s', (_label, read, shown) => {
    const transcript = host(...read);
    expect(mergeVisibleTurns(transcript, visible(...shown))).toBe(transcript);
  });

  it('changes nothing without visibleTurns', () => {
    const transcript = host(...FIRST);
    expect(mergeVisibleTurns(transcript, undefined)).toBe(transcript);
  });

  it.each<[string, Said[], Said[], string[]]>([
    [
      'the last exchange',
      FIRST,
      [...FIRST, ['u', 'Next'], ['a', 'Yes']],
      ['Fix the parser', 'Fixed it.', 'Next', 'Yes'],
    ],
    [
      'the rest of an older answer the host holds only the start of',
      [
        ['u', 'Go'],
        ['a', 'Step 1.\n\n[tool: Bash]'],
        ['u', 'Next'],
        ['a', 'Yes'],
      ],
      [
        ['u', 'Go'],
        ['a', 'Step 1. Step 2 is long.'],
        ['u', 'Next'],
        ['a', 'Yes'],
      ],
      [
        'Go',
        'Step 1.\n\n[tool: Bash]',
        'Step 1. Step 2 is long.',
        'Next',
        'Yes',
      ],
    ],
    [
      'the last answer only',
      [['u', 'Fix the parser']],
      FIRST,
      ['Fix the parser', 'Fixed it.'],
    ],
    [
      'everything the tab shows (no anchor)',
      FIRST,
      [
        ['u', 'Other'],
        ['a', 'Fixed it.'],
      ],
      ['Fix the parser', 'Fixed it.', 'Other', 'Fixed it.'],
    ],
    [
      'the newest of repeated texts',
      [
        ['u', 'continue'],
        ['a', 'One'],
      ],
      [
        ['u', 'continue'],
        ['a', 'One'],
        ['u', 'continue'],
        ['a', 'Two'],
        ['u', 'continue'],
      ],
      ['continue', 'One', 'continue', 'Two', 'continue'],
    ],
    [
      'a repeated text without an answer to tell it apart',
      [['u', 'continue']],
      [
        ['u', 'continue'],
        ['u', 'continue'],
      ],
      ['continue', 'continue'],
    ],
    [
      'an exchange in the middle',
      [...FIRST, ['u', 'Newest'], ['a', 'Done.']],
      [
        ...FIRST,
        ['u', 'Middle'],
        ['a', 'Halfway'],
        ['u', 'Newest'],
        ['a', 'Done.'],
      ],
      ['Fix the parser', 'Fixed it.', 'Middle', 'Halfway', 'Newest', 'Done.'],
    ],
    [
      'everything before a read that starts with a gap',
      [
        ['u', 'Newest'],
        ['a', 'Done.'],
      ],
      [...FIRST, ['u', 'Newest'], ['a', 'Done.']],
      ['Fix the parser', 'Fixed it.', 'Newest', 'Done.'],
    ],
    [
      'a repeated text in the middle',
      [
        ['u', 'continue'],
        ['a', 'One'],
        ['u', 'continue'],
        ['a', 'Three'],
      ],
      [
        ['u', 'continue'],
        ['a', 'One'],
        ['u', 'continue'],
        ['a', 'Two'],
        ['u', 'continue'],
        ['a', 'Three'],
      ],
      ['continue', 'One', 'continue', 'Two', 'continue', 'Three'],
    ],
    [
      'a short text that is only part of a longer host line',
      [
        ['u', 'is it ok now'],
        ['a', 'Yes'],
      ],
      [
        ['u', 'is it ok now'],
        ['a', 'Yes'],
        ['u', 'ok'],
      ],
      ['is it ok now', 'Yes', 'ok'],
    ],
  ])('puts back %s and is not complete', (_label, read, shown, expected) => {
    const merged = mergeVisibleTurns(host(...read), visible(...shown));
    expect(texts(merged)).toEqual(expected);
    expect(merged.windowCoversWholeHistory).toBe(false);
  });

  it('keeps the host order when the missing turn belongs inside one host turn', () => {
    const read = host(
      ['u', 'Go'],
      ['a', 'One\n\nTwo'],
      ['u', 'Newest'],
      ['a', 'Done.'],
    );
    const merged = mergeVisibleTurns(
      read,
      visible(
        ['u', 'Go'],
        ['a', 'One'],
        ['u', 'Stop'],
        ['a', 'Two'],
        ['u', 'Newest'],
        ['a', 'Done.'],
      ),
    );
    expect(merged).toEqual({ ...read, windowCoversWholeHistory: false });
  });

  it('matches turns that still hold the blocks the tab hides', () => {
    const reminder = '\n\n<system-reminder>\nTab context\n</system-reminder>';
    const read = host(
      ['u', `Fix the parser${reminder}`],
      [
        'a',
        '<!-- spoken: I will fix it. -->\nFixed it.\n<!-- spoken: Done. -->',
      ],
      ['u', `Now the lexer${reminder}`],
      ['a', 'Done.'],
    );
    const shown = visible(...FIRST, ['u', 'Now the lexer'], ['a', 'Done.']);
    expect(mergeVisibleTurns(read, shown)).toBe(read);
    // Only the turn that is really missing is added.
    const merged = mergeVisibleTurns(read, [
      ...shown,
      ...visible(['u', 'Newest']),
    ]);
    expect(merged.turns).toHaveLength(5);
    expect(texts(merged).at(-1)).toBe('Newest');
  });

  it("never carries Pi's own notices as words of the assistant", () => {
    const read = host(...FIRST);
    const shown = visible(
      ['a', 'Earlier messages were omitted from this view.'],
      ...FIRST,
      ['a', 'The last saved entry was damaged and is not shown.'],
    );
    expect(mergeVisibleTurns(read, shown)).toBe(read);
  });

  it('never carries the gap notice as words of the assistant', () => {
    const merged = mergeVisibleTurns(
      host(...FIRST),
      visible(
        ...FIRST,
        ['a', PROVIDER_HISTORY_GAP.text],
        ['u', 'Next'],
        ['a', `Yes${PROVIDER_HISTORY_GAP.text}`],
      ),
    );
    expect(texts(merged)).toEqual([
      'Fix the parser',
      'Fixed it.',
      'Next',
      'Yes',
    ]);
  });

  it('stays fast at the bounds of both sides', () => {
    const answer = (n: number) => `Answer ${n} ${'word '.repeat(8_000)}`;
    const said: Said[] = Array.from(
      { length: 200 },
      (_, n) =>
        [
          ['u', 'continue'],
          ['a', answer(n)],
        ] as Said[],
    ).flat();
    const older: Said[] = Array.from(
      { length: 200 },
      (_, n) =>
        [
          ['u', 'continue'],
          ['a', answer(n + 1_000)],
        ] as Said[],
    ).flat();
    const started = performance.now();
    const merged = mergeVisibleTurns(
      host(...older, ...said.slice(0, -2)),
      visible(...said),
    );
    const elapsed = performance.now() - started;
    expect(merged.turns).toHaveLength(800);
    expect(elapsed).toBeLessThan(5_000);
  });
});
