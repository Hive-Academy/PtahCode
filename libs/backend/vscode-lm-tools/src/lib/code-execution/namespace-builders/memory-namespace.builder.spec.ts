/**
 * Specs for buildMemoryNamespace.
 *
 * Covers:
 *   - shape: exposes search and list
 *   - search: delegates to IMemoryReader with correct args; error envelope when
 *     reader is absent or throws
 *   - search scope: workspace default, { workspaceRoot }, { global: true },
 *     combos, no workspace open, backward-compat positional maxResults
 *   - list: delegates to IMemoryLister with correct args; applies defaults;
 *     error envelope when lister is absent or throws
 *   - purgeBySubjectPattern: shares the default search and list scope, delegates
 *     to IMemoryWriter, and rejects a missing workspace
 *   - input validation: Zod boundary guard at MCP boundary
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  IMemoryReader,
  IMemoryLister,
  IMemoryUsageRecorder,
  MemoryHit,
  MemoryRecord,
} from '@ptah-extension/memory-contracts';
import type { IMemoryWriter } from '@ptah-extension/platform-core';
import { runWithMcpRequestContext } from '../mcp-core/mcp-request-context';
import {
  buildMemoryNamespace,
  MEMORY_LIST_WORKSPACE_ONLY_NOTE,
  MEMORY_SEARCH_WORKSPACE_ONLY_NOTE,
  memorySearchActiveRootNote,
  type MemoryNamespaceDependencies,
} from './memory-namespace.builder';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeHit(overrides: Partial<MemoryHit> = {}): MemoryHit {
  return {
    memoryId: 'mem-1',
    subject: 'TypeScript tips',
    content: 'full content',
    chunkText: 'chunk text here',
    score: 0.9,
    tier: 'core',
    ...overrides,
  };
}

function makeRecord(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: 'mem-1',
    subject: 'subject',
    content: 'content',
    tier: 'core',
    kind: 'fact',
    salience: 0.8,
    createdAt: 1000,
    ...overrides,
  };
}

function makeDeps(
  overrides: Partial<MemoryNamespaceDependencies> = {},
): MemoryNamespaceDependencies {
  return {
    getMemorySearch: overrides.getMemorySearch ?? (() => undefined),
    getMemoryUsageRecorder:
      overrides.getMemoryUsageRecorder ?? (() => undefined),
    logger: overrides.logger,
    getMemoryStore: overrides.getMemoryStore ?? (() => undefined),
    getMemoryWriter: overrides.getMemoryWriter ?? (() => undefined),
    getWorkspaceRoot: overrides.getWorkspaceRoot ?? (() => 'D:/ws'),
  };
}

function makeWriter(deleted = 0): IMemoryWriter {
  return {
    upsert: jest.fn(),
    purgeBySubjectPattern: jest.fn().mockReturnValue(deleted),
  };
}

function makeReader(hits: MemoryHit[] = []): IMemoryReader {
  return {
    search: jest.fn().mockResolvedValue({ hits, bm25Only: false }),
  };
}

function makeLister(records: MemoryRecord[] = []): IMemoryLister {
  return {
    listAll: jest
      .fn()
      .mockReturnValue({ memories: records, total: records.length }),
  };
}

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

describe('buildMemoryNamespace — shape', () => {
  it('exposes search and list', () => {
    const ns = buildMemoryNamespace(makeDeps());
    expect(typeof ns.search).toBe('function');
    expect(typeof ns.list).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

describe('buildMemoryNamespace — search (workspace default)', () => {
  it('records exactly the memory ids returned by search', async () => {
    const usage: IMemoryUsageRecorder = { recordUse: jest.fn() };
    const reader = makeReader([
      makeHit({ memoryId: 'mem-a' }),
      makeHit({ memoryId: 'mem-b' }),
    ]);
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getMemoryUsageRecorder: () => usage,
      }),
    );

    await ns.search('TypeScript');

    expect(usage.recordUse).toHaveBeenCalledTimes(1);
    expect(usage.recordUse).toHaveBeenCalledWith(['mem-a', 'mem-b']);
  });

  it('returns the search result unchanged when the usage recorder throws', async () => {
    const hits = [makeHit({ memoryId: 'mem-a' })];
    const logger = { warn: jest.fn() };
    const usage: IMemoryUsageRecorder = {
      recordUse: jest.fn(() => {
        throw new Error('recorder unavailable');
      }),
    };
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => makeReader(hits),
        getMemoryUsageRecorder: () => usage,
        logger,
      }),
    );

    const result = await ns.search('TypeScript');

    expect(result.hits).toEqual(hits);
    expect('error' in result).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'ptah.memory.search use recording failed',
      { error: 'recorder unavailable' },
    );
  });

  it('plain search(query) → reader called for the workspace of the caller, scope=workspace', async () => {
    const reader = makeReader([makeHit()]);
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    const result = await ns.search('TypeScript');

    expect(reader.search).toHaveBeenCalledWith('TypeScript', 10, {
      kind: 'workspace',
      root: 'D:/ws',
    });
    expect('hits' in result).toBe(true);
    expect('scope' in result && result.scope).toBe('workspace');
  });

  it('defaults maxResults to 10', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    await ns.search('query');

    expect((reader.search as jest.Mock).mock.calls[0][1]).toBe(10);
  });

  it('returns error envelope when reader is undefined', async () => {
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => undefined }),
    );

    const result = await ns.search('TypeScript');

    expect(result.hits).toEqual([]);
    expect('error' in result && result.error).toMatch(/not available/i);
  });

  it('returns error envelope when reader throws', async () => {
    const usage: IMemoryUsageRecorder = { recordUse: jest.fn() };
    const reader: IMemoryReader = {
      search: jest.fn().mockRejectedValue(new Error('DB locked')),
    };
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getMemoryUsageRecorder: () => usage,
      }),
    );

    const result = await ns.search('TypeScript');

    expect(result.hits).toEqual([]);
    expect('error' in result && result.error).toBe('DB locked');
    expect(usage.recordUse).not.toHaveBeenCalled();
  });

  it('returns hits array from reader on success', async () => {
    const hits = [makeHit({ memoryId: 'a' }), makeHit({ memoryId: 'b' })];
    const reader = makeReader(hits);
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    const result = await ns.search('query');

    expect(result.hits).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// search — workspace scope options
// ---------------------------------------------------------------------------

describe('buildMemoryNamespace — worktree scope', () => {
  it('treats a whitespace-only workspace as missing for both reads', async () => {
    const reader = makeReader();
    const lister = makeLister();
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getMemoryStore: () => lister,
        getWorkspaceRoot: () => '  \t',
      }),
    );

    expect(await ns.search('query')).toMatchObject({ reason: 'no_workspace' });
    expect(await ns.list()).toMatchObject({ reason: 'no_workspace' });
    expect(reader.search).not.toHaveBeenCalled();
    expect(lister.listAll).not.toHaveBeenCalled();
  });

  it.each(['', 'packages/a'])(
    'shares the checkout folder for "%s" across search, list and purge but keeps explicit search roots literal',
    async (folder) => {
      const base = mkdtempSync(join(tmpdir(), 'memory-namespace-'));
      try {
        const main = join(base, 'repo');
        const worktree = join(base, 'wt');
        const gitDir = join(main, '.git', 'worktrees', 'wt');
        const openRoot = join(worktree, folder);
        const storeRoot = join(main, folder);
        mkdirSync(gitDir, { recursive: true });
        mkdirSync(openRoot, { recursive: true });
        mkdirSync(storeRoot, { recursive: true });
        writeFileSync(join(gitDir, 'commondir'), '../..\n');
        writeFileSync(join(gitDir, 'gitdir'), `${join(worktree, '.git')}\n`);
        writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`);

        const reader = makeReader();
        const lister = makeLister();
        const writer = makeWriter(1);
        const ns = buildMemoryNamespace(
          makeDeps({
            getMemorySearch: () => reader,
            getMemoryStore: () => lister,
            getMemoryWriter: () => writer,
            getWorkspaceRoot: () => openRoot,
          }),
        );

        await ns.search('default');
        await ns.list();
        const result = await ns.purgeBySubjectPattern('fixture', 'substring');
        await ns.search('explicit', { workspaceRoot: openRoot });

        expect(reader.search).toHaveBeenCalledWith('default', 10, {
          kind: 'workspace',
          root: storeRoot,
          legacyRoot: openRoot,
        });
        expect(lister.listAll).toHaveBeenCalledWith(
          storeRoot,
          undefined,
          50,
          0,
          { kind: 'unowned', root: storeRoot, legacyRoot: openRoot },
        );
        expect(result).toEqual({ deleted: 1 });
        expect(writer.purgeBySubjectPattern).toHaveBeenCalledTimes(1);
        expect(writer.purgeBySubjectPattern).toHaveBeenCalledWith(
          'fixture',
          'substring',
          storeRoot,
          openRoot,
        );
        expect(reader.search).toHaveBeenCalledWith('explicit', 10, {
          kind: 'workspace',
          root: openRoot,
        });
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );
});

describe('buildMemoryNamespace — search (workspace scope options)', () => {
  it('{ workspace: true } with workspace available → service called with active workspace path', async () => {
    const reader = makeReader([makeHit()]);
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getWorkspaceRoot: () => 'D:/project',
      }),
    );

    const result = await ns.search('query', { workspace: true });

    expect(reader.search).toHaveBeenCalledWith('query', 10, {
      kind: 'workspace',
      root: 'D:/project',
    });
    expect('scope' in result && result.scope).toBe('workspace');
    expect('reason' in result ? result.reason : undefined).toBeUndefined();
  });

  it('{ workspace: true } with no workspace open → no hits, no search, reason=no_workspace and a hint for global', async () => {
    const reader = makeReader([makeHit()]);
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getWorkspaceRoot: () => '',
      }),
    );

    const result = await ns.search('query', { workspace: true });

    expect(reader.search).not.toHaveBeenCalled();
    expect(result.hits).toEqual([]);
    expect('scope' in result && result.scope).toBe('workspace');
    expect('reason' in result && result.reason).toBe('no_workspace');
    expect('message' in result && result.message).toContain('global: true');
  });

  it.each([
    ['no option', undefined],
    ['a positional number', 5],
    ['{ maxResults }', { maxResults: 5 }],
    ['{ workspace: false }', { workspace: false }],
    ['{ global: false }', { global: false }],
  ])(
    'no workspace open and %s → no search, reason=no_workspace',
    async (_name, options) => {
      const reader = makeReader([makeHit()]);
      const ns = buildMemoryNamespace(
        makeDeps({
          getMemorySearch: () => reader,
          getWorkspaceRoot: () => '',
        }),
      );

      const result = await ns.search('query', options);

      expect(reader.search).not.toHaveBeenCalled();
      expect(result).toEqual({
        hits: [],
        bm25Only: true,
        scope: 'workspace',
        reason: 'no_workspace',
        message: expect.stringContaining('global: true'),
      });
    },
  );

  it.each([
    ['{ workspace: false }', { workspace: false }],
    ['{ global: false }', { global: false }],
  ])('%s → the workspace of the caller', async (_name, options) => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    const result = await ns.search('query', options);

    expect(reader.search).toHaveBeenCalledWith('query', 10, {
      kind: 'workspace',
      root: 'D:/ws',
    });
    expect('scope' in result && result.scope).toBe('workspace');
  });

  it.each(['read-only', 'lane-report'] as const)(
    'uses only the active workspace for a %s caller requesting a wider search',
    async (callerCapability) => {
      const reader = makeReader();
      const ns = buildMemoryNamespace(
        makeDeps({ getMemorySearch: () => reader }),
      );

      await runWithMcpRequestContext({ callerCapability }, async () => {
        for (const [options, note] of [
          [{ global: true }, MEMORY_SEARCH_WORKSPACE_ONLY_NOTE],
          [{ workspaceRoot: '/other' }, memorySearchActiveRootNote('D:/ws')],
          [
            { workspaceRoot: '/other', global: true },
            memorySearchActiveRootNote('D:/ws'),
          ],
        ] as const) {
          const result = await ns.search('query', options);
          expect(result.scope).toBe('workspace');
          expect(result.note).toBe(note);
          expect(reader.search).toHaveBeenLastCalledWith('query', 10, {
            kind: 'workspace',
            root: 'D:/ws',
          });
        }
      });
    },
  );

  it('notes the replaced workspaceRoot for a read-only caller with no workspace open', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader, getWorkspaceRoot: () => '' }),
    );

    const result = await runWithMcpRequestContext(
      { callerCapability: 'read-only' },
      () => ns.search('query', { workspaceRoot: '/other' }),
    );

    expect(reader.search).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      hits: [],
      scope: 'workspace',
      reason: 'no_workspace',
      note: memorySearchActiveRootNote(undefined),
    });
  });

  it('names the searched active root in the workspaceRoot note', () => {
    expect(memorySearchActiveRootNote('D:/ws')).toContain('(D:/ws)');
    expect(memorySearchActiveRootNote(undefined)).toContain(
      'No workspace root was searched',
    );
  });

  it('applies an explicit workspaceRoot for a privileged caller without a note', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    const result = await runWithMcpRequestContext(
      { callerCapability: 'privileged' },
      () => ns.search('query', { workspaceRoot: '/other' }),
    );

    expect(result.note).toBeUndefined();
    expect(reader.search).toHaveBeenLastCalledWith('query', 10, {
      kind: 'workspace',
      root: '/other',
    });
  });

  it.each(['D:/ws', ''])(
    '{ global: true } → all workspaces, scope=global (open workspace: "%s")',
    async (root) => {
      const reader = makeReader([makeHit()]);
      const ns = buildMemoryNamespace(
        makeDeps({
          getMemorySearch: () => reader,
          getWorkspaceRoot: () => root,
        }),
      );

      const result = await ns.search('query', { global: true, maxResults: 7 });

      expect(reader.search).toHaveBeenCalledWith('query', 7, {
        kind: 'all-workspaces',
      });
      expect(result.hits).toHaveLength(1);
      expect('scope' in result && result.scope).toBe('global');
    },
  );

  it('{ global: true, workspaceRoot: "/explicit" } → explicit root wins', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    const result = await ns.search('query', {
      global: true,
      workspaceRoot: '/explicit',
    });

    expect(reader.search).toHaveBeenCalledWith('query', 10, {
      kind: 'workspace',
      root: '/explicit',
    });
    expect('scope' in result && result.scope).toBe('workspace');
  });

  it('{ workspaceRoot: "/explicit" } → service called with /explicit', async () => {
    const reader = makeReader([makeHit()]);
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    const result = await ns.search('query', { workspaceRoot: '/explicit' });

    expect(reader.search).toHaveBeenCalledWith('query', 10, {
      kind: 'workspace',
      root: '/explicit',
    });
    expect('scope' in result && result.scope).toBe('workspace');
  });

  it('{ workspace: true, workspaceRoot: "/explicit" } → explicit wins', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getWorkspaceRoot: () => 'D:/auto',
      }),
    );

    await ns.search('query', { workspace: true, workspaceRoot: '/explicit' });

    expect(reader.search).toHaveBeenCalledWith('query', 10, {
      kind: 'workspace',
      root: '/explicit',
    });
  });

  it('{ maxResults: 5 } → service called with topK=5, workspace scope', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader }),
    );

    const result = await ns.search('query', { maxResults: 5 });

    expect(reader.search).toHaveBeenCalledWith('query', 5, {
      kind: 'workspace',
      root: 'D:/ws',
    });
    expect('scope' in result && result.scope).toBe('workspace');
  });

  it('{ workspace: true, maxResults: 20 } → workspace path and topK=20', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getWorkspaceRoot: () => 'D:/project',
      }),
    );

    await ns.search('query', { workspace: true, maxResults: 20 });

    expect(reader.search).toHaveBeenCalledWith('query', 20, {
      kind: 'workspace',
      root: 'D:/project',
    });
  });

  it.each([0, 2.5, 99, Infinity, -Infinity, NaN])(
    'rejects invalid positional maxResults %p without searching',
    async (input) => {
      const reader = makeReader();
      const ns = buildMemoryNamespace(
        makeDeps({ getMemorySearch: () => reader }),
      );

      expect(await ns.search('query', input)).toMatchObject({
        scope: 'workspace',
        error: expect.stringContaining('maxResults'),
      });
      expect(reader.search).not.toHaveBeenCalled();
    },
  );

  it('backward-compat: positional search(query, 5) → topK=5, workspace scope', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemorySearch: () => reader,
        getWorkspaceRoot: () => 'D:/project',
      }),
    );

    const result = await ns.search('query', 5);

    expect(reader.search).toHaveBeenCalledWith('query', 5, {
      kind: 'workspace',
      root: 'D:/project',
    });
    expect('scope' in result && result.scope).toBe('workspace');
  });
});

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

describe('buildMemoryNamespace — list', () => {
  it('does not record listed memories as used', async () => {
    const usage: IMemoryUsageRecorder = { recordUse: jest.fn() };
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemoryStore: () => makeLister([makeRecord()]),
        getMemoryUsageRecorder: () => usage,
      }),
    );

    await ns.list();

    expect(usage.recordUse).not.toHaveBeenCalled();
  });

  it('delegates to lister with correct args', async () => {
    const lister = makeLister([makeRecord()]);
    const ns = buildMemoryNamespace(makeDeps({ getMemoryStore: () => lister }));

    await ns.list({ tier: 'core', limit: 20, offset: 5 });

    expect(lister.listAll).toHaveBeenCalledWith('D:/ws', 'core', 20, 5);
  });

  it('applies defaults limit=50 offset=0 when options absent', async () => {
    const lister = makeLister();
    const ns = buildMemoryNamespace(makeDeps({ getMemoryStore: () => lister }));

    await ns.list();

    expect(lister.listAll).toHaveBeenCalledWith('D:/ws', undefined, 50, 0);
  });

  it('returns error envelope when lister is undefined', async () => {
    const ns = buildMemoryNamespace(
      makeDeps({ getMemoryStore: () => undefined }),
    );

    const result = await ns.list();

    expect(result.memories).toEqual([]);
    expect('error' in result && result.error).toMatch(/not available/i);
  });

  it('returns error envelope when lister throws', async () => {
    const lister: IMemoryLister = {
      listAll: jest.fn().mockImplementation(() => {
        throw new Error('DB closed');
      }),
    };
    const ns = buildMemoryNamespace(makeDeps({ getMemoryStore: () => lister }));

    const result = await ns.list();

    expect(result.memories).toEqual([]);
    expect('error' in result && result.error).toBe('DB closed');
  });

  it('returns memories from lister on success', async () => {
    const records = [makeRecord({ id: 'r1' }), makeRecord({ id: 'r2' })];
    const lister = makeLister(records);
    const ns = buildMemoryNamespace(makeDeps({ getMemoryStore: () => lister }));

    const result = await ns.list();

    expect(result.memories).toHaveLength(2);
    expect(result.total).toBe(2);
  });

  it('uses workspaceRoot from getter', async () => {
    const lister = makeLister();
    const ns = buildMemoryNamespace(
      makeDeps({
        getMemoryStore: () => lister,
        getWorkspaceRoot: () => 'D:/other',
      }),
    );

    await ns.list();

    expect(lister.listAll).toHaveBeenCalledWith('D:/other', undefined, 50, 0);
  });

  it.each([
    ['no options', undefined],
    ['{ global: false }', { global: false }],
    ['{ tier, limit }', { tier: 'core', limit: 5 }],
  ])(
    'no workspace open and %s → empty page with a hint, store not called',
    async (_name, options) => {
      const lister = makeLister([makeRecord()]);
      const ns = buildMemoryNamespace(
        makeDeps({ getMemoryStore: () => lister, getWorkspaceRoot: () => '' }),
      );

      const result = await ns.list(options);

      expect(lister.listAll).not.toHaveBeenCalled();
      expect(result).toEqual({
        memories: [],
        total: 0,
        reason: 'no_workspace',
        message: expect.stringContaining('global: true'),
      });
    },
  );

  it.each([['D:/ws'], ['']])(
    '{ global: true } with the workspace root "%s" → all workspaces, other options forwarded',
    async (root) => {
      const lister = makeLister([makeRecord()]);
      const ns = buildMemoryNamespace(
        makeDeps({
          getMemoryStore: () => lister,
          getWorkspaceRoot: () => root,
        }),
      );

      const result = await ns.list({
        global: true,
        tier: 'core',
        limit: 20,
        offset: 5,
      });

      expect(lister.listAll).toHaveBeenCalledWith(undefined, 'core', 20, 5);
      expect(result).toEqual({ memories: [makeRecord()], total: 1 });
    },
  );

  it('{ global: "yes" } from untyped code → the workspace of the caller', async () => {
    const lister = makeLister();
    const ns = buildMemoryNamespace(makeDeps({ getMemoryStore: () => lister }));

    await ns.list({ global: 'yes' } as unknown as { global: boolean });

    expect(lister.listAll).toHaveBeenCalledWith('D:/ws', undefined, 50, 0);
  });

  it.each(['read-only', 'lane-report'] as const)(
    '{ global: true } from a %s caller → only the active workspace, with a note',
    async (callerCapability) => {
      const lister = makeLister([makeRecord()]);
      const ns = buildMemoryNamespace(
        makeDeps({ getMemoryStore: () => lister }),
      );

      const result = await runWithMcpRequestContext({ callerCapability }, () =>
        ns.list({ global: true, tier: 'core', limit: 20, offset: 5 }),
      );

      expect(lister.listAll).toHaveBeenCalledWith('D:/ws', 'core', 20, 5);
      expect(lister.listAll).not.toHaveBeenCalledWith(
        undefined,
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
      expect(result).toEqual({
        memories: [makeRecord()],
        total: 1,
        note: MEMORY_LIST_WORKSPACE_ONLY_NOTE,
      });
    },
  );

  it('{ global: true } from a read-only caller with no workspace open → no_workspace, store not called', async () => {
    const lister = makeLister([makeRecord()]);
    const ns = buildMemoryNamespace(
      makeDeps({ getMemoryStore: () => lister, getWorkspaceRoot: () => '' }),
    );

    const result = await runWithMcpRequestContext(
      { callerCapability: 'read-only' },
      () => ns.list({ global: true }),
    );

    expect(lister.listAll).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      memories: [],
      total: 0,
      reason: 'no_workspace',
      note: MEMORY_LIST_WORKSPACE_ONLY_NOTE,
    });
  });

  it('{ global: true } from a privileged caller → all workspaces, no note', async () => {
    const lister = makeLister([makeRecord()]);
    const ns = buildMemoryNamespace(makeDeps({ getMemoryStore: () => lister }));

    const result = await runWithMcpRequestContext(
      { callerCapability: 'privileged' },
      () => ns.list({ global: true }),
    );

    expect(lister.listAll).toHaveBeenCalledWith(undefined, undefined, 50, 0);
    expect(result).toEqual({ memories: [makeRecord()], total: 1 });
  });
});

// ---------------------------------------------------------------------------
// purgeBySubjectPattern
// ---------------------------------------------------------------------------

describe('buildMemoryNamespace — purgeBySubjectPattern', () => {
  it('happy path — writer returns 5, namespace returns { deleted: 5 }', async () => {
    const writer = makeWriter(5);
    const ns = buildMemoryNamespace(
      makeDeps({ getMemoryWriter: () => writer }),
    );

    const result = await ns.purgeBySubjectPattern('agent:', 'substring');

    expect(result).toEqual({ deleted: 5 });
    expect(writer.purgeBySubjectPattern).toHaveBeenCalledWith(
      'agent:',
      'substring',
      'D:/ws',
    );
  });

  it('writer undefined → { deleted: 0, error: "Memory writer not available" }', async () => {
    const ns = buildMemoryNamespace(
      makeDeps({ getMemoryWriter: () => undefined }),
    );

    const result = await ns.purgeBySubjectPattern('agent:', 'substring');

    expect(result).toEqual({
      deleted: 0,
      error: 'Memory writer not available',
    });
  });

  it('empty pattern → { deleted: 0, error: "Pattern must not be empty" }', async () => {
    const writer = makeWriter();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemoryWriter: () => writer }),
    );

    const result = await ns.purgeBySubjectPattern('', 'substring');

    expect(result).toEqual({ deleted: 0, error: 'Pattern must not be empty' });
  });

  it.each(['', '  \t'])(
    'rejects workspace root %j without calling the writer',
    async (root) => {
      const writer = makeWriter();
      const ns = buildMemoryNamespace(
        makeDeps({
          getMemoryWriter: () => writer,
          getWorkspaceRoot: () => root,
        }),
      );

      const result = await ns.purgeBySubjectPattern('agent:', 'substring');

      expect('error' in result && result.error).toMatch(/No active workspace/);
      expect(result.deleted).toBe(0);
      expect(writer.purgeBySubjectPattern).not.toHaveBeenCalled();
    },
  );

  it('invalid mode → { deleted: 0, error: "Invalid mode" }', async () => {
    const writer = makeWriter();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemoryWriter: () => writer }),
    );

    const result = await ns.purgeBySubjectPattern(
      'agent:',
      'regex' as 'substring' | 'like',
    );

    expect(result).toEqual({ deleted: 0, error: 'Invalid mode' });
  });

  it('writer throws → caught, returns { deleted: 0, error: <message> }', async () => {
    const writer: IMemoryWriter = {
      upsert: jest.fn(),
      purgeBySubjectPattern: jest.fn().mockImplementation(() => {
        throw new Error('DB locked');
      }),
    };
    const ns = buildMemoryNamespace(
      makeDeps({ getMemoryWriter: () => writer }),
    );

    const result = await ns.purgeBySubjectPattern('agent:', 'substring');

    expect(result).toEqual({ deleted: 0, error: 'DB locked' });
  });
});

// ---------------------------------------------------------------------------
// ptah.memory.search input validation — MCP boundary
// ---------------------------------------------------------------------------

describe('ptah.memory.search input validation', () => {
  it('rejects an invalid global flag with no open workspace', async () => {
    const reader = makeReader();
    const ns = buildMemoryNamespace(
      makeDeps({ getMemorySearch: () => reader, getWorkspaceRoot: () => '' }),
    );

    expect(await ns.search('query', { global: 'yes' })).toMatchObject({
      scope: 'workspace',
      error: expect.stringContaining('global'),
    });
    expect(reader.search).not.toHaveBeenCalled();
  });

  // An options value that fails the schema returns an error envelope and
  // runs no search, so it never changes the scope of the search.
  it.each([
    ['invalid global flag', { global: 'true' }, 'global'],
    ['invalid flag and count', { global: 'yes', maxResults: 80 }, 'global'],
    [
      'invalid explicit root',
      { global: true, workspaceRoot: 123 },
      'workspaceRoot',
    ],
    [
      'global with excessive count',
      { global: true, maxResults: 80 },
      'maxResults',
    ],
    [
      'global with string count',
      { global: true, maxResults: '80' },
      'maxResults',
    ],
    [
      'explicit root with excessive count',
      { workspaceRoot: '/x', maxResults: 999 },
      'maxResults',
    ],
    ['invalid count 0', { maxResults: 0 }, 'maxResults'],
    ['invalid count -3', { maxResults: -3 }, 'maxResults'],
    ['invalid count 7.9', { maxResults: 7.9 }, 'maxResults'],
    ['invalid count Infinity', { maxResults: Infinity }, 'maxResults'],
    ['invalid count NaN', { maxResults: NaN }, 'maxResults'],
    ['invalid string count', { maxResults: '80' }, 'maxResults'],
    ['invalid count null', { maxResults: null }, 'maxResults'],
    ['{ workspaceRoot: 123 }', { workspaceRoot: 123 }, 'workspaceRoot'],
    ['{ workspaceRoot: null }', { workspaceRoot: null }, 'workspaceRoot'],
    ['{ workspaceRoot: "" }', { workspaceRoot: '' }, 'workspaceRoot'],
    ['{ workspace: "yes" }', { workspace: 'yes' }, 'workspace'],
    ['{ maxResults: -1 }', { maxResults: -1 }, 'maxResults'],
    ['{ maxResults: 100 }', { maxResults: 100 }, 'maxResults'],
    [
      '{ workspace: true, maxResults: 100 }',
      { workspace: true, maxResults: 100 },
      'maxResults',
    ],
    ['{ maxResults: "5" }', { maxResults: '5' }, 'maxResults'],
  ])(
    '%s returns an error envelope and runs no search',
    async (_label, options, field) => {
      const reader = makeReader([makeHit()]);
      const ns = buildMemoryNamespace(
        makeDeps({
          getMemorySearch: () => reader,
          getWorkspaceRoot: () => 'D:/ws',
        }),
      );

      let threw = false;
      let result: Awaited<ReturnType<typeof ns.search>> | undefined;
      try {
        result = await ns.search('query', options as unknown);
      } catch {
        threw = true;
      }

      expect(threw).toBe(false);
      expect(reader.search).not.toHaveBeenCalled();
      expect(result?.hits).toEqual([]);
      expect(result && 'error' in result && result.error).toMatch(
        new RegExp(`^Invalid search options: .*${field}`),
      );
    },
  );

  it.each([
    ['null', null],
    ['a string', 'oops'],
    ['an array', [1]],
  ])(
    '%s as options returns an error envelope and runs no search',
    async (_label, options) => {
      const reader = makeReader();
      const ns = buildMemoryNamespace(
        makeDeps({ getMemorySearch: () => reader }),
      );

      const result = await ns.search('query', options as unknown);

      expect(reader.search).not.toHaveBeenCalled();
      expect('error' in result && result.error).toMatch(
        /^Invalid search options/,
      );
    },
  );
});
