import {
  assertSetAllowed,
  BlockedSetError,
  buildRows,
  firstCi,
  unclaimedShare,
  type RowRule,
} from './build-rows';
import {
  attempt,
  candidate,
  HOUR,
  OPTIONS,
  pull,
  run,
  T0,
  toSource,
} from './fixtures.test-support';
import { maxPossibleTokens, renderPrompt } from './render';
import {
  parseSource,
  SourceError,
  type PullRecord,
  type RunRecord,
} from './source-schema';

const build = (records: readonly unknown[]) =>
  buildRows(parseSource(toSource(records)), OPTIONS);
const ruleOf = (
  runs: readonly RunRecord[],
  pr: PullRecord | null = pull(1),
): RowRule | 'accepted' => {
  const built = build([...runs, ...(pr ? [pr] : [])]);
  expect(built.counts.units).toBe(1);
  return built.rejected[0]?.rule ?? 'accepted';
};
const decision = (over: object) => ({
  decided_at: T0 + HOUR,
  candidates: [candidate()],
  chosen_index: 0,
  ...over,
});

describe('row rules: one bad input for each', () => {
  it('accepts the clean row that every case below changes', () => {
    expect(ruleOf([run(1)])).toBe('accepted');
  });

  it.each<[RowRule, string, RunRecord[], PullRecord | null]>([
    ['Q1', 'no snapshot', [run(1, { decision: null })], pull(1)],
    [
      'Q1',
      'snapshot written after the start',
      [run(1, { decision: decision({ decided_at: T0 + HOUR + 1001 }) })],
      pull(1),
    ],
    ['Q2', 'no host version', [run(1, { host_version: null })], pull(1)],
    [
      'Q2',
      'host from before the pin release',
      [run(1, { host_version: '2.1.9' })],
      pull(1),
    ],
    ['Q3', 'no pull record', [run(1)], null],
    ['Q3', 'no CI result', [run(1)], pull(1, { ci_attempts: [] })],
    [
      'Q3',
      'cancelled',
      [run(1)],
      pull(1, { ci_attempts: [attempt(1, { result: 'cancelled' })] }),
    ],
    [
      'Q3',
      'still running',
      [run(1)],
      pull(1, { ci_attempts: [attempt(1, { completed_at: null })] }),
    ],
    [
      'Q3',
      'same commit failed, then passed',
      [run(1)],
      pull(1, {
        ci_attempts: [
          attempt(1, { result: 'fail' }),
          attempt(1, {
            started_at: T0 + 2 * HOUR,
            completed_at: T0 + 3 * HOUR,
          }),
        ],
      }),
    ],
    [
      'Q4',
      'two models in one pull request',
      [
        run(1),
        run(1, {
          run_id: 'run-b',
          requested_model: 'model-b',
          resolved_model: 'model-b',
        }),
      ],
      pull(1),
    ],
    [
      'Q4',
      'two lanes in one pull request',
      [run(1), run(1, { run_id: 'run-b', lane: 'lane-b' })],
      pull(1),
    ],
    [
      'Q4',
      'a second run of unknown phase',
      [run(1), run(1, { run_id: 'run-b', phase_kind: null })],
      pull(1),
    ],
    [
      'Q4',
      'too much work by nobody known',
      [run(1)],
      pull(1, { changed_code_files: ['src/a.ts', 'src/b.ts'] }),
    ],
    [
      'Q4',
      'file list from tool calls',
      [run(1, { changed_files_source: 'tool' })],
      pull(1),
    ],
    [
      'Q4',
      'no file list',
      [run(1, { changed_files: null, changed_files_source: null })],
      pull(1),
    ],
    ['Q4', 'no code files', [run(1)], pull(1, { changed_code_files: [] })],
    ['Q5', 'model unknown', [run(1, { resolved_model: null })], pull(1)],
    [
      'Q5',
      'another model ran',
      [run(1, { requested_model: 'model-z' })],
      pull(1),
    ],
    [
      'Q5',
      'another model was chosen',
      [
        run(1, {
          decision: decision({ candidates: [candidate({ model: 'model-z' })] }),
        }),
      ],
      pull(1),
    ],
    [
      'Q6',
      'the student model ran',
      [
        run(1, {
          requested_model: 'unsloth/qwen4-35b-a3b-GGUF',
          resolved_model: 'unsloth/qwen4-35b-a3b-GGUF',
          decision: decision({ candidates: [candidate({ model: null })] }),
        }),
      ],
      pull(1),
    ],
    [
      'Q6',
      'the student lane ran a review',
      [
        run(1),
        run(1, {
          run_id: 'run-b',
          lane: 'Intern',
          phase_kind: { value: 'review', origin: 'host' },
        }),
      ],
      pull(1),
    ],
    [
      'Q6',
      'the student made the choice',
      [run(1, { decision_model: 'Qwen4-35B-A3B' })],
      pull(1),
    ],
    ['Q7', 'user stop', [run(1, { failure_class: 'user-stop' })], pull(1)],
    ['Q7', 'usage limit', [run(1, { failure_class: 'usage-limit' })], pull(1)],
    ['Q7', 'end state unknown', [run(1, { failure_class: null })], pull(1)],
    [
      'Q9',
      'only agent-chosen task facts',
      [
        run(1, {
          machine_capabilities: { value: [], origin: 'agent' },
          planned_tokens: { value: 5000, origin: 'agent' },
        }),
      ],
      pull(1),
    ],
  ])('%s: %s', (rule, _name, runs, pr) => {
    expect(ruleOf(runs, pr)).toBe(rule);
  });

  it.each([
    [
      'free text in an enum',
      { ...run(1), selection_source: 'because it is good' },
    ],
    ['an unknown key', { ...run(1), summary: 'text' }],
    [
      'prose as a capability',
      {
        ...run(1),
        machine_capabilities: {
          value: ['Read source evidence'],
          origin: 'host',
        },
      },
    ],
    ['an absolute path', { ...run(1), changed_files: ['/srv/a.ts'] }],
  ])('Q8: %s', (_name, bad) => {
    expect(build([bad, pull(1)]).rejected[0].rule).toBe('Q8');
  });

  it('Q8: a malformed second run drops the pull request, not only the run', () => {
    const built = build([
      run(1),
      { ...run(1), run_id: 'run-b', lane: 'two words' },
      pull(1),
    ]);
    expect(built.rows).toHaveLength(0);
    expect(built.rejected[0].rule).toBe('Q8');
  });

  it('Q8: two pull records or contradictory copies of a run', () => {
    expect(build([run(1), pull(1), pull(1)]).rejected[0].rule).toBe('Q8');
    expect(
      build([run(1), run(1, { tokens: 5 }), pull(1)]).rejected[0].rule,
    ).toBe('Q8');
  });

  it('Q10: the bound counts bytes, so it never reports too little', () => {
    const content = 'é'.repeat(900);
    expect(maxPossibleTokens([{ role: 'user', content }])).toBe(1800 + 256);
  });
});

describe('unknown and missing values', () => {
  it('a copy of a run without a model never overwrites the known model', () => {
    const blank = run(1, { requested_model: null, resolved_model: null });
    for (const runs of [
      [run(1), blank],
      [blank, run(1)],
    ])
      expect(build([...runs, pull(1)]).rows[0].record.model).toBe('model-a');
  });

  it('a failure before the first result is known gives no label', () => {
    expect(firstCi(undefined)).toBeUndefined();
    expect(firstCi(pull(1), T0 + HOUR)).toBeUndefined();
  });

  it('a later commit does not change the first result', () => {
    const later = attempt(1, {
      commit: 'b'.repeat(40),
      started_at: T0 + 2 * HOUR,
      completed_at: T0 + 3 * HOUR,
    });
    expect(
      firstCi(pull(1, { ci_attempts: [later, attempt(1, { result: 'fail' })] }))
        ?.result,
    ).toBe('fail');
  });

  it('skills stay unknown unless the host confirmed none', () => {
    expect(build([run(1), pull(1)]).rows[0].record.skill_count).toBeNull();
    expect(
      build([run(1, { skills_delivered: [] }), pull(1)]).rows[0].record
        .skill_count,
    ).toBe(0);
  });

  it('allows 20% unclaimed files and no more', () => {
    const files = ['a', 'b', 'c', 'd', 'e'];
    const some = [run(1, { changed_files: files.slice(0, 4) })];
    expect(
      unclaimedShare(some, pull(1, { changed_code_files: files })),
    ).toBeCloseTo(0.2);
    expect(ruleOf(some, pull(1, { changed_code_files: files }))).toBe(
      'accepted',
    );
  });
});

describe('what reaches the model', () => {
  it('history holds only results known before the decision', () => {
    const records = [
      run(1),
      pull(1),
      run(2),
      pull(2, {
        ci_attempts: [
          attempt(2, { completed_at: T0 + 50 * HOUR, result: 'fail' }),
        ],
      }),
      run(5),
      pull(5),
      run(9),
      pull(9),
    ];
    const row = build(records).rows.find(
      (item) => item.record.decided_at === T0 + 5 * HOUR,
    );
    expect(row?.record.input.history).toEqual({
      passes: 1,
      fails: 0,
      unknowns: 1,
      median_minutes: 10,
    });
  });

  it('changing any fact from after the start leaves the prompt unchanged', () => {
    const prompt = (runs: RunRecord[], pr: PullRecord) =>
      build([...runs, pr]).rows[0].messages[0];
    const base = prompt([run(1)], pull(1));
    const other = prompt(
      [
        run(1, {
          tokens: 9_999_999,
          ended_at: T0 + 40 * HOUR,
          changed_files: ['src/a.ts', 'x'],
        }),
      ],
      pull(1, {
        ci_attempts: [attempt(1, { result: 'fail' })],
        files_changed: 99,
        lines_changed: 9999,
        rework: 7,
      }),
    );
    expect(other).toEqual(base);
  });

  it('withholds agent-chosen fields and counts them', () => {
    const built = build([
      run(1, { planned_tokens: { value: 4321, origin: 'agent' } }),
      pull(1),
    ]);
    expect(built.rows[0].messages[0].content).toContain(
      'planned_tokens=unknown',
    );
    expect(JSON.stringify(built.rows[0])).not.toContain('4321');
    expect(built.counts.withheldAgentFields['planned_tokens']).toBe(1);
  });

  it('never names the lane, model, task, path or pull request', () => {
    const [row] = build([run(1), pull(1)]).rows;
    const text = JSON.stringify(row.messages);
    for (const word of ['lane-a', 'model-a', 'task-1', 'repo', 'src/'])
      expect(text).not.toContain(word);
    for (const word of ['task-1', 'repo#', 'src/', 'run-1'])
      expect(JSON.stringify(row.record)).not.toContain(word);
  });

  it('renders these exact bytes', () => {
    expect(renderPrompt(build([run(1), pull(1)]).rows[0].record.input))
      .toMatchInlineSnapshot(`
      "Predict the first CI result if this candidate does the task. Answer pass or fail.
      task:
      phase=implement
      needs=none
      planned_tokens=5000
      candidate:
      effort=medium
      context_tokens=200000
      has=browser
      limit_state=confirmed-room
      used_pct=12
      hours_to_reset=30.3
      billing=subscription
      history:
      passes=0 fails=0 unknowns=0
      median_minutes=unknown"
    `);
  });
});

describe('blocked sets', () => {
  it.each([
    ['routing-outcome', 'full'],
    ['routing-choice', 'strict'],
    ['memories', 'strict'],
    ['transcripts', 'strict'],
    ['anything-new', 'strict'],
    ['routing-outcome', ''],
  ])('refuses %s/%s', (set, profile) => {
    expect(() => assertSetAllowed(set, profile)).toThrow(BlockedSetError);
  });
});

describe('source errors name a line and never its content', () => {
  it.each([
    ['broken JSON', `${toSource([])}\n{"k": SECRETVALUE`],
    ['a missing header', JSON.stringify({ ...run(1), run_id: 'SECRETVALUE' })],
    ['an unknown kind', toSource([{ kind: 'SECRETVALUE' }])],
    [
      'a bad record without a pull request key',
      toSource([{ kind: 'run', note: 'SECRETVALUE' }]),
    ],
  ])('%s', (_name, text) => {
    let message = '';
    try {
      parseSource(text);
    } catch (error) {
      expect(error).toBeInstanceOf(SourceError);
      message = (error as Error).message;
    }
    expect(message).toMatch(/line \d/);
    expect(message).not.toContain('SECRETVALUE');
  });
});
