#!/usr/bin/env node
/**
 * Per-chunk bundle size table for the webview build.
 *
 * Reads the esbuild metafile that `@angular/build` writes next to its output
 * (`statsJson: true` in the production configuration, so
 * `dist/apps/ptah-extension-webview/browser-stats.json`; Angular 22.1 and
 * earlier named it `stats.json`) and prints one row per emitted chunk: the raw
 * `bytes` recorded in the stats, and the gzip size computed from the emitted
 * file in `browser/` when it exists and is a text asset. Rows are sorted
 * largest first (name ascending on a tie) and end with a total row.
 *
 * Nx prints the Angular per-chunk table with its dynamic output style, so CI
 * logs do not contain it. This script is the deterministic record instead: the
 * same stats file produces the same table on every OS. It is NOT a gate -- the
 * Angular budgets in `apps/ptah-extension-webview/project.json` remain the
 * only size limit. It NEVER fails the caller: a missing or malformed stats
 * file, bad arguments or an unwritable summary file print a warning and the
 * process still exits 0, so this informational step can neither fail CI nor
 * hide the eager-closure gate that runs after it.
 *
 * Usage:
 *   node scripts/bundle-size-table.cjs [stats.json] [--summary-file <md>]
 *
 * Defaults:
 *   stats.json       dist/apps/ptah-extension-webview/browser-stats.json
 *   --summary-file   optional; the Markdown table is appended to this file
 *                    (CI passes "$GITHUB_STEP_SUMMARY").
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const DEFAULT_STATS_PATH =
  'dist/apps/ptah-extension-webview/browser-stats.json';

/**
 * Extensions whose emitted file is text, where gzip is a meaningful transfer
 * size. Images and fonts are already compressed, so those rows show `-`
 * instead of a number that looks like a saving.
 */
const GZIP_TEXT_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.svg',
  '.json',
  '.txt',
  '.xml',
]);

const USAGE =
  'Usage: node scripts/bundle-size-table.cjs [stats.json] [--summary-file <md>]';

const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB'];

/** Human size, 1024-based, one decimal above bytes: `1.5 KiB`. */
function formatBytes(bytes) {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

function isTextAsset(file) {
  return GZIP_TEXT_EXTENSIONS.has(path.extname(file).toLowerCase());
}

/** gzip (level 9) size of a file, or null when it cannot be read. */
function gzipSize(filePath) {
  try {
    return zlib.gzipSync(fs.readFileSync(filePath), { level: 9 }).length;
  } catch {
    return null;
  }
}

function compareChunks(a, b) {
  if (a.bytes !== b.bytes) return b.bytes - a.bytes;
  return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
}

/** True when `file` resolves to a path inside `baseDir`. */
function isInside(baseDir, file) {
  const relative = path.relative(baseDir, path.join(baseDir, file));
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

/**
 * One row per output in the stats, source maps excluded, sorted largest
 * first. `baseDir` is the folder the output names are relative to
 * (`browser/` beside the stats file); without it, for a file that is
 * missing or not a text asset, or for a stats key that escapes `baseDir`,
 * `gzipBytes` is null. Stats that are not an object with an `outputs` object
 * yield no rows.
 */
function collectChunks(stats, options = {}) {
  const { baseDir } = options;
  const outputs =
    stats &&
    typeof stats === 'object' &&
    stats.outputs &&
    typeof stats.outputs === 'object' &&
    !Array.isArray(stats.outputs)
      ? stats.outputs
      : {};
  const rows = [];
  for (const [file, output] of Object.entries(outputs)) {
    if (file.endsWith('.map')) continue;
    const bytes = typeof output?.bytes === 'number' ? output.bytes : 0;
    const gzipBytes =
      baseDir && isTextAsset(file) && isInside(baseDir, file)
        ? gzipSize(path.join(baseDir, file))
        : null;
    rows.push({ file, bytes, gzipBytes });
  }
  return rows.sort(compareChunks);
}

/** Sum of raw bytes, and of gzip bytes only when every row has one. */
function totalOf(rows) {
  const bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
  const gzipBytes = rows.every((row) => row.gzipBytes !== null)
    ? rows.reduce((sum, row) => sum + row.gzipBytes, 0)
    : null;
  return { bytes, gzipBytes };
}

function padRow(cells, widths) {
  return cells
    .map((cell, index) =>
      index === 0 ? cell.padEnd(widths[index]) : cell.padStart(widths[index]),
    )
    .join('  ')
    .trimEnd();
}

/** Fixed-width console table: Chunk | Bytes | Raw | Gzip, with a TOTAL row. */
function renderTextTable(rows) {
  const total = totalOf(rows);
  const header = ['Chunk', 'Bytes', 'Raw', 'Gzip'];
  const body = rows.map((row) => [
    row.file,
    String(row.bytes),
    formatBytes(row.bytes),
    row.gzipBytes === null ? '-' : formatBytes(row.gzipBytes),
  ]);
  const totalRow = [
    'TOTAL',
    String(total.bytes),
    formatBytes(total.bytes),
    total.gzipBytes === null ? '-' : formatBytes(total.gzipBytes),
  ];
  const widths = header.map((_, index) =>
    Math.max(
      ...[header, totalRow, ...body].map((cells) => cells[index].length),
    ),
  );
  const separator = widths.map((width) => '-'.repeat(width)).join('  ');
  return [
    padRow(header, widths),
    separator,
    ...body.map((cells) => padRow(cells, widths)),
    separator,
    padRow(totalRow, widths),
  ].join('\n');
}

/** GFM table version of {@link renderTextTable}, for $GITHUB_STEP_SUMMARY. */
function renderMarkdownTable(rows) {
  const total = totalOf(rows);
  // The name sits in a backtick code span inside a table row: a backtick,
  // newline or angle bracket would break out of it (a fork PR controls chunk
  // names), so those become `?` and the pipe is escaped.
  const escape = (name) =>
    name.replace(/[`|\r\n<>]/g, (char) => (char === '|' ? '\\|' : '?'));
  const gzip = (value) => (value === null ? '-' : formatBytes(value));
  return [
    '| Chunk | Raw bytes | Raw | Gzip |',
    '| --- | ---: | ---: | ---: |',
    ...rows.map(
      (row) =>
        `| \`${escape(row.file)}\` | ${row.bytes} | ${formatBytes(row.bytes)} | ${gzip(row.gzipBytes)} |`,
    ),
    `| **Total** | **${total.bytes}** | **${formatBytes(total.bytes)}** | **${gzip(total.gzipBytes)}** |`,
  ].join('\n');
}

/** Job-summary document: a heading, what the numbers mean, then the table. */
function renderSummaryMarkdown(rows, statsPath) {
  const total = totalOf(rows);
  return [
    '### Webview bundle size',
    '',
    `Per-chunk sizes from \`${path.basename(statsPath)}\` for \`ptah-extension-webview\` (source maps excluded). ` +
      'Gzip is zlib level 9 over the emitted text assets; `-` means the file is not on disk or is already compressed.',
    '',
    renderMarkdownTable(rows),
    '',
    `Exact totals: ${total.bytes} B raw${
      total.gzipBytes === null ? '' : `, ${total.gzipBytes} B gzip`
    }.`,
    '',
  ].join('\n');
}

function appendSummary(filePath, markdown) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.appendFileSync(
    filePath,
    markdown.endsWith('\n') ? markdown : `${markdown}\n`,
  );
}

function parseArgs(argv) {
  const args = {
    statsPath: DEFAULT_STATS_PATH,
    summaryFile: null,
    help: false,
  };
  let statsPathGiven = false;
  const rest = [...argv];
  while (rest.length > 0) {
    const arg = rest.shift();
    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--summary-file') {
      const value = rest.shift();
      if (!value) throw new Error(`--summary-file needs a path\n${USAGE}`);
      args.summaryFile = value;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}\n${USAGE}`);
    } else if (statsPathGiven) {
      throw new Error(`unexpected argument: ${arg}\n${USAGE}`);
    } else {
      args.statsPath = arg;
      statsPathGiven = true;
    }
  }
  return args;
}

function readStats(statsPath) {
  if (!fs.existsSync(statsPath)) {
    throw new Error(
      `[bundle-size-table] ${statsPath} not found. Run the production webview build first.`,
    );
  }
  try {
    return JSON.parse(fs.readFileSync(statsPath, 'utf8'));
  } catch (error) {
    throw new Error(
      `[bundle-size-table] ${statsPath} is not valid JSON: ${error.message}`,
      { cause: error },
    );
  }
}

/**
 * Prints the table and appends the Markdown summary. Never throws and never
 * touches `process.exitCode`: every failure becomes a warning, because this
 * step is informational and must not fail CI (see the file header).
 */
function main(argv) {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      console.log(USAGE);
      return;
    }
    const statsPath = path.resolve(args.statsPath);
    const rows = collectChunks(readStats(statsPath), {
      baseDir: path.join(path.dirname(statsPath), 'browser'),
    });
    console.log(`[bundle-size-table] ${rows.length} chunks from ${statsPath}`);
    console.log(renderTextTable(rows));
    if (args.summaryFile) {
      // Separate try/catch: a summary write failure must not discard the
      // console table that was already printed.
      try {
        appendSummary(args.summaryFile, renderSummaryMarkdown(rows, statsPath));
        console.log(
          `[bundle-size-table] Markdown summary appended to ${args.summaryFile}`,
        );
      } catch (error) {
        console.warn(
          `[bundle-size-table] could not write the summary: ${messageOf(error)}`,
        );
      }
    }
  } catch (error) {
    console.warn(`[bundle-size-table] skipped: ${messageOf(error)}`);
  }
}

function messageOf(error) {
  return error && error.message ? error.message : String(error);
}

module.exports = {
  DEFAULT_STATS_PATH,
  formatBytes,
  collectChunks,
  totalOf,
  renderTextTable,
  renderMarkdownTable,
  renderSummaryMarkdown,
  appendSummary,
  parseArgs,
  readStats,
  main,
};

if (require.main === module) {
  // Informational tool: main() already swallows its own failures, and the
  // exit code is pinned to 0 so nothing here can fail the caller.
  main(process.argv.slice(2));
  process.exitCode = 0;
}
