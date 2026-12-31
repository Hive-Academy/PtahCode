import type { createStoredLoopbackCatalog } from '@ptah-extension/auth-providers';
import { runWithRpcSource } from '@ptah-extension/rpc-handlers';
import type { PiSettingsChoice } from '@ptah-extension/shared';
import { createPiSettings, piPickerModels } from './pi-settings';

function setup(name = 'Studio') {
  let choice: PiSettingsChoice | undefined;
  const source = {
    sourceId: 'unsloth-local',
    connectionId: 'studio',
    name,
  } as const;
  const show = jest.fn(async (): Promise<number | 'no-window'> => 1);
  const target = {
    catalog: new AbortController().signal,
    origin: 'http://127.0.0.1:8080',
    revision: 1,
    present: true,
    consent: false,
  };
  const connection = {
    reportCatalogDialogFailure: jest.fn(),
    settingsSources: () => [source],
    settingsSource: () => ({ ...target }),
    settingsChoice: () => ({ choice, exists: choice !== undefined }),
    withdraw: jest.fn(() => true),
    recover: jest.fn(() => true),
  };
  const get = jest
    .fn<
      ReturnType<ReturnType<typeof createStoredLoopbackCatalog>>,
      Parameters<ReturnType<typeof createStoredLoopbackCatalog>>
    >()
    .mockResolvedValue({
      models: [{ id: 'test-model', contextWindow: 65536 }],
    });
  const write = jest.fn(async (_key: string, value: unknown) => {
    choice = value as PiSettingsChoice;
  });
  const handle = createPiSettings(
    () => connection,
    { writeGlobal: write },
    get,
    show,
  );
  return { handle, connection, write, get, target, show };
}
describe('Pi desktop settings', () => {
  const save = {
    action: 'save',
    connectionId: 'studio',
    model: 'test-model',
    contextWindow: 65536,
  };
  it('includes consent on source rows before a default is selected', async () => {
    const h = setup();
    h.target.consent = true;
    expect(await h.handle({ action: 'read' })).toMatchObject({
      sources: [{ connectionId: 'studio', consent: true }],
      consent: false,
    });
  });

  it('reports the consent that is current when the model list arrives', async () => {
    const h = setup();
    h.get.mockImplementationOnce(async () => {
      const result = { models: [{ id: 'a' }] };
      h.target.consent = true;
      return result;
    });
    expect(
      await h.handle({ action: 'models', connectionId: 'studio' }),
    ).toMatchObject({ sources: [{ consent: true }] });
  });

  it('keeps Anthropic consent visible after saving Studio and withdraws it independently', async () => {
    const h = setup();
    let granted = true;
    const anthropic = {
      name: 'Anthropic',
      connectionId: 'anthropic',
      sourceId: 'anthropic',
    } as const;
    const connection = {
      ...h.connection,
      settingsSources: () => [anthropic, ...h.connection.settingsSources()],
      settingsSource: (source: { connectionId: string }) => ({
        ...h.target,
        consent: source.connectionId === 'anthropic' && granted,
      }),
      withdraw: (id: string) => {
        expect(id).toBe('anthropic');
        granted = false;
        return true;
      },
    };
    const handle = createPiSettings(
      () => connection,
      { writeGlobal: h.write },
      h.get,
      h.show,
    );
    expect(await handle(save)).toMatchObject({
      choice: { connectionId: 'studio' },
      consent: false,
      sources: [{ consent: true }, { consent: false }],
    });
    expect(
      await handle({ action: 'withdraw', connectionId: 'anthropic' }),
    ).toMatchObject({
      choice: { connectionId: 'studio' },
      sources: [{ consent: false }, { consent: false }],
    });
    expect(h.write).toHaveBeenCalledTimes(1);
  });

  it('names the connection after the address on one bounded plain text line', async () => {
    const h = setup('Stu\n\r\t\u0000\u202e\u2028\u2029dio' + 'x'.repeat(100));
    await h.handle(save);
    expect(h.show).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: `Ptah sends the saved key to ${h.target.origin} to read the model list. No chat text is sent.\nConnection: Studio${'x'.repeat(74)}`,
      }),
    );
  });

  it('reports a failed dialog without forwarding its error or granting access', async () => {
    const h = setup();
    h.show.mockRejectedValueOnce(new Error('private dialog details'));
    expect((await h.handle(save)).cancelled).toBe(true);
    expect(h.connection.reportCatalogDialogFailure.mock.calls).toEqual([[]]);
    expect(h.get).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it('asks and saves nothing while the permission file cannot be written', async () => {
    const h = setup();
    h.connection.recover.mockReturnValueOnce(false);
    expect(await h.handle(save)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('Could not save the Pi permissions'),
    });
    expect(h.show).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it('sends a paired device to the computer until the question is answered there', async () => {
    const h = setup();
    const asDevice = () =>
      runWithRpcSource(
        { kind: 'remote', deviceId: 'device', clientId: 'client' },
        () => h.handle({ action: 'models', connectionId: 'studio' }),
      );
    const refused = await asDevice();
    expect(refused.reason).toContain('on your computer first');
    expect(refused.models).toBeUndefined();
    expect(h.show).not.toHaveBeenCalled();
    expect(h.get).not.toHaveBeenCalled();

    await h.handle({ action: 'models', connectionId: 'studio' });
    expect(h.show).toHaveBeenCalledTimes(1);
    expect((await asDevice()).models).not.toHaveLength(0);
    expect(h.show).toHaveBeenCalledTimes(1);
  });

  it('distinguishes a missing focused window from Cancel and grants nothing', async () => {
    const h = setup();
    h.show.mockResolvedValueOnce('no-window');
    const result = await h.handle(save);
    expect(result.reason).toBe(
      'Bring the Ptah window to the front and try again.',
    );
    expect(result.cancelled).toBeUndefined();
    expect(h.get).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
    await h.handle(save);
    expect(h.show).toHaveBeenCalledTimes(2);
  });

  it('shares a native decision, never promotes it to chat consent and rechecks the lease', async () => {
    const h = setup();
    const load = { action: 'models', connectionId: 'studio' };
    await h.handle({ action: 'read' });
    expect(h.show).not.toHaveBeenCalled();
    await expect(h.handle({ ...load, consent: true })).rejects.toThrow();
    h.show.mockResolvedValueOnce(0);
    const both = await Promise.all([h.handle(load), h.handle(save)]);
    expect(both.every((r) => r.cancelled)).toBe(true);
    expect(h.show).toHaveBeenCalledTimes(1);
    expect(h.show).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultId: 0,
        cancelId: 0,
        detail: expect.stringContaining(h.target.origin),
      }),
    );
    expect(h.get).not.toHaveBeenCalled();
    expect((await h.handle(load)).consent).toBe(false);
    await h.handle(save);
    expect(h.show).toHaveBeenCalledTimes(2);
    const current = h.get.mock.calls[0][2];
    h.target.catalog = new AbortController().signal;
    expect(current()).toBe(false);
    h.show.mockImplementationOnce(async () => {
      h.target.revision++;
      return 1;
    });
    expect((await h.handle(load)).status).toBe('stale');
    expect(h.get).toHaveBeenCalledTimes(2);
  });
  it('expires an unanswered list prompt after two minutes without reading the catalog', async () => {
    const h = setup();
    const deadline = new AbortController();
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(deadline.signal);
    try {
      h.show.mockImplementationOnce(() => new Promise<number>(() => undefined));
      const pending = h.handle(save);
      expect(timeout).toHaveBeenCalledWith(120000);
      deadline.abort();
      expect((await pending).cancelled).toBe(true);
      expect(h.get).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });
  it('uses a current chat grant and refuses a failed dialog', async () => {
    const h = setup();
    h.target.consent = true;
    await h.handle(save);
    expect(h.show).not.toHaveBeenCalled();
    h.target.consent = false;
    h.show.mockRejectedValueOnce(Error());
    expect((await h.handle(save)).cancelled).toBe(true);
    expect(h.get).toHaveBeenCalledTimes(1);
  });
  it('discovers the loaded window and saves only a validated Pi choice', async () => {
    const h = setup();
    expect(
      await h.handle({ action: 'models', connectionId: 'studio' }),
    ).toMatchObject({ models: [{ id: 'test-model', contextWindow: 65536 }] });
    expect(h.get).toHaveBeenCalledWith(
      'studio',
      'http://127.0.0.1:8080',
      expect.any(Function),
    );
    expect(await h.handle(save)).toMatchObject({
      status: 'ready',
      choice: { outputLimit: 16384, promptProfile: 'small' },
    });
    expect(h.write.mock.calls.map(([key]) => key)).toEqual([
      'provider.ptah-pi.selection',
    ]);
    h.target.present = false;
    expect(await h.handle({ action: 'read' })).toMatchObject({
      status: 'missing-key',
    });
    await h.handle({ action: 'withdraw', connectionId: 'studio' });
    expect(h.connection.withdraw).toHaveBeenCalledWith('studio');
  });
  it.each([
    [2048, 512],
    [8192, 4096],
    [32768, 8192],
    [65536, 16384],
  ])(
    'saves the output budget for a %i-token context',
    async (contextWindow, outputLimit) => {
      expect(await setup().handle({ ...save, contextWindow })).toMatchObject({
        choice: { outputLimit },
      });
    },
  );
  it('requires a bounded window for manual models without inventing a size', async () => {
    const h = setup();
    h.get.mockResolvedValue({ models: [{ id: 'fixture@q4' }] });
    const manual = { ...save, model: 'fixture@q4' };
    await expect(
      h.handle({ ...manual, contextWindow: undefined }),
    ).rejects.toThrow();
    expect(
      (await h.handle({ ...manual, contextWindow: 2000001 })).reason,
    ).toContain('2,000,000');
    expect(h.get).not.toHaveBeenCalled();
    expect(
      (await h.handle({ ...manual, contextWindow: 2000000 })).choice
        ?.contextWindow,
    ).toBe(2000000);
  });
  it('rejects caller URLs, grant requests, stale choices and oversized token limits', async () => {
    const h = setup();
    await expect(
      h.handle({ ...save, url: 'http://example.invalid' }),
    ).rejects.toThrow();
    await expect(h.handle({ action: 'grant' })).rejects.toThrow();
    for (const patch of [{ model: 'absent' }, { contextWindow: 65537 }])
      expect(await h.handle({ ...save, ...patch })).toMatchObject({
        status: 'unconfigured',
        reason: expect.stringContaining('changed'),
      });
    expect((await h.handle({ ...save, connectionId: 'absent' })).status).toBe(
      'stale',
    );
    expect(await h.handle({ ...save, outputLimit: 65536 })).toMatchObject({
      status: 'unconfigured',
      reason: expect.stringContaining('output limit'),
    });
    expect(h.write).not.toHaveBeenCalled();
  });
  it('offers the direct Anthropic catalog without a network request', async () => {
    const h = setup();
    const source = {
      sourceId: 'anthropic',
      connectionId: 'anthropic',
      name: 'Anthropic',
    } as const;
    const settings = createPiSettings(
      () => ({ ...h.connection, settingsSources: () => [source] }),
      { writeGlobal: h.write },
      h.get,
    );
    const result = await settings({
      action: 'models',
      connectionId: source.connectionId,
    });
    expect(result.models).toContainEqual(
      expect.objectContaining({ id: 'claude-sonnet-4-5' }),
    );
    expect(h.get).not.toHaveBeenCalled();
  });
  it('handles disposal', async () => {
    const connection = jest.fn(() => undefined);
    const store = { readGlobal: () => undefined, writeGlobal: jest.fn() };
    expect(
      await createPiSettings(connection, store, jest.fn())({ action: 'read' }),
    ).toMatchObject({ supported: true, status: 'unavailable' });
  });
  it('detects connection replacement during discovery and failed withdrawal', async () => {
    const h = setup();
    h.get.mockImplementationOnce(async () => {
      h.target.revision++;
      return { models: [{ id: 'test-model' }] };
    });
    expect(await h.handle(save)).toMatchObject({ status: 'stale' });
    h.connection.withdraw.mockReturnValueOnce(false);
    expect(
      await h.handle({ action: 'withdraw', connectionId: 'studio' }),
    ).toMatchObject({ status: 'unavailable' });
    expect(h.write).not.toHaveBeenCalled();
  });
  it('reads only the saved choice offline and omits disabled or invalid choices', async () => {
    const h = setup();
    expect(await piPickerModels(h.handle)).toEqual([]);
    await h.handle(save);
    h.get.mockClear().mockResolvedValue({ failure: 'unavailable' });
    expect(await piPickerModels(h.handle)).toEqual([
      expect.objectContaining({
        id: save.model,
        contextLength: save.contextWindow,
      }),
    ]);
    h.target.present = false;
    expect(await piPickerModels(h.handle)).toEqual([]);
    expect(h.get).not.toHaveBeenCalled();
    expect(h.show).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['missing-key', 'missing-key', 'Save the API key'],
    ['refused', 'unavailable', 'Update it'],
    ['unavailable', 'unavailable', 'Check the server'],
    ['empty', 'unavailable', 'Load a model'],
  ] as const)(
    'explains catalog failure %s without saving',
    async (failure, status, hint) => {
      const h = setup();
      h.get.mockResolvedValueOnce({ failure });
      expect(await h.handle(save)).toMatchObject({
        status,
        reason: expect.stringContaining(hint),
      });
      expect(h.write).not.toHaveBeenCalled();
    },
  );
});
