/**
 * The phase table of a task's `context.md`, and what it says about the task.
 *
 * A task that plans more than one pull request keeps one table, at column 0:
 *
 *   | Phase | PR | State | Batches |
 *   |---|---|---|---|
 *   | PR 1 | #12 | merged | 3 |
 *
 * A row is closed when its State is `merged`, `cancelled` or `dropped` (emphasis
 * marks, links and case are ignored). This is not a Markdown parser and it does
 * not know code fences. A phase table is a line with pipes whose next line is a
 * table separator row, with a column that has the word phase and a column that
 * starts with PR or pull request. Prose has no separator row, so it cannot
 * match. The header must be the canonical one, at column 0 (not in a quote or a
 * list), with its separator; every row needs four cells; a blank line must follow
 * the table. Anything else is unreadable and counts as open.
 *
 * One rule for every reader: the PR check (`scripts/check-task-phase-status.mjs`),
 * the close-out scan and `ptah_task_close_out` (the task board follows). This file is pure
 * (a string in, a result out) and has no import, because the script loads it by
 * compiling it with TypeScript when it starts (see the script's header).
 */

/** `none`: no phase table. `closed`: every row closed. `open`: a row is open. `unreadable`: a table is malformed. */
export type PhaseTableState = 'none' | 'closed' | 'open' | 'unreadable';

/** One thing wrong with a phase table, in line order. */
export interface PhaseTableProblem {
  /** 1-based line number in the text. */
  line: number;
  /** `open`: a row is not merged, cancelled or dropped. `malformed`: the form is wrong. */
  kind: 'open' | 'malformed';
  message: string;
}

/** What the phase tables say about a task. */
export interface TaskPhaseReading {
  state: PhaseTableState;
  /**
   * A table has a phase column and a State or Status column but no PR column, so
   * it is not a phase table and holds nothing. It does not change `state`.
   */
  unprotected: boolean;
}

/** What `readPhaseTables` found. */
export interface PhaseTableReading extends TaskPhaseReading {
  /** The number of phase tables found (each one counts, canonical or not). */
  tables: number;
  problems: PhaseTableProblem[];
}

const HEADER = ['phase', 'pr', 'state', 'batches'];
const CLOSED = new Set(['merged', 'cancelled', 'dropped']);

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

// Emphasis marks, links and case do not matter.
// A cell longer than any state or column name cannot be one. The cap keeps the
// link regex below linear on hostile text. A state cell over the cap reads as an
// empty name (an open state), never as a cut-off word. A header cell over the
// cap skips only the link step, so its words are still found anywhere in the
// cell: a long Phase or PR column name cannot hide its table, and the
// table is then held as unreadable (it is not the canonical header).
const MAX_CELL_CHARS = 200;
const marks = (text: string): string =>
  text
    .replace(/[*_`~]/g, '')
    .trim()
    .toLowerCase();
const strip = (text: string): string =>
  marks(text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
// Over the cap, a leading bracket and the spaces after it are dropped so that a link such as `[PR](...)`
// still starts with its text (the link regex is the only step that is skipped).
const plain = (cell: string): string => {
  const trimmed = cell.trim();
  return trimmed.length > MAX_CELL_CHARS
    ? marks(trimmed).replace(/^\[\s*/, '')
    : strip(trimmed);
};
const plainState = (cell: string): string => {
  const trimmed = cell.trim();
  return trimmed.length > MAX_CELL_CHARS ? '' : strip(trimmed);
};

// A line that starts a phase table in any shape: it has pipes, the next line is
// a table separator row (a quote or list prefix is ignored on both), and it has
// a column with the word phase and a column that starts with PR or pull request.
const PREFIX = /^(?:\s*>)*\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?/;
// Two linear tests, not one regex with a literal dash between two classes that
// both hold a dash: that form backtracks quadratically on a long line of dashes.
const isSeparatorRow = (line: string): boolean => {
  const bare = line.replace(PREFIX, '');
  return line.includes('|') && bare.includes('-') && /^[\s|:-]*$/.test(bare);
};

// The column names when the line is the header of a table, else an empty list.
function headerNames(line: string, next: string | undefined): string[] {
  const bare = line.replace(PREFIX, '');
  if (!bare.includes('|') || !isSeparatorRow(next ?? '')) return [];
  return cells(bare).map(plain);
}

const hasPhase = (names: string[]): boolean =>
  names.some((name) => /\bphases?\b/.test(name));
const hasPr = (names: string[]): boolean =>
  names.some((name) => /^(prs?|pull requests?)\b/.test(name));

const looksLikeHeader = (line: string, next: string | undefined): boolean => {
  const names = headerNames(line, next);
  return hasPhase(names) && hasPr(names);
};

const isCanonicalHeader = (line: string): boolean =>
  /^\|.*\|\s*$/.test(line) &&
  cells(line).map(plain).join('|') === HEADER.join('|');

const isSeparator = (line: string): boolean =>
  /^\|(\s*:?-+:?\s*\|){4}\s*$/.test(line);

/** True when a table lists phases and their state but has no PR column. */
export function phaseLikeTableWithoutPr(contextMd: string): boolean {
  const lines = contextMd.replace(/^\uFEFF/, '').split(/\r?\n/);
  return lines.some((line, i) => {
    const names = headerNames(line, lines[i + 1]);
    return (
      hasPhase(names) &&
      !hasPr(names) &&
      names.some((name) => name === 'state' || name === 'status')
    );
  });
}

/**
 * Read the phase tables of a `context.md`. The state is `unreadable` when any
 * table is malformed, else `open` when any row is open, else `closed` when at
 * least one table exists, else `none`.
 */
export function readPhaseTables(contextMd: string): PhaseTableReading {
  const lines = contextMd.replace(/^\uFEFF/, '').split(/\r?\n/);
  const problems: PhaseTableProblem[] = [];
  let tables = 0;
  const add = (line: number, kind: PhaseTableProblem['kind'], text: string) =>
    problems.push({ line, kind, message: `line ${line}: ${text}` });
  for (let i = 0; i < lines.length; i++) {
    const named = looksLikeHeader(lines[i], lines[i + 1]);
    if (!named && !isCanonicalHeader(lines[i])) continue;
    tables++;
    if (!isCanonicalHeader(lines[i])) {
      add(
        i + 1,
        'malformed',
        'this looks like a phase table but is not in the canonical form',
      );
      continue;
    }
    if (!isSeparator(lines[i + 1] ?? '')) {
      add(i + 1, 'malformed', 'the header needs the separator line below it');
      continue;
    }
    let j = i + 2;
    for (; j < lines.length && lines[j].startsWith('|'); j++) {
      const row = cells(lines[j]);
      if (!/(?<!\\)\|\s*$/.test(lines[j])) {
        add(j + 1, 'malformed', 'a row must start and end with a pipe');
      } else if (row.length !== HEADER.length) {
        add(j + 1, 'malformed', `a row must have ${HEADER.length} cells`);
      } else if (!CLOSED.has(plainState(row[2]))) {
        add(
          j + 1,
          'open',
          `"${plain(row[0]).slice(0, 40)}" is ${row[2].slice(0, 40) || 'empty'}`,
        );
      }
    }
    if (j === i + 2) add(i + 1, 'malformed', 'the table has no rows');
    if (j < lines.length && lines[j].trim()) {
      add(j + 1, 'malformed', 'a blank line must follow the table');
    }
    i = j - 1;
  }
  let state: PhaseTableState = 'none';
  if (tables > 0) state = 'closed';
  if (problems.some((p) => p.kind === 'open')) state = 'open';
  if (problems.some((p) => p.kind === 'malformed')) state = 'unreadable';
  return {
    state,
    unprotected: phaseLikeTableWithoutPr(contextMd),
    tables,
    problems,
  };
}

/** The state of the phase tables of a `context.md`. */
export function phaseTableState(contextMd: string): PhaseTableState {
  return readPhaseTables(contextMd).state;
}

/** What is wrong with the phase tables of a `context.md`: a list of messages, in line order. */
export function phaseTableProblems(contextMd: string): string[] {
  return readPhaseTables(contextMd).problems.map((p) => p.message);
}
