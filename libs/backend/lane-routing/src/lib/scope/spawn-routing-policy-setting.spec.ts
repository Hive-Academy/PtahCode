import { SpawnRoutingPolicySetting } from './spawn-routing-policy-setting';

describe('SpawnRoutingPolicySetting', () => {
  it.each([
    ['off', 'off'],
    ['advise', 'advise'],
    ['enforce', 'enforce'],
    [undefined, 'enforce'],
    [null, 'enforce'],
    [42, 'enforce'],
    ['', 'enforce'],
    ['ENFORCE', 'enforce'],
    [' off ', 'enforce'],
    ['ADVISE', 'enforce'],
  ])('reads %p as %p using one configuration lookup', (stored, policy) => {
    const getConfiguration = jest.fn().mockReturnValue(stored);
    expect(new SpawnRoutingPolicySetting({ getConfiguration }).read()).toBe(policy);
    expect(getConfiguration).toHaveBeenCalledTimes(1);
    expect(getConfiguration).toHaveBeenCalledWith('ptah', 'agentOrchestration.spawnRoutingPolicy');
  });

  it('keeps the current snapshot and reads the latest policy on the next call', () => {
    const getConfiguration = jest.fn().mockReturnValueOnce('off').mockReturnValueOnce('advise');
    const setting = new SpawnRoutingPolicySetting({ getConfiguration });
    const snapshot = setting.read();
    expect(setting.read()).toBe('advise');
    expect(snapshot).toBe('off');
    expect(getConfiguration).toHaveBeenCalledTimes(2);
  });

  it('defaults to enforce when the configuration read throws', () => {
    const getConfiguration = jest.fn(() => { throw new Error('unreadable'); });
    expect(new SpawnRoutingPolicySetting({ getConfiguration }).read()).toBe('enforce');
    expect(getConfiguration).toHaveBeenCalledTimes(1);
  });
});
