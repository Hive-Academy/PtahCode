import { scanSpokenDirectives } from './spoken-directive-scanner';

describe('scanSpokenDirectives', () => {
  it('matches a plain unfenced directive', () => {
    const text = '<!-- spoken: hello -->Body';
    expect(scanSpokenDirectives(text, { allowUnboundedTail: false })).toEqual([
      { start: 0, end: 22, content: 'hello ', fenced: false, complete: true },
    ]);
  });

  it('lets an unfenced opener match through a fence nested inside its own content', () => {
    const text = '<!-- spoken: Here it is.\n```\ncode\n```\nDone. -->';
    const matches = scanSpokenDirectives(text, { allowUnboundedTail: false });
    expect(matches).toHaveLength(1);
    expect(matches[0].fenced).toBe(false);
    expect(matches[0].complete).toBe(true);
    expect(matches[0].content).toContain('```');
    expect(matches[0].end).toBe(text.length);
  });

  it('matches a fenced opener with its own closer inside the same fence', () => {
    const text = '```\n<!-- spoken: decoy -->\n```';
    const matches = scanSpokenDirectives(text, { allowUnboundedTail: false });
    expect(matches).toEqual([
      { start: 4, end: 26, content: 'decoy ', fenced: true, complete: true },
    ]);
  });

  it('bounds a fenced opener with no closer inside its fence to the fence end, then finds a later directive fresh', () => {
    const text = [
      'Written explanation.',
      '~~~',
      '<!-- spoken: literal example text in the docs',
      '~~~',
      '<!-- spoken: actual directive -->',
    ].join('\n');
    const matches = scanSpokenDirectives(text, { allowUnboundedTail: false });
    expect(matches).toHaveLength(2);
    expect(matches[0].fenced).toBe(true);
    expect(matches[0].complete).toBe(false);
    expect(matches[0].content).not.toContain('actual directive');
    expect(matches[1].fenced).toBe(false);
    expect(matches[1].complete).toBe(true);
    expect(matches[1].content.trim()).toBe('actual directive');
  });

  it('marks a fenced opener with no closer anywhere in the text as incomplete, not just bounded (codex review: incomplete fenced example becomes TTS fallback)', () => {
    const text = 'Ready.\n~~~\n<!-- spoken: password is hunter2!\n~~~';
    const matches = scanSpokenDirectives(text, { allowUnboundedTail: false });
    expect(matches).toHaveLength(1);
    expect(matches[0].fenced).toBe(true);
    expect(matches[0].complete).toBe(false);
  });

  it('yields no match for a dangling unfenced opener without allowUnboundedTail', () => {
    const text = 'Done.\n<!--\nspoken: hidden';
    expect(scanSpokenDirectives(text, { allowUnboundedTail: false })).toEqual([]);
  });

  it('falls back to the end of text for a dangling unfenced opener with allowUnboundedTail', () => {
    const text = 'Done.\n<!--\nspoken: hidden';
    const matches = scanSpokenDirectives(text, { allowUnboundedTail: true });
    expect(matches).toHaveLength(1);
    expect(matches[0].end).toBe(text.length);
    expect(matches[0].fenced).toBe(false);
    expect(matches[0].complete).toBe(false);
  });
});
