/**
 * Specs for KnowledgeAgentService — covers the critical
 * buildCorpus → primeCorpus → queryCorpus round-trip plus rebuild diffing.
 *
 * Acceptance criterion #3 (TASK_2026_136 § Batch C1): round-trip MUST be
 * covered by a real spec using a fake SessionLifecycleManager.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  SdkModelService,
  SessionLifecycleManager,
} from '@ptah-extension/agent-sdk';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { KnowledgeAgentService } from './knowledge-agent.service';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import { CorpusStore } from './corpus.store';
import { MemorySearchService } from '../memory-search.service';
import { MemoryStore } from '../memory.store';
import type { ObservationQueueStore } from '../observation-queue.store';
import type { CorpusRecord, CorpusRef } from './corpus.types';
import {
  openRetentionTestDb,
  removeRetentionTempDirs,
  type RetentionTestDb,
} from '../retention/retention-sqlite.test-support';

function makeModelService(modelId = 'claude-sonnet-4'): SdkModelService {
  return {
    getDefaultModel: jest.fn().mockResolvedValue(modelId),
    resolveModelId: jest.fn((id: string) => id),
  } as unknown as SdkModelService;
}

function makeWorkspace(root: string | null = null): IWorkspaceProvider {
  return {
    getWorkspaceRoot: jest.fn(() => root ?? undefined),
    getWorkspaceFolders: jest.fn(() => (root ? [root] : [])),
  } as unknown as IWorkspaceProvider;
}

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

interface FakeCorpusState {
  ref: CorpusRef;
  record: CorpusRecord;
  memberIds: string[];
}

function makeCorpusStore(): {
  store: CorpusStore;
  state: Map<string, FakeCorpusState>;
} {
  const state = new Map<string, FakeCorpusState>();
  const store = {
    create: jest.fn(
      (params: { name: string; workspaceRoot?: string | null }) => {
        const id = `id-${params.name}`;
        const ref: CorpusRef = {
          id,
          name: params.name,
          count: 0,
          builtAt: 1,
          rebuiltAt: null,
          workspaceRoot: params.workspaceRoot ?? null,
        };
        const record: CorpusRecord = {
          ...ref,
          queryJson: JSON.stringify(params),
          primedSessionIds: [],
        };
        state.set(params.name, { ref, record, memberIds: [] });
        return ref;
      },
    ),
    getByName: jest.fn((name: string) => state.get(name)?.record ?? null),
    setMemberIds: jest.fn((id: string, ids: readonly string[]) => {
      for (const v of state.values()) {
        if (v.ref.id === id) {
          v.memberIds = [...ids];
          v.record = { ...v.record, count: ids.length } as CorpusRecord;
          v.ref = { ...v.ref, count: ids.length };
        }
      }
    }),
    getMemberIds: jest.fn((id: string) => {
      for (const v of state.values()) {
        if (v.ref.id === id) return v.memberIds;
      }
      return [];
    }),
    setPrimedSessionIds: jest.fn((id: string, ids: readonly string[]) => {
      for (const v of state.values()) {
        if (v.ref.id === id) {
          v.record = {
            ...v.record,
            primedSessionIds: [...ids],
          } as CorpusRecord;
        }
      }
    }),
    updateRebuiltAt: jest.fn((id: string) => {
      for (const v of state.values()) {
        if (v.ref.id === id) {
          v.ref = { ...v.ref, rebuiltAt: 99 };
          v.record = { ...v.record, rebuiltAt: 99 } as CorpusRecord;
        }
      }
    }),
    delete: jest.fn((id: string) => {
      for (const [name, v] of state.entries()) {
        if (v.ref.id === id) {
          state.delete(name);
          return true;
        }
      }
      return false;
    }),
    list: jest.fn(() => Array.from(state.values()).map((v) => v.ref)),
  } as unknown as CorpusStore;
  return { store, state };
}

function makeSearch(rows: Array<{ id: string }>): MemorySearchService {
  return {
    searchIndex: jest.fn().mockResolvedValue({ rows, bm25Only: true }),
  } as unknown as MemorySearchService;
}

interface FakeSession {
  alive: boolean;
}

function makeSessions(): {
  mgr: SessionLifecycleManager;
  alive: Map<string, FakeSession>;
  sentMessages: Array<{ sessionId: string; content: string }>;
  registered: Array<{ tabId: string; corpusName?: string }>;
  ended: string[];
} {
  const alive = new Map<string, FakeSession>();
  const sentMessages: Array<{ sessionId: string; content: string }> = [];
  const registered: Array<{ tabId: string; corpusName?: string }> = [];
  const ended: string[] = [];
  const mgr = {
    register: jest.fn(
      (
        tabId: string,
        config: { corpusName?: string },
        _abort: AbortController,
      ) => {
        registered.push({ tabId, corpusName: config?.corpusName });
        alive.set(tabId, { alive: true });
        return {
          tabId,
          realSessionId: null,
          config,
        };
      },
    ),
    executeQuery: jest.fn().mockResolvedValue({
      sdkQuery: {},
      initialModel: 'claude-sonnet-4',
      abortController: new AbortController(),
    }),
    find: jest.fn((id: string) => {
      const rec = alive.get(id);
      return rec?.alive ? { tabId: id } : undefined;
    }),
    sendMessage: jest.fn(async (id: string, content: string) => {
      sentMessages.push({ sessionId: id, content });
    }),
    endSession: jest.fn(async (id: string) => {
      ended.push(id);
      alive.delete(id);
    }),
  } as unknown as SessionLifecycleManager;
  return { mgr, alive, sentMessages, registered, ended };
}

function makeService(opts?: {
  searchRows?: Array<{ id: string }>;
  modelId?: string;
  workspace?: IWorkspaceProvider | null;
}): {
  svc: KnowledgeAgentService;
  store: CorpusStore;
  state: Map<string, FakeCorpusState>;
  sessions: ReturnType<typeof makeSessions>;
  modelService: SdkModelService;
} {
  const { store, state } = makeCorpusStore();
  const sessions = makeSessions();
  const search = makeSearch(opts?.searchRows ?? []);
  const modelService = makeModelService(opts?.modelId);
  const workspace = opts?.workspace === undefined ? null : opts.workspace;
  const svc = new KnowledgeAgentService(
    makeLogger(),
    store,
    search,
    sessions.mgr,
    modelService,
    workspace,
  );
  return { svc, store, state, sessions, modelService };
}

// TASK_2026_2391 B6: corpus building reads only unowned memories. Real
// MemorySearchService + CorpusStore over a migrated (0088) database, with
// owned rows seeded beside unowned ones at the same root and with the same
// text, so only the owner filter separates them.
describe('KnowledgeAgentService owned-memory exclusion (real SQLite)', () => {
  const BOT = '00000000-0000-4000-8000-00000000000a';
  const WS = '/ws/K';
  let t: RetentionTestDb;
  let corpusStore: CorpusStore;
  let svc: KnowledgeAgentService;

  const zeroEmbedder = {
    dim: 384,
    embed: async (texts: readonly string[]) =>
      texts.map(() => new Float32Array(384)),
  } as unknown as IEmbedder;
  const vecOff = {
    available: false,
    getStatus: () => ({ available: false }),
    on: () => ({ dispose: () => undefined }),
  } as unknown as VecStatusService;

  function seed(id: string, owner: string | null): void {
    t.raw
      .prepare(
        `INSERT INTO memories
           (id, session_id, workspace_root, tier, kind, subject, content,
            source_message_ids, salience, decay_rate, hits, pinned,
            created_at, updated_at, last_used_at, expires_at,
            type, concepts_json, files_json, owner_bot_id)
         VALUES (?, NULL, ?, 'recall', 'fact', ?, 'kiwi orchard', '[]', 0.6, 0.01, 0, 0,
                 1000, 1000, 1000, NULL, 'discovery', '["kiwi"]', '[]', ?)`,
      )
      .run(id, WS, `subj-${id}`, owner);
    t.raw
      .prepare(
        `INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at, owned)
         VALUES (?, ?, 0, 'kiwi orchard', 2, 1000, ?)`,
      )
      .run(`${id}-c0`, id, owner === null ? 0 : 1);
  }

  function ownedSnapshot(): string {
    const read = (sql: string) => t.raw.prepare(sql).all();
    return JSON.stringify(
      [
        read('SELECT * FROM memories WHERE owner_bot_id IS NOT NULL ORDER BY id'),
        read('SELECT * FROM memory_chunks WHERE owned = 1 ORDER BY id'),
      ],
      (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
    );
  }

  beforeEach(() => {
    t = openRetentionTestDb({ memorySchema: true, vec: true });
    const logger = makeLogger();
    const connection = {
      vecExtensionLoaded: false,
      get db() {
        return t.db;
      },
    } as unknown as typeof t.connection;
    const memoryStore = new MemoryStore(logger, t.connection, zeroEmbedder, {
      available: true,
    } as VecStatusService);
    const search = new MemorySearchService(
      logger,
      connection,
      zeroEmbedder,
      memoryStore,
      { peekForSession: jest.fn(() => []) } as unknown as ObservationQueueStore,
      vecOff,
    );
    corpusStore = new CorpusStore(logger, t.connection);
    svc = new KnowledgeAgentService(
      logger,
      corpusStore,
      search,
      makeSessions().mgr,
      makeModelService(),
      null,
    );
    seed('u-1', null);
    seed('o-1', BOT);
    seed('u-2', null);
    seed('o-2', BOT);
  });
  afterEach(() => t.close());
  afterAll(() => removeRetentionTempDirs());

  it.each([
    ['filter listing (no query)', undefined],
    ['lexical query', 'kiwi'],
  ])(
    'buildCorpus via %s snapshots only unowned members',
    async (_label, query) => {
      const before = ownedSnapshot();
      const ref = await svc.buildCorpus({ name: 'k', workspaceRoot: WS, query });

      expect([...corpusStore.getMemberIds(ref.id)].sort()).toEqual([
        'u-1',
        'u-2',
      ]);
      expect(ref.count).toBe(2);
      expect(
        corpusStore
          .getCorpusMemoriesForPriming('k')
          .map((m) => m.id)
          .sort(),
      ).toEqual(['u-1', 'u-2']);
      expect(ownedSnapshot()).toBe(before);
    },
  );

  it('rebuildCorpus and deleteCorpus never add or touch owned rows', async () => {
    const before = ownedSnapshot();
    await svc.buildCorpus({ name: 'k', workspaceRoot: WS });
    const rebuilt = await svc.rebuildCorpus('k');

    expect(rebuilt).toEqual({ added: 0, removed: 0 });
    const rec = corpusStore.getByName('k');
    expect([...corpusStore.getMemberIds(rec?.id ?? '')].sort()).toEqual([
      'u-1',
      'u-2',
    ]);
    expect(await svc.deleteCorpus('k')).toEqual({ deleted: true });
    expect(ownedSnapshot()).toBe(before);
  });
});

describe('KnowledgeAgentService.buildCorpus', () => {
  it('persists the filter params and snapshots search rows into corpus_memories', async () => {
    const { svc, store } = makeService({
      searchRows: [{ id: 'mem-1' }, { id: 'mem-2' }, { id: 'mem-3' }],
    });
    const ref = await svc.buildCorpus({
      name: 'corpus-A',
      workspaceRoot: '/ws/X',
      query: 'curator',
    });
    expect(ref.name).toBe('corpus-A');
    expect(ref.count).toBe(3);
    expect((store.setMemberIds as jest.Mock).mock.calls[0][1]).toEqual([
      'mem-1',
      'mem-2',
      'mem-3',
    ]);
  });

  it('throws when a corpus with the same name already exists', async () => {
    const { svc } = makeService({ searchRows: [] });
    await svc.buildCorpus({ name: 'dup', workspaceRoot: null });
    await expect(
      svc.buildCorpus({ name: 'dup', workspaceRoot: null }),
    ).rejects.toThrow(/already exists/);
  });
});

describe('KnowledgeAgentService — round-trip (acceptance criterion #3)', () => {
  it('buildCorpus → primeCorpus → queryCorpus drives a fake SessionLifecycleManager end-to-end', async () => {
    const { svc, sessions } = makeService({
      searchRows: [{ id: 'mem-1' }, { id: 'mem-2' }],
    });

    const ref = await svc.buildCorpus({
      name: 'corpus-X',
      workspaceRoot: '/ws/X',
      query: 'investigation',
    });
    expect(ref.count).toBe(2);

    const primed = await svc.primeCorpus('corpus-X');
    expect(primed.sessionId).toBeTruthy();
    expect(sessions.registered.length).toBe(1);
    expect(sessions.registered[0].corpusName).toBe('corpus-X');
    expect(sessions.alive.has(primed.sessionId)).toBe(true);

    const reply = await svc.queryCorpus('corpus-X', 'what did we learn?');
    expect(reply.sessionId).toBe(primed.sessionId);
    expect(sessions.sentMessages.length).toBe(1);
    expect(sessions.sentMessages[0].content).toBe('what did we learn?');
    expect((sessions.mgr.register as jest.Mock).mock.calls.length).toBe(1);
  });

  it('queryCorpus auto-primes when no alive primed session exists', async () => {
    const { svc, sessions } = makeService({
      searchRows: [{ id: 'mem-1' }],
      workspace: makeWorkspace('/ws/fallback'),
    });
    await svc.buildCorpus({
      name: 'corpus-AP',
      workspaceRoot: null,
    });
    const reply = await svc.queryCorpus('corpus-AP', 'hi');
    expect((sessions.mgr.register as jest.Mock).mock.calls.length).toBe(1);
    expect(reply.sessionId).toBeTruthy();
  });

  it('primeCorpus assembles a session config with model + projectPath that round-trip through SessionLifecycleManager', async () => {
    const { svc, sessions, modelService } = makeService({
      searchRows: [{ id: 'mem-1' }],
      modelId: 'claude-opus-4-7',
    });
    await svc.buildCorpus({
      name: 'corpus-RT',
      workspaceRoot: '/ws/round-trip',
    });
    const primed = await svc.primeCorpus('corpus-RT');
    expect(modelService.getDefaultModel).toHaveBeenCalled();
    const registerCall = (sessions.mgr.register as jest.Mock).mock.calls[0];
    const config = registerCall[1] as {
      model?: string;
      projectPath?: string;
      corpusName?: string;
    };
    expect(config.model).toBe('claude-opus-4-7');
    expect(config.projectPath).toBe('/ws/round-trip');
    expect(config.corpusName).toBe('corpus-RT');
    const executeCall = (sessions.mgr.executeQuery as jest.Mock).mock.calls[0];
    const executeConfig = executeCall[0].sessionConfig as {
      model?: string;
      projectPath?: string;
    };
    expect(executeConfig.model).toBe('claude-opus-4-7');
    expect(executeConfig.projectPath).toBe('/ws/round-trip');
    expect(primed.sessionId).toBeTruthy();
  });

  it('primeCorpus falls back to IWorkspaceProvider.getWorkspaceRoot() when corpus row has no workspace_root', async () => {
    const { svc, sessions } = makeService({
      searchRows: [{ id: 'mem-1' }],
      workspace: makeWorkspace('/ws/fallback-root'),
    });
    await svc.buildCorpus({ name: 'corpus-NW', workspaceRoot: null });
    await svc.primeCorpus('corpus-NW');
    const config = (sessions.mgr.register as jest.Mock).mock.calls[0][1] as {
      projectPath?: string;
    };
    expect(config.projectPath).toBe('/ws/fallback-root');
  });

  it('primeCorpus throws PRIMING_REQUIRES_WORKSPACE when no workspaceRoot can be resolved', async () => {
    const { svc } = makeService({
      searchRows: [{ id: 'mem-1' }],
      workspace: makeWorkspace(null),
    });
    await svc.buildCorpus({ name: 'corpus-NoWs', workspaceRoot: null });
    await expect(svc.primeCorpus('corpus-NoWs')).rejects.toMatchObject({
      errorCode: 'WORKSPACE_NOT_OPEN',
    });
  });

  it('queryCorpus returns only { sessionId } — no answer field on the wire', async () => {
    const { svc } = makeService({
      searchRows: [{ id: 'mem-1' }],
      workspace: makeWorkspace('/ws/q'),
    });
    await svc.buildCorpus({ name: 'corpus-Q', workspaceRoot: null });
    const reply = await svc.queryCorpus('corpus-Q', 'hi');
    expect(reply).toEqual({ sessionId: expect.any(String) });
    expect(
      (reply as unknown as Record<string, unknown>)['answer'],
    ).toBeUndefined();
  });
});

describe('KnowledgeAgentService.reprimeCorpus', () => {
  it('ends existing primed sessions, clears the list, then primes anew', async () => {
    const { svc, sessions } = makeService({
      searchRows: [{ id: 'mem-1' }],
      workspace: makeWorkspace('/ws/reprime'),
    });
    await svc.buildCorpus({ name: 'corpus-R', workspaceRoot: null });
    const first = await svc.primeCorpus('corpus-R');
    expect(sessions.alive.has(first.sessionId)).toBe(true);
    const second = await svc.reprimeCorpus('corpus-R');
    expect(sessions.ended).toContain(first.sessionId);
    expect(second.sessionId).not.toBe(first.sessionId);
  });
});

describe('KnowledgeAgentService.rebuildCorpus', () => {
  it('diffs membership against persisted query_json and returns add/remove counts', async () => {
    const { svc, state } = makeService({
      searchRows: [{ id: 'mem-1' }, { id: 'mem-2' }],
    });
    await svc.buildCorpus({
      name: 'corpus-B',
      workspaceRoot: '/ws/X',
      query: 'rebuild',
    });
    const entry = state.get('corpus-B');
    expect(entry?.memberIds).toEqual(['mem-1', 'mem-2']);

    const newSearch = makeSearch([{ id: 'mem-2' }, { id: 'mem-3' }]);
    (svc as unknown as { search: MemorySearchService }).search = newSearch;
    const diff = await svc.rebuildCorpus('corpus-B');
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);
    expect(state.get('corpus-B')?.ref.rebuiltAt).not.toBeNull();
  });
});

describe('KnowledgeAgentService.deleteCorpus and listCorpora', () => {
  it('delete returns {deleted:true} only when a corpus existed', async () => {
    const { svc } = makeService({ searchRows: [] });
    expect(await svc.deleteCorpus('nope')).toEqual({ deleted: false });
    await svc.buildCorpus({ name: 'gone', workspaceRoot: null });
    expect(await svc.deleteCorpus('gone')).toEqual({ deleted: true });
  });

  it('listCorpora filters when workspaceRoot is provided, otherwise returns all', async () => {
    const { svc, store } = makeService({ searchRows: [] });
    await svc.buildCorpus({ name: 'a', workspaceRoot: '/ws/A' });
    svc.listCorpora('/ws/A');
    expect((store.list as jest.Mock).mock.calls[0][0]).toEqual({
      workspaceRoot: '/ws/A',
    });
    svc.listCorpora();
    expect((store.list as jest.Mock).mock.calls[1][0]).toEqual({});
  });
});
