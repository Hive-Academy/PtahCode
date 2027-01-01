import 'reflect-metadata';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { providerRouteFingerprint } from '@ptah-extension/auth-providers-tokens';
import { UNATTRIBUTED_MODEL_ID } from '@ptah-extension/shared';
import {
  CodexSource,
  codexModelKey,
  normalizeCodexImportRoot,
} from './codex.source';

jest.mock('node:fs', () => {
  const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
  return { ...actual, createReadStream: jest.fn(actual.createReadStream) };
});

// `node:fs/promises` exports are not configurable, so a vanishing path needs a module mock.
jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, realpath: jest.fn(actual.realpath) };
});

const realpathOf =
  jest.requireActual<typeof import('node:fs/promises')>(
    'node:fs/promises',
  ).realpath;

/** Rejects for one path, as when a rollout disappears between its enumeration and its check. */
function vanish(target: string): void {
  jest.mocked(fs.realpath).mockImplementation((async (
    candidate: string,
    options?: unknown,
  ) => {
    if (candidate === target)
      throw Object.assign(new Error('vanished'), { code: 'ENOENT' });
    return realpathOf(candidate, options as undefined);
  }) as typeof fs.realpath);
}

/** One `token_count` record with the usage of its last request. */
function tokenCount(
  timestamp: string,
  lastTokenUsage: Record<string, unknown> | undefined,
  totalTokenUsage?: Record<string, number>,
): string {
  return JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        last_token_usage: lastTokenUsage,
        total_token_usage: totalTokenUsage,
      },
    },
  });
}

/** The route fingerprint a host listing carries for a home, computed from its own directory. */
async function fingerprintOf(homePath: string): Promise<string> {
  const { dev, ino, birthtimeNs } = await fs.stat(await realpathOf(homePath), {
    bigint: true,
  });
  return providerRouteFingerprint({
    volumeId: String(dev),
    fileId: String(ino),
    birthtimeNs: String(birthtimeNs),
  });
}

/** Resolves one path elsewhere, as when a rollout is swapped for a link out of its sessions root. */
function resolveTo(target: string, resolved: string): void {
  jest
    .mocked(fs.realpath)
    .mockImplementation((async (candidate: string, options?: unknown) =>
      candidate === target
        ? resolved
        : realpathOf(candidate, options as undefined)) as typeof fs.realpath);
}

describe('normalizeCodexImportRoot', () => {
  const root = path.resolve('synthetic-codex-home');
  const record = {
    root,
    accountRef: 'a'.repeat(128),
    routeFingerprint: '012abc',
  };

  it('defaults a string root to the legacy ambient account', () => {
    expect(normalizeCodexImportRoot(root)).toEqual({
      root,
      accountRef: 'ambient',
      routeFingerprint: '',
    });
  });

  it('resolves a relative legacy string against the working directory', () => {
    expect(normalizeCodexImportRoot('synthetic-codex-home')).toEqual({
      root,
      accountRef: 'ambient',
      routeFingerprint: '',
    });
  });

  it('accepts an empty fingerprint only without a home path', () => {
    const legacy = { ...record, routeFingerprint: '' };
    expect(normalizeCodexImportRoot(legacy)).toEqual(legacy);
    expect(
      normalizeCodexImportRoot({ ...legacy, homePath: path.dirname(root) }),
    ).toBeUndefined();
  });

  it('keeps the values of a valid record', () => {
    expect(normalizeCodexImportRoot(record)).toEqual(record);
    const structured = { ...record, homePath: path.dirname(root) };
    expect(normalizeCodexImportRoot(structured)).toEqual(structured);
  });

  it.each([
    { ...record, homePath: 'relative-home' },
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
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-codex-'));
  });
  afterEach(async () => {
    jest.mocked(createReadStream).mockClear();
    jest.mocked(fs.realpath).mockImplementation(realpathOf);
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
    await fs.writeFile(
      path.join(folder, rolloutName('thread')),
      modelHead('thread') + tokenCount(timestamp, { input_tokens: 5 }) + '\n',
    );
    const owner = {
      root: path.join(home, 'sessions'),
      accountRef: 'named-a',
      routeFingerprint: 'ab',
    };
    return { owner, folder, since: Date.parse(timestamp) };
  }

  /** The descriptor a host listing produces for this home, fingerprint included. */
  async function ownedEntry(
    owner: { root: string; accountRef: string },
    homePath = home,
  ) {
    return {
      ...owner,
      homePath: await fs.realpath(homePath),
      routeFingerprint: await fingerprintOf(homePath),
    };
  }

  it.each(['outside', 'self', 'prefix'])(
    'rejects a sessions link to %s for usage and models',
    async (kind) => {
      const homePath = path.join(home, 'base');
      const target =
        kind === 'self'
          ? homePath
          : path.join(home, kind === 'prefix' ? 'base-extra' : 'other');
      await fs.mkdir(homePath);
      const root = path.join(homePath, 'sessions');
      const folder = path.join(target, '2026', '10', '20');
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(
        path.join(folder, rolloutName('thread')),
        modelHead('thread'),
      );
      await fs.symlink(target, root, 'junction');
      // The home itself is intact, so only the sessions link may refuse this descriptor.
      const entry = {
        root,
        homePath,
        accountRef: 'fixture',
        routeFingerprint: await fingerprintOf(homePath),
      };
      const source = new CodexSource({
        listCodexRoots: async () => ({ roots: [entry], coverage: 'complete' }),
      });
      const since = Date.parse('2026-10-20T00:00:00Z');
      const result = await source.read('', since, since + 1);
      expect(result.status).toMatchObject({
        status: 'partial',
        scannedFiles: 0,
      });
      const unavailable = jest.fn();
      const ids = new Set(['thread']);
      const signal = new AbortController().signal;
      expect(
        await source.readAccountModels(
          new Map([[entry.accountRef, ids]]),
          signal,
          unavailable,
        ),
      ).toEqual(new Map());
      expect(unavailable).toHaveBeenCalledWith(entry.accountRef);
      await expect(
        source.readLedgerModels(ids, signal, entry),
      ).rejects.toThrow();
      expect(createReadStream).not.toHaveBeenCalled();
      const legacy = new CodexSource({
        listCodexRoots: async () => ({
          roots: [{ root, accountRef: 'ambient', routeFingerprint: 'ab' }],
          coverage: 'complete',
        }),
      });
      expect(await legacy.readLedgerModels(ids, signal)).toEqual(
        new Map([['thread', 'gpt-5']]),
      );
    },
  );

  it('refuses a replacement home at the same path for usage and for model evidence', async () => {
    const base = path.join(home, 'base');
    const day = path.join(base, 'sessions', '2026', '10', '20');
    const timestamp = '2026-10-20T00:00:00Z';
    const rollout =
      modelHead('thread') + tokenCount(timestamp, { input_tokens: 5 });
    await fs.mkdir(day, { recursive: true });
    await fs.writeFile(path.join(day, rolloutName('thread')), rollout);
    const entry = await ownedEntry(
      { root: path.join(base, 'sessions'), accountRef: 'named-a' },
      base,
    );
    const source = new CodexSource({
      listCodexRoots: async () => ({ roots: [entry], coverage: 'complete' }),
    });
    const since = Date.parse(timestamp);
    const ids = new Set(['thread']);
    const signal = new AbortController().signal;
    expect(
      (await source.read('', since, since + 1)).contributions,
    ).toHaveLength(1);

    // Another directory takes the same path. Its threads belong to whoever owns it now.
    await fs.rename(base, path.join(home, 'previous'));
    await fs.mkdir(day, { recursive: true });
    await fs.writeFile(path.join(day, rolloutName('thread')), rollout);
    const result = await source.read('', since, since + 1);
    expect(result).toMatchObject({
      contributions: [],
      status: { status: 'partial' },
    });
    await expect(source.readLedgerModels(ids, signal, entry)).rejects.toThrow();
    const unavailable = jest.fn();
    expect(
      await source.readAccountModels(
        new Map([[entry.accountRef, ids]]),
        signal,
        unavailable,
      ),
    ).toEqual(new Map());
    expect(unavailable).toHaveBeenCalledWith(entry.accountRef);
  });

  it('rechecks the sessions link even for a canonical descriptor and cached model', async () => {
    const { owner, since } = await namedRollout();
    const entry = {
      ...owner,
      homePath: home,
      root: path.join(home, 'inside'),
      routeFingerprint: await fingerprintOf(home),
    };
    await fs.rename(owner.root, entry.root);
    await fs.symlink(entry.root, owner.root, 'junction');
    const source = new CodexSource({
      listCodexRoots: async () => ({ roots: [entry], coverage: 'complete' }),
    });
    const ids = new Set(['thread']);
    const signal = new AbortController().signal;
    expect((await source.read('', since, since + 1)).status.status).toBe(
      'complete',
    );
    expect(await source.readLedgerModels(ids, signal, entry)).toEqual(
      new Map([['thread', 'gpt-5']]),
    );
    await fs.unlink(owner.root);
    await fs.symlink(path.dirname(home), owner.root, 'junction');
    expect(await source.read('', since, since + 1)).toMatchObject({
      contributions: [],
      status: { status: 'partial' },
    });
    await expect(source.readLedgerModels(ids, signal, entry)).rejects.toThrow();
  });

  it('prefers the canonical host override and respects an explicit model home and exact ambient fallback', async () => {
    const { owner, since } = await namedRollout();
    const entry = await ownedEntry(owner);
    const ambient = {
      ...owner,
      accountRef: 'ambient',
      root: path.join(home, 'legacy'),
    };
    const legacy = path.join(ambient.root, '2026', '10', '20');
    await fs.mkdir(legacy, { recursive: true });
    await fs.writeFile(
      path.join(legacy, rolloutName('thread')),
      modelHead('thread').replace('gpt-5', 'gpt-4'),
    );
    const alias = path.join(home, 'override');
    await fs.symlink(home, alias, 'junction');
    const source = new CodexSource({
      listCodexRoots: async () => ({
        roots: [ambient, entry],
        coverage: 'complete',
      }),
    });
    const ids = new Set(['thread']);
    const signal = new AbortController().signal;
    const previous = process.env['CODEX_HOME'];
    try {
      process.env['CODEX_HOME'] = alias;
      const result = await source.read('', since, since + 1);
      expect(result.status.status).toBe('complete');
      expect(result.contributions).toHaveLength(1);
      expect(await source.readLedgerModels(ids, signal)).toEqual(
        new Map([['thread', 'gpt-5']]),
      );
      expect(await source.readLedgerModels(ids, signal, ambient)).toEqual(
        new Map([['thread', 'gpt-4']]),
      );
      process.env['CODEX_HOME'] = path.join(home, 'other');
      expect(await source.readLedgerModels(ids, signal)).toEqual(
        new Map([['thread', 'gpt-4']]),
      );
    } finally {
      if (previous === undefined) delete process.env['CODEX_HOME'];
      else process.env['CODEX_HOME'] = previous;
    }
  });

  it('reports partial coverage when discovery skips ambient but resolves a named home', async () => {
    const { owner, since } = await namedRollout();
    const source = new CodexSource({
      listCodexRoots: async () => ({ roots: [owner], coverage: 'partial' }),
    });
    const unavailable = jest.fn();
    const ids = new Set(['thread']);
    const models = await source.readAccountModels(
      new Map([
        [owner.accountRef, ids],
        ['ambient', ids],
      ]),
      new AbortController().signal,
      unavailable,
    );
    expect(unavailable).toHaveBeenCalledWith('ambient');
    expect(models.get(codexModelKey(owner.accountRef, 'thread'))).toBe('gpt-5');
    const result = await source.read('', since, since + 1);
    expect(result.status.status).toBe('partial');
    expect(result.contributions).toEqual([
      expect.objectContaining({ accountRef: owner.accountRef }),
    ]);
  });

  it('reports an unreadable account without marking its thread conflicted or losing healthy models', async () => {
    const { owner } = await namedRollout();
    const broken = {
      root: path.join(home, 'broken'),
      accountRef: 'named-b',
      routeFingerprint: 'cd',
    };
    await fs.writeFile(broken.root, '');
    const source = new CodexSource({
      listCodexRoots: async () => ({
        roots: [broken, owner],
        coverage: 'complete',
      }),
    });
    const unavailable = jest.fn();
    const ids = new Set(['thread']);
    const models = await source.readAccountModels(
      new Map([
        [owner.accountRef, ids],
        [broken.accountRef, ids],
      ]),
      new AbortController().signal,
      unavailable,
    );
    expect(unavailable).toHaveBeenCalledWith(broken.accountRef);
    expect(models).toEqual(
      new Map([[codexModelKey(owner.accountRef, 'thread'), 'gpt-5']]),
    );
  });

  it('refuses to attribute a dated directory linked to another account', async () => {
    const { owner, folder, since } = await namedRollout();
    const other = {
      root: path.join(home, 'other'),
      accountRef: 'named-b',
      routeFingerprint: 'cd',
    };
    const month = path.join(other.root, '2026', '10');
    await fs.mkdir(month, { recursive: true });
    await fs.symlink(folder, path.join(month, '20'), 'junction');
    const source = new CodexSource({
      listCodexRoots: async () => ({
        roots: [other, owner],
        coverage: 'complete',
      }),
    });
    const result = await source.read('', since, since + 1);
    expect(result.status.status).toBe('partial');
    expect(result.contributions).toEqual([
      expect.objectContaining({ accountRef: owner.accountRef }),
    ]);
  });

  it('keeps the first account for aliased roots and refreshes ownership for cached facts', async () => {
    const folder = await rolloutFolder();
    const timestamp = '2026-10-20T00:00:00Z';
    await fs.writeFile(
      path.join(folder, rolloutName('shared')),
      modelHead('shared') + tokenCount(timestamp, { input_tokens: 5 }),
    );
    const owner = {
      root: path.join(home, 'sessions'),
      accountRef: 'ambient',
      routeFingerprint: 'ab',
    };
    const alias = path.join(home, 'alias');
    await fs.symlink(owner.root, alias, 'junction');
    const listCodexRoots = jest
      .fn()
      .mockResolvedValueOnce({
        coverage: 'complete',
        roots: [
          owner,
          owner,
          { root: alias, accountRef: 'profile-2', routeFingerprint: 'cd' },
        ],
      })
      .mockResolvedValueOnce({
        roots: [{ ...owner, accountRef: 'ambient:ab' }],
        coverage: 'complete',
      })
      .mockResolvedValue({ roots: [], coverage: 'complete' });
    const source = new CodexSource({ listCodexRoots });
    const read = async () =>
      (await source.read('', Date.parse(timestamp), Date.parse(timestamp) + 1))
        .contributions;
    expect(await read()).toEqual([
      expect.objectContaining({ accountRef: 'ambient' }),
    ]);
    expect(await read()).toEqual([
      expect.objectContaining({ accountRef: 'ambient:ab' }),
    ]);
    expect(await read()).toEqual([]);
  });

  it('reads host roots as sessions directories and does not mark an account without sessions partial', async () => {
    const folder = await rolloutFolder();
    const timestamp = '2026-10-20T00:00:00Z';
    await fs.writeFile(
      path.join(folder, rolloutName('hosted')),
      modelHead('hosted') + tokenCount(timestamp, { input_tokens: 5 }),
    );
    const fresh = path.join(home, 'fresh-account', 'sessions');
    const listCodexRoots = async () => ({
      coverage: 'complete' as const,
      roots: [
        {
          root: path.join(home, 'sessions'),
          accountRef: 'ambient',
          routeFingerprint: 'ab',
        },
        { root: fresh, accountRef: 'named-1', routeFingerprint: 'cd' },
      ],
    });
    const result = await new CodexSource({ listCodexRoots }).read(
      '',
      Date.parse(timestamp),
      Date.parse(timestamp) + 1,
    );
    expect(result.contributions).toEqual([
      expect.objectContaining({ accountRef: 'ambient' }),
    ]);
    expect(result.status.status).toBe('complete');
  });

  it('withholds the model after a switch inside the head', async () => {
    const file = path.join(await rolloutFolder(), rolloutName('wanted'));
    await fs.writeFile(file, modelHead('wanted'));
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = new AbortController().signal;
    expect((await source.readLedgerModels(ids, signal)).get('wanted')).toBe(
      'gpt-5',
    );
    const switched = JSON.stringify({
      type: 'turn_context',
      payload: { model: 'gpt-5-codex' },
    });
    const output = JSON.stringify({
      type: 'response_item',
      text: 'x'.repeat(20 * 1024),
    });
    await fs.appendFile(file, [output, switched, ''].join('\n'));
    expect(await source.readLedgerModels(ids, signal)).toEqual(
      new Map([['wanted', null]]),
    );
  });

  it.each([
    ['usage', { last_token_usage: { input_tokens: 10 } }, null],
    [
      'cumulative usage alone',
      { total_token_usage: { input_tokens: 10, output_tokens: 1 } },
      null,
    ],
    ['unreadable usage', { last_token_usage: { input_tokens: '10' } }, null],
    ['rate limits alone', null, 'gpt-4'],
    [
      'a zero count',
      { total_token_usage: { input_tokens: 0, output_tokens: 0 } },
      'gpt-4',
    ],
  ])(
    'reads the model of a thread that starts with %s',
    async (_name, info, expected) => {
      await fs.writeFile(
        path.join(await rolloutFolder(), rolloutName('wanted')),
        [
          { type: 'session_meta', payload: { id: 'wanted' } },
          { type: 'event_msg', payload: { type: 'token_count', info } },
          { type: 'turn_context', payload: { model: 'gpt-4' } },
        ]
          .map((row) => `${JSON.stringify(row)}\n`)
          .join(''),
      );
      expect(
        await new CodexSource(home).readLedgerModels(
          new Set(['wanted']),
          new AbortController().signal,
        ),
      ).toEqual(new Map([['wanted', expected]]));
    },
  );

  it('reads a same-size replacement that keeps the modification time', async () => {
    const file = path.join(await rolloutFolder(), rolloutName('wanted'));
    const next = path.join(home, 'next.jsonl');
    const timestamp = '2026-10-20T00:00:00Z';
    const rollout =
      modelHead('wanted') + tokenCount(timestamp, { input_tokens: 5 }) + '\n';
    const modified = new Date(timestamp);
    await fs.writeFile(file, rollout);
    await fs.utimes(file, modified, modified);
    const source = new CodexSource(home);
    const models = async () => [
      (
        await source.readLedgerModels(
          new Set(['wanted']),
          new AbortController().signal,
        )
      ).get('wanted'),
      (await source.read('', +modified, +modified + 1)).contributions[0]
        .modelId,
    ];
    expect(await models()).toEqual(['gpt-5', 'gpt-5']);

    await fs.writeFile(next, rollout.replace('gpt-5', 'gpt-4'));
    await fs.utimes(next, modified, modified);
    await fs.rename(next, file);
    expect(await models()).toEqual(['gpt-4', 'gpt-4']);
  });

  it('reads a rollout larger than the bound once, up to the bound, and keeps the other rows', async () => {
    const folder = await rolloutFolder();
    const large = path.join(folder, rolloutName('large'));
    const output = JSON.stringify({
      type: 'response_item',
      text: 'é'.repeat(4 * 1024 * 1024),
    });
    await fs.writeFile(large, modelHead('large') + output + '\n');
    for (const id of ['before', 'later'])
      await fs.writeFile(path.join(folder, rolloutName(id)), modelHead(id));
    const source = new CodexSource(home);
    const ids = new Set(['before', 'large', 'later']);
    const signal = new AbortController().signal;
    const expected = new Map([
      ['before', 'gpt-5'],
      ['large', 'gpt-5'],
      ['later', 'gpt-5'],
    ]);
    expect(await source.readLedgerModels(ids, signal)).toEqual(expected);
    expect(await source.readLedgerModels(ids, signal)).toEqual(expected);
    const { calls, results } = jest.mocked(createReadStream).mock;
    const reads = calls.flatMap(([file], index) =>
      file === large ? [results[index].value.bytesRead] : [],
    );
    expect(reads).toEqual([256 * 1024]);
  });

  it.each([
    [
      'a torn last record',
      '{"type":"turn_context","payload":{"model":"gpt-5-c',
    ],
    ['a last record without a newline', '{"type":"response_item"}'],
    ['a last record that does not parse', '{"type":"turn_context","pay\n'],
    ['a turn without a model', '{"type":"turn_context","payload":{}}\n'],
  ])('leaves the model unproven after %s', async (_name, tail) => {
    const file = path.join(await rolloutFolder(), rolloutName('wanted'));
    await fs.writeFile(file, modelHead('wanted') + tail);
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = new AbortController().signal;
    expect(await source.readLedgerModels(ids, signal)).toEqual(
      new Map([['wanted', null]]),
    );
    // The record Codex completes later restores the proof.
    await fs.writeFile(file, modelHead('wanted'));
    expect(await source.readLedgerModels(ids, signal)).toEqual(
      new Map([['wanted', 'gpt-5']]),
    );
  });

  it('reads only a matching rollout on a cold lookup and caches the confirmed model', async () => {
    const folder = await rolloutFolder();
    for (let i = 0; i < 512; i += 32) {
      await Promise.all(
        Array.from({ length: 32 }, (_, offset) =>
          fs.writeFile(
            path.join(folder, rolloutName(`other-${i + offset}`)),
            '',
          ),
        ),
      );
    }
    const file = path.join(folder, rolloutName('wanted'));
    await fs.writeFile(file, modelHead('wanted'));
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = AbortSignal.timeout(5_000);

    expect(await source.readLedgerModels(ids, signal)).toEqual(
      new Map([['wanted', 'gpt-5']]),
    );
    expect(signal.aborted).toBe(false);
    const streamMock = jest.mocked(createReadStream);
    expect(streamMock.mock.calls.map(([name]) => name)).toEqual([file]);
    expect(streamMock.mock.results[0].value.bytesRead).toBeLessThan(256 * 1024);
    expect(await source.readLedgerModels(ids, signal)).toEqual(
      new Map([['wanted', 'gpt-5']]),
    );
    expect(streamMock).toHaveBeenCalledTimes(1);
  });

  it('keeps accepted models when a matching rollout emits a read error and retries the unreadable ID', async () => {
    const folder = await rolloutFolder();
    const ids = new Set(['accepted', 'unreadable']);
    for (const id of ids)
      await fs.writeFile(path.join(folder, rolloutName(id)), modelHead(id));
    const streamMock = jest.mocked(createReadStream);
    const { createReadStream: realOpen } =
      jest.requireActual<typeof import('node:fs')>('node:fs');
    // Use a stream error so the test works on hosts where chmod cannot deny this process access.
    streamMock.mockImplementation((file, options) =>
      file === path.join(folder, rolloutName('unreadable'))
        ? (new Readable({
            read() {
              this.destroy(new Error('unreadable rollout'));
            },
          }) as ReturnType<typeof createReadStream>)
        : realOpen(file, options),
    );
    const source = new CodexSource(home);
    const signal = new AbortController().signal;
    try {
      expect(await source.readLedgerModels(ids, signal)).toEqual(
        new Map([['accepted', 'gpt-5']]),
      );
    } finally {
      streamMock.mockImplementation(realOpen);
    }
    streamMock.mockClear();
    expect(await source.readLedgerModels(ids, signal)).toEqual(
      new Map([
        ['accepted', 'gpt-5'],
        ['unreadable', 'gpt-5'],
      ]),
    );
    expect(streamMock.mock.calls.map(([file]) => file)).toEqual([
      path.join(folder, rolloutName('unreadable')),
    ]);
  });

  it('returns a readable sibling model and retries a failed copy of the same ID', async () => {
    const folder = await rolloutFolder();
    const newerFolder = path.join(path.dirname(folder), '21');
    await fs.mkdir(newerFolder);
    const failedFile = path.join(newerFolder, rolloutName('wanted'));
    await fs.writeFile(
      path.join(folder, rolloutName('wanted')),
      modelHead('wanted'),
    );
    await fs.writeFile(failedFile, modelHead('wanted'));
    const streamMock = jest.mocked(createReadStream);
    const { createReadStream: realOpen } =
      jest.requireActual<typeof import('node:fs')>('node:fs');
    streamMock.mockImplementation((file, options) =>
      file === failedFile
        ? (new Readable({
            read() {
              this.destroy(new Error('unreadable rollout'));
            },
          }) as ReturnType<typeof createReadStream>)
        : realOpen(file, options),
    );
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = new AbortController().signal;
    try {
      expect(await source.readLedgerModels(ids, signal)).toEqual(
        new Map([['wanted', 'gpt-5']]),
      );
      streamMock.mockClear();
      expect(await source.readLedgerModels(ids, signal)).toEqual(
        new Map([['wanted', 'gpt-5']]),
      );
      expect(streamMock.mock.calls.map(([file]) => file)).toContain(failedFile);
    } finally {
      streamMock.mockImplementation(realOpen);
    }
  });

  it('reads only the head and retries an ID whose rollout has no model evidence', async () => {
    const folder = await rolloutFolder();
    const file = path.join(folder, rolloutName('wanted'));
    await fs.writeFile(
      file,
      JSON.stringify({ type: 'session_meta', payload: { id: 'wanted' } }) +
        '\n',
    );
    await fs.truncate(file, 512 * 1024);
    const source = new CodexSource(home);
    const ids = new Set(['wanted']);
    const signal = new AbortController().signal;

    expect(await source.readLedgerModels(ids, signal)).toEqual(new Map());
    expect(jest.mocked(createReadStream).mock.results[0].value.bytesRead).toBe(
      256 * 1024,
    );
    await fs.writeFile(file, modelHead('wanted'));
    expect(await source.readLedgerModels(ids, signal)).toEqual(
      new Map([['wanted', 'gpt-5']]),
    );
  });

  it('keeps the model evidence of other threads when one rollout vanishes before its path check', async () => {
    const { owner, folder } = await namedRollout();
    await fs.writeFile(
      path.join(folder, rolloutName('vanished')),
      modelHead('vanished'),
    );
    const entry = await ownedEntry(owner);
    vanish(path.join(folder, rolloutName('vanished')));
    const source = new CodexSource({
      listCodexRoots: async () => ({ roots: [entry], coverage: 'complete' }),
    });
    const ids = new Set(['thread', 'vanished']);
    const signal = new AbortController().signal;
    const unavailable = jest.fn();
    expect(await source.readLedgerModels(ids, signal, entry)).toEqual(
      new Map([['thread', 'gpt-5']]),
    );
    expect(
      await source.readAccountModels(
        new Map([[entry.accountRef, ids]]),
        signal,
        unavailable,
      ),
    ).toEqual(new Map([[codexModelKey(entry.accountRef, 'thread'), 'gpt-5']]));
    expect(unavailable).not.toHaveBeenCalled();
  });

  it('keeps the model of another day when one day folder vanishes before its check', async () => {
    const { owner, folder } = await namedRollout();
    const newer = path.join(path.dirname(folder), '21');
    await fs.mkdir(newer);
    await fs.writeFile(
      path.join(newer, rolloutName('newer')),
      modelHead('newer'),
    );
    const entry = await ownedEntry(owner);
    vanish(newer);
    const source = new CodexSource({
      listCodexRoots: async () => ({ roots: [entry], coverage: 'complete' }),
    });
    expect(
      await source.readLedgerModels(
        new Set(['thread', 'newer']),
        new AbortController().signal,
        entry,
      ),
    ).toEqual(new Map([['thread', 'gpt-5']]));
  });

  it('fails the whole home closed when one rollout path escapes the sessions root', async () => {
    const { owner, folder } = await namedRollout();
    const entry = await ownedEntry(owner);
    const outside = path.join(home, 'outside.jsonl');
    await fs.writeFile(outside, modelHead('thread'));
    resolveTo(path.join(folder, rolloutName('thread')), outside);
    const source = new CodexSource({
      listCodexRoots: async () => ({ roots: [entry], coverage: 'complete' }),
    });
    const ids = new Set(['thread']);
    const signal = new AbortController().signal;
    const unavailable = jest.fn();
    await expect(source.readLedgerModels(ids, signal, entry)).rejects.toThrow();
    await expect(
      source.readAccountModels(
        new Map([[entry.accountRef, ids]]),
        signal,
        unavailable,
      ),
    ).resolves.toEqual(new Map());
    expect(unavailable).toHaveBeenCalledWith(entry.accountRef);
    expect(createReadStream).not.toHaveBeenCalled();
  });

  it('keeps reading the other months when one month folder vanishes mid-walk', async () => {
    const { owner } = await namedRollout();
    const month = path.join(home, 'sessions', '2026', '11');
    await fs.mkdir(path.join(month, '01'), { recursive: true });
    const entry = await ownedEntry(owner);
    vanish(month);
    const source = new CodexSource({
      listCodexRoots: async () => ({ roots: [entry], coverage: 'complete' }),
    });
    expect(
      await source.readLedgerModels(
        new Set(['thread']),
        new AbortController().signal,
        entry,
      ),
    ).toEqual(new Map([['thread', 'gpt-5']]));
  });

  it('surfaces a directory walk failure', async () => {
    await fs.writeFile(path.join(home, 'sessions'), '');
    await expect(
      new CodexSource(home).readLedgerModels(
        new Set(['wanted']),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('reports a missing session store', async () => {
    expect((await new CodexSource(home).read('', 0, 100)).status.status).toBe(
      'unavailable',
    );
  });

  it('reads per-event deltas with UTC range, cache split, and malformed count', async () => {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    const line = (timestamp: string, payload: object, type = 'event_msg') =>
      JSON.stringify({ timestamp, type, payload });
    const file = path.join(folder, 'rollout-a.jsonl');
    await fs.writeFile(
      file,
      [
        line(
          '2026-10-20T00:00:00Z',
          { cwd: '/work', model: 'gpt-5' },
          'session_meta',
        ),
        line('2026-10-20T00:00:01Z', {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 999 },
            last_token_usage: {
              input_tokens: 20,
              cached_input_tokens: 8,
              cache_write_input_tokens: 2,
              output_tokens: 3,
            },
          },
        }),
        tokenCount('2026-10-21T00:00:00Z', {
          input_tokens: 4,
          output_tokens: 1,
        }),
        '{broken',
      ].join('\n'),
    );
    const source = new CodexSource(home);
    const start = Date.parse('2026-10-20T00:00:00Z');
    const end = Date.parse('2026-10-21T00:00:00Z');
    const result = await source.read('/work', start, end);
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0]).toMatchObject({
      providerId: 'openai-codex',
      sourceId: 'codex',
      inputUncachedTokens: 10,
      cacheReadTokens: 8,
      cacheWriteTokens: 2,
      outputTokens: 3,
      modelId: 'gpt-5',
    });
    expect(result.status.malformedRecords).toBe(1);
    expect(result.status.status).toBe('partial');
    expect((await source.read('/work', start, end)).contributions).toHaveLength(
      1,
    );
    await fs.appendFile(
      file,
      '\n' +
        tokenCount('2026-10-20T00:00:02Z', {
          input_tokens: 7,
          cached_input_tokens: 2,
          output_tokens: 1,
        }),
    );
    expect((await source.read('/work', start, end)).contributions).toHaveLength(
      2,
    );
  });

  it('counts a cache-write token once: in the cache-write bucket, not in uncached input', async () => {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    const line = (timestamp: string, payload: object, type = 'event_msg') =>
      JSON.stringify({ timestamp, type, payload });
    await fs.writeFile(
      path.join(folder, 'rollout-a.jsonl'),
      [
        line('2026-10-20T00:00:00Z', { model: 'gpt-5' }, 'turn_context'),
        tokenCount('2026-10-20T00:00:01Z', {
          input_tokens: 100,
          cached_input_tokens: 30,
          cache_write_input_tokens: 20,
          output_tokens: 3,
        }),
      ].join('\n'),
    );
    const result = await new CodexSource(home).read(
      '',
      Date.parse('2026-10-20T00:00:00Z'),
      Date.parse('2026-10-21T00:00:00Z'),
    );
    const [fact] = result.contributions;
    expect(fact).toMatchObject({
      inputUncachedTokens: 50,
      cacheReadTokens: 30,
      cacheWriteTokens: 20,
    });
    expect(
      (fact.inputUncachedTokens ?? 0) +
        (fact.cacheReadTokens ?? 0) +
        (fact.cacheWriteTokens ?? 0),
    ).toBe(100);
  });

  it.each([null, -1, 1.5, '20'])(
    'keeps usage when the optional cache-write count is %p',
    async (writes) => {
      const timestamp = '2026-10-20T00:00:01Z';
      await fs.writeFile(
        path.join(await rolloutFolder(), rolloutName('wanted')),
        tokenCount(timestamp, {
          input_tokens: 100,
          cached_input_tokens: 30,
          cache_write_input_tokens: writes,
          output_tokens: 3,
        }),
      );
      const result = await new CodexSource(home).read(
        '',
        0,
        Date.parse(timestamp) + 1,
      );
      expect(result.contributions).toMatchObject([
        {
          inputUncachedTokens: 70,
          cacheReadTokens: 30,
          cacheWriteTokens: 0,
          outputTokens: 3,
        },
      ]);
    },
  );

  it('caps cache writes at the gross input left after reads', async () => {
    const timestamp = '2026-10-20T00:00:01Z';
    await fs.writeFile(
      path.join(await rolloutFolder(), rolloutName('wanted')),
      tokenCount(timestamp, {
        input_tokens: 100,
        cached_input_tokens: 90,
        cache_write_input_tokens: 20,
        output_tokens: 3,
      }),
    );
    const result = await new CodexSource(home).read(
      '',
      0,
      Date.parse(timestamp) + 1,
    );
    expect(result.contributions[0]).toMatchObject({
      inputUncachedTokens: 0,
      cacheReadTokens: 90,
      cacheWriteTokens: 10,
    });
  });

  it('records no model id, not the literal "unknown", before the model is learned', async () => {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(
      path.join(folder, 'rollout-a.jsonl'),
      tokenCount('2026-10-20T00:00:00Z', { input_tokens: 4, output_tokens: 1 }),
    );
    const result = await new CodexSource(home).read(
      '',
      Date.parse('2026-10-20T00:00:00Z'),
      Date.parse('2026-10-21T00:00:00Z'),
    );
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0].modelId).toBe('');
  });

  it.each([
    ['a null model', { model: null }],
    ['a missing model', {}],
    ['no payload', undefined],
    ['an "unknown" model', { model: 'unknown' }],
    ['a sentinel model', { model: UNATTRIBUTED_MODEL_ID }],
    ['an invalid model type', { model: 5 }],
  ])(
    'clears the model for the requests after a turn_context with %s',
    async (_name, payload) => {
      const turn = (value: unknown) =>
        JSON.stringify({ type: 'turn_context', payload: value });
      await fs.writeFile(
        path.join(await rolloutFolder(), rolloutName('wanted')),
        [
          turn({ model: 'gpt-5' }),
          tokenCount('2026-10-20T00:00:01Z', { input_tokens: 1 }),
          turn(payload),
          tokenCount('2026-10-20T00:00:02Z', { input_tokens: 2 }),
          turn({ model: 'gpt-5-codex' }),
          tokenCount('2026-10-20T00:00:03Z', { input_tokens: 3 }),
        ].join('\n'),
      );
      const result = await new CodexSource(home).read(
        '',
        Date.parse('2026-10-20T00:00:00Z'),
        Date.parse('2026-10-21T00:00:00Z'),
      );
      expect(result.contributions).toMatchObject([
        { modelId: 'gpt-5', inputUncachedTokens: 1 },
        { modelId: '', inputUncachedTokens: 2 },
        { modelId: 'gpt-5-codex', inputUncachedTokens: 3 },
      ]);
    },
  );

  it.each([
    [
      'withdraws the model after a turn_context appended to a torn record',
      '{"type":"event_msg","payload":{"ty{"type":"turn_context","payload":{"model":"gpt-b"}}',
      '',
    ],
    [
      'withdraws the model after a turn_context with a null payload',
      '{"type":"turn_context","payload":null}',
      '',
    ],
    [
      'withdraws the model after a torn record of unknown type',
      '{"timestamp":"2026-10-20T00:0',
      '',
    ],
    [
      'keeps the model after a torn event_msg',
      '{"timestamp":"2026-10-20T00:00:01Z","type":"event_msg","payload":{"ty',
      'gpt-a',
    ],
    ['keeps the model after a blank line', '  ', 'gpt-a'],
  ])('%s', async (_name, unreadable, expected) => {
    await fs.writeFile(
      path.join(await rolloutFolder(), rolloutName('wanted')),
      [
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-a' } }),
        tokenCount('2026-10-20T00:00:01Z', { input_tokens: 1 }),
        unreadable,
        tokenCount('2026-10-20T00:00:02Z', { input_tokens: 2 }),
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-b' } }),
        tokenCount('2026-10-20T00:00:03Z', { input_tokens: 3 }),
      ].join('\n'),
    );
    const result = await new CodexSource(home).read(
      '',
      Date.parse('2026-10-20T00:00:00Z'),
      Date.parse('2026-10-21T00:00:00Z'),
    );
    expect(result.contributions).toMatchObject([
      { modelId: 'gpt-a', inputUncachedTokens: 1 },
      { modelId: expected, inputUncachedTokens: 2 },
      { modelId: 'gpt-b', inputUncachedTokens: 3 },
    ]);
  });

  const padding = 'x'.repeat(1.1 * 1024 * 1024);
  it.each([
    [
      'withdraws the model after an oversized turn_context',
      JSON.stringify({
        type: 'turn_context',
        payload: { model: 'gpt-4', padding },
      }),
      '',
    ],
    [
      'keeps the model after an oversized event_msg',
      JSON.stringify({ type: 'event_msg', payload: { type: 'x', padding } }),
      'gpt-5',
    ],
    [
      'takes no usage from an oversized line that starts with a whole record',
      tokenCount('2026-10-20T00:00:01Z', { input_tokens: 9 }).padEnd(
        padding.length,
      ),
      'gpt-5',
    ],
    ...['turn_context', 'session_meta'].map((type) => [
      `withdraws the model after an oversized torn record that hides a ${type}`,
      `{"type":"response_item","text":"${padding}{"type" : "${type}","payload":{}}`,
      '',
    ]),
    [
      'keeps the model after an oversized record that only quotes a model record',
      JSON.stringify({
        type: 'response_item',
        payload: { text: `${padding}{"type":"turn_context"}` },
      }),
      'gpt-5',
    ],
  ])('%s', async (_name, oversized, expected) => {
    await fs.writeFile(
      path.join(await rolloutFolder(), rolloutName('wanted')),
      [
        modelHead('wanted').trimEnd(),
        tokenCount('2026-10-20T00:00:01Z', { input_tokens: 1 }),
        oversized,
        tokenCount('2026-10-20T00:00:02Z', { input_tokens: 2 }),
      ].join('\n'),
    );
    const result = await new CodexSource(home).read(
      '',
      Date.parse('2026-10-20T00:00:00Z'),
      Date.parse('2026-10-21T00:00:00Z'),
    );
    expect(
      result.contributions.map((fact) => [
        fact.modelId,
        fact.inputUncachedTokens,
      ]),
    ).toEqual([
      ['gpt-5', 1],
      [expected, 2],
    ]);
    expect(result.status.malformedRecords).toBe(1);
  });

  it.each<[string, Record<string, number> | undefined, string]>([
    ['missing usage', undefined, '2026-10-20T00:00:01Z'],
    ['empty usage', {}, '2026-10-20T00:00:01Z'],
    ['invalid timestamp', { input_tokens: 10 }, 'bad'],
    [
      'excess cache reads',
      { input_tokens: 10, cached_input_tokens: 11 },
      '2026-10-20T00:00:01Z',
    ],
  ])('accepts a repeated snapshot after %s', async (_name, last, time) => {
    const total = { input_tokens: 10, output_tokens: 1 };
    const retry = '2026-10-20T00:00:02Z';
    await fs.writeFile(
      path.join(await rolloutFolder(), rolloutName('wanted')),
      [
        tokenCount(time, last, total),
        tokenCount(retry, total, total),
        tokenCount('2026-10-20T00:00:03Z', total, total),
      ].join('\n'),
    );
    const result = await new CodexSource(home).read(
      '',
      0,
      Date.parse('2026-10-21T00:00:00Z'),
    );
    expect(result.contributions).toMatchObject([
      {
        timestampMs: Date.parse(retry),
        inputUncachedTokens: 10,
        outputTokens: 1,
      },
    ]);
    expect(result.status.malformedRecords).toBe(1);
  });

  it.each([
    [
      'counts an unchanged cumulative snapshot once, under the first model',
      { input_tokens: 10, output_tokens: 1 },
      ['gpt-5'],
    ],
    [
      'counts each record that carries only its last usage',
      undefined,
      ['gpt-5', 'gpt-4'],
    ],
  ])('%s', async (_name, total, expected) => {
    const count = (second: number) =>
      JSON.stringify({
        timestamp: `2026-10-20T00:00:0${second}Z`,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: total,
            last_token_usage: { input_tokens: 10, output_tokens: 1 },
          },
        },
      });
    await fs.writeFile(
      path.join(await rolloutFolder(), rolloutName('wanted')),
      [
        modelHead('wanted').trimEnd(),
        count(1),
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-4' } }),
        count(2),
      ].join('\n'),
    );
    const result = await new CodexSource(home).read(
      '',
      Date.parse('2026-10-20T00:00:00Z'),
      Date.parse('2026-10-21T00:00:00Z'),
    );
    expect(result.contributions.map((fact) => fact.modelId)).toEqual(expected);
    expect(result.status.status).toBe('complete');
  });

  it('keeps a stable event key when a session is copied to another rollout file', async () => {
    const folder = path.join(home, 'sessions', '2026', '10', '20');
    await fs.mkdir(folder, { recursive: true });
    const lines = [
      JSON.stringify({
        timestamp: '2026-10-20T00:00:00Z',
        type: 'session_meta',
        payload: { id: 'session-1', cwd: '/work' },
      }),
      tokenCount('2026-10-20T00:00:01Z', { input_tokens: 4, output_tokens: 1 }),
    ].join('\n');
    await fs.writeFile(path.join(folder, 'rollout-a.jsonl'), lines);
    await fs.writeFile(path.join(folder, 'rollout-b.jsonl'), lines);
    const result = await new CodexSource(home).read(
      '/work',
      Date.parse('2026-10-20T00:00:00Z'),
      Date.parse('2026-10-21T00:00:00Z'),
    );
    expect(result.contributions).toHaveLength(2);
    expect(result.contributions[0].key).toBe(result.contributions[1].key);
  });
});
