/**
 * extractClaudeServerMaps (#1503): the needed server maps of a Claude state
 * file, equal to what JSON.parse gives for those keys, and an error for a text
 * whose structure is broken.
 */

import { extractClaudeServerMaps, MAX_DEPTH } from './claude-state-extractor';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const pick = (source: Json, keys: readonly string[]): Json =>
  Object.fromEntries(
    Object.entries(source).filter(([key]) => keys.includes(key)),
  );

/** The needed keys of a whole-document parse, in the extractor's shape. */
const reference = (text: string): Json => {
  const root = pick(JSON.parse(text), ['mcpServers', 'projects']);
  if (!('projects' in root)) return root;
  const projects = root['projects'];
  root['projects'] = isObject(projects)
    ? Object.fromEntries(
        Object.entries(projects).map(([folder, project]) => [
          folder,
          isObject(project)
            ? pick(project, ['mcpServers', 'disabledMcpServers'])
            : null,
        ]),
      )
    : null;
  return root;
};

const rootOf = (text: string): Json => {
  const result = extractClaudeServerMaps(text);
  if (result.status !== 'ok') throw new Error('expected an ok result');
  return result.root;
};

describe('extractClaudeServerMaps', () => {
  const full = {
    numStartups: 12,
    ratio: -1.5e-3,
    history: ['a "quoted" } text', 'back\\slash\\', '{"mcpServers":{"no":{}}}'],
    nested: [[[{ mcpServers: { no: {} } }], []], {}],
    mcpServers: { user: { command: 'npx', args: ['-y', 'a]}"b'] } },
    disabledMcpServers: ['not-read-here'],
    projects: {
      '/work/app': {
        history: [{ display: 'x{[' }],
        mcpServers: { local: { url: 'https://example.com/mcp' } },
        disabledMcpServers: ['user'],
        hasTrustDialogAccepted: true,
      },
      'C:\\work\\"odd"': { mcpServers: {} },
      '/empty': {},
      '/broken': 7,
    },
    last: null,
  };

  it.each<[string, string]>([
    ['a full document', JSON.stringify(full)],
    ['an indented document', JSON.stringify(full, null, 2)],
    ['CRLF and tabs', '{\r\n\t"mcpServers" :\t{ } ,\r\n"a" : [ ] }\r\n'],
    ['an empty document', '{}'],
    ['no server keys', '{"history":["x"],"n":0}'],
    ['needed keys that hold no object', '{"mcpServers":null,"projects":[1]}'],
    ['a string as the server map', '{"mcpServers":"x\\"y"}'],
    ['escaped keys', '{"mcp\\u0053ervers":{"\\u0061\\n":{}},"\\"":1}'],
    ['non-ASCII text', '{"h":"\u{1F600}\u2028","mcpServers":{"\u00e9":{}}}'],
    ['a repeated map', '{"mcpServers":{"a":{}},"mcpServers":{"b":{}}}'],
    [
      'a repeated projects map',
      '{"projects":{"/a":{"mcpServers":{"a":{}}}},"projects":{"/b":{}}}',
    ],
    [
      'a repeated folder',
      '{"projects":{"/a":{"mcpServers":{"a":{}}},"/b":{},"/a":{"disabledMcpServers":["b"]}}}',
    ],
    ['a last value of another type', '{"projects":{"/a":{}},"projects":3}'],
    ['a __proto__ folder', '{"projects":{"__proto__":{"mcpServers":{}}}}'],
  ])('equals JSON.parse on the needed keys: %s', (_name, text) => {
    const root = rootOf(text);
    expect(root).toEqual(reference(text));
    // Key order decides which map wins, so it has to match as well.
    expect(JSON.stringify(root)).toBe(JSON.stringify(reference(text)));
  });

  it('accepts a UTF-8 byte order mark', () => {
    expect(rootOf('\uFEFF{"mcpServers":{"a":{}}}')).toEqual({
      mcpServers: { a: {} },
    });
  });

  it.each<[string, string]>([
    ['nothing', ''],
    ['only space', ' \n'],
    ['an array', '[]'],
    ['a string', '"mcpServers"'],
    ['null', 'null'],
    ['text after the document', '{} x'],
    ['a second document', '{}{}'],
    ['an unclosed object', '{"mcpServers":{}'],
    ['an unclosed skipped value', '{"history":["a"'],
    ['an unclosed string', '{"history":"abc'],
    ['a string that ends in an escape', '{"history":"abc\\'],
    ['a raw line break in a string', '{"history":"a\nb"}'],
    ['mismatched brackets', '{"history":[{]}}'],
    ['a missing colon', '{"mcpServers"{}}'],
    ['a missing value', '{"mcpServers":}'],
    ['a missing comma', '{"a":1 "mcpServers":{}}'],
    ['a trailing comma', '{"mcpServers":{},}'],
    ['an unquoted key', '{mcpServers:{}}'],
    ['a bad literal', '{"a":nulll}'],
    ['a bad number', '{"a":01}'],
    ['a bad key escape', '{"\\x":1}'],
    ['a broken server map', '{"mcpServers":{"a":{,}}}'],
    ['a broken project map', '{"projects":{"/a":{"mcpServers":{"a" 1}}}}'],
  ])('reports an error for %s', (_name, text) => {
    expect(extractClaudeServerMaps(text)).toEqual({ status: 'error' });
  });

  it('stops at the depth limit instead of following the text', () => {
    const nested = (depth: number): string =>
      `{"history":${'['.repeat(depth)}${']'.repeat(depth)}}`;

    expect(extractClaudeServerMaps(nested(MAX_DEPTH)).status).toBe('ok');
    expect(extractClaudeServerMaps(nested(MAX_DEPTH + 1)).status).toBe('error');
    expect(extractClaudeServerMaps(nested(1_000_000)).status).toBe('error');
    expect(extractClaudeServerMaps('{"a":'.repeat(1_000_000)).status).toBe(
      'error',
    );
  });

  it('gives JSON.parse nothing but keys and the needed maps', () => {
    const marker = 'unrelated-state-value';
    const text = JSON.stringify({
      history: Array.from({ length: 50 }, () => ({ display: marker })),
      mcpServers: { a: { command: 'npx' } },
      projects: { '/a': { history: [marker], mcpServers: {} } },
    });
    const parse = jest.spyOn(JSON, 'parse');
    try {
      extractClaudeServerMaps(text);
      const parsed = parse.mock.calls.map(([slice]) => String(slice));
      expect(parsed).toContain('{"a":{"command":"npx"}}');
      expect(parsed.filter((slice) => slice.includes(marker))).toEqual([]);
    } finally {
      parse.mockRestore();
    }
  });

  it('walks large hostile values once', () => {
    const size = 2 * 1024 * 1024;
    // Quadratic work on any of these would take minutes, not a test timeout.
    for (const value of [
      `"${'x'.repeat(size)}"`,
      `"${'\\\\'.repeat(size / 2)}"`,
      `"${'\\"'.repeat(size / 2)}"`,
      `[${'"{",'.repeat(size / 4)}0]`,
      `[${'[],'.repeat(size / 3)}0]`,
      `${' '.repeat(size)}1`,
      '9'.repeat(size),
    ]) {
      expect(rootOf(`{"history":${value},"mcpServers":{"a":{}}}`)).toEqual({
        mcpServers: { a: {} },
      });
    }
  });
});
