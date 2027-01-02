/**
 * Unit tests for `MemRpcHandlers` (`mem:searchIndex`, `mem:timeline`,
 * `mem:getObservations`).
 *
 * Mocking posture: direct constructor injection with a fake `MemorySearchService`,
 * following the `MemoryRpcHandlers` pattern.
 */

import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container } from 'tsyringe';
import {
  TOKENS,
  RpcUserError,
  ALLOWED_METHOD_PREFIXES,
} from '@ptah-extension/vscode-core';
import { MEMORY_TOKENS } from '@ptah-extension/memory-curator';
import { MEMORY_CONTRACT_TOKENS } from '@ptah-extension/memory-contracts';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { MemRpcHandlers } from './mem-rpc.handlers';

function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    log: jest.fn(),
  };
}

function makeRpcHandler() {
  const methods = new Map<string, (params: unknown) => Promise<unknown>>();
  return {
    registerMethod: jest.fn(
      (name: string, fn: (p: unknown) => Promise<unknown>) => {
        methods.set(name, fn);
      },
    ),
    call: async (name: string, params: unknown) => {
      const fn = methods.get(name);
      if (!fn) throw new Error(`No handler registered for ${name}`);
      return fn(params);
    },
  };
}

function makeSearch() {
  return {
    searchIndex: jest.fn().mockResolvedValue({ rows: [], bm25Only: true }),
    timeline: jest.fn().mockReturnValue({ rows: [], anchorIndex: 0 }),
    getObservations: jest
      .fn()
      .mockReturnValue({ memories: [], observationsBySession: {} }),
  };
}

function buildHandlers(workspaceFolders: string[] = []) {
  const logger = makeLogger();
  const rpcHandler = makeRpcHandler();
  const search = makeSearch();
  const usageRecorder = { recordUse: jest.fn() };

  const child = container.createChildContainer();
  child.registerInstance(TOKENS.LOGGER, logger);
  child.registerInstance(TOKENS.RPC_HANDLER, rpcHandler);
  child.registerInstance(MEMORY_TOKENS.MEMORY_SEARCH, search);
  child.registerInstance(
    MEMORY_CONTRACT_TOKENS.MEMORY_USAGE_RECORDER,
    usageRecorder,
  );
  child.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    getWorkspaceFolders: () => workspaceFolders,
  });
  child.register(MemRpcHandlers, { useClass: MemRpcHandlers });

  const handlers = child.resolve(MemRpcHandlers);
  handlers.register();

  return { handlers, rpcHandler, search, usageRecorder, logger };
}

describe('MemRpcHandlers — runtime allowlist', () => {
  it("'mem:' prefix appears in ALLOWED_METHOD_PREFIXES (atomic dual-registration)", () => {
    expect(ALLOWED_METHOD_PREFIXES).toContain('mem:');
  });
});

describe('MemRpcHandlers.register', () => {
  it('registers all three methods', () => {
    const { rpcHandler } = buildHandlers();
    const calls = (rpcHandler.registerMethod as jest.Mock).mock.calls.map(
      (c) => c[0],
    );
    expect(calls).toEqual([
      'mem:searchIndex',
      'mem:timeline',
      'mem:getObservations',
    ]);
  });

  it('static METHODS matches the registration tuple', () => {
    expect(MemRpcHandlers.METHODS).toEqual([
      'mem:searchIndex',
      'mem:timeline',
      'mem:getObservations',
    ]);
  });
});

describe('MemRpcHandlers — open linked worktree', () => {
  let scratch: string;
  let main: string;
  let linked: string;

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'mem-rpc-'));
    main = join(scratch, 'main');
    linked = join(scratch, 'linked');
    const gitDir = join(main, '.git', 'worktrees', 'linked');
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(linked);
    writeFileSync(join(gitDir, 'commondir'), '../..\n');
    writeFileSync(join(gitDir, 'gitdir'), `${join(linked, '.git')}\n`);
    writeFileSync(join(linked, '.git'), `gitdir: ${gitDir}\n`);
  });

  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  it.each(['workspaceRoot', 'project'])(
    'mem:searchIndex maps %s to the main checkout and keeps the old worktree rows',
    async (field) => {
      const { rpcHandler, search } = buildHandlers([linked]);
      await rpcHandler.call('mem:searchIndex', { [field]: linked });
      expect(search.searchIndex).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceRoot: main }),
        { kind: 'unowned', root: main, legacyRoot: linked },
      );
    },
  );

  it('mem:timeline maps the open folder the same way', async () => {
    const { rpcHandler, search } = buildHandlers([linked]);
    await rpcHandler.call('mem:timeline', {
      anchorId: 'a',
      workspaceRoot: linked,
    });
    expect(search.timeline).toHaveBeenCalledWith(
      expect.objectContaining({ anchorId: 'a', workspaceRoot: main }),
      { kind: 'unowned', root: main, legacyRoot: linked },
    );
  });

  it('keeps a worktree that is not open literal', async () => {
    const { rpcHandler, search } = buildHandlers([main]);
    await rpcHandler.call('mem:searchIndex', { workspaceRoot: linked });
    await rpcHandler.call('mem:timeline', {
      anchorId: 'a',
      workspaceRoot: linked,
    });
    for (const method of [search.searchIndex, search.timeline]) {
      expect(method).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceRoot: linked }),
      );
    }
  });
});

describe('MemRpcHandlers — mem:searchIndex', () => {
  it('treats absent params as empty filter (pure-filter path)', async () => {
    const { rpcHandler, search } = buildHandlers();
    await rpcHandler.call('mem:searchIndex', undefined);
    expect(search.searchIndex).toHaveBeenCalledWith({
      query: undefined,
      topK: undefined,
      workspaceRoot: undefined,
      type: undefined,
      concepts: undefined,
      files: undefined,
      dateRange: undefined,
    });
  });

  it('forwards full filter blob to the service', async () => {
    const { rpcHandler, search, usageRecorder } = buildHandlers();
    await rpcHandler.call('mem:searchIndex', {
      query: 'bug',
      topK: 10,
      workspaceRoot: '/ws',
      type: ['bugfix'],
      concepts: ['react'],
      files: ['a.ts'],
      dateRange: { fromMs: 1 },
    });
    expect(search.searchIndex).toHaveBeenCalledWith({
      query: 'bug',
      topK: 10,
      workspaceRoot: '/ws',
      type: ['bugfix'],
      concepts: ['react'],
      files: ['a.ts'],
      dateRange: { fromMs: 1 },
    });
    expect(usageRecorder.recordUse).not.toHaveBeenCalled();
  });

  it('maps `project` alias onto workspaceRoot when workspaceRoot is absent', async () => {
    const { rpcHandler, search } = buildHandlers();
    await rpcHandler.call('mem:searchIndex', {
      query: 'x',
      project: '/ws',
    });
    expect(search.searchIndex).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot: '/ws' }),
    );
  });

  it('returns rows + bm25Only flag from service unchanged', async () => {
    const { rpcHandler, search } = buildHandlers();
    search.searchIndex.mockResolvedValue({
      rows: [
        {
          id: 'mem-1',
          subject: 'subj',
          type: 'bugfix',
          concepts: [],
          files: [],
          capturedAt: 1,
          score: 0.5,
          workspaceRoot: '/ws',
        },
      ],
      bm25Only: true,
    });
    const result = (await rpcHandler.call('mem:searchIndex', {})) as {
      rows: Array<{ id: string }>;
      bm25Only: boolean;
    };
    expect(result.bm25Only).toBe(true);
    expect(result.rows[0].id).toBe('mem-1');
    expect(result.rows[0]).not.toHaveProperty('content');
  });

  it('rejects invalid topK with INVALID_PARAMS', async () => {
    const { rpcHandler, search } = buildHandlers();
    await expect(
      rpcHandler.call('mem:searchIndex', { topK: 200 }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(search.searchIndex).not.toHaveBeenCalled();
  });

  it('wraps service errors in RpcUserError without leaking message', async () => {
    const { rpcHandler, search } = buildHandlers();
    search.searchIndex.mockRejectedValueOnce(
      new Error('internal db corruption details'),
    );
    let caught: unknown;
    try {
      await rpcHandler.call('mem:searchIndex', {});
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RpcUserError);
    expect((caught as RpcUserError).message).not.toMatch(/db corruption/);
  });
});

describe('MemRpcHandlers — mem:timeline', () => {
  it('forwards anchorId + before/after to the service', async () => {
    const { rpcHandler, search, usageRecorder } = buildHandlers();
    await rpcHandler.call('mem:timeline', {
      anchorId: 'mem-anchor',
      before: 3,
      after: 7,
      workspaceRoot: '/ws',
    });
    expect(search.timeline).toHaveBeenCalledWith({
      anchorId: 'mem-anchor',
      before: 3,
      after: 7,
      workspaceRoot: '/ws',
    });
    expect(usageRecorder.recordUse).not.toHaveBeenCalled();
  });

  it('rejects missing anchorId with INVALID_PARAMS', async () => {
    const { rpcHandler, search } = buildHandlers();
    await expect(
      rpcHandler.call('mem:timeline', undefined),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(search.timeline).not.toHaveBeenCalled();
  });

  it('returns the anchorIndex flag from the service', async () => {
    const { rpcHandler, search } = buildHandlers();
    search.timeline.mockReturnValue({ rows: [], anchorIndex: 5 });
    const result = (await rpcHandler.call('mem:timeline', {
      anchorId: 'mem-anchor',
    })) as { anchorIndex: number };
    expect(result.anchorIndex).toBe(5);
  });
});

describe('MemRpcHandlers — mem:getObservations', () => {
  it('forwards ids and includeQueueRows', async () => {
    const { rpcHandler, search } = buildHandlers();
    await rpcHandler.call('mem:getObservations', {
      ids: ['mem-1', 'mem-2'],
      includeQueueRows: false,
    });
    expect(search.getObservations).toHaveBeenCalledWith({
      ids: ['mem-1', 'mem-2'],
      includeQueueRows: false,
    });
  });

  it('rejects empty ids list with INVALID_PARAMS', async () => {
    const { rpcHandler, search } = buildHandlers();
    await expect(
      rpcHandler.call('mem:getObservations', { ids: [] }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    expect(search.getObservations).not.toHaveBeenCalled();
  });

  it('returns memories + observationsBySession unchanged', async () => {
    const { rpcHandler, search, usageRecorder } = buildHandlers();
    search.getObservations.mockReturnValue({
      memories: [
        {
          id: 'mem-1',
          subject: 's',
          content: 'c',
          type: 'discovery',
          request: null,
          investigated: null,
          learned: null,
          completed: null,
          nextSteps: null,
          concepts: [],
          files: [],
          sessionId: 'sess-1',
          workspaceRoot: '/ws',
          capturedAt: 100,
        },
      ],
      observationsBySession: {
        'sess-1': [
          {
            id: 1,
            kind: 'tool-use',
            toolName: 'Read',
            filePath: 'a.ts',
            capturedAt: 99,
          },
        ],
      },
    });
    const result = (await rpcHandler.call('mem:getObservations', {
      ids: ['mem-1'],
    })) as {
      memories: unknown[];
      observationsBySession: Record<string, unknown[]>;
    };
    expect(result.memories).toHaveLength(1);
    expect(Object.keys(result.observationsBySession)).toContain('sess-1');
    expect(usageRecorder.recordUse).toHaveBeenCalledWith(['mem-1']);
  });

  it('returns observations unchanged when recording fails', async () => {
    const { rpcHandler, search, usageRecorder, logger } = buildHandlers();
    const memories = [{ id: 'mem-1' }, { id: 'mem-2' }];
    search.getObservations.mockReturnValue({
      memories,
      observationsBySession: {},
    });
    usageRecorder.recordUse.mockImplementation(() => {
      throw new Error('usage ledger unavailable');
    });

    const result = await rpcHandler.call('mem:getObservations', {
      ids: ['mem-1', 'mem-2'],
    });

    expect(result).toEqual({ memories, observationsBySession: {} });
    expect(logger.warn).toHaveBeenCalledWith(
      '[mem] failed to record memory use',
      { error: 'usage ledger unavailable' },
    );
  });
});
