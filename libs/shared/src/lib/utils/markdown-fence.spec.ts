import { isInsideFence } from './markdown-fence';

describe('isInsideFence', () => {
  it('returns false for an index with no fence at all', () => {
    const text = 'plain <!-- spoken --> prose';
    expect(isInsideFence(text, text.indexOf('<!--'))).toBe(false);
  });

  it('returns false for an index outside a fence when one is present', () => {
    const text = '```\ncode\n```\n<!-- spoken -->';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(false);
  });

  it('returns true for an index inside a ``` fence', () => {
    const text = '```\n<!-- spoken -->\n```';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(true);
  });

  it('returns true for an index inside a ~~~ fence', () => {
    const text = '~~~\n<!-- spoken -->\n~~~';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(true);
  });

  it('returns true for an index inside an unterminated fence open to the end of the string', () => {
    const text = '```\n<!-- spoken -->';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(true);
  });

  it('ignores a fence-length run of tildes that is part of a line, not a fence line on its own', () => {
    const text = [
      '~~~js',
      'const delimiter = "~~~";',
      '<!-- spoken: decoy -->',
      '~~~',
      '<!-- spoken: real -->',
    ].join('\n');
    expect(isInsideFence(text, text.indexOf('decoy'))).toBe(true);
    expect(isInsideFence(text, text.indexOf('real'))).toBe(false);
  });

  it('requires the closing run to be at least as long as the opener, consuming it fully', () => {
    const text = '~~~\ncode\n~~~~~~\n<!-- spoken -->';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(false);
  });

  it('treats a backtick fence info string containing a backtick as not a fence opener', () => {
    const text = '```has ` backtick\n<!-- spoken -->\n```';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(false);
  });

  it('does not close on a shorter run than the opener', () => {
    const text = '~~~~\ncode\n~~~\n<!-- spoken -->\n~~~~';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(true);
  });

  it('classifies a decoy and a real marker correctly across CRLF line endings', () => {
    const text =
      '~~~\r\n<!-- spoken: decoy -->\r\n~~~\r\n<!-- spoken: real -->';
    expect(isInsideFence(text, text.indexOf('decoy'))).toBe(true);
    expect(isInsideFence(text, text.indexOf('real'))).toBe(false);
  });

  it('recognizes a fence quoted inside a blockquote', () => {
    const text = '> ~~~\n> <!-- spoken: decoy -->\n> ~~~\n<!-- spoken: real -->';
    expect(isInsideFence(text, text.indexOf('decoy'))).toBe(true);
    expect(isInsideFence(text, text.indexOf('real'))).toBe(false);
  });

  it('does not close a blockquoted fence with a line outside the blockquote', () => {
    const text = '> ~~~\n> <!-- spoken -->\n~~~';
    expect(isInsideFence(text, text.indexOf('<!-- spoken'))).toBe(true);
  });

  it('does not count a leading tab as indentation within the 0-3 column fence budget (CodeRabbit review)', () => {
    const text =
      '\t~~~\n\n<!-- spoken: Actual. -->\n~~~\n<!-- spoken: Decoy. -->\n~~~';
    expect(isInsideFence(text, text.indexOf('Actual'))).toBe(false);
    expect(isInsideFence(text, text.indexOf('Decoy'))).toBe(true);
  });
});
