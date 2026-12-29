import { WorkerSessionIndex } from './worker-session-index';

it('only scans granted workspaces and refreshes after a miss', async () => {
  const list = jest.fn(async (workspaceId: string) =>
    workspaceId === 'inside' ? ['inside-session'] : ['outside-session'],
  );
  const index = new WorkerSessionIndex(list);
  const grant = { machineId: 'machine', workspaceIds: ['inside'] };
  expect(await index.workspaceOf('outside-session', grant)).toBeUndefined();
  expect(list).toHaveBeenCalledWith('inside');
  expect(list).not.toHaveBeenCalledWith('outside');
  expect(await index.workspaceOf('inside-session', grant)).toBe('inside');
});

it('refuses ambiguous legacy IDs even after a cached hit, and scopes explicit lookups', async () => {
  const ids = new Set(['a']);
  const index = new WorkerSessionIndex(async (w) =>
    ids.has(w) ? ['same'] : [],
  );
  const grant = { machineId: 'm', workspaceIds: ['a', 'b'] };
  expect(await index.workspaceOf('same', grant)).toBe('a');
  ids.add('b');
  expect(await index.workspaceOf('same', grant)).toBeUndefined();
  expect(
    await index.workspaceOf('same', { ...grant, workspaceIds: ['b'] }),
  ).toBe('b');
  ids.delete('b');
  expect(await index.workspaceOf('same', grant)).toBe('a');
  index.remember('same', 'b');
  expect(await index.workspaceOf('same', grant)).toBeUndefined();
});
