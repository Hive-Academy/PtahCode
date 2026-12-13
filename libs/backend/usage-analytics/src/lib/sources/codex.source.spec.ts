import 'reflect-metadata';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { CodexSource, codexModelKey, normalizeCodexImportRoot } from './codex.source';

jest.mock('node:fs', () => {
  const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
  return { ...actual, createReadStream: jest.fn(actual.createReadStream) };
});

describe('normalizeCodexImportRoot', () => {
  const root = path.resolve('synthetic-codex-home');
  const record = { root, accountRef: 'a'.repeat(128), routeFingerprint: '012abc' };

  it('defaults a string root to the legacy ambient account', () => {
    expect(normalizeCodexImportRoot(root)).toEqual({ root, accountRef: 'ambient', routeFingerprint: '' });
  });

  it('resolves a relative legacy string against the working directory', () => {
    expect(normalizeCodexImportRoot('synthetic-codex-home')).toEqual({
      root, accountRef: 'ambient', routeFingerprint: '',
    });
  });

  it('keeps the values of a valid record', () => {
    expect(normalizeCodexImportRoot(record)).toEqual(record);
  });

  it.each([
    { ...record, root: 'relative-path' },
    { ...record, accountRef: '' },
    { ...record, accountRef: 'a'.repeat(129) },
    { ...record, routeFingerprint: '0A' },
    { ...record, routeFingerprint: 'zz' },
    { root, accountRef: 'ambient' },
    null,
  ])('rejects an invalid root entry %#', (value) => {
    expect(normalizeCodexImportRoot(value)).toBeUndefined();
  });
});

describe('CodexSource', () => {
  let home: string;
  beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-codex-')); });
  afterEach(async () => {
    jest.mocked(createReadStream).mockClear();
    await fs.rm(home, { recursive: true, force: true });
  });

  async function rolloutFolder(): Promise<string> {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    return folder;
  }

  function rolloutName(id: string): string {
    return `rollout-2026-10-20T00-00-00-${id}.jsonl`;
  }

  function modelHead(id: string): string {
    return [
      JSON.stringify({ type: 'session_meta', payload: { id } }),
      JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-5' } }),
      '',
    ].join('\n');
  }

  async function namedRollout() {
    const folder = await rolloutFolder();
    const timestamp = '2026-10-20T00:00:00Z';
    await fs.writeFile(path.join(folder, rolloutName('thread')), modelHead('thread') + JSON.stringify({
      timestamp, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5 } } },
    }));
    const owner = { root: path.join(home, 'sessions'), accountRef: 'named-a', routeFingerprint: 'ab' };
    return { owner, folder, since: Date.parse(timestamp) };
  }

  it('reports partial coverage when discovery skips ambient but resolves a named home', async () => {
    const { owner, since } = await namedRollout();
    const source = new CodexSource({ listCodexRoots: async (onSkipped) => {
      onSkipped?.();
      return [owner];
    } });
    const result = await source.read('', since, since + 1);
    expect(result.status.status).toBe('partial');
    expect(result.contributions).toEqual([expect.objectContaining({ accountRef: owner.accountRef })]);
  });

  it('reports an unreadable account without marking its thread conflicted or losing healthy models', async () => {
    const { owner } = await namedRollout();
    const broken = { root: path.join(home, 'broken'), accountRef: 'named-b', routeFingerprint: 'cd' };
    await fs.writeFile(broken.root, '');
    const source = new CodexSource({ listCodexRoots: async () => [broken, owner] });
    const unavailable = jest.fn();
    const ids = new Set(['thread']);
    const models = await source.readAccountModels(new Map([[owner.accountRef, ids], [broken.accountRef, ids]]),
      new AbortController().signal, unavailable);
    expect(unavailable).toHaveBeenCalledWith(broken.accountRef);
    expect(models).toEqual(new Map([[codexModelKey(owner.accountRef, 'thread'), 'gpt-5']]));
  });

  it('refuses to attribute a dated directory linked to another account', async () => {
    const { owner, folder, since } = await namedRollout();
    const other = { root: path.join(home, 'other'), accountRef: 'named-b', routeFingerprint: 'cd' };
    const month = path.join(other.root, '2026', '10');
    await fs.mkdir(month, { recursive: true });
    await fs.symlink(folder, path.join(month, '20'), 'junction');
    const source = new CodexSource({ listCodexRoots: async () => [other, owner] });
    const result = await source.read('', since, since + 1);
    expect(result.status.status).toBe('partial');
    expect(result.contributions).toEqual([expect.objectContaining({ accountRef: owner.accountRef })]);
  });

  it('keeps the first account for aliased roots and refreshes ownership for cached facts', async () => {
    const folder = await rolloutFolder();
    const timestamp = '2026-10-20T00:00:00Z';
    await fs.writeFile(path.join(folder, rolloutName('shared')), modelHead('shared') + JSON.stringify({
      timestamp, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5 } } },
    }));
    const owner = { root: path.join(home, 'sessions'), accountRef: 'ambient', routeFingerprint: 'ab' };
    const alias = path.join(home, 'alias');
    await fs.symlink(owner.root, alias, 'junction');
    const listCodexRoots = jest.fn().mockResolvedValueOnce([
      owner, owner, { root: alias, accountRef: 'profile-2', routeFingerprint: 'cd' },
    ])
      .mockResolvedValueOnce([{ ...owner, accountRef: 'ambient:ab' }]).mockResolvedValue([]);
    const source = new CodexSource({ listCodexRoots });
    const read = async () => (await source.read('', Date.parse(timestamp), Date.parse(timestamp) + 1)).contributions;
    expect(await read()).toEqual([expect.objectContaining({ accountRef: 'ambient' })]);
    expect(await read()).toEqual([expect.objectContaining({ accountRef: 'ambient:ab' })]);
    expect(await read()).toEqual([]);
  });

  it('reads host roots as sessions directories and does not mark an account without sessions partial', async () => {
    const folder = await rolloutFolder();
    const timestamp = '2026-10-20T00:00:00Z';
    await fs.writeFile(path.join(folder, rolloutName('hosted')), modelHead('hosted') + JSON.stringify({
      timestamp, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5 } } },
    }));
    const fresh = path.join(home, 'fresh-account', 'sessions');
    const listCodexRoots = async () => [
      { root: path.join(home, 'sessions'), accountRef: 'ambient', routeFingerprint: 'ab' },
      { root: fresh, accountRef: 'named-1', routeFingerprint: 'cd' },
    ];
    const result = await new CodexSource({ listCodexRoots }).read('', Date.parse(timestamp), Date.parse(timestamp) + 1);
    expect(result.contributions).toEqual([expect.objectContaining({ accountRef: 'ambient' })]);
    expect(result.status.status).toBe('complete');
  });

  it('reads only a matching rollout head on a cold lookup and caches the confirmed model', async () => {
    const folder = await rolloutFolder();
    for (let i = 0; i < 512; i += 32) {
      await Promise.all(Array.from({ length: 32 }, (_, offset) =>
        fs.writeFile(path.join(folder, rolloutName(`other-${i + offset}`)), '')));
    }
    const file = path.join(folder, rolloutName('wanted'));
    await fs.writeFile(file, modelHead('wanted'));
    await fs.truncate(file, 256 * 1024 + 4096);
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = AbortSignal.timeout(5_000);

    expect(await source.readLedgerModels(ids, signal)).toEqual(new Map([['wanted', 'gpt-5']]));
    expect(signal.aborted).toBe(false);
    const streamMock = jest.mocked(createReadStream);
    expect(streamMock.mock.calls.map(([name]) => name)).toEqual([file]);
    expect(streamMock.mock.results[0].value.bytesRead).toBeLessThan(256 * 1024);
    expect(await source.readLedgerModels(ids, signal)).toEqual(new Map([['wanted', 'gpt-5']]));
    expect(streamMock).toHaveBeenCalledTimes(1);
  });

  it('keeps accepted models when a matching rollout emits a read error and retries the unreadable ID', async () => {
    const folder = await rolloutFolder();
    const ids = new Set(['accepted', 'unreadable']);
    for (const id of ids) await fs.writeFile(path.join(folder, rolloutName(id)), modelHead(id));
    const streamMock = jest.mocked(createReadStream);
    const { createReadStream: realOpen } = jest.requireActual<typeof import('node:fs')>('node:fs');
    // Use a stream error so the test works on hosts where chmod cannot deny this process access.
    streamMock.mockImplementation((file, options) => file === path.join(folder, rolloutName('unreadable'))
      ? new Readable({ read() { this.destroy(new Error('unreadable rollout')); } }) as ReturnType<typeof createReadStream>
      : realOpen(file, options));
    const source = new CodexSource(home);
    const signal = new AbortController().signal;
    try {
      expect(await source.readLedgerModels(ids, signal)).toEqual(new Map([['accepted', 'gpt-5']]));
    } finally {
      streamMock.mockImplementation(realOpen);
    }
    streamMock.mockClear();
    expect(await source.readLedgerModels(ids, signal)).toEqual(new Map([['accepted', 'gpt-5'], ['unreadable', 'gpt-5']]));
    expect(streamMock.mock.calls.map(([file]) => file)).toEqual([path.join(folder, rolloutName('unreadable'))]);
  });

  it('returns a readable sibling model and retries a failed copy of the same ID', async () => {
    const folder = await rolloutFolder();
    const newerFolder = path.join(path.dirname(folder), '21');
    await fs.mkdir(newerFolder);
    const failedFile = path.join(newerFolder, rolloutName('wanted'));
    await fs.writeFile(path.join(folder, rolloutName('wanted')), modelHead('wanted'));
    await fs.writeFile(failedFile, modelHead('wanted'));
    const streamMock = jest.mocked(createReadStream);
    const { createReadStream: realOpen } = jest.requireActual<typeof import('node:fs')>('node:fs');
    streamMock.mockImplementation((file, options) => file === failedFile
      ? new Readable({ read() { this.destroy(new Error('unreadable rollout')); } }) as ReturnType<typeof createReadStream>
      : realOpen(file, options));
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = new AbortController().signal;
    try {
      expect(await source.readLedgerModels(ids, signal)).toEqual(new Map([['wanted', 'gpt-5']]));
      streamMock.mockClear();
      expect(await source.readLedgerModels(ids, signal)).toEqual(new Map([['wanted', 'gpt-5']]));
      expect(streamMock.mock.calls.map(([file]) => file)).toContain(failedFile);
    } finally {
      streamMock.mockImplementation(realOpen);
    }
  });

  it('caps head bytes and retries an ID whose rollout has no model evidence', async () => {
    const folder = await rolloutFolder();
    const file = path.join(folder, rolloutName('wanted'));
    await fs.writeFile(file, JSON.stringify({ type: 'session_meta', payload: { id: 'wanted' } }) + '\n');
    await fs.truncate(file, 512 * 1024);
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = new AbortController().signal;

    expect(await source.readLedgerModels(ids, signal)).toEqual(new Map());
    expect(jest.mocked(createReadStream).mock.results[0].value.bytesRead).toBe(256 * 1024);
    await fs.writeFile(file, modelHead('wanted'));
    expect(await source.readLedgerModels(ids, signal)).toEqual(new Map([['wanted', 'gpt-5']]));
  });

  it('surfaces a directory walk failure', async () => {
    await fs.writeFile(path.join(home, 'sessions'), '');
    await expect(new CodexSource(home).readLedgerModels(new Set(['wanted']), new AbortController().signal))
      .rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('reports a missing session store', async () => {
    expect((await new CodexSource(home).read('', 0, 100)).status.status).toBe('unavailable');
  });

  it('reads per-event deltas with UTC range, cache split, and malformed count', async () => {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    const line = (timestamp: string, payload: object, type = 'event_msg') => JSON.stringify({ timestamp, type, payload });
    const file = path.join(folder, 'rollout-a.jsonl');
    await fs.writeFile(file, [
      line('2026-10-20T00:00:00Z', { cwd: '/work', model: 'gpt-5' }, 'session_meta'),
      line('2026-10-20T00:00:01Z', { type: 'token_count', info: { total_token_usage: { input_tokens: 999 }, last_token_usage: { input_tokens: 20, cached_input_tokens: 8, cache_write_input_tokens: 2, output_tokens: 3 } } }),
      line('2026-10-21T00:00:00Z', { type: 'token_count', info: { last_token_usage: { input_tokens: 4, output_tokens: 1 } } }),
      '{broken',
    ].join('\n'));
    const source = new CodexSource(home);
    const start = Date.parse('2026-10-20T00:00:00Z');
    const end = Date.parse('2026-10-21T00:00:00Z');
    const result = await source.read('/work', start, end);
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0]).toMatchObject({ providerId: 'openai-codex', sourceId: 'codex', inputUncachedTokens: 12, cacheReadTokens: 8, cacheWriteTokens: 2, outputTokens: 3, modelId: 'gpt-5' });
    expect(result.status.malformedRecords).toBe(1);
    expect(result.status.status).toBe('partial');
    expect((await source.read('/work', start, end)).contributions).toHaveLength(1);
    await fs.appendFile(file, '\n' + line('2026-10-20T00:00:02Z', { type: 'token_count', info: { last_token_usage: { input_tokens: 7, cached_input_tokens: 2, output_tokens: 1 } } }));
    expect((await source.read('/work', start, end)).contributions).toHaveLength(2);
  });

  it('records no model id, not the literal "unknown", before the model is learned', async () => {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    const line = (timestamp: string, payload: object, type = 'event_msg') => JSON.stringify({ timestamp, type, payload });
    await fs.writeFile(path.join(folder, 'rollout-a.jsonl'), [
      line('2026-10-20T00:00:00Z', { type: 'token_count', info: { last_token_usage: { input_tokens: 4, output_tokens: 1 } } }),
    ].join('\n'));
    const result = await new CodexSource(home).read('', Date.parse('2026-10-20T00:00:00Z'), Date.parse('2026-10-21T00:00:00Z'));
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0].modelId).toBe('');
  });

  it('keeps a stable event key when a session is copied to another rollout file', async () => {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    const lines = [
      JSON.stringify({ timestamp: '2026-10-20T00:00:00Z', type: 'session_meta', payload: { id: 'session-1', cwd: '/work' } }),
      JSON.stringify({ timestamp: '2026-10-20T00:00:01Z', type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 4, output_tokens: 1 } } } }),
    ].join('\n');
    await fs.writeFile(path.join(folder, 'rollout-a.jsonl'), lines);
    await fs.writeFile(path.join(folder, 'rollout-b.jsonl'), lines);
    const result = await new CodexSource(home).read('/work', Date.parse('2026-10-20T00:00:00Z'), Date.parse('2026-10-21T00:00:00Z'));
    expect(result.contributions).toHaveLength(2);
    expect(result.contributions[0].key).toBe(result.contributions[1].key);
  });
});
