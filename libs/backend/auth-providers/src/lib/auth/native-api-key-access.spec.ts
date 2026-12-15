import 'reflect-metadata';
import { inspect } from 'node:util';
import { NativeApiKeyAccess } from './native-api-key-access';

const sentinel = 'sentinel-gemini-1234';
const provider = 'gemini-api';
const slot = 'antigravity';

function setup() {
  const store = {
    getProviderKey: jest.fn(async (_slot: string): Promise<string | undefined> =>
      _slot === slot ? `  ${sentinel}\n` : 'sentinel-sibling-5678',
    ),
    setProviderKey: jest.fn(async () => undefined),
    deleteProviderKey: jest.fn(async () => undefined),
  };
  return { store, access: new NativeApiKeyAccess(store) };
}

describe('NativeApiKeyAccess', () => {
  it('reads only the current Codex slot for activation and discards secret errors', async () => {
    const { access, store } = setup();
    store.getProviderKey.mockResolvedValueOnce('  sentinel-codex  ');
    expect(await access.forCodexActivation(0)).toBe('sentinel-codex');
    store.getProviderKey.mockRejectedValueOnce(new Error(sentinel));
    expect(await access.forCodexActivation(0)).toBeUndefined();
    const reading = access.forCodexActivation(0);
    const writing = access.save('codex', sentinel);
    expect(await access.forCodexActivation(0)).toBeUndefined();
    expect(await reading).toBeUndefined();
    await writing;
    expect(await access.forCodexActivation(0)).toBeUndefined();
    expect(store.getProviderKey.mock.calls).toEqual([['codex'], ['codex'], ['codex']]);
    expect(await access.forLaunch('codex-api', 1)).toBeUndefined();
  });

  afterEach(() => jest.restoreAllMocks());

  it('notifies observers independently after successful writes until unsubscribed', async () => {
    const { store, access } = setup();
    access.onRevisionChange(() => { throw new Error(sentinel); });
    const observed = jest.fn((_slot: string) => access.revision(provider));
    const unsubscribe = access.onRevisionChange(observed);
    store.setProviderKey.mockRejectedValueOnce(new Error(sentinel));
    expect(await access.save(slot, sentinel)).toBe(false);
    expect(observed).not.toHaveBeenCalled();
    expect(access.revision(provider)).toBe(0);

    expect(await access.save(slot, sentinel)).toBe(true);
    expect(await access.delete(slot)).toBe(true);
    expect(observed.mock.calls).toEqual([[slot], [slot]]);
    expect(observed.mock.results.map(result => result.value)).toEqual([1, 2]);
    unsubscribe();
    expect(await access.save(slot, sentinel)).toBe(true);
    expect(observed).toHaveBeenCalledTimes(2);
  });

  it.each(['antigravity-cli', 'openai-codex', 'antigravity', 'codex', 'unknown'])(
    'never reads a key for %s',
    async (id) => {
      const { store, access } = setup();
      expect(access.revision(id)).toBeUndefined();
      expect(await access.status(id)).toEqual({ status: 'disabled' });
      expect(await access.forLaunch(id, 0)).toBeUndefined();
      expect(store.getProviderKey).not.toHaveBeenCalled();
    },
  );

  it('projects only the masked hint and supplies the trimmed key privately at launch', async () => {
    const { store, access } = setup();
    const status = await access.status(provider);
    expect(status).toEqual({ status: 'saved', keyHint: '•••• 1234' });
    const launch = await access.forLaunch(provider, 0);
    expect(launch?.apiKey).toBe(sentinel);
    expect(launch?.env).toEqual({ GEMINI_API_KEY: sentinel });
    expect(process.env['GEMINI_API_KEY']).not.toBe(sentinel);
    expect(JSON.stringify({ status, launch })).not.toContain(sentinel);
    expect(inspect(launch)).not.toContain(sentinel);
    expect(store.getProviderKey.mock.calls).toEqual([[slot], [slot]]);
    expect(store.setProviderKey).not.toHaveBeenCalled();
    expect(store.deleteProviderKey).not.toHaveBeenCalled();
    expect(access.revision(provider)).toBe(0);
  });

  it('omits short hints and counts whole Unicode characters', async () => {
    const { store, access } = setup();
    store.getProviderKey.mockResolvedValueOnce('  sentinel🟢🟢🟢  ');
    expect(await access.status(provider)).toEqual({ status: 'saved' });
    store.getProviderKey.mockResolvedValueOnce('sentinel🟢123');
    expect(await access.status(provider)).toEqual({
      status: 'saved',
      keyHint: '•••• 🟢123',
    });
  });

  it.each([undefined, '  \n'])('blocks launch for a missing or blank value (%p)', async (key) => {
    const { store, access } = setup();
    store.getProviderKey.mockResolvedValue(key);
    expect(await access.status(provider)).toEqual({ status: 'missing' });
    expect(await access.forLaunch(provider, 0)).toBeUndefined();
  });

  it('never uses a saved key for a Codex run', async () => {
    const { store, access } = setup();
    expect(await access.forLaunch('codex-api', 0)).toBeUndefined();
    expect(store.getProviderKey).not.toHaveBeenCalled();
  });

  it('rejects blank saves and non-slot commands without a mutation', async () => {
    const { store, access } = setup();
    expect(await access.save(slot, '   ')).toBe(false);
    expect(await access.save(provider, sentinel)).toBe(false);
    expect(await access.delete('antigravity-cli')).toBe(false);
    expect(store.setProviderKey).not.toHaveBeenCalled();
    expect(store.deleteProviderKey).not.toHaveBeenCalled();
    expect(access.revision(provider)).toBe(0);
  });

  it('serializes save and delete and invalidates old launch revisions', async () => {
    const { store, access } = setup();
    let finishSave!: () => void;
    store.setProviderKey.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => { finishSave = () => resolve(undefined); }),
    );
    const saved = access.save(slot, `  ${sentinel}  `);
    const removed = access.delete(slot);
    expect(await access.forLaunch(provider, 0)).toBeUndefined();
    expect(store.setProviderKey).toHaveBeenCalledWith(slot, sentinel);
    expect(store.deleteProviderKey).not.toHaveBeenCalled();
    finishSave();
    expect(await saved).toBe(true);
    expect(await removed).toBe(true);
    expect(store.deleteProviderKey).toHaveBeenCalledWith(slot);
    expect(access.revision(provider)).toBe(2);
    expect(await access.forLaunch(provider, 1)).toBeUndefined();
    expect(store.getProviderKey).not.toHaveBeenCalled();
  });

  it('discards reads overtaken by a replacement and refreshes status', async () => {
    const { store, access } = setup();
    let finishRead!: (key: string) => void;
    const delayed = new Promise<string>((resolve) => { finishRead = resolve; });
    store.getProviderKey.mockReturnValueOnce(delayed).mockReturnValueOnce(delayed);
    const status = access.status(provider);
    const launch = access.forLaunch(provider, 0);
    expect(await access.save(slot, sentinel)).toBe(true);
    finishRead('sentinel-previous-0000');
    expect(await launch).toBeUndefined();
    expect(await status).toEqual({ status: 'saved', keyHint: '•••• 1234' });
    expect((await access.forLaunch(provider, 1))?.apiKey).toBe(sentinel);
  });

  it('contains store errors without logging or advancing the revision and allows retry', async () => {
    const { store, access } = setup();
    const logs = (['debug', 'info', 'log', 'warn', 'error'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(() => undefined),
    );
    const failure = new Error(sentinel);
    store.getProviderKey.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
    store.setProviderKey.mockRejectedValueOnce(failure);
    store.deleteProviderKey.mockRejectedValueOnce(failure);
    expect(await access.status(provider)).toEqual({ status: 'unreadable' });
    expect(await access.forLaunch(provider, 0)).toBeUndefined();
    expect(await access.save(slot, sentinel)).toBe(false);
    expect(await access.delete(slot)).toBe(false);
    expect(access.revision(provider)).toBe(0);
    expect(await access.save(slot, sentinel)).toBe(true);
    expect(access.revision(provider)).toBe(1);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});
