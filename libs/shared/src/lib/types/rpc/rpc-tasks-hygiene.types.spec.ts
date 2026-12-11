import {
  computeDoctorBatchCloseOut,
  isDoctorBatchRetirementKind,
  rowStartsCloseOutRun,
  type DoctorBatchRowKind,
} from './rpc-tasks-hygiene.types';

function row(
  id: string,
  kind: DoctorBatchRowKind,
  opts: { taskId?: string; becomesTerminal?: boolean; ageDays?: number } = {},
) {
  return {
    id,
    kind,
    taskId: opts.taskId ?? id.split(':')[1] ?? id,
    becomesTerminal: opts.becomesTerminal ?? true,
    ageDays: opts.ageDays ?? 10,
  };
}

describe('computeDoctorBatchCloseOut (Finding 3)', () => {
  it('classifies retirement kinds vs fix kinds accurately', () => {
    expect(isDoctorBatchRetirementKind('merged')).toBe(true);
    expect(isDoctorBatchRetirementKind('superseded')).toBe(true);
    expect(isDoctorBatchRetirementKind('artifacts')).toBe(true);
    expect(isDoctorBatchRetirementKind('repair')).toBe(false);
    expect(isDoctorBatchRetirementKind('adopt')).toBe(false);

    expect(rowStartsCloseOutRun(row('superseded:T1', 'superseded'))).toBe(false);
    expect(rowStartsCloseOutRun(row('merged:T2', 'merged'))).toBe(false);
    expect(rowStartsCloseOutRun(row('artifacts:T3', 'artifacts'))).toBe(false);
    expect(rowStartsCloseOutRun(row('repair:T4', 'repair'))).toBe(true);
    expect(
      rowStartsCloseOutRun(row('repair:T5', 'repair', { becomesTerminal: false })),
    ).toBe(false);
  });

  it('produces 0 close-out runs and 0 deferrals for one superseded row with close-out enabled', () => {
    const result = computeDoctorBatchCloseOut(
      [row('superseded:TASK_1', 'superseded', { becomesTerminal: true, ageDays: 40 })],
      { closeOutHookEnabled: true, queueCap: 2 },
    );
    expect(result).toEqual({
      terminalRowIds: ['superseded:TASK_1'],
      retiredTerminalRowIds: ['superseded:TASK_1'],
      admittedRunRowIds: [],
      deferredRunRowIds: [],
      applicableCount: 1,
    });
  });

  it('splits retired terminal rows from close-out admissions and queueCap deferrals in a mixed batch', () => {
    const result = computeDoctorBatchCloseOut(
      [
        row('superseded:TASK_SUP', 'superseded', { becomesTerminal: true, ageDays: 90 }),
        row('merged:TASK_WEAK', 'merged', { becomesTerminal: true, ageDays: 80 }),
        row('merged:TASK_STRONG', 'merged', { becomesTerminal: false, ageDays: 70 }),
        row('repair:TASK_NEW', 'repair', { becomesTerminal: true, ageDays: 5 }),
        row('repair:TASK_OLD', 'repair', { becomesTerminal: true, ageDays: 50 }),
        row('adopt:TASK_OPEN', 'adopt', { becomesTerminal: false, ageDays: 20 }),
      ],
      { closeOutHookEnabled: true, queueCap: 1 },
    );

    expect(result).toEqual({
      terminalRowIds: [
        'superseded:TASK_SUP',
        'merged:TASK_WEAK',
        'repair:TASK_NEW',
        'repair:TASK_OLD',
      ],
      retiredTerminalRowIds: ['superseded:TASK_SUP', 'merged:TASK_WEAK'],
      admittedRunRowIds: ['repair:TASK_OLD'],
      deferredRunRowIds: ['repair:TASK_NEW'],
      applicableCount: 5,
    });
  });

  it('produces 0 runs and 0 deferrals when close-out hook is disabled', () => {
    const result = computeDoctorBatchCloseOut(
      [
        row('repair:TASK_1', 'repair', { becomesTerminal: true, ageDays: 30 }),
        row('repair:TASK_2', 'repair', { becomesTerminal: true, ageDays: 10 }),
      ],
      { closeOutHookEnabled: false, queueCap: 1 },
    );
    expect(result).toEqual({
      terminalRowIds: ['repair:TASK_1', 'repair:TASK_2'],
      retiredTerminalRowIds: [],
      admittedRunRowIds: [],
      deferredRunRowIds: [],
      applicableCount: 2,
    });
  });
});
