import {
  phaseLikeTableWithoutPr,
  phaseTableProblems,
  phaseTableState,
  readPhaseTables,
} from './task-phase-table';

const HEADER = '| Phase | PR | State | Batches |\n|---|---|---|---|\n';

describe('phaseTableState', () => {
  it('is none when the text has no phase table', () => {
    expect(phaseTableState('')).toBe('none');
    expect(
      phaseTableState('# Title\n\nSome prose about a phase and a PR.\n'),
    ).toBe('none');
  });

  it('is none for a table with no phase column', () => {
    const md = '| Step | State |\n|---|---|\n| a | open |\n';
    expect(phaseTableState(md)).toBe('none');
  });

  it('is closed when every row is merged, cancelled or dropped', () => {
    const md = `${HEADER}| PR 1 | #1 | merged | 3 |\n| PR 2 | - | Cancelled | - |\n| PR 3 | - | **dropped** | - |\n`;
    expect(phaseTableState(md)).toBe('closed');
  });

  it('is open when a row is not closed, whatever its wording', () => {
    for (const state of ['not started', 'in progress', 'in review', '']) {
      const md = `${HEADER}| PR 1 | #1 | merged | 3 |\n| PR 2 | - | ${state} | - |\n`;
      expect(phaseTableState(md)).toBe('open');
    }
  });

  it('is unreadable when a table is malformed, and that wins over open', () => {
    const noSeparator =
      '| Phase | PR | State | Batches |\n| a | - | merged | - |\n';
    expect(phaseTableState(noSeparator)).toBe('unreadable');
    const otherShape =
      '| Phase | Content | PR |\n|---|---|---|\n| a | b | #1 |\n';
    expect(phaseTableState(otherShape)).toBe('unreadable');
    const shortRow = `${HEADER}| PR 1 | merged |\n`;
    expect(phaseTableState(shortRow)).toBe('unreadable');
    const mixed = `${HEADER}| PR 1 | - | open | - |\n| PR 2 | merged |\n`;
    expect(phaseTableState(mixed)).toBe('unreadable');
    expect(phaseTableState(`${HEADER}text right below\n`)).toBe('unreadable');
    expect(phaseTableState(HEADER)).toBe('unreadable');
  });

  // TASK_2026_2507_79f0 uses this form. The close-out scan does not hold such a
  // task: a table with no PR column is not a phase table. Convert it to the
  // canonical form `| Phase | PR | State | Batches |` to hold the task.
  it('is none for a phase list with no PR column, also with open rows', () => {
    const md = [
      '| Phase | Content | State |',
      '|---|---|---|',
      '| plan | the plan | done |',
      '| PR-A | first part | in review |',
      '| PR-B | second part | planned |',
      '',
    ].join('\n');
    expect(readPhaseTables(md)).toEqual({
      state: 'none',
      unprotected: true,
      tables: 0,
      problems: [],
    });
  });

  it('is open when one of two well-formed tables has an open row', () => {
    const md = `${HEADER}| a | - | merged | - |\n\ntext\n\n${HEADER}| b | - | planned | - |\n`;
    expect(phaseTableState(md)).toBe('open');
  });

  it('ignores a leading byte order mark and reads CRLF text', () => {
    const md = `\uFEFF${HEADER}| a | - | merged | - |\n`.replace(/\n/g, '\r\n');
    expect(phaseTableState(md)).toBe('closed');
  });
});

describe('phaseLikeTableWithoutPr', () => {
  it.each([
    ['| Phase | Content | State |\n|---|---|---|\n| a | b | done |\n', true],
    ['> | Phase | Status |\n> |---|---|\n> | a | open |\n', true],
    [`${HEADER}| a | #1 | merged | - |\n`, false],
    ['| Phase | State | PRs |\n|---|---|---|\n| a | open | #1 |\n', false],
    ['| Step | State |\n|---|---|\n| build | done |\n', false],
    ['| Phase | Content |\n|---|---|\n| a | b |\n', false],
    ['The phase | state of this task is open.\n\nMore text.\n', false],
  ])('reads %j as %s', (md, expected) => {
    expect(phaseLikeTableWithoutPr(md)).toBe(expected);
    expect(readPhaseTables(md).unprotected).toBe(expected);
  });
});

describe('readPhaseTables', () => {
  it('lists problems in line order with the kind and the line', () => {
    const md = `intro\n\n${HEADER}| PR 1 | - | open | - |\n| PR 2 | merged |\n`;
    const reading = readPhaseTables(md);
    expect(reading.tables).toBe(1);
    expect(reading.problems.map((p) => [p.line, p.kind])).toEqual([
      [5, 'open'],
      [6, 'malformed'],
    ]);
    expect(phaseTableProblems(md)).toEqual([
      'line 5: "pr 1" is open',
      'line 6: a row must have 4 cells',
    ]);
  });
});

describe('hostile text', () => {
  it('reads long lines in linear time', () => {
    const started = Date.now();
    const dashes = `| a |\n|${'-'.repeat(200_000)}x\n`;
    const brackets = `| Phase | PR | State | Batches |\n|---|---|---|---|\n| ${'['.repeat(100_000)} | - | merged | - |\n`;
    expect(phaseTableState(dashes)).toBe('none');
    expect(phaseTableState(brackets)).toBe('closed');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('reads a state cell longer than the cap as open, never as a cut-off word', () => {
    const padded = `${HEADER}| a | - | merged${' '.repeat(300)}not really | - |\n`;
    expect(phaseTableState(padded)).toBe('open');
    const link = `${HEADER}| a | - | [merged](https://example.test/${'x'.repeat(250)}) | - |\n`;
    expect(phaseTableState(link)).toBe('open');
  });

  it('still reads a table whose Phase or PR column name is longer than the cap', () => {
    const row = '| a | #1 | merged | - |\n| b | - | in progress | - |\n';
    const long = 'x'.repeat(250);
    const headers = [
      `| Phase${' '.repeat(250)}x | PR | State | Batches |`,
      `| ${long} Phase | PR | State | Batches |`,
      `| Phase | PR ${long} | State | Batches |`,
    ];
    headers.push(
      `| Phase | [PR](https://example.test/${long}) | State | Batches |`,
      `| [Phase](https://example.test/${long}) | PR | State | Batches |`,
      `| Phase | [ PR ](https://example.test/${long}) | State | Batches |`,
      `| Phase | **[ PR ](https://example.test/${long})** | State | Batches |`,
      `| Phase | [\u00a0PR](https://example.test/${long}) | State | Batches |`,
    );
    for (const header of headers) {
      const md = `${header}\n|---|---|---|---|\n${row}`;
      expect(['open', 'unreadable']).toContain(phaseTableState(md));
    }
    // 201 letters before the word: the table is seen and is not the canonical
    // header, so it is held as unreadable even when every row is merged.
    const merged = `| ${'x'.repeat(201)} phase | PR | State | Batches |\n|---|---|---|---|\n| a | #1 | merged | - |\n`;
    expect(phaseTableState(merged)).toBe('unreadable');
  });

  it('reads a long header with a link and markers in linear time', () => {
    const started = Date.now();
    const md = `| ${'[a]('.repeat(50_000)} Phase | PR | State | Batches |\n|---|---|---|---|\n| a | #1 | merged | - |\n`;
    expect(phaseTableState(md)).toBe('unreadable');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('keeps the open-row message short for a long state cell', () => {
    const md = `${HEADER}| a | - | ${'x'.repeat(5000)} | - |\n`;
    const [problem] = readPhaseTables(md).problems;
    expect(problem.message.length).toBeLessThan(200);
  });
});
