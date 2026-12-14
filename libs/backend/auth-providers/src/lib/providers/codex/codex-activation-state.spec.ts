import 'reflect-metadata';
import { resolve } from 'node:path';
import { CodexActivationState, codexHomeDigest } from './codex-activation-state';

const home = resolve('home-one');
const other = resolve('home-two');
const sentinel = 'SENTINEL_STORE_ERROR';

function store(initial?: unknown) {
  let data = initial;
  return {
    get: <T>() => data as T,
    keys: () => [],
    update: jest.fn(async (_key: string, value: unknown) => { data = value; }),
    restart: () => store(JSON.parse(JSON.stringify(data))),
  };
}

describe('CodexActivationState', () => {
  it('persists only digest-indexed flags and generation across two restarts', async () => {
    const storage = store();
    const state = new CodexActivationState(storage);
    expect(await state.set(home, 'ptah')).toBe(true);
    const alias = home + '/sub/../';
    const second = storage.restart();
    const restored = new CodexActivationState(second);
    expect(restored.read(alias)?.ptahActivated).toBe(true);
    expect(restored.read(other)?.ptahActivated).toBe(false);
    await restored.set(other, 'external');
    const third = second.restart();
    const again = new CodexActivationState(third);
    expect(again.read(home)?.ptahActivated).toBe(true);
    expect(again.read(other)?.activeAccountConfirmed).toBe(true);
    expect(storage.update).toHaveBeenCalledWith('codex.connectionActivation.v1', {
      slotGeneration: 0,
      homes: { [codexHomeDigest(alias)]: { ptahActivated: true, activeAccountConfirmed: false } },
    });
    expect(codexHomeDigest(alias)).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(third.get())).not.toContain('home-one');
    expect(await again.invalidateSlot()).toBe(true);
    expect(third.get()).toEqual({ slotGeneration: 1, homes: {} });
  });

  it('never combines explicit consent with a saved activation', async () => {
    const state = new CodexActivationState(store());
    await state.set(home, 'external');
    await state.set(home, 'ptah');
    expect(state.read(home)).toMatchObject({ ptahActivated: true, activeAccountConfirmed: false });
    await state.set(home, 'external');
    expect(state.read(home)).toMatchObject({ ptahActivated: false, activeAccountConfirmed: true });
  });

  it.each([null, {}, { slotGeneration: -1, homes: {} }, {
    slotGeneration: 0, homes: { [codexHomeDigest(home)]: {
      ptahActivated: true, activeAccountConfirmed: true,
    } },
  }])('refuses malformed storage %j', async (data) => {
    const state = new CodexActivationState(store(data));
    expect(state.read(home)).toBeUndefined();
    expect(await state.set(home, 'ptah')).toBe(false);
    expect(await state.invalidateSlot()).toBe(false);
  });

  it('does not trust speculative memory after failed persistence', async () => {
    const storage = store();
    const write = storage.update.getMockImplementation();
    if (!write) throw new Error('Missing test storage writer');
    storage.update.mockImplementationOnce(async (key, value) => {
      await write(key, value);
      throw new Error(sentinel);
    });
    const state = new CodexActivationState(storage);
    await expect(state.set(home, 'ptah')).resolves.toBe(false);
    expect(new CodexActivationState(storage).read(home)).toBeUndefined();
    expect(JSON.stringify(storage.get())).not.toContain(sentinel);
  });

  it('fails closed on read failure and silently dropped updates', async () => {
    const storage = store();
    storage.update.mockResolvedValueOnce(undefined);
    expect(await new CodexActivationState(storage).set(home, 'external')).toBe(false);
    const broken = new CodexActivationState({ ...store(), get() { throw new Error(sentinel); } });
    expect(broken.read(home)).toBeUndefined();
    expect(await broken.invalidateSlot()).toBe(false);
  });
});
