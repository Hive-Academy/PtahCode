import { laneDefaultOperations } from './providers-lane-default-operations';

it('accepts an absent Codex API row after clearing its last setting', async () => {
  const rpc = jest
    .fn()
    .mockResolvedValueOnce({
      cliLaneDefaults: { 'codex-api': { network: 'deny' } },
    })
    .mockResolvedValueOnce({ success: true })
    .mockResolvedValueOnce({ cliLaneDefaults: { codex: { network: 'deny' } } });
  const patch = { 'codex-api': { network: null } };
  const [operation] = laneDefaultOperations(patch, rpc);
  await expect(operation.write()).resolves.toBe(true);
  expect(rpc).toHaveBeenCalledWith('agent:setConfig', {
    cliLaneDefaults: patch,
  });
  await expect(operation.readBack?.()).resolves.toBe(true);
});

const fullDefaultDetectedClis = [
  {
    cli: 'codex' as const,
    installed: true,
    messagingMode: 'none' as const,
    manifest: {
      permissionModes: {
        plan: {
          state: 'supported' as const,
          networkModes: ['allow', 'deny'] as const,
        },
        ask: {
          state: 'supported' as const,
          networkModes: ['allow', 'deny'] as const,
        },
        'auto-edit': {
          state: 'supported' as const,
          networkModes: ['allow', 'deny'] as const,
        },
        yolo: {
          state: 'supported' as const,
          networkModes: ['allow', 'deny'] as const,
        },
      },
      networkModes: {
        allow: { state: 'supported' as const },
        deny: { state: 'supported' as const },
      },
    },
  },
];

it('refuses a stale remote reset when the fresh host row was lowered before dispatch', async () => {
  const rpc = jest.fn().mockResolvedValueOnce({
    cliLaneDefaults: { codex: { permission: 'plan', network: 'deny' } },
  });
  const [operation] = laneDefaultOperations({ codex: null }, rpc, {
    isRemoteClient: true,
    detectedClis: fullDefaultDetectedClis,
  });
  await expect(operation.write()).resolves.toBe(false);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalledWith('agent:setConfig', expect.anything());
});

it('refuses a stale remote full-access undo when the fresh host row was lowered before dispatch', async () => {
  const rpc = jest.fn().mockResolvedValueOnce({
    cliLaneDefaults: { codex: { permission: 'plan', network: 'deny' } },
  });
  const [operation] = laneDefaultOperations(
    { codex: { permission: 'yolo', network: 'allow' } },
    rpc,
    { isRemoteClient: true, detectedClis: fullDefaultDetectedClis },
  );
  await expect(operation.write()).resolves.toBe(false);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalledWith('agent:setConfig', expect.anything());
});

it('refuses a remote reset when a saved Codex row holds only network: allow', async () => {
  const rpc = jest.fn().mockResolvedValueOnce({
    cliLaneDefaults: { codex: { network: 'allow' } },
    codexSandboxMode: 'workspace-write-network',
  });
  const [operation] = laneDefaultOperations({ codex: null }, rpc, {
    isRemoteClient: true,
    detectedClis: fullDefaultDetectedClis,
  });
  await expect(operation.write()).resolves.toBe(false);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalledWith('agent:setConfig', expect.anything());
});

it('refuses a stale remote full-access undo when the host row holds only network: allow', async () => {
  const rpc = jest.fn().mockResolvedValueOnce({
    cliLaneDefaults: { codex: { network: 'allow' } },
    codexSandboxMode: 'workspace-write-network',
  });
  const [operation] = laneDefaultOperations(
    { codex: { permission: 'yolo', network: 'allow' } },
    rpc,
    { isRemoteClient: true, detectedClis: fullDefaultDetectedClis },
  );
  await expect(operation.write()).resolves.toBe(false);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalledWith('agent:setConfig', expect.anything());
});

it('allows full access and reset for a device with a complete capability', async () => {
  for (const choice of [
    { permission: 'yolo' as const, network: 'allow' as const },
    null,
  ]) {
    const rpc = jest
      .fn()
      .mockResolvedValueOnce({
        cliLaneDefaults: { codex: { permission: 'plan', network: 'deny' } },
      })
      .mockResolvedValueOnce({ success: true });
    const [operation] = laneDefaultOperations({ codex: choice }, rpc, {
      isRemoteClient: true,
      fullAutoAvailable: true,
    });
    await expect(operation.write()).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith('agent:setConfig', {
      cliLaneDefaults: { codex: choice },
    });
  }
});
