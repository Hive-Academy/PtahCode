import {
  queryWindowsProcesses,
  WindowsOrphanDescendants,
  WindowsOrphanSurvivorError,
  type ProcessRow,
} from './windows-orphan-descendants';

const rootStartedAtMs = 10_000;
const rootExitedAtMs = 20_000;
const row = (
  pid: number,
  parent: number,
  created: number | string | null,
): ProcessRow => ({
  ProcessId: pid,
  ParentProcessId: parent,
  CreationDate: typeof created === 'number' ? `/Date(${created})/` : created,
});

function setup(live: ProcessRow[], now?: () => number) {
  const query = jest.fn(async () => live);
  const kill = jest.fn(async (_pid: number) => undefined);
  const onError = jest.fn();
  const orphan = new WindowsOrphanDescendants(
    10,
    rootStartedAtMs,
    rootExitedAtMs,
    query,
    kill,
    onError,
    now,
  );
  return { orphan, query, kill, onError };
}

describe('WindowsOrphanDescendants', () => {
  it('stops a direct child created within the root lifetime', async () => {
    const { orphan, query, kill } = setup([row(11, 10, 15_000)]);
    await orphan.stop();
    expect(query).toHaveBeenCalledTimes(3);
    expect(kill).toHaveBeenCalledWith(11);
  });

  it('rejects a child created before the root start', async () => {
    const { orphan, kill } = setup([row(11, 10, 8_000)]);
    await orphan.stop();
    expect(kill).not.toHaveBeenCalled();
  });

  it('rejects a child created after the root exit', async () => {
    const { orphan, kill } = setup([row(11, 10, 22_000)]);
    await orphan.stop();
    expect(kill).not.toHaveBeenCalled();
  });

  it('rejects a child of a reused root PID one millisecond after exit and its descendant', async () => {
    const { orphan, kill } = setup([
      row(11, 10, rootExitedAtMs + 1),
      row(12, 11, rootExitedAtMs + 2),
    ]);
    await orphan.stop();
    expect(kill).not.toHaveBeenCalled();
  });

  it('cannot link an orphan grandchild after its intermediate parent exits', async () => {
    const { orphan, kill } = setup([row(12, 11, 16_000)]);
    await orphan.stop();
    expect(kill).not.toHaveBeenCalled();
  });

  it('never stops a row carrying the exited root PID', async () => {
    const { orphan, kill } = setup([row(10, 1, 15_000)]);
    await orphan.stop();
    expect(kill).not.toHaveBeenCalled();
  });

  it('stops a live selected child before its own child', async () => {
    const { orphan, query, kill } = setup([
      row(11, 10, 15_000),
      row(12, 11, 16_000),
    ]);
    await orphan.stop();
    expect(query).toHaveBeenCalledTimes(3);
    expect(kill.mock.calls.map(([pid]) => pid)).toEqual([11, 12]);
  });

  it('does not kill a PID reused between selection and the second query', async () => {
    const { orphan, query, kill } = setup([row(11, 10, 15_000)]);
    query
      .mockResolvedValueOnce([row(11, 10, 15_000)])
      .mockResolvedValueOnce([row(11, 10, 15_001)]);
    await orphan.stop();
    expect(kill).not.toHaveBeenCalled();
  });

  it('kills nothing and reports one error if the second query fails', async () => {
    const { orphan, query, kill, onError } = setup([row(11, 10, 15_000)]);
    query
      .mockResolvedValueOnce([row(11, 10, 15_000)])
      .mockRejectedValueOnce(new Error('second query failed'));
    await orphan.stop();
    expect(kill).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'second query failed' }),
    );
  });

  it('rejects a row older than its selected parent', async () => {
    const { orphan, kill } = setup([row(11, 10, 15_000), row(12, 11, 14_000)]);
    await orphan.stop();
    expect(kill.mock.calls.map(([pid]) => pid)).toEqual([11]);
  });

  it('skips null and unparsable dates and accepts ISO dates', async () => {
    const started = Date.parse('2026-11-17T00:00:00.000Z');
    const query = jest.fn(async () => [
      row(11, 10, null),
      row(12, 10, 'not a date'),
      row(13, 10, new Date(started + 500).toISOString()),
    ]);
    const kill = jest.fn(async (_pid: number) => undefined);
    const orphan = new WindowsOrphanDescendants(
      10,
      started,
      started + 1_000,
      query,
      kill,
      jest.fn(),
    );
    await orphan.stop();
    expect(kill.mock.calls.map(([pid]) => pid)).toEqual([13]);
  });

  it('reports query failure once', async () => {
    const query = jest.fn(async (): Promise<ProcessRow[]> => {
      throw new Error('CIM unavailable');
    });
    const onError = jest.fn();
    const orphan = new WindowsOrphanDescendants(
      10,
      10_000,
      20_000,
      query,
      jest.fn(),
      onError,
    );
    await orphan.stop();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'CIM unavailable' }),
    );
  });

  it('leaves no live shell to run its next command after its child dies', async () => {
    const live = new Map(
      [row(11, 10, 15_000), row(12, 11, 16_000), row(13, 12, 17_000)].map(
        (item) => [item.ProcessId, item],
      ),
    );
    const nextCommands: number[] = [];
    const killTree = (pid: number) => {
      for (const item of [...live.values()])
        if (item.ParentProcessId === pid) killTree(item.ProcessId);
      live.delete(pid);
    };
    const { orphan, query, kill, onError } = setup([]);
    query.mockImplementation(async () => [...live.values()]);
    kill.mockImplementation(async (pid) => {
      const target = live.get(pid);
      if (!target) throw new Error(`process ${pid} not found`);
      killTree(pid);
      if (live.has(target.ParentProcessId))
        nextCommands.push(target.ParentProcessId);
    });
    await orphan.stop();
    expect(live.size).toBe(0);
    expect(nextCommands).toEqual([]);
    expect(kill.mock.calls.map(([pid]) => pid)).toEqual([11, 12, 13]);
    expect(query).toHaveBeenCalledTimes(3);
    expect(onError).not.toHaveBeenCalled();
  });

  it('continues through the tree, then reports each failed kill with its survivor', async () => {
    const { orphan, query, kill, onError } = setup([
      row(11, 10, 15_000),
      row(12, 11, 16_000),
      row(13, 12, 17_000),
    ]);
    kill
      .mockRejectedValueOnce(new Error('denied 11'))
      .mockRejectedValueOnce(new Error('denied 12'));
    await orphan.stop();
    expect(kill.mock.calls.map(([pid]) => pid)).toEqual([11, 12, 13]);
    expect(query).toHaveBeenCalledTimes(3);
    expect(onError.mock.calls.map(([error]) => error)).toEqual([
      new Error('denied 11'),
      new WindowsOrphanSurvivorError(11),
      new Error('denied 12'),
      new WindowsOrphanSurvivorError(12),
    ]);
  });

  it.each([
    { name: 'is already gone', remaining: [] },
    { name: 'left its PID to a new process', remaining: [row(11, 10, 15_001)] },
  ])(
    'reports nothing when the process of a failed kill $name',
    async ({ remaining }) => {
      const { orphan, query, kill, onError } = setup(remaining);
      query
        .mockResolvedValueOnce([row(11, 10, 15_000)])
        .mockResolvedValueOnce([row(11, 10, 15_000)]);
      kill.mockRejectedValueOnce(new Error('not found'));
      await orphan.stop();
      expect(query).toHaveBeenCalledTimes(3);
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it('reports the kill error when the survivor query fails', async () => {
    const { orphan, query, kill, onError } = setup([]);
    query
      .mockResolvedValueOnce([row(11, 10, 15_000)])
      .mockResolvedValueOnce([row(11, 10, 15_000)])
      .mockRejectedValueOnce(new Error('third query failed'));
    kill.mockRejectedValueOnce(new Error('denied'));
    await orphan.stop();
    expect(onError.mock.calls.map(([error]) => error)).toEqual([
      new Error('third query failed'),
      new Error('denied'),
    ]);
  });

  describe('sweep for processes created during the cleanup', () => {
    const killedAtMs = 30_000;
    const sweep = (...swept: ProcessRow[]) => {
      const result = setup(swept, () => killedAtMs);
      result.query
        .mockResolvedValueOnce([row(11, 10, 15_000)])
        .mockResolvedValueOnce([row(11, 10, 15_000)]);
      return result;
    };
    const killed = (kill: jest.Mock) => kill.mock.calls.map(([pid]) => pid);

    it('kills a new child of a killed process and its descendants, parents first', async () => {
      const { orphan, query, kill, onError } = sweep(
        row(22, 21, 29_500),
        row(21, 11, 29_000),
      );
      await orphan.stop();
      expect(killed(kill)).toEqual([11, 21, 22]);
      expect(query).toHaveBeenCalledTimes(3);
      expect(onError).not.toHaveBeenCalled();
    });

    it('kills a new child of a process that ended before its kill', async () => {
      const { orphan, query, kill } = setup(
        [row(21, 11, 29_000)],
        () => killedAtMs,
      );
      query.mockResolvedValueOnce([row(11, 10, 15_000)]);
      await orphan.stop();
      expect(killed(kill)).toEqual([21]);
      expect(query).toHaveBeenCalledTimes(3);
    });

    it.each([
      { name: 'made after its parent was killed', created: killedAtMs + 1 },
      { name: 'older than its parent', created: 14_999 },
    ])('does not kill a child $name', async ({ created }) => {
      const { orphan, kill } = sweep(row(21, 11, created));
      await orphan.stop();
      expect(killed(kill)).toEqual([11]);
    });

    it('does not kill the child of a process that reused the parent PID', async () => {
      const { orphan, kill } = sweep(row(11, 99, 28_000), row(21, 11, 29_000));
      await orphan.stop();
      expect(killed(kill)).toEqual([11]);
    });

    it('does not kill the child of a PID already reused at the second query', async () => {
      const { orphan, query, kill } = setup(
        [row(21, 11, 29_000)],
        () => killedAtMs,
      );
      query
        .mockResolvedValueOnce([row(11, 10, 15_000)])
        .mockResolvedValueOnce([row(11, 99, 28_000)]);
      await orphan.stop();
      expect(kill).not.toHaveBeenCalled();
    });

    it('reports a new process that survives its kill and does not sweep again', async () => {
      const { orphan, query, kill, onError } = sweep(row(21, 11, 29_000));
      kill
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('denied 21'));
      await orphan.stop();
      expect(killed(kill)).toEqual([11, 21]);
      expect(query).toHaveBeenCalledTimes(4);
      expect(onError.mock.calls.map(([error]) => error)).toEqual([
        new Error('denied 21'),
        new WindowsOrphanSurvivorError(21),
      ]);
    });

    it('reports a failed sweep query after successful kills', async () => {
      const { orphan, query, onError } = sweep();
      query.mockRejectedValueOnce(new Error('sweep failed'));
      await orphan.stop();
      expect(onError.mock.calls.map(([error]) => error)).toEqual([
        new Error('sweep failed'),
      ]);
    });
  });

  it('parses the PowerShell wire timestamp and reports query timeout', async () => {
    const run = jest
      .fn()
      .mockResolvedValueOnce(
        String.raw`[{"ProcessId":11,"ParentProcessId":10,"CreationDate":"\/Date(15000)\/"},{"ProcessId":12,"ParentProcessId":10,"CreationDate":null}]`,
      )
      .mockRejectedValueOnce(new Error('timed out'));
    await expect(queryWindowsProcesses(run)).resolves.toEqual([
      row(11, 10, 15_000),
      row(12, 10, null),
    ]);
    const onError = jest.fn();
    const orphan = new WindowsOrphanDescendants(
      10,
      10_000,
      20_000,
      () => queryWindowsProcesses(run),
      jest.fn(),
      onError,
    );
    await orphan.stop();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'timed out' }),
    );
    expect(run).toHaveBeenCalledWith(
      expect.stringContaining('powershell.exe'),
      expect.any(Array),
      3_000,
    );
  });
});
