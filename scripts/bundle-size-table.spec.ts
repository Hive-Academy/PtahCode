/**
 * Tests for the webview bundle-size table (`scripts/bundle-size-table.cjs`).
 *
 * The stats fixture is synthetic -- no production webview build runs here --
 * and shaped like the esbuild metafile `@angular/build` writes with
 * `statsJson: true`: `outputs[file].bytes`, plus `inputs`/`imports` the table
 * does not read. Gzip expectations are zlib's own output over the same fixture
 * text, so they do not hard-code a compression ratio that a zlib bump could
 * change.
 *
 * Run with `npm run test:scripts -- --testPathPatterns=bundle-size-table`.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

interface ChunkRow {
  file: string;
  bytes: number;
  gzipBytes: number | null;
}

interface ParsedArgs {
  statsPath: string;
  summaryFile: string | null;
  help: boolean;
}

interface BundleSizeTable {
  DEFAULT_STATS_PATH: string;
  formatBytes(bytes: number): string;
  collectChunks(
    stats: { outputs?: Record<string, { bytes?: number }> },
    options?: { baseDir?: string },
  ): ChunkRow[];
  totalOf(rows: ChunkRow[]): { bytes: number; gzipBytes: number | null };
  renderTextTable(rows: ChunkRow[]): string;
  renderMarkdownTable(rows: ChunkRow[]): string;
  renderSummaryMarkdown(rows: ChunkRow[], statsPath: string): string;
  appendSummary(filePath: string, markdown: string): void;
  parseArgs(argv: string[]): ParsedArgs;
  readStats(statsPath: string): {
    outputs?: Record<string, { bytes?: number }>;
  };
  main(argv: string[]): void;
}

const table = require('./bundle-size-table.cjs') as BundleSizeTable;

const MAIN_TEXT = 'console.log("main");\n';
const CHUNK_TEXT = 'export const lazy = 1;\n';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-size-table-'));
}

function writeFile(root: string, file: string, contents: string): string {
  const filePath = path.join(root, file);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
  return filePath;
}

/** A dist-shaped fixture: stats beside a `browser/` folder of emitted files. */
function makeStatsDir(): string {
  const root = makeTempDir();
  writeFile(root, 'browser/main.js', MAIN_TEXT);
  writeFile(root, 'browser/chunk-lazy.js', CHUNK_TEXT);
  writeFile(root, 'browser/font.woff2', 'not really a font');
  fs.writeFileSync(
    path.join(root, 'browser-stats.json'),
    JSON.stringify({
      outputs: {
        'main.js': { bytes: Buffer.byteLength(MAIN_TEXT), inputs: {} },
        'chunk-lazy.js': { bytes: Buffer.byteLength(CHUNK_TEXT), inputs: {} },
        'font.woff2': { bytes: 16, inputs: {} },
        'main.js.map': { bytes: 999, inputs: {} },
      },
    }),
  );
  return root;
}

describe('bundle-size-table', () => {
  describe('formatBytes', () => {
    it('keeps exact bytes below one KiB', () => {
      expect(table.formatBytes(0)).toBe('0 B');
      expect(table.formatBytes(999)).toBe('999 B');
    });

    it('switches unit at 1024 with one decimal', () => {
      expect(table.formatBytes(1024)).toBe('1.0 KiB');
      expect(table.formatBytes(1536)).toBe('1.5 KiB');
      expect(table.formatBytes(1024 * 1024)).toBe('1.0 MiB');
      expect(table.formatBytes(1024 * 1024 * 2.5)).toBe('2.5 MiB');
    });
  });

  describe('collectChunks', () => {
    it('sorts largest first, breaks ties by name and drops source maps', () => {
      const rows = table.collectChunks({
        outputs: {
          'chunk-b.js': { bytes: 100 },
          'main.js': { bytes: 300 },
          'chunk-a.js': { bytes: 100 },
          'main.js.map': { bytes: 500 },
        },
      });

      expect(rows.map((row) => row.file)).toEqual([
        'main.js',
        'chunk-a.js',
        'chunk-b.js',
      ]);
      expect(rows.every((row) => row.gzipBytes === null)).toBe(true);
    });

    it('tolerates stats that are not an object with an outputs object', () => {
      for (const stats of [null, 42, 'text', [], { outputs: 'text' }, {}]) {
        expect(table.collectChunks(stats as never)).toEqual([]);
      }
    });

    it('does not read a file outside the browser folder for gzip', () => {
      const root = makeStatsDir();
      try {
        const rows = table.collectChunks(
          { outputs: { '../browser-stats.json.js': { bytes: 5 } } },
          { baseDir: path.join(root, 'browser') },
        );
        writeFile(root, 'browser-stats.json.js', 'outside');

        expect(rows).toEqual([
          { file: '../browser-stats.json.js', bytes: 5, gzipBytes: null },
        ]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('computes gzip only for text assets present beside the stats', () => {
      const root = makeStatsDir();
      try {
        const rows = table.collectChunks(
          {
            outputs: {
              'main.js': { bytes: Buffer.byteLength(MAIN_TEXT) },
              'chunk-lazy.js': { bytes: Buffer.byteLength(CHUNK_TEXT) },
              'font.woff2': { bytes: 16 },
              'missing.js': { bytes: 10 },
            },
          },
          { baseDir: path.join(root, 'browser') },
        );
        const byFile = new Map(rows.map((row) => [row.file, row]));

        expect(byFile.get('main.js')?.gzipBytes).toBe(
          zlib.gzipSync(MAIN_TEXT, { level: 9 }).length,
        );
        expect(byFile.get('chunk-lazy.js')?.gzipBytes).toBe(
          zlib.gzipSync(CHUNK_TEXT, { level: 9 }).length,
        );
        // Already compressed by format: no gzip column value.
        expect(byFile.get('font.woff2')?.gzipBytes).toBeNull();
        // Not on disk: no gzip column value either.
        expect(byFile.get('missing.js')?.gzipBytes).toBeNull();
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  describe('totalOf', () => {
    it('sums raw bytes and gzip when every row has one', () => {
      expect(
        table.totalOf([
          { file: 'a.js', bytes: 10, gzipBytes: 4 },
          { file: 'b.js', bytes: 20, gzipBytes: 6 },
        ]),
      ).toEqual({ bytes: 30, gzipBytes: 10 });
    });

    it('reports no gzip total when a row has none', () => {
      expect(
        table.totalOf([
          { file: 'a.js', bytes: 10, gzipBytes: 4 },
          { file: 'b.png', bytes: 20, gzipBytes: null },
        ]),
      ).toEqual({ bytes: 30, gzipBytes: null });
    });

    it('is zero for no rows', () => {
      expect(table.totalOf([])).toEqual({ bytes: 0, gzipBytes: 0 });
    });
  });

  describe('renderTextTable', () => {
    it('prints a header, every chunk largest first and a total row', () => {
      const output = table.renderTextTable([
        { file: 'main.js', bytes: 2048, gzipBytes: 1024 },
        { file: 'chunk-lazy.js', bytes: 512, gzipBytes: null },
      ]);
      const lines = output.split('\n');

      expect(lines[0]).toMatch(/^Chunk\s+Bytes\s+Raw\s+Gzip$/);
      expect(output.indexOf('main.js')).toBeLessThan(
        output.indexOf('chunk-lazy.js'),
      );
      expect(output).toContain('2.0 KiB');
      expect(output).toContain('1.0 KiB');
      expect(lines[lines.length - 1]).toMatch(/^TOTAL\s+2560\s+2\.5 KiB\s+-$/);
    });
  });

  describe('renderMarkdownTable', () => {
    it('renders a GFM table with a total row and escapes pipes', () => {
      const lines = table
        .renderMarkdownTable([
          { file: 'weird|name.js', bytes: 100, gzipBytes: null },
        ])
        .split('\n');

      expect(lines[0]).toBe('| Chunk | Raw bytes | Raw | Gzip |');
      expect(lines[1]).toBe('| --- | ---: | ---: | ---: |');
      expect(lines[2]).toContain('weird\\|name.js');
      expect(lines[2]).toContain('| 100 | 100 B | - |');
      expect(lines[3]).toContain('**Total**');
    });
  });

  describe('renderMarkdownTable escaping', () => {
    it('keeps a chunk name with a backtick, newline or bracket in its row', () => {
      const lines = table
        .renderMarkdownTable([
          { file: 'a`b\nc<d>|e.js', bytes: 1, gzipBytes: null },
        ])
        .split('\n');

      // header, separator, one row, total: the newline did not add a line.
      expect(lines).toHaveLength(4);
      expect(lines[2]).toContain('`a?b?c?d?\\|e.js`');
    });
  });

  describe('renderSummaryMarkdown', () => {
    it('names the stats file and embeds the table', () => {
      const output = table.renderSummaryMarkdown(
        [{ file: 'main.js', bytes: 10, gzipBytes: 5 }],
        path.join('dist', 'browser-stats.json'),
      );

      expect(output).toContain('### Webview bundle size');
      expect(output).toContain('`browser-stats.json`');
      expect(output).toContain('| Chunk | Raw bytes | Raw | Gzip |');
      expect(output).toContain('Exact totals: 10 B raw, 5 B gzip.');
    });
  });

  describe('appendSummary', () => {
    it('appends instead of overwriting', () => {
      const root = makeTempDir();
      try {
        const summary = path.join(root, 'summary.md');
        fs.writeFileSync(summary, 'first\n');

        table.appendSummary(summary, 'second');

        expect(fs.readFileSync(summary, 'utf8')).toBe('first\nsecond\n');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  describe('parseArgs', () => {
    it('defaults to the webview stats path and no summary file', () => {
      expect(table.parseArgs([])).toEqual({
        statsPath: table.DEFAULT_STATS_PATH,
        summaryFile: null,
        help: false,
      });
    });

    it('accepts a stats path and a summary file', () => {
      expect(
        table.parseArgs(['custom.json', '--summary-file', 'out.md']),
      ).toEqual({
        statsPath: 'custom.json',
        summaryFile: 'out.md',
        help: false,
      });
    });

    it('rejects a missing summary path, unknown options and a second positional', () => {
      expect(() => table.parseArgs(['--summary-file'])).toThrow(/needs a path/);
      expect(() => table.parseArgs(['--bogus'])).toThrow(/unknown option/);
      expect(() => table.parseArgs(['a.json', 'b.json'])).toThrow(
        /unexpected argument/,
      );
    });
  });

  describe('readStats', () => {
    it('reads the fixture stats file', () => {
      const root = makeStatsDir();
      try {
        const stats = table.readStats(path.join(root, 'browser-stats.json'));
        expect(Object.keys(stats.outputs ?? {})).toContain('main.js');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('fails with a build hint when the stats file is missing', () => {
      expect(() =>
        table.readStats(path.join(os.tmpdir(), 'no-such-browser-stats.json')),
      ).toThrow(/Run the production webview build first/);
    });
  });

  describe('main never fails the caller', () => {
    let savedExitCode: typeof process.exitCode;
    let log: jest.SpyInstance;
    let warn: jest.SpyInstance;

    beforeEach(() => {
      savedExitCode = process.exitCode;
      process.exitCode = undefined;
      log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      log.mockRestore();
      warn.mockRestore();
      process.exitCode = savedExitCode;
    });

    function expectNoFailure(): void {
      expect(process.exitCode === undefined || process.exitCode === 0).toBe(
        true,
      );
    }

    it('warns instead of throwing when the stats file is missing', () => {
      const missing = path.join(os.tmpdir(), 'no-such-browser-stats.json');

      expect(() => table.main([missing])).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped'));
      expectNoFailure();
    });

    it('warns instead of throwing when the stats file is not JSON', () => {
      const root = makeTempDir();
      try {
        const stats = writeFile(root, 'browser-stats.json', '{ not json');

        expect(() => table.main([stats])).not.toThrow();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped'));
        expectNoFailure();
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it.each(['null', '42', '"text"', '[]'])(
      'prints an empty table for valid non-object JSON %s',
      (json) => {
        const root = makeTempDir();
        try {
          const stats = writeFile(root, 'browser-stats.json', json);

          expect(() => table.main([stats])).not.toThrow();
          expect(log).toHaveBeenCalledWith(expect.stringContaining('0 chunks'));
          expectNoFailure();
        } finally {
          fs.rmSync(root, { recursive: true, force: true });
        }
      },
    );

    it('keeps the console table when the summary path is unwritable', () => {
      const root = makeStatsDir();
      try {
        // A directory cannot be appended to as a file.
        const summaryDir = path.join(root, 'summary-dir');
        fs.mkdirSync(summaryDir);

        expect(() =>
          table.main([
            path.join(root, 'browser-stats.json'),
            '--summary-file',
            summaryDir,
          ]),
        ).not.toThrow();
        expect(
          log.mock.calls.some((call) => String(call[0]).includes('TOTAL')),
        ).toBe(true);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('could not write the summary'),
        );
        expectNoFailure();
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it('writes the summary on the happy path', () => {
      const root = makeStatsDir();
      try {
        const summary = path.join(root, 'out', 'summary.md');

        table.main([
          path.join(root, 'browser-stats.json'),
          '--summary-file',
          summary,
        ]);

        expect(fs.readFileSync(summary, 'utf8')).toContain(
          '### Webview bundle size',
        );
        expect(warn).not.toHaveBeenCalled();
        expectNoFailure();
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it.each([
      [['--summary-file']],
      [['--summary-file', '']],
      [['--bogus']],
      [['a.json', 'b.json']],
    ])('warns instead of throwing on bad args %j', (argv) => {
      expect(() => table.main(argv)).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped'));
      expectNoFailure();
    });

    it('prints usage for --help without touching the exit code', () => {
      expect(() => table.main(['--help'])).not.toThrow();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Usage:'));
      expectNoFailure();
    });
  });
});
