import { SentenceChunker } from './sentence-chunker';
import {
  authoredSpokenDirectives,
  ignoredSpokenBlock,
  replyExcerpt,
  spokenBlocks,
  toSpokenText,
} from './spoken-text';

describe('toSpokenText', () => {
  it('keeps conversational text and drops code, diffs, tools and raw links', () => {
    const input =
      'I finished the review.\n```ts\nconst secret = 1;\n```\nTool result: 42\n@@ -1 +1 @@\n+const x = 1\n\nSee https://example.com/details for details.';
    const spoken = toSpokenText(input);
    expect(spoken).toContain('I finished the review.');
    expect(spoken).not.toMatch(/secret|Tool|const|https|example/);
  });

  it('filters secret-shaped tokens', () => {
    // Built at runtime so secret scanners do not flag a fake key literal.
    const fakeKey = ['sk', 'live', '1234567890'.repeat(3)].join('_');
    const spoken = toSpokenText(`Done. ${fakeKey} is private.`);
    expect(spoken).toContain('Done.');
    expect(spoken).not.toContain('sk_live_');
  });

  it('keeps markdown bullet content', () => {
    const spoken = toSpokenText('Done.\n- item one\n- item two');
    expect(spoken).toContain('item one');
    expect(spoken).toContain('item two');
  });

  it('removes an unfenced unified diff but keeps adjacent prose', () => {
    const spoken = toSpokenText(
      '<!-- spoken: I fixed it.\ndiff --git a/file.ts b/file.ts\nindex abc123..def456 100644\n--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-old line\n+new line\n\nThe change is ready. -->',
    );
    expect(spoken).toContain('I fixed it.');
    expect(spoken).toContain('The change is ready.');
    expect(spoken).not.toMatch(/diff --git|index|file\.ts|old line|new line/);
  });

  it('speaks the authored Arabic reply and captions its first sentence', () => {
    const body =
      'خلصت المراجعة. المهمة اتنفذت والـ pull request جاهز، ومفيش حاجة منعتني.';
    const written = [
      '### الرسالة كانت المفروض تنتهي بالآتي',
      '- ملخص لكلامك: الـ main agent المفروض ينسّق بس، وأنا في السيشن دي عملت الشغل كله بنفسي ومفيش حاجة منعتني.',
      '- راجع `.ptah/specs/TASK_2026_2451_91e5/screenshots/before/` هنا. https://example.com/x/y',
    ].join('\n');
    const reply = `<!-- spoken: ${body} -->\n${written}`;
    expect(toSpokenText(reply)).toBe(body);
    expect(replyExcerpt(reply)).toBe('خلصت المراجعة.');
    for (const input of [reply, written]) {
      const clean = toSpokenText(input);
      expect(clean).toContain('ومفيش حاجة منعتني');
      expect(clean).not.toMatch(/\.ptah|TASK_|https|See text for the rest/);
      expect(clean).toMatch(/\.$/);
      const chunker = new SentenceChunker();
      expect([...chunker.push(clean), ...chunker.flush()].join(' ')).toBe(
        clean,
      );
    }
  });

  it('keeps even a twelve-sentence spoken block whole across paragraphs', () => {
    const sentences = Array.from(
      { length: 12 },
      (_, i) =>
        `Review ${i} is complete and the team has finished checking the results for every change in this release.`,
    );
    const body = sentences.join(' ');
    expect(body.length).toBeGreaterThan(1200);
    expect(
      toSpokenText(`<!-- spoken: ${sentences.join('\n\n')} --> Written.`),
    ).toBe(body);
  });

  it.each([
    [
      'Written. <!-- other -->\n<!-- \nSpOkEn\n First. Second! Third? --> <!-- spoken: Later. -->',
      'First. Second! Third?',
    ],
    ['<!-- spoken: Before -- after. --> Written.', 'Before -- after.'],
    ['<!-- spoken: -->\nWritten. <!-- spoken: Later. -->', 'Written.'],
    ['<!-- spoken: unfinished\n\nWritten.', ''],
    ['<!-- spoken: unfinished\n\nWritten src/app.ts', ''],
    ['Written. <!-- spoken: unfinished', 'Written.'],
    ['<!-- spoken: unfinished', ''],
    ['<!-- other -->First. <!-- secret --> Next.\n\nDetails.', 'First. Next.'],
    [
      'First paragraph without punctuation\n\nMore.',
      'First paragraph without punctuation',
    ],
    ['## Title\n\n`code`\n\nhttps://example.com\n\nReady.\n\nMore.', 'Ready.'],
    ['First.\n\nSecond.', 'First.'],
  ])('selects speech from %s', (input, expected) => {
    expect(toSpokenText(input)).toBe(expected);
  });

  it.each(['.', '!', '?', '؟', '۔', '…'])(
    'bounds fallback at %s only',
    (end) => {
      const first = 'Complete' + end;
      const long = 'more '.repeat(260).trim();
      expect(toSpokenText(`${first} ${long}.`)).toBe(first);
      expect(toSpokenText(long)).toBe(long);
      expect(toSpokenText(`${long}. And more.`)).toBe(`${long}. And more.`);
    },
  );

  it('treats a list item newline as a boundary', () => {
    expect(toSpokenText('- Finished\n- ' + 'details '.repeat(180))).toBe(
      'Finished.',
    );
  });

  it('bounds status at 180 unless the first sentence needs more room', () => {
    const long = 'running '.repeat(40).trim();
    expect(toSpokenText(`Done. ${long}.`, 'status')).toBe('Done.');
    expect(toSpokenText(`${long}؟ More.`, 'status')).toBe(long + '؟');
    expect(toSpokenText(long, 'status')).toBe(long);
  });

  it('preserves slash-separated words in spoken blocks and fallback prose', () => {
    const prose = 'Read/write and/or نعم/لا 24/7 yes/no.';
    expect(toSpokenText(prose)).toBe(prose);
    expect(toSpokenText('<!-- spoken: ' + prose + ' --> Written.')).toBe(prose);
  });

  it('preserves ordinary words and numbers that use only hex characters', () => {
    const prose = 'defaced acceded effaced 1000000 20261212.';
    expect(toSpokenText(prose)).toBe(prose);
  });

  it.each([
    'https://example.com/x/y',
    'x://host',
    '~/work',
    'C:/work',
    'folder\\item',
    'folder/item.xyz',
    'libs/frontend',
    'www.example.org/foo',
    '"C:\\Program Files\\app\\report.txt"',
    'report.pdf',
    'ab1234567890ghij',
    '/home/user/file.ts',
    './src/a.ts',
    '../file.txt',
    'libs/foo/bar.ts',
    '.ptah/specs/test/',
    'C:\\work\\file.ts',
    'TASK_2026_2451_91e5',
    'd34db33',
    '0123456789abcdef0123456789abcdef01234567',
    'a'.repeat(32),
    '0123456789abcdef'.repeat(2),
    '12345678-1234-abcd-1234-0123456789ab',
    'z9'.repeat(19),
    '`doSomething()`',
  ])('drops %s from authored speech', (token) => {
    expect(toSpokenText(`<!-- spoken: Checked ${token}. Ready! -->`)).toBe(
      'Checked. Ready!',
    );
  });

  it('prefers a real spoken directive outside a fence over a decoy inside it', () => {
    const input =
      '```\nExample: <!-- spoken: decoy --> stays as documentation.\n```\n<!-- spoken: real one -->';
    expect(toSpokenText(input)).toBe('real one');
  });

  it('falls back to a spoken directive inside a fence when it is the only one', () => {
    const input = '```\n<!-- spoken: Checked `doSomething()`. Ready! -->\n```';
    expect(toSpokenText(input)).toBe('Checked. Ready!');
  });

  it('never lets a literal comment opener inside a fence consume a real directive outside it (PtahCode review: literal comment opener consumes the real directive)', () => {
    const input = [
      'Written explanation.',
      '~~~',
      '<!-- spoken: literal example text in the docs',
      '~~~',
      '<!-- spoken: actual directive -->',
    ].join('\n');
    expect(toSpokenText(input)).toBe('actual directive');
  });

  it('never speaks an incomplete fenced example with no closer anywhere, even as the only candidate (codex review: incomplete fenced example becomes TTS fallback)', () => {
    const input = 'Ready.\n~~~\n<!-- spoken: password is hunter2!\n~~~';
    const spoken = toSpokenText(input);
    expect(spoken).not.toContain('hunter2');
  });

  it('never lets a later quoted-code credential override an earlier benign fenced fallback (PtahCode review: quoted code can override the spoken reply and reach cloud TTS)', () => {
    const input = [
      '> ```',
      '> <!-- spoken: benign narration -->',
      '> ```',
      'Written explanation.',
      '> ```',
      '> <!-- spoken: password is hunter2! -->',
      '> ```',
    ].join('\n');
    const spoken = toSpokenText(input);
    expect(spoken).toBe('benign narration');
    expect(spoken).not.toContain('hunter2');
  });

  it('drops standalone links, declarations and dangling multiline comments', () => {
    expect(
      toSpokenText(
        'Done. https://example.org/info.\nconst secret = 123;\n<!--\nspoken: hidden',
      ),
    ).toBe('Done.');
  });

  it('pauses at headings and items, keeps callout prose and drops unfinished fences', () => {
    expect(
      toSpokenText(
        '## Review\n- **Passed**\n> [!NOTE]\n> _All_ *clear*.\n```ts\nconst value = 3;\n\nhidden',
      ),
    ).toBe('Review. Passed. All clear.');
  });
});

describe('toSpokenText Markdown normalization (R-P1-4)', () => {
  it('reads unordered and ordered list items without their markers', () => {
    const spoken = toSpokenText(
      [
        'Status:',
        '- Running: the comparison of Grok and Kimi',
        '* [x] Checked item',
        '1. First step',
        '2) Second step',
      ].join('\n'),
    );
    expect(spoken).toBe(
      'Status: Running: the comparison of Grok and Kimi. Checked item. First step. Second step.',
    );
  });

  it('drops tables from spoken blocks', () => {
    const spoken = toSpokenText(
      [
        '<!-- spoken: Results:',
        '',
        '| Agent | Result |',
        '| :--- | ---: |',
        '| Grok | passed |',
        '| Kimi | |',
        '',
        'All set. -->',
      ].join('\n'),
    );
    expect(spoken).toBe('Results: All set.');
    expect(spoken).not.toMatch(/\||---/);
  });

  it('keeps link labels and drops destinations', () => {
    const spoken = toSpokenText(
      [
        'Read [the report](https://example.com/report.md) and ![diagram](./d.png).',
        'See [docs][ref].',
        'Open <https://example.com> for details.',
        '',
        '[ref]: https://example.com/docs',
      ].join('\n'),
    );
    expect(spoken).toBe(
      'Read the report and diagram. See docs. Open for details.',
    );
    expect(spoken).not.toMatch(/example|https|\.png|\[|\]|<|>/);
  });

  it('drops quote markers and horizontal rules', () => {
    expect(
      toSpokenText(['> Quoted note.', '---', 'After the rule.'].join('\n')),
    ).toBe('Quoted note. After the rule.');
  });

  it('leaves Markdown inside code blocks and diffs out of speech', () => {
    const spoken = toSpokenText(
      [
        '<!-- spoken: Here it is.',
        '```md',
        '| a | b |',
        '|---|---|',
        '- item',
        '```',
        '@@ -1 +1 @@',
        '-- old',
        '+- new',
        '',
        'Done. -->',
      ].join('\n'),
    );
    expect(spoken).toBe('Here it is. Done.');
  });
});

describe('toSpokenText bookkeeping filter (R-P1-5)', () => {
  it('drops budget-pause and pause-record sentences and keeps the outcome', () => {
    expect(
      toSpokenText(
        'Both investigators finished. The budget monitor paused them. I marked the pause records dismissed. Grok found two regressions.',
      ),
    ).toBe('Both investigators finished. Grok found two regressions.');
  });

  it('removes a bookkeeping clause beside a useful outcome in one sentence', () => {
    expect(
      toSpokenText(
        'The budget monitor paused them, but both reports are complete.',
      ),
    ).toBe('Both reports are complete.');
    expect(
      toSpokenText(
        'Grok finished the comparison and I marked the pause records dismissed.',
      ),
    ).toBe('Grok finished the comparison.');
  });

  it('keeps an actionable budget blocker', () => {
    const text = 'Kimi was paused by the budget; raise the limit to continue.';
    expect(toSpokenText(text)).toBe(text);
  });

  it('keeps ordinary mentions of a budget or a pause', () => {
    const text =
      'The budget for this run is five dollars. The work paused for review.';
    expect(toSpokenText(text)).toBe(text);
  });

  it('returns nothing when only bookkeeping remains', () => {
    expect(toSpokenText('Marked pause records dismissed.', 'status')).toBe('');
    expect(toSpokenText('Budget monitor completed.', 'status')).toBe('');
  });

  it('filters bookkeeping list items without losing outcomes', () => {
    expect(
      toSpokenText(
        [
          '- Budget pause recorded',
          '- Pause record dismissed',
          '- Grok done',
          '- Kimi done',
          '- Report ready',
          '- Tests pass',
        ].join('\n'),
      ),
    ).toBe('Grok done. Kimi done. Report ready. Tests pass.');
  });

  it('applies to the reply excerpt caption too', () => {
    expect(
      replyExcerpt(
        'The budget monitor paused them. Both reports are complete.',
      ),
    ).toBe('Both reports are complete.');
  });
});

describe('replyExcerpt', () => {
  it('keeps only the first prose sentence of a reply', () => {
    expect(
      replyExcerpt('The change is ready. Review it.\n```ts\nconst a = 1;\n```'),
    ).toBe('The change is ready.');
  });

  it('truncates a long sentence with an ellipsis', () => {
    const excerpt = replyExcerpt('word '.repeat(80));
    expect(excerpt.length).toBeLessThanOrEqual(160);
    expect(excerpt.endsWith('…')).toBe(true);
  });

  it('returns nothing for a reply without prose', () => {
    expect(replyExcerpt('```ts\nconst a = 1;\n```')).toBe('');
  });
});

describe('replyExcerpt with an opening and a closing block', () => {
  it('sums up the reply by its result', () => {
    expect(
      replyExcerpt(
        '<!-- spoken: I will check. -->\nx\n<!-- spoken: It passed. -->',
      ),
    ).toBe('It passed.');
  });
});

describe('spokenBlocks', () => {
  it('returns every complete block in order', () => {
    expect(
      spokenBlocks(
        '<!-- spoken: I will check. -->\nwork\n<!-- spoken: It passed. -->\ndone',
      ),
    ).toEqual(['I will check.', 'It passed.']);
  });

  it('skips an unclosed block', () => {
    expect(
      spokenBlocks('<!-- spoken: One. --> x <!-- spoken: Two and'),
    ).toEqual(['One.']);
    expect(spokenBlocks('<!-- spoken: Only half')).toEqual([]);
  });

  it('keeps the safety rules for each block', () => {
    // Built at runtime so secret scanners do not flag a fake key literal.
    const fakeKey = ['sk', 'live', '1234567890'.repeat(3)].join('_');
    const blocks = spokenBlocks(
      `<!-- spoken: Open libs/app/src/main.ts. -->\nx\n<!-- spoken: Key ${fakeKey} is private. -->`,
    );
    expect(blocks.join(' ')).not.toContain('libs/app');
    expect(blocks.join(' ')).not.toContain('sk_live_');
  });

  it('ignores a fenced decoy when a real block exists and, on request, always', () => {
    const text = '```\n<!-- spoken: Decoy. -->\n```\n<!-- spoken: Real. -->';
    expect(spokenBlocks(text)).toEqual(['Real.']);
    const onlyFenced = '```\n<!-- spoken: Decoy. -->\n```';
    expect(spokenBlocks(onlyFenced)).toEqual(['Decoy.']);
    expect(spokenBlocks(onlyFenced, { fencedFallback: false })).toEqual([]);
  });

  it('keeps toSpokenText on the first block', () => {
    expect(
      toSpokenText('<!-- spoken: First. --> x <!-- spoken: Second. -->'),
    ).toBe('First.');
  });
});

describe('authored spoken blocks only (a quoted marker is never a block)', () => {
  const QUOTES: Array<[string, string]> = [
    [
      'inline code',
      'Write it as `<!-- spoken: Quoted inline. -->` in replies.',
    ],
    ['a fenced code block', '```html\n<!-- spoken: Quoted fence. -->\n```'],
    ['a blockquote', '> <!-- spoken: Quoted blockquote. -->'],
    ['prose', 'The format is <!-- spoken: Quoted prose. --> before the text.'],
  ];

  it.each(QUOTES)(
    'keeps the authored block when %s quotes a marker later',
    (_, quote) => {
      const reply = `<!-- spoken: The build passed. -->\n\nThe written reply.\n\n${quote}`;
      expect(spokenBlocks(reply)).toEqual(['The build passed.']);
      expect(spokenBlocks(reply, { fencedFallback: false })).toEqual([
        'The build passed.',
      ]);
      expect(replyExcerpt(reply)).toBe('The build passed.');
      expect(toSpokenText(reply)).toBe('The build passed.');
    },
  );

  it.each(QUOTES)(
    'keeps the closing block as the last one when %s quotes a marker after it',
    (_, quote) => {
      const reply = `<!-- spoken: I will check. -->\nChecking.\n\n<!-- spoken: The build passed. -->\nDone.\n\n${quote}`;
      expect(spokenBlocks(reply)).toEqual([
        'I will check.',
        'The build passed.',
      ]);
      expect(replyExcerpt(reply)).toBe('The build passed.');
    },
  );

  it.each(QUOTES.filter(([where]) => where !== 'a fenced code block'))(
    'gives no spoken block for a reply whose only marker is quoted in %s',
    (_, quote) => {
      const reply = `The written reply.\n\n${quote}`;
      expect(spokenBlocks(reply)).toEqual([]);
      expect(spokenBlocks(reply, { fencedFallback: false })).toEqual([]);
      expect(replyExcerpt(reply)).not.toContain('Quoted');
      expect(toSpokenText(reply)).not.toContain('Quoted');
    },
  );

  it('keeps the fenced fallback only for a reply whose sole marker is fenced', () => {
    const fenced = 'Example:\n```html\n<!-- spoken: Quoted fence. -->\n```';
    expect(spokenBlocks(fenced)).toEqual(['Quoted fence.']);
    expect(spokenBlocks(fenced, { fencedFallback: false })).toEqual([]);
    const mixed = `${fenced}\n\nSee \`<!-- spoken: Quoted inline. -->\`.`;
    expect(spokenBlocks(mixed)).toEqual([]);
  });

  it('never lets a quoted opener without a closer swallow the authored block after it', () => {
    const reply =
      'Each block starts with `<!-- spoken` and ends later.\n<!-- spoken: The real answer. -->';
    expect(spokenBlocks(reply)).toEqual(['The real answer.']);
    expect(toSpokenText(reply)).toBe('The real answer.');
  });

  it('never lets an inline code span cross a line that starts with a comment', () => {
    // A line-start HTML comment ends the paragraph in Markdown, so the
    // backtick before it is a literal and the block on that line is authored.
    expect(
      spokenBlocks('See `the\n<!-- spoken: Spoken. -->` format.\n\nDone.'),
    ).toEqual(['Spoken.']);
    expect(spokenBlocks('See `the\nformat <!-- spoken: Quoted. -->`.')).toEqual(
      [],
    );
  });

  it('accepts an indented block and blocks chained on one line', () => {
    expect(spokenBlocks('Intro.\n   <!-- spoken: Indented. -->')).toEqual([
      'Indented.',
    ]);
    expect(
      spokenBlocks(
        '<!-- spoken: First plan. --> <!-- spoken: Second plan. -->',
      ),
    ).toEqual(['First plan.', 'Second plan.']);
    expect(spokenBlocks('Intro.\n    <!-- spoken: Code indent. -->')).toEqual(
      [],
    );
  });

  it('reports an authored block still open at the tail, never a quoted one', () => {
    const open = authoredSpokenDirectives('Intro.\n<!-- spoken: I will', {
      allowUnboundedTail: true,
    });
    expect(open).toHaveLength(1);
    expect(open[0]?.complete).toBe(false);
    expect(
      authoredSpokenDirectives('The format is <!-- spoken: I will', {
        allowUnboundedTail: true,
      }),
    ).toEqual([]);
  });
});

describe('authored spoken blocks in a long code-heavy reply', () => {
  it('finds the closing block of a 150 KB reply with many inline code spans quickly', () => {
    const lines: string[] = [];
    for (let i = 0; lines.join('\n').length < 150_000; i++) {
      lines.push(
        `Step ${i}: call \`run(${i})\` then check \`result.ok\` and move on.`,
      );
      if (i % 40 === 0) lines.push('```ts', `const step = ${i};`, '```');
      if (i % 100 === 0) lines.push('Press the ` key to continue.');
    }
    const reply = `${lines.join('\n')}\n\n<!-- spoken: All checks passed. -->`;
    expect(reply.length).toBeGreaterThan(150_000);
    const started = performance.now();
    const blocks = spokenBlocks(reply);
    const elapsed = performance.now() - started;
    console.info(
      `authored blocks of ${reply.length} chars: ${elapsed.toFixed(1)} ms`,
    );
    expect(blocks).toEqual(['All checks passed.']);
    // Loose so a slow runner passes; the quadratic version took seconds.
    expect(elapsed).toBeLessThan(200);
  });
});

describe('a stray backtick before an authored block', () => {
  it('never pairs with a backtick inside the block on the next line', () => {
    const reply = 'Press the ` key.\n<!-- spoken: Run `npm test`. -->';
    expect(spokenBlocks(reply)).toEqual(['Run.']);
    expect(replyExcerpt(reply)).toBe('Run.');
  });

  it('still treats a comment inside a code span on one line as a quote', () => {
    const reply = 'Press the `<!-- spoken: Run tests. -->` key.\n\nDone.';
    expect(spokenBlocks(reply)).toEqual([]);
    expect(
      spokenBlocks('Intro.\n<!-- spoken: Real. --> `<!-- spoken: Quoted. -->`'),
    ).toEqual(['Real.']);
  });
});

describe('ignoredSpokenBlock', () => {
  it('finds a block that follows prose on its line', () => {
    const text =
      '<!-- spoken: Opening. -->\nRan it.\nAll checks passed. <!-- spoken: The build is green. -->';
    expect(spokenBlocks(text)).toEqual(['Opening.']);
    expect(ignoredSpokenBlock(text)).toBe('The build is green.');
  });

  it('finds nothing when every block starts its own line', () => {
    expect(
      ignoredSpokenBlock(
        '<!-- spoken: Opening. -->\nRan it.\n\n<!-- spoken: The build is green. -->',
      ),
    ).toBe('');
  });

  it('prefers a valid closing block over a quoted example before it', () => {
    const text =
      '<!-- spoken: Opening. -->\nUse the form Example: <!-- spoken: Example. --> in a reply.\n\n<!-- spoken: The build passed. -->';
    expect(spokenBlocks(text)).toEqual(['Opening.', 'The build passed.']);
    expect(ignoredSpokenBlock(text)).toBe('');
  });

  it.each([
    [
      'prose inside a blockquote',
      '> Write <!-- spoken: Example. --> like this',
    ],
    ['inline code', 'Write `<!-- spoken: Example. -->` like this.'],
    ['a blockquote', '> <!-- spoken: Example. -->'],
    ['a fence', 'Example:\n```\n<!-- spoken: Example. -->\n```'],
    ['an unclosed block', 'Done. <!-- spoken: Example never closes'],
    ['plain text', 'Nothing here.'],
  ])('ignores a block in %s', (_name, text) => {
    expect(ignoredSpokenBlock(text)).toBe('');
  });
});
