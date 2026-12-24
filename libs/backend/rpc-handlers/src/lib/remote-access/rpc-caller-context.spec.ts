import {
  clientIdReference,
  currentRpcSource,
  INTERNAL_SOURCE,
  runDetached,
  runWithRpcSource,
} from './rpc-caller-context';

const desktop = { kind: 'desktop' } as const;
const remote = {
  kind: 'remote',
  deviceId: 'device',
  clientId: 'client',
} as const;

it('exposes the local window only inside its desktop dispatch', async () => {
  await runWithRpcSource({ kind: 'desktop', windowId: 12 }, async () => {
    await runWithRpcSource(remote, async () => {
      expect(currentRpcSource()).not.toHaveProperty('windowId');
    });
    expect(currentRpcSource()).toEqual({ kind: 'desktop', windowId: 12 });
  });
});

it.each([
  [desktop, remote],
  [remote, desktop],
])('isolates nested dispatches from %j', async (outer, inner) => {
  await runWithRpcSource(outer, async () => {
    await runWithRpcSource(inner, async () => {
      await Promise.resolve();
      expect(currentRpcSource()).toBe(inner);
      expect(runDetached(currentRpcSource)).toBe(INTERNAL_SOURCE);
    });
    expect(currentRpcSource()).toBe(outer);
  });
  expect(currentRpcSource()).toBe(INTERNAL_SOURCE);
});

it('expires descendants even if their dispatch failed', async () => {
  const read = jest.fn();
  await expect(
    runWithRpcSource(remote, async () => {
      setImmediate(() => read(currentRpcSource()));
      throw new Error('failed');
    }),
  ).rejects.toThrow('failed');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(read).toHaveBeenCalledWith(INTERNAL_SOURCE);
});

it('correlates unmodified client ids with a stable process-local log reference', () => {
  const id = 'abcdefab-1234-4567-8abc-abcdefabcdef';
  expect(clientIdReference(id)).toMatch(/^cid#[a-f0-9]{8}$/);
  expect(clientIdReference(id)).toBe(clientIdReference(id));
  expect(clientIdReference(id + 'x')).not.toBe(clientIdReference(id));
});
