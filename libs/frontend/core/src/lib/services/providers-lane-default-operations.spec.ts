import { laneDefaultOperations } from './providers-lane-default-operations';

it('accepts an absent Codex API row after clearing its last setting', async () => {
  const rpc = jest.fn()
    .mockResolvedValueOnce({ cliLaneDefaults: { 'codex-api': { network: 'deny' } } })
    .mockResolvedValueOnce({ success: true })
    .mockResolvedValueOnce({ cliLaneDefaults: { codex: { network: 'deny' } } });
  const patch = { 'codex-api': { network: null } };
  const [operation] = laneDefaultOperations(patch, rpc);
  await expect(operation.write()).resolves.toBe(true);
  expect(rpc).toHaveBeenCalledWith('agent:setConfig', { cliLaneDefaults: patch });
  await expect(operation.readBack?.()).resolves.toBe(true);
});
