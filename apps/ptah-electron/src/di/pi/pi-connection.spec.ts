import {
  mkdtempSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessageBoxOptions } from 'electron';
import {
  CustomProviderStore,
  ReactiveSettingsStore,
} from '@ptah-extension/settings-core';
import {
  updatePricingMap,
  resetPricingMapForTesting,
} from '@ptah-extension/shared';
import { createPiConnection } from './pi-connection';

const local = {
  sourceId: 'unsloth-local',
  connectionId: 'studio',
  model: 'qwen',
  contextWindow: 8192,
  outputLimit: 1024,
  toolProfile: 'coding',
  promptProfile: 'small',
};
const paid = {
  ...local,
  sourceId: 'anthropic',
  connectionId: 'anthropic',
  model: 'claude-sonnet-4-6',
  promptProfile: 'full',
};
const entry = {
  id: 'studio',
  name: 'My Studio',
  baseUrl: 'http://127.0.0.1:8080/v1',
  lane: 'openai',
};
const selection = 'provider.ptah-pi.selection';
const entries = 'provider.custom.entries';
const key = 'fake-local-only-123456789';
const direct = 'fake-direct-only-987654321';
const localSlot = 'ptah.auth.provider.studio';
const directSlot = 'ptah.auth.anthropicApiKey';
const input = { runId: 'one', workspacePath: '/fixture' };
const headers = { 'content-type': 'text/event-stream' };
const done = 'data: [DONE]\n\n';
const payload = (model: string) =>
  JSON.stringify({
    model,
    stream: true,
    max_tokens: 64,
    messages: [{ role: 'user', content: 'hello' }],
  });
type Ports = Parameters<typeof createPiConnection>[0];

function fixture(userData: string) {
  const values = new Map<string, unknown>([[entries, [entry]]]);
  const unused = () => {
    throw new Error('Unexpected settings access');
  };
  const settings = new ReactiveSettingsStore({
    readGlobal: <T>(name: string) => values.get(name) as T | undefined,
    writeGlobal: async (name, value) => {
      values.set(name, value);
    },
    readSecret: unused,
    writeSecret: unused,
    deleteSecret: unused,
    watchGlobal: unused,
    watchSecret: unused,
    flushSync: unused,
  });
  const present = new Set([localSlot, directSlot]);
  const generations = new Map<string, number>();
  const changes = new Set<(event: { key: string }) => void>();
  const rotate = (slot = localSlot, bulk = false) => {
    generations.set(slot, (generations.get(slot) ?? 0) + 1);
    const event = { key: slot, bulk };
    for (const cb of changes) cb(event);
  };
  const owner = new AbortController();
  const showMessageBox = jest.fn(
    async (
      _options: MessageBoxOptions,
    ): Promise<{ response: number } | undefined> => ({ response: 1 }),
  );
  const dialog = jest.fn<
    ReturnType<Ports['dialog']>,
    Parameters<Ports['dialog']>
  >(() => ({ signal: owner.signal, showMessageBox }));
  const keys = {
    getCredential: jest.fn(async () => direct),
    getProviderKey: jest.fn(async () => key),
  };
  const fetcher = jest.fn(
    async (_url: unknown, _options?: RequestInit) =>
      new Response(done, { headers }),
  );
  const logger = { warn: jest.fn() };
  const onDisable = jest.fn();
  const ports: Ports = {
    userData,
    settings,
    connections: new CustomProviderStore(settings),
    keys,
    secrets: {
      getValueRevision: (slot) =>
        present.has(slot) ? String(generations.get(slot) ?? 0) : undefined,
      getValueProtection: (slot) => {
        expect(changes.size).toBe(1);
        return present.has(slot) ? 'unknown' : 'missing';
      },
      onDidChange(cb) {
        changes.add(cb);
        return {
          dispose() {
            changes.delete(cb);
          },
        };
      },
    },
    dialog,
    now: Date.now,
    logger,
    fetch: fetcher,
    onDisable,
  };
  let host = createPiConnection(ports);
  function request(runId = 'one', nativeSessionId?: string) {
    const result = host.selection({ ...input, runId, nativeSessionId });
    if (!result) throw new Error('Missing selection');
    return {
      ...result,
      runId,
      policy: { cwd: input.workspacePath },
      ...(nativeSessionId
        ? {
            attach: {
              nativeSessionId,
              method: 'resume' as const,
              onFailure: 'error' as const,
            },
          }
        : {}),
    };
  }
  async function open(runId = 'one', nativeSessionId?: string) {
    const req = request(runId, nativeSessionId);
    expect(await host.authorize(req)).toBe(true);
    return req;
  }
  const send = (req: ReturnType<typeof request>, sink = jest.fn()) =>
    host.send(req, payload(req.model), sink, new AbortController().signal);
  return {
    get host() {
      return host;
    },
    restart() {
      host.dispose();
      host = createPiConnection(ports);
    },
    settings,
    ports,
    dialog,
    showMessageBox,
    owner,
    rotate,
    present,
    keys,
    logger,
    onDisable,
    fetcher,
    request,
    open,
    send,
  };
}

describe('Pi main connection', () => {
  let dir: string;
  let f: ReturnType<typeof fixture>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pi-connection-'));
    f = fixture(dir);
  });
  afterEach(() => {
    try {
      f.host.dispose();
      const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .map((path) => join(dir, path))
        .filter((path) => statSync(path).isFile())
        .map((path) => readFileSync(path, 'utf8'));
      const output = JSON.stringify([
        ...files,
        f.logger.warn.mock.calls,
        f.showMessageBox.mock.calls,
      ]);
      for (const secret of [key, direct]) {
        expect(output).not.toContain(secret);
        expect(output).not.toContain(secret.slice(-6));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const enable = async () => {
    if (f.settings.readGlobal(selection) == null)
      await f.settings.writeGlobal(selection, local);
  };
  it.each([
    'http://localhost:8888/v1',
    'http://127.0.0.1:8888',
    'http://user:pass@127.0.0.1:8888/v1',
  ])(
    'keeps an incompatible connection disabled without returning its URL (%s)',
    async (baseUrl) => {
      await f.settings.writeGlobal(entries, [{ ...entry, baseUrl }]);
      const sources = f.host.settingsSources();
      const source = sources.find((row) => row.connectionId === entry.id);
      if (!source) throw new Error('Missing connection');
      expect(source).toMatchObject({
        name: entry.name,
        reason: expect.stringContaining('http://127.0.0.1:<port>/v1'),
      });
      expect(JSON.stringify(sources)).not.toContain('user:pass');
      expect(f.host.settingsSource(source)).toBeUndefined();
    },
  );
  it('opens a saved direct model after runtime pricing overwrites its bare ID', async () => {
    const model = 'claude-opus-4-5';
    await f.settings.writeGlobal(selection, { ...paid, model });
    try {
      updatePricingMap({
        [model]: { inputCostPerToken: 1, outputCostPerToken: 2, maxTokens: 32 },
      });
      expect((await f.open()).model).toBe(model);
    } finally {
      resetPricingMapForTesting();
    }
  });
  it('aborts a built-in Unsloth grant even when the address changes back', async () => {
    const id = 'unsloth-studio';
    f.present.add('ptah.auth.provider.' + id);
    await f.settings.writeGlobal(selection, { ...local, connectionId: id });
    const req = await f.open();
    const lease = f.host.grants.current(req.runId, req.model);
    await f.settings.writeGlobal(
      'provider.unsloth-studio.baseUrl',
      'http://127.0.0.1:9000',
    );
    expect(lease?.signal.aborted).toBe(true);
    await f.settings.writeGlobal('provider.unsloth-studio.baseUrl', undefined);
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('offers the built-in Unsloth provider with its default or saved address', async () => {
    const source = f.host
      .settingsSources()
      .find((row) => row.connectionId === 'unsloth-studio');
    expect(source).toEqual({
      sourceId: 'unsloth-local',
      connectionId: 'unsloth-studio',
      name: 'Unsloth',
    });
    if (!source) return;
    const origin = () => f.host.settingsSource(source)?.origin;
    expect(origin()).toBe('http://127.0.0.1:8888');
    for (const saved of [
      'http://127.0.0.1:9000',
      'http://127.0.0.1:9000/v1/',
    ]) {
      await f.settings.writeGlobal('provider.unsloth-studio.baseUrl', saved);
      expect(origin()).toBe('http://127.0.0.1:9000');
    }
    await f.settings.writeGlobal(
      'provider.unsloth-studio.baseUrl',
      'https://example.test',
    );
    expect(origin()).toBeUndefined();
  });
  it('expires model list permission on key, endpoint, withdrawal, disable and restart', async () => {
    await enable();
    const lifetime = () =>
      f.host.settingsSource({
        sourceId: 'unsloth-local',
        connectionId: entry.id,
      })?.catalog;
    let signal = lifetime();
    expect(signal?.aborted).toBe(false);
    f.rotate();
    expect(signal?.aborted).toBe(true);
    signal = lifetime();
    await f.settings.writeGlobal(entries, [
      { ...entry, baseUrl: 'http://127.0.0.1:9000/v1' },
    ]);
    expect(signal?.aborted).toBe(true);
    signal = lifetime();
    f.host.withdraw(entry.id);
    expect(signal?.aborted).toBe(true);
    signal = lifetime();
    await f.settings.writeGlobal(selection, undefined);
    expect(signal?.aborted).toBe(true);
    signal = lifetime();
    f.restart();
    expect(signal?.aborted).toBe(true);
  });
  it('starts off, invalidates live leases on removal and gives a model saved again a new generation', async () => {
    expect(f.host.generation()).toBeUndefined();
    expect(f.host.selection(input)).toBeUndefined();
    await enable();
    const generation = f.host.generation();
    expect(generation).toBeDefined();
    const req = await f.open();
    const lease = f.host.grants.current(req.runId, req.model);
    await f.settings.writeGlobal(selection, undefined);
    expect(lease?.signal.aborted).toBe(true);
    expect(f.onDisable).toHaveBeenCalledTimes(1);
    expect(f.host.generation()).toBeUndefined();
    await enable();
    expect(f.host.generation()).toBeGreaterThan(generation ?? 0);
    await expect(f.send(req)).rejects.toThrow('no-consent');
  });
  it.each(['cancel', 'close', 'missing', 'error', 'no answer', 'expired'])(
    'denies %s without a lookup',
    async (mode) => {
      await enable();
      if (mode === 'cancel')
        f.showMessageBox.mockResolvedValue({ response: 0 });
      if (mode === 'missing') f.dialog.mockReturnValue(undefined);
      if (mode === 'error') f.showMessageBox.mockRejectedValue(new Error(key));
      if (mode === 'no answer') f.showMessageBox.mockResolvedValue(undefined);
      if (mode === 'expired')
        f.ports.now = jest.fn().mockReturnValueOnce(0).mockReturnValue(120001);
      if (mode === 'close')
        f.showMessageBox.mockImplementation(() => new Promise(() => undefined));
      const req = f.request();
      const pending = f.host.authorize(req);
      if (mode === 'close') f.owner.abort();
      expect(await pending).toBe(false);
      await expect(f.send(req)).rejects.toThrow('no-consent');
      expect(f.keys.getProviderKey).not.toHaveBeenCalled();
      expect(f.keys.getCredential).not.toHaveBeenCalled();
      expect(f.fetcher).not.toHaveBeenCalled();
    },
  );
  it('uses only saved consent for a child and refuses rotation during attach without asking', async () => {
    await enable();
    const { workspacePath } = input;
    expect(f.host.savedChildConsent(workspacePath)).toBeUndefined();
    expect(await f.host.authorize(f.request(), undefined, true)).toBe(false);
    expect(f.showMessageBox).not.toHaveBeenCalled();
    const request = await f.open();
    const saved = f.host.savedChildConsent(workspacePath);
    expect(saved).toEqual({
      ...request.source,
      model: request.model,
      endpointRevision: expect.any(Number),
    });
    const child = f.request('child');
    expect(await f.host.authorize(child, undefined, true)).toBe(true);
    expect(f.host.savedChildConsent(workspacePath, 'child')).toEqual(saved);
    expect(f.host.savedChildConsent('/other', 'child')).toBeUndefined();
    expect(f.host.savedChildConsent(workspacePath, 'missing')).toBeUndefined();
    const pending = f.request('pending');
    f.rotate();
    expect(f.host.savedChildConsent(workspacePath)).toBeUndefined();
    expect(await f.host.authorize(pending, undefined, true)).toBe(false);
    expect(await f.host.authorize(f.request('pending'), undefined, true)).toBe(
      false,
    );
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    expect(f.keys.getProviderKey).not.toHaveBeenCalled();
    expect(f.keys.getCredential).not.toHaveBeenCalled();
  });

  it('coalesces chat requests, binds a stable lease per chat and reads only at send', async () => {
    await enable();
    const [a, b] = await Promise.all([f.open(), f.open('two')]);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    const options = f.showMessageBox.mock.calls[0][0];
    expect(options).toMatchObject({
      buttons: ['Cancel', 'Allow'],
      defaultId: 0,
      cancelId: 0,
    });
    for (const text of [
      'Unsloth Local',
      'studio',
      entry.baseUrl,
      'Chat text and tool results',
      'no provider fee',
    ])
      expect(JSON.stringify(options)).toContain(text);
    const lease = f.host.grants.current(a.runId, a.model);
    expect(f.host.grants.current(a.runId, a.model)?.signal).toBe(lease?.signal);
    expect(f.host.grants.current(b.runId, b.model)?.signal).not.toBe(
      lease?.signal,
    );
    expect(f.keys.getProviderKey).not.toHaveBeenCalled();
    expect(f.host.describe(a)).toMatchObject({
      binding: { contextWindow: 8192, maxOutput: 1024 },
      toolProfile: 'coding',
      promptProfile: 'small',
    });
    await f.send(a);
    expect(f.keys.getProviderKey.mock.calls).toEqual([['studio']]);
    expect(f.keys.getCredential).not.toHaveBeenCalled();
    expect(f.fetcher.mock.calls[0][0]).toBe(
      entry.baseUrl + '/chat/completions',
    );
    f.host.close('one');
    expect(lease?.signal.aborted).toBe(true);
    expect(f.host.grants.current(b.runId, b.model)?.signal.aborted).toBe(false);
  });
  it('uses only direct Anthropic with a charge warning and refuses forged requests', async () => {
    await enable();
    await f.settings.writeGlobal(selection, paid);
    const req = await f.open();
    expect(f.showMessageBox.mock.calls[0][0].detail).toContain(
      'Anthropic charges your account',
    );
    await expect(
      f.send({ ...req, source: { ...req.source, connectionId: 'other' } }),
    ).rejects.toThrow('no-consent');
    expect(f.keys.getCredential).not.toHaveBeenCalled();
    f.fetcher.mockResolvedValue(
      new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n', {
        headers,
      }),
    );
    await f.send(req);
    expect(f.keys.getCredential.mock.calls).toEqual([['apiKey']]);
    expect(f.keys.getProviderKey).not.toHaveBeenCalled();
    expect(f.fetcher.mock.calls[0][0]).toBe(
      'https://api.anthropic.com/v1/messages',
    );
  });
  it('re-asks in the joining window after the original chat closes', async () => {
    await enable();
    const other = jest.fn(async () => ({ response: 1 }));
    f.dialog
      .mockImplementationOnce(() => ({
        signal: f.owner.signal,
        showMessageBox: f.showMessageBox,
      }))
      .mockReturnValue({
        signal: new AbortController().signal,
        showMessageBox: other,
      });
    f.showMessageBox.mockImplementationOnce(() => new Promise(() => undefined));
    const first = f.host.authorize(f.request());
    const second = f.host.authorize(f.request('two'));
    f.host.close('one');
    expect(await Promise.all([first, second])).toEqual([false, true]);
    expect(other).toHaveBeenCalledTimes(1);
  });
  it('shares a real cancel answer', async () => {
    await enable();
    f.showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(
      await Promise.all([
        f.host.authorize(f.request()),
        f.host.authorize(f.request('two')),
      ]),
    ).toEqual([false, false]);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
  });
  it('waits for a pending rotation notification before sending', async () => {
    await enable();
    const req = await f.open();
    const pending = f.send(req);
    await Promise.resolve();
    await Promise.resolve();
    f.rotate();
    await expect(pending).rejects.toThrow('source-changed');
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it('aborts a key lookup on rotation before transport', async () => {
    await enable();
    const req = await f.open();
    const sending = f.send(req);
    expect(f.keys.getProviderKey).toHaveBeenCalled();
    f.rotate();
    await expect(sending).rejects.toThrow('source-changed');
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await f.host.authorize(req)).toBe(false);
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('withdraws during a stream, aborts transport and persists the withdrawal', async () => {
    await enable();
    const req = await f.open();
    const sink = jest.fn(() => {
      expect(f.host.withdraw('studio')).toBe(true);
    });
    await expect(f.send(req, sink)).rejects.toThrow('source-changed');
    expect(sink).toHaveBeenCalled();
    expect(f.fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    f.restart();
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it.each([
    'rotation',
    'withdrawal',
    'disable',
    'origin',
    'selection',
    'closed chat',
  ])('rejects late consent after %s', async (action) => {
    await enable();
    const req = f.request();
    const answer = f.host.authorize(req);
    if (action === 'closed chat') f.host.close(req.runId);
    if (action === 'rotation') f.rotate();
    if (action === 'withdrawal') f.host.withdraw('studio');
    if (action === 'disable')
      await f.settings.writeGlobal(selection, undefined);
    if (action === 'origin') await f.settings.writeGlobal(entries, []);
    if (action === 'selection') await f.settings.writeGlobal(selection, paid);
    expect(await answer).toBe(false);
    expect(f.host.grants.current('one', 'qwen')).toBeUndefined();
  });
  it.each(
    [
      [],
      [{ ...entry, baseUrl: 'http://127.0.0.1:9000/v1' }],
      [{ ...entry, name: 'renamed' }],
      [{ ...entry, createdAt: '2026-12-20T12:00:00Z' }],
    ].map((value) => ({
      value,
    })),
  )('invalidates a removed or changed origin ($value)', async ({ value }) => {
    await enable();
    const req = await f.open();
    const lease = f.host.grants.current('one', req.model);
    await f.settings.writeGlobal(entries, value);
    expect(lease?.signal.aborted).toBe(true);
    if (!value.length) expect(f.host.selection(input)).toBeUndefined();
    await f.settings.writeGlobal(entries, [entry]);
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('retains the saved model on journal failure and keeps running sends on their original grant', async () => {
    await enable();
    const first = await f.open();
    expect(f.host.remember(first.runId, 'native')).toBe(true);
    await f.settings.writeGlobal(selection, { ...local, model: 'next' });
    expect(f.host.describe(first).binding.model).toBe(local.model);
    expect(f.host.grants.current(first.runId, 'next')).toBeUndefined();
    f.host.close(first.runId);
    const next = await f.open('one', 'native');
    expect(next.model).toBe('next');
    let atRevision: string | undefined;
    expect(
      f.host.remember(next.runId, 'native', () => {
        f.restart();
        f.host.refuseChange('native');
        atRevision = f.request('one', 'native').model;
        throw Error();
      }),
    ).toBe(false);
    expect(atRevision).toBe(local.model);
    f.host.close(next.runId);
    await f.settings.writeGlobal(selection, paid);
    expect(f.request('one', 'native').model).toBe(local.model);
  });

  it('resumes only the saved chat source and invalidates changes in slot presence across restarts', async () => {
    await enable();
    const req = await f.open();
    expect(f.host.remember(req.runId, 'native')).toBe(true);
    await f.settings.writeGlobal(selection, paid);
    f.restart();
    expect(f.request('new').source.sourceId).toBe('anthropic');
    expect(
      f.host.selection({ ...input, nativeSessionId: 'missing' }),
    ).toBeUndefined();
    expect(
      f.host.selection({ ...input, runId: 'other', nativeSessionId: 'native' }),
    ).toBeUndefined();
    const resumed = await f.open('one', 'native');
    expect(resumed.source).toEqual(req.source);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    f.present.delete(localSlot);
    f.restart();
    expect(
      f.host.selection({ ...input, nativeSessionId: 'native' }),
    ).toBeUndefined();
    f.present.add(localSlot);
    f.restart();
    const restored = await f.open('one', 'native');
    expect(restored.source.keyRevision).not.toBe(req.source.keyRevision);
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('rejects missing metadata, invalid choices, missing models and nonlocal connections', async () => {
    await enable();
    for (const change of [
      { endpoint: 'https://example.org' },
      { slot: 'apiKey' },
      { connectionId: 'openrouter' },
      { sourceId: 'other' },
      { model: '' },
      { contextWindow: 0 },
      { toolProfile: 'all' },
    ]) {
      await f.settings.writeGlobal(selection, { ...local, ...change });
      expect(f.host.selection(input)).toBeUndefined();
    }
    await f.settings.writeGlobal(selection, local);
    expect(f.host.selection({ ...input, model: 'different' })).toBeUndefined();
    await f.settings.writeGlobal(entries, [
      { ...entry, baseUrl: 'https://example.org/v1' },
    ]);
    expect(f.host.selection(input)).toBeUndefined();
    await f.settings.writeGlobal(entries, [entry]);
    f.present.clear();
    expect(f.host.selection(input)).toBeUndefined();
    expect(f.showMessageBox).not.toHaveBeenCalled();
  });
  it('fails closed when the grant cannot be committed', async () => {
    await enable();
    const req = f.request();
    expect(readdirSync(dir)).toEqual([]);
    writeFileSync(join(dir, 'pi'), 'blocked');
    expect(await f.host.authorize(req)).toBe(false);
    expect(f.host.generation()).toBeUndefined();
    expect(f.host.unsupportedReason()).toBe('consent-storage');
    expect(f.keys.getProviderKey).not.toHaveBeenCalled();
  });
  it('persists rotation before reuse and clears a deleted slot', async () => {
    await enable();
    const req = await f.open();
    f.rotate();
    const fresh = f.request();
    expect(fresh.source.keyRevision).not.toBe(req.source.keyRevision);
    f.restart();
    expect(f.request().source.keyRevision).toBe(fresh.source.keyRevision);
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
    f.present.delete(localSlot);
    f.rotate();
    expect(f.host.selection(input)).toBeUndefined();
    f.restart();
    expect(f.host.selection(input)).toBeUndefined();
    expect(f.keys.getProviderKey).not.toHaveBeenCalled();
  });
  it.each(['bulk', 'prefix deletion'])(
    'drops every grant on a %s event and persists it',
    async (kind) => {
      await enable();
      const a = await f.open();
      await f.settings.writeGlobal(selection, paid);
      const b = await f.open('two');
      const leases = [a, b].map((req) =>
        f.host.grants.current(req.runId, req.model),
      );
      if (kind === 'bulk') f.rotate(localSlot, true);
      else if (kind === 'prefix deletion') {
        f.present.clear();
        f.rotate(localSlot);
        f.present.add(localSlot);
        f.present.add(directSlot);
      }
      for (const lease of leases) expect(lease?.signal.aborted).toBe(true);
      f.restart();
      await f.open('two');
      await f.settings.writeGlobal(selection, local);
      await f.open();
      expect(f.showMessageBox).toHaveBeenCalledTimes(4);
    },
  );
  it('rejects the old intact ledger after a failed rotation write and restart', async () => {
    await enable();
    const first = await f.open();
    const state = join(dir, 'pi');
    const backup = join(dir, 'prior');
    renameSync(state, backup);
    writeFileSync(state, 'blocked');
    f.rotate();
    expect(f.host.unsupportedReason()).toBe('consent-storage');
    rmSync(state);
    renameSync(backup, state);
    f.restart();
    const reopened = await f.open();
    expect(reopened.source.keyRevision).not.toBe(first.source.keyRevision);
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('requires fresh approval after restart without a durable secret revision', async () => {
    delete f.ports.secrets.getValueRevision;
    await enable();
    await f.open();
    f.restart();
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('retains plaintext consent across restart but revokes it for an offline key replacement', async () => {
    let storedRevision = 'first-stored-entry';
    f.ports.secrets.getValueProtection = () => 'plaintext';
    f.ports.secrets.getValueRevision = () => storedRevision;
    await enable();
    await f.open();
    f.restart();
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    storedRevision = 'replacement-stored-entry';
    f.restart();
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('stops when a rotation cannot be persisted and asks again after the model is saved again', async () => {
    await enable();
    const req = await f.open();
    const lease = f.host.grants.current(req.runId, req.model);
    rmSync(join(dir, 'pi'), { recursive: true });
    writeFileSync(join(dir, 'pi'), 'blocked');
    f.rotate();
    expect(lease?.signal.aborted).toBe(true);
    expect(f.logger.warn).toHaveBeenCalledWith('PI_CONSENT_PERSIST_FAILED');
    rmSync(join(dir, 'pi'));
    expect(f.host.generation()).toBeUndefined();
    expect(f.host.selection(input)).toBeUndefined();
    await expect(f.send(req)).rejects.toThrow('no-consent');
    await f.settings.writeGlobal(selection, undefined);
    await enable();
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('recovers from a failed consent write without a new model and asks again', async () => {
    await enable();
    await f.open();
    rmSync(join(dir, 'pi'), { recursive: true });
    writeFileSync(join(dir, 'pi'), 'blocked');
    f.rotate();
    expect(f.host.recover()).toBe(false);
    expect(f.host.generation()).toBeUndefined();
    rmSync(join(dir, 'pi'));
    expect(f.host.recover()).toBe(true);
    expect(f.host.generation()).toBeDefined();
    expect(
      f.host.settingsSource({
        sourceId: 'unsloth-local',
        connectionId: 'studio',
      }),
    ).toMatchObject({
      consent: false,
      catalog: expect.any(AbortSignal),
    });
    await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
  });
  it('stops live chats when the saved model becomes unreadable but not when it is replaced', async () => {
    await enable();
    const req = await f.open();
    const lease = f.host.grants.current(req.runId, req.model);
    const generation = f.host.generation();
    await f.settings.writeGlobal(selection, { ...local, model: 'next' });
    expect(f.host.generation()).toBe(generation);
    expect(lease?.signal.aborted).toBe(false);
    await f.settings.writeGlobal(selection, {});
    expect(lease?.signal.aborted).toBe(true);
    expect(f.host.generation()).toBeUndefined();
    expect(f.host.settingsChoice()).toEqual({
      exists: true,
      choice: undefined,
    });
  });
  it('ignores unrelated key changes and requires fresh consent for another destination', async () => {
    await enable();
    const req = await f.open();
    f.rotate('unrecognized');
    f.rotate(directSlot);
    await f.send(req);
    const next = 'http://127.0.0.1:9000/v1';
    await f.settings.writeGlobal(entries, [{ ...entry, baseUrl: next }]);
    const changed = await f.open();
    expect(changed.source.consentRevision).not.toBe(req.source.consentRevision);
    expect(f.showMessageBox.mock.calls[1][0].detail).toContain(next);
    await expect(f.send(req)).rejects.toThrow('no-consent');
  });
  it('does not leak storage errors or accept malformed grants', async () => {
    await enable();
    await f.open();
    writeFileSync(join(dir, 'pi', 'consent.json'), '{');
    f.restart();
    const req = await f.open();
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
    f.keys.getProviderKey.mockRejectedValue(new Error(key));
    await expect(f.send(req)).rejects.toThrow(/^key-missing$/);
  });
});
