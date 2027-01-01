import { SpokenBlockStreamFilter } from './spoken-block-stream-filter';

describe('SpokenBlockStreamFilter', () => {
  it.each([
    '<!-- spoken: secret\n\nsecond paragraph -->',
    '<!--SpOkEn: secret -->',
    '<!--' + ' '.repeat(80) + '\n\nspoken: secret -->',
  ])('holds the entire directive at every split of %s', (block) => {
    const stream = new SpokenBlockStreamFilter();
    const before = 'Visible.\n';
    for (let i = 0; i <= block.length; i++) {
      expect(stream.filter(before + block.slice(0, i))).toBe(before);
    }
    expect(stream.filter(before + block + '\nNext')).toBe('Visible.\n\nNext');
  });

  it('holds a chained opener after a complete authored block', () => {
    const stream = new SpokenBlockStreamFilter();
    const first = '<!-- spoken: first -->\t';
    const second = '<!-- spoken: second -->';
    for (let i = 1; i <= second.length; i++) {
      expect(stream.filter(first + second.slice(0, i))).toBe('\t');
    }
    expect(stream.finish(first + second + '\nAnswer')).toBe('Answer');
  });

  it.each([
    'Show <!-- spoken: quote -->',
    '> <!-- spoken: quote -->',
    '    <!-- spoken: indented -->',
    '`<!-- spoken: inline -->`',
    '```html\n\n<!-- spoken: example -->\n\n```',
    '~~~\n<!-- spoken: example -->\n~~~',
  ])('keeps the example at every split of %s', (text) => {
    const stream = new SpokenBlockStreamFilter();
    for (let i = 1; i <= text.length; i++) {
      const frame = text.slice(0, i);
      expect(stream.filter(frame)).toBe(frame);
    }
    expect(stream.finish(text)).toBe(text);
    expect(stream.finish(text + '\n<!-- spoken: hidden -->')).toBe(text + '\n');
  });

  it('releases a failed prefix immediately and a literal prefix at the end', () => {
    const stream = new SpokenBlockStreamFilter();
    expect(stream.filter('Text\n<!-- spo')).toBe('Text\n');
    expect(stream.filter('Text\n<!-- spot')).toBe('Text\n<!-- spot');
    expect(stream.filter('Text\n<!--')).toBe('Text\n');
    expect(stream.finish('Text\n<!--')).toBe('Text\n&lt;!--');
    expect(stream.finish('Text\n<!-- spo')).toBe('Text\n&lt;!-- spo');
    expect(stream.finish('```html\n<!--')).toBe('```html\n<!--');
    expect(stream.filter('Text\n<!--')).toBe('Text\n');
    expect(stream.finish('Text\n<!-- spoken: unfinished')).toBe('Text\n');
  });

  it.each([
    '- ~~~html\n  <!-- spoken: example -->\n  ~~~',
    '1. ```html\n   <!-- spoken: example -->\n   ```',
    '> - ```html\n>   <!-- spoken: quoted -->\n>   ```',
    '> ~~~html\n> <!-- spoken: example -->\n>~~~',
    '> ~~~html\n> <!-- spoken: example -->',
    '- item\n  ~~~\n  <!-- spoken: example -->',
    '- - -\n  ~~~html\n<!-- spoken: example -->\n  ~~~',
    '* * *\n\n  ~~~html\n<!-- spoken: example -->\n  ~~~',
    '-\n\n  ~~~html\n<!-- spoken: example -->\n  ~~~',
    'Title\n-\n  ~~~html\n<!-- spoken: example -->\n  ~~~',
    'Paragraph\n2. second\n   ~~~html\n<!-- spoken: example -->\n   ~~~',
  ])('keeps fenced code but hides the next directive in %s', (code) => {
    const stream = new SpokenBlockStreamFilter();
    const before = code + '\n\n';
    const secret = '<!-- spoken: private\n\nsecond -->';
    const raw = before + secret;
    for (let i = 1; i <= raw.length; i++) {
      expect(stream.filter(raw.slice(0, i))).toBe(before.slice(0, i));
    }
    const reply = raw + '\n\nAnswer';
    expect(stream.filter(reply)).toBe(before + 'Answer');
    expect(stream.finish(reply)).toBe(before + 'Answer');
  });

  it.each(['<!-- spoken: greeting -->', '<!-- spoken: first\n\nsecond -->'])(
    'keeps the ordered-list fence after %s',
    (greeting) => {
      const stream = new SpokenBlockStreamFilter();
      const code = '2. ~~~html\n   <!-- spoken: example -->\n   ~~~\n\n';
      const rest = code + '<!-- spoken: hidden\n\nsecond';
      for (let i = 1; i <= rest.length; i++) {
        expect(stream.filter(greeting + '\n' + rest.slice(0, i))).toBe(
          code.slice(0, i),
        );
      }
      expect(stream.finish(greeting + '\n' + rest)).toBe(code);
    },
  );

  it.each(['> ', '- ', '1. ', '> - '])(
    'releases a literal comment after a Markdown container %s',
    (prefix) => {
      const stream = new SpokenBlockStreamFilter();
      expect(stream.finish(prefix + '<!--')).toBe(prefix + '&lt;!--');
      expect(
        stream.finish('<!-- spoken: first -->\n' + prefix + '<!-- spo'),
      ).toBe(prefix + '&lt;!-- spo');
    },
  );

  it.each([
    'Example <!--',
    '    <!--',
    '>     <!--',
    '> ~~~\n> <!--',
    '~~~\n<!--',
    '`<!--`',
    '<!-- done -->\n\n    <!--',
  ])('keeps visible literal tails unchanged in %s', (text) => {
    expect(new SpokenBlockStreamFilter().finish(text)).toBe(text);
  });

  it('discards a cached result on a rewrite and preserves body indentation', () => {
    const stream = new SpokenBlockStreamFilter();
    expect(stream.filter('<!-- spoken: old -->\nFirst')).toBe('First');
    expect(stream.filter('<!-- spoken: old -->\nFirst line')).toBe(
      'First line',
    );
    expect(stream.filter('Other\n   <!-- spoken: new -->\n\n    code')).toBe(
      'Other\n\n    code',
    );
    expect(stream.filter('Other\n   <!-- spoken: new -->\n\n    code!')).toBe(
      'Other\n\n    code!',
    );
  });
});
