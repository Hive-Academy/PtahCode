import {
  assertSetAllowed,
  BlockedSetError,
  buildSet,
  firstCi,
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

/** Everything is training data here, because the cut-off lies after all rows. */
const LATER = T0 + 900 * HOUR;
const build = (records: readonly unknown[]) => {
  const built = buildSet(parseSource(toSource(records)), OPTIONS, { cutoff: LATER });
  return { ...built, rows: built.train };
};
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
    ['Q1', 'a later snapshot written after its run started', [
      run(1),
      run(2, {
        pr_key: 'repo#1', task_id: 'task-1', decision: decision({ decided_at: T0 + 2 * HOUR + 1001 }),
      }),
    ], pull(1)],
    ['Q3', 'CI from before the work ended', [run(3, { pr_key: 'repo#1', task_id: 'task-1' })], pull(1)],
    ['Q3', 'a later attempt does not replace a first one from before the work',
      [run(3, { pr_key: 'repo#1', task_id: 'task-1' })],
      pull(1, { ci_attempts: [attempt(1), attempt(3)] })],
    ['Q3', 'CI from after the snapshot time', [run(1)],
      pull(1, { ci_attempts: [attempt(1, { completed_at: T0 + 1001 * HOUR })] })],
    ['Q5', 'a later snapshot names another model', [
      run(1),
      run(2, {
        pr_key: 'repo#1', task_id: 'task-1',
        decision: decision({
          decided_at: T0 + 2 * HOUR, candidates: [candidate({ model: 'Qwen4-35B-A3B' })],
        }),
      }),
    ], pull(1)],
    ['Q7', 'login failure', [run(1, { failure_class: 'auth' })], pull(1)],
    ['Q7', 'infrastructure failure', [run(1, { failure_class: 'infrastructure' })], pull(1)],
    ['Q1', 'no snapshot', [run(1, { decision: null })], pull(1)],
    ['Q1', 'a review snapshot written after its start', [
      run(1),
      run(1, {
        run_id: 'run-b', phase_kind: { value: 'review', origin: 'host' },
        decision: decision({ decided_at: T0 + HOUR + 1001 }),
      }),
    ], pull(1)],
    ['Q6', 'the student lane was chosen for a review', [
      run(1),
      run(1, {
        run_id: 'run-b', phase_kind: { value: 'review', origin: 'host' },
        decision: decision({ candidates: [candidate({ lane: 'intern' })] }),
      }),
    ], pull(1)],
    ['Q6', 'the student was chosen for a review, and what ran is unknown', [
      run(1),
      run(1, {
        run_id: 'run-b', resolved_model: null, requested_model: null, decision_model: null,
        phase_kind: { value: 'review', origin: 'host' },
        decision: decision({ candidates: [candidate({ model: 'Qwen4-35B-A3B' })] }),
      }),
    ], pull(1)],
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
      pull(1, { unclaimed_share: 0.21 }),
    ],
    ['Q4', 'share unknown', [run(1)], pull(1, { unclaimed_share: null })],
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
    ['Q10', 'a row that may not fit the window', [run(1, {
      machine_capabilities: { value: Array(300).fill('browser'), origin: 'host' },
    })], pull(1)],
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
    ['a path as a model', { ...run(1), resolved_model: 'C:/team/private-proposal.txt' }],
    ['a run from after the snapshot time', { ...run(1), ended_at: T0 + 1001 * HOUR }],
    ['a list of paths', { ...run(1), changed_files: ['src/a.ts'] }],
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
    expect(firstCi(undefined, LATER, 0)).toBeUndefined();
    expect(firstCi(pull(1), T0 + HOUR, 0)).toBeUndefined();
  });

  it('a later commit does not change the first result', () => {
    const later = attempt(1, {
      commit: 'b'.repeat(40),
      started_at: T0 + 2 * HOUR,
      completed_at: T0 + 3 * HOUR,
    });
    const pr = pull(1, { ci_attempts: [later, attempt(1, { result: 'fail' })] });
    expect(firstCi(pr, LATER, 0)?.result).toBe('fail');
  });

  it('skills stay unknown unless the host confirmed none', () => {
    expect(build([run(1), pull(1)]).rows[0].record.skill_count).toBeNull();
    expect(
      build([run(1, { skills_delivered: [] }), pull(1)]).rows[0].record
        .skill_count,
    ).toBe(0);
  });

  it('allows 20% unclaimed files', () => {
    expect(ruleOf([run(1)], pull(1, { unclaimed_share: 0.2 }))).toBe('accepted');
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

  it('work added later to an earlier pull request does not change history', () => {
    const second = (extra: readonly unknown[]) =>
      build([run(1), run(2), pull(2), ...extra]).rows
        .find((row) => row.record.decided_at === T0 + 2 * HOUR)?.messages[0];
    const base = second([pull(1)]);
    expect(base?.content).toContain('passes=1');
    const rest = { pr_key: 'repo#1', task_id: 'task-1' };
    expect(second([pull(1), run(4, rest)])).toEqual(base);
    expect(second([pull(1), run(4, {
      ...rest, lane: 'intern', phase_kind: { value: 'review', origin: 'host' },
    })])).toEqual(base);
    expect(second([pull(1, { unclaimed_share: 0.9, rework: 3 })])).toEqual(base);
    expect(second([pull(1, {
      ci_attempts: [
        attempt(1),
        attempt(1, { started_at: T0 + 3 * HOUR, completed_at: T0 + 4 * HOUR, result: 'fail' }),
      ],
    })])).toEqual(base);
  });

  const secondRow = (records: readonly unknown[]) =>
    build(records).rows.find((row) => row.record.decided_at === T0 + 2 * HOUR)?.messages[0];

  it('a later malformed run does not erase earlier history', () => {
    const base = [run(1), pull(1), run(2), pull(2)];
    const later = { ...run(4, { pr_key: 'repo#1', task_id: 'task-1' }), extra: true };
    expect(secondRow([...base, later])).toEqual(secondRow(base));
    expect(secondRow(base)?.content).toContain('passes=1');
  });

  it('a contradictory copy changes history only from its own start on', () => {
    // The older version sorts first as text, but it is the later copy.
    const copy = run(4, {
      run_id: 'run-1', pr_key: 'repo#1', task_id: 'task-1', host_version: '2.9.0',
    });
    const base = [run(2), pull(2), pull(1)];
    for (const copies of [[run(1), copy], [copy, run(1)]]) {
      const records = [...copies, ...base, run(5), pull(5)];
      expect(secondRow(records)?.content).toContain('passes=1');
      const last = build(records).rows.find((row) => row.record.decided_at === T0 + 5 * HOUR);
      expect(last?.record.input.history.passes).toBe(1);
    }
  });

  it('a malformed run that was visible at the decision removes the peer', () => {
    const bad = { ...run(1, { run_id: 'run-b' }), extra: true };
    expect(secondRow([run(1), bad, pull(1), run(2), pull(2)])?.content).toContain('passes=0');
  });

  it('the content of a snapshot from after the start never changes history', () => {
    const late = (model: string) => secondRow([
      run(1, { decision: decision({ decided_at: T0 + 4 * HOUR, candidates: [candidate({ model })] }) }),
      pull(1), run(2), pull(2),
    ]);
    expect(late('model-b')).toEqual(late('model-a'));
    expect(late('Qwen4-35B-A3B')).toEqual(late('model-a'));
  });

  it('a later run does not take the place of a first run that is still open', () => {
    const prompt = build([
      run(1, { ended_at: T0 + 6 * HOUR }),
      run(2, { pr_key: 'repo#1', task_id: 'task-1' }),
      pull(1, { ci_attempts: [attempt(3)] }),
      run(5), pull(5),
    ]).rows[0].messages[0].content;
    expect(prompt).toContain('passes=0 fails=0 unknowns=0');
  });

  it('changing any fact from after the start leaves the prompt unchanged', () => {
    const prompt = (runs: RunRecord[], pr: PullRecord) =>
      build([...runs, pr]).rows[0].messages[0];
    const base = prompt([run(1)], pull(1));
    const other = prompt(
      [
        run(1, {
          tokens: 9_999_999,
          ended_at: T0 + HOUR + 690_000,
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
    ['a bad run without a readable task',
      toSource([{ ...run(1), task_id: undefined, note: 'SECRETVALUE' }])],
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
