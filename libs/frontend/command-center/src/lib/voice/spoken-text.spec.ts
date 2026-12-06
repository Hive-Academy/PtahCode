import { replyExcerpt, toSpokenText } from './spoken-text';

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
      'I fixed it.\ndiff --git a/file.ts b/file.ts\nindex abc123..def456 100644\n--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-old line\n+new line\n\nThe change is ready.',
    );
    expect(spoken).toContain('I fixed it.');
    expect(spoken).toContain('The change is ready.');
    expect(spoken).not.toMatch(/diff --git|index|file\.ts|old line|new line/);
  });

  it('caps replies at four sentences and 600 characters with a cue', () => {
    expect(toSpokenText('One. Two. Three. Four. Five.')).toBe(
      'One. Two. Three. Four. See text for the rest',
    );
    const long = toSpokenText('word '.repeat(200));
    expect(long.length).toBeLessThanOrEqual(600);
    expect(long).toContain('See text for the rest');
  });

  it('caps status at 180 characters', () => {
    const spoken = toSpokenText('running '.repeat(100), 'status');
    expect(spoken.length).toBeLessThanOrEqual(180);
    expect(spoken).toContain('See text for the rest');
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

  it('reads table rows as header and cell pairs and drops the separator', () => {
    const spoken = toSpokenText(
      [
        'Results:',
        '',
        '| Agent | Result |',
        '| :--- | ---: |',
        '| Grok | passed |',
        '| Kimi | |',
        '',
        'All set.',
      ].join('\n'),
    );
    expect(spoken).toBe(
      'Results: Agent: Grok, Result: passed. Agent: Kimi. All set.',
    );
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
      toSpokenText(
        ['> Quoted note.', '', '---', '', 'After the rule.'].join('\n'),
      ),
    ).toBe('Quoted note. After the rule.');
  });

  it('leaves Markdown inside code blocks and diffs out of speech', () => {
    const spoken = toSpokenText(
      [
        'Here it is.',
        '```md',
        '| a | b |',
        '|---|---|',
        '- item',
        '```',
        '@@ -1 +1 @@',
        '-- old',
        '+- new',
        '',
        'Done.',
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

  it('filters bookkeeping list items before the four-sentence cap', () => {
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
