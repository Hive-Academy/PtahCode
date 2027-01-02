import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createAdmittedBotAccess,
  type ICompactionCallbackRegistry,
  type ITranscriptReader,
} from '@ptah-extension/memory-contracts';
import type { IEmbedder } from '@ptah-extension/persistence-sqlite';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { ICuratorLLM } from './curator-llm/curator-llm.interface';
import { CorpusStore } from './knowledge-agents/corpus.store';
import { KnowledgeAgentService } from './knowledge-agents/knowledge-agent.service';
import { MemoryCuratorService } from './memory-curator.service';
import { MemorySearchService } from './memory-search.service';
import { MemoryStore } from './memory.store';
import { memoryId } from './memory.types';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

interface StoredRow {
  readonly id: string;
  readonly owner_bot_id: string | null;
  readonly workspace_root: string | null;
  readonly files_json: string | null;
}

describe('MemoryCuratorService — the store root of a linked git worktree', () => {
  const TRANSCRIPT = '{"type":"user","content":"remember the alpha decision"}';
  const draft = {
    kind: 'fact' as const,
    subject: 'alpha',
    content: 'alpha decision recorded',
    salienceHint: 0.5,
  };

  let base: string;
  let main: string;
  let worktree: string;
  let gitDir: string;
  let fixture: MemoryOwnershipFixture;
  let store: MemoryStore;
  let logger: Logger;
  const embedder = {
    dim: 384,
    embed: async (texts: readonly string[]) =>
      texts.map(() => new Float32Array(384)),
  } as unknown as IEmbedder;

  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), 'curator-worktree-root-'));
    main = join(base, 'repo');
    worktree = join(main, '.claude-worktrees', 'wt');
    gitDir = join(main, '.git', 'worktrees', 'wt');
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(gitDir, 'commondir'), '../..\n');
    writeFileSync(join(gitDir, 'gitdir'), `${join(worktree, '.git')}\n`);
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`);

    logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as Logger;
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-curator-worktree-',
    });
    store = new MemoryStore(
      logger,
      fixture.connection,
      embedder,
      {
        available: false,
        getStatus: () => ({ available: false }),
        on: () => ({ dispose: () => undefined }),
        refresh: () => undefined,
      } as never,
      null,
      fixture.liveness,
    );
  });
  afterEach(() => {
    fixture.close();
    rmSync(base, { recursive: true, force: true });
  });

  function build(
    resolved: Record<string, unknown> = {},
    corpusStore: CorpusStore | null = null,
    knowledgeAgent: KnowledgeAgentService | null = null,
  ): { svc: MemoryCuratorService; extract: jest.Mock; resolve: jest.Mock } {
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [draft] });
    const resolve = jest.fn().mockResolvedValue([{ ...draft, ...resolved }]);
    const svc = new MemoryCuratorService(
      logger,
      {
        register: jest.fn(() => () => undefined),
      } as unknown as ICompactionCallbackRegistry,
      store,
      { read: jest.fn() } as unknown as ITranscriptReader,
      { extract, resolve } as unknown as ICuratorLLM,
      corpusStore,
      knowledgeAgent,
    );
    return { svc, extract, resolve };
  }

  const alphaRows = (): StoredRow[] =>
    fixture.db
      .prepare(
        "SELECT id, owner_bot_id, workspace_root, files_json FROM memories WHERE subject = 'alpha' ORDER BY id",
      )
      .all() as StoredRow[];
  const chunkCount = (id: string): number =>
    Number(
      (
        fixture.db
          .prepare(
            'SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?',
          )
          .get(id) as { n: number | bigint }
      ).n,
    );

  it('stores a memory of a worktree session under the main checkout', async () => {
    const { svc, extract } = build();

    const stats = await svc.curate({
      sessionId: 's-worktree',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });

    expect(stats.created).toBe(1);
    expect(alphaRows().map((r) => r.workspace_root)).toEqual([main]);
    expect(store.list({ workspaceRoot: main }).memories).toEqual([
      expect.objectContaining({ subject: 'alpha', workspaceRoot: main }),
    ]);
    // The model calls and the activity log keep the folder of the session.
    expect(extract.mock.calls[0]).toContainEqual(
      expect.objectContaining({ workspaceRoot: worktree }),
    );
    expect(svc.recentEvents(5)).toContainEqual(
      expect.objectContaining({ kind: 'curator-run', workspaceRoot: worktree }),
    );
  });

  it('keeps a worktree subfolder separate from the main project', async () => {
    const { svc } = build();
    const folder = join(worktree, 'packages', 'a');
    const mainFolder = join(main, 'packages', 'a');
    mkdirSync(folder, { recursive: true });
    mkdirSync(mainFolder, { recursive: true });

    await svc.curate({
      sessionId: 's-subfolder',
      workspaceRoot: folder,
      transcript: TRANSCRIPT,
    });

    expect(alphaRows().map((r) => r.workspace_root)).toEqual([mainFolder]);
    expect(store.list({ workspaceRoot: main }).memories).toEqual([]);
  });

  it('keeps the main checkout as root when the worktree is removed during the model call', async () => {
    const { svc, extract } = build();
    extract.mockImplementation(async () => {
      rmSync(worktree, { recursive: true, force: true });
      return { status: 'extracted', drafts: [draft] };
    });

    await svc.curate({
      sessionId: 's-removed',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });

    expect(alphaRows().map((r) => r.workspace_root)).toEqual([main]);
  });

  it('appends to a merge target of the main checkout', async () => {
    fixture.seedMemory({
      id: 'main-row',
      workspaceRoot: main,
      subject: 'alpha',
    });
    fixture.seedChunk({ id: 'main-c0', memoryId: 'main-row', text: 'alpha' });
    const { svc, resolve } = build({ mergeTargetId: 'main-row' });

    const stats = await svc.curate({
      sessionId: 's-merge',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });

    expect(resolve.mock.calls[0][1]).toEqual([
      expect.objectContaining({ id: 'main-row' }),
    ]);
    expect(stats).toMatchObject({ merged: 1, created: 0 });
    expect(chunkCount('main-row')).toBe(2);
  });

  it('does not append to a merge target of another project', async () => {
    fixture.seedMemory({
      id: 'other-row',
      workspaceRoot: join(base, 'other'),
      subject: 'alpha',
    });
    fixture.seedChunk({ id: 'other-c0', memoryId: 'other-row', text: 'alpha' });
    const { svc, resolve } = build({ mergeTargetId: 'other-row' });

    const stats = await svc.curate({
      sessionId: 's-other',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });

    expect(resolve.mock.calls[0][1]).toEqual([]);
    expect(stats).toMatchObject({ merged: 0, created: 1 });
    expect(chunkCount('other-row')).toBe(1);
    expect(
      alphaRows()
        .filter((r) => r.id !== 'other-row')
        .map((r) => r.workspace_root),
    ).toEqual([main]);
  });

  it('stores under the folder itself when the git pointer is forged', async () => {
    const forged = join(base, 'forged');
    mkdirSync(forged);
    writeFileSync(join(forged, '.git'), `gitdir: ${gitDir}\n`);

    await build().svc.curate({
      sessionId: 's-forged',
      workspaceRoot: forged,
      transcript: TRANSCRIPT,
    });

    expect(alphaRows().map((r) => r.workspace_root)).toEqual([forged]);
  });

  it.each(['owned', 'workspace'] as const)(
    'keeps the partition root of a bot pass (%s memory)',
    async (kind) => {
      const botId = kind === 'owned' ? FIXTURE_BOT_A : FIXTURE_BOT_C;
      fixture.seedBot(
        botId,
        kind === 'owned' ? undefined : { kind, workspaceRoot: worktree },
      );
      const access = createAdmittedBotAccess({
        principalBotId: botId,
        partition:
          kind === 'owned'
            ? { kind, ownerBotId: botId, root: worktree }
            : { kind, root: worktree },
        runRoot: worktree,
      });

      await build().svc.curate({
        sessionId: 's-bot',
        workspaceRoot: worktree,
        transcript: TRANSCRIPT,
        access,
      });

      expect(alphaRows()).toEqual([
        expect.objectContaining({
          owner_bot_id: kind === 'owned' ? botId : null,
          workspace_root: worktree,
        }),
      ]);
    },
  );

  it('leaves rows stored earlier under the worktree path unchanged', async () => {
    fixture.seedMemory({
      id: 'old-row',
      workspaceRoot: worktree,
      subject: 'alpha',
    });
    fixture.seedChunk({ id: 'old-c0', memoryId: 'old-row', text: 'alpha' });
    const oldRow = (): unknown =>
      fixture.db.prepare("SELECT * FROM memories WHERE id = 'old-row'").get();
    const before = oldRow();

    const stats = await build({ mergeTargetId: 'old-row' }).svc.curate({
      sessionId: 's-existing',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });

    expect(stats).toMatchObject({ merged: 0, created: 1 });
    expect(oldRow()).toEqual(before);
    expect(chunkCount('old-row')).toBe(1);
    expect(
      alphaRows()
        .filter((r) => r.id !== 'old-row')
        .map((r) => r.workspace_root),
    ).toEqual([main]);
  });

  it('reads the old rows of a worktree together with the main checkout', async () => {
    const legacyScope = {
      kind: 'unowned',
      root: main,
      legacyRoot: worktree,
    } as const;
    [
      ['main-row', main],
      ['old-row', worktree],
      ['other-row', join(main, '.claude-worktrees', 'wt-2')],
    ].forEach(([id, workspaceRoot], i) => {
      fixture.seedMemory({ id, workspaceRoot, subject: 'alpha' });
      fixture.db
        .prepare('UPDATE memories SET created_at = ? WHERE id = ?')
        .run(1_000 + i, id);
      fixture.seedChunk({ id: `${id}-c0`, memoryId: id, text: 'alpha' });
    });
    const search = new MemorySearchService(
      logger,
      fixture.connection,
      embedder,
      store,
      {} as never,
      { available: false } as never,
    );
    const both = ['main-row', 'old-row'];
    const ids = (rows: readonly { id: string }[]): string[] =>
      rows.map((r) => r.id).sort();

    // The main checkout alone stays narrow, and shares no cache entry.
    const mainOnly = await search.search('alpha', 10, {
      kind: 'workspace',
      root: main,
    });
    expect(mainOnly.hits.map((h) => h.memoryId)).toEqual(['main-row']);

    const page = await search.search('alpha', 10, {
      kind: 'workspace',
      root: main,
      legacyRoot: worktree,
    });
    expect(page.hits.map((h) => h.memoryId).sort()).toEqual(both);
    for (const query of ['alpha', undefined]) {
      const index = await search.searchIndex(
        { query, workspaceRoot: main },
        legacyScope,
      );
      expect(ids(index.rows)).toEqual(both);
    }
    const timeline = search.timeline(
      { anchorId: 'main-row', workspaceRoot: main },
      legacyScope,
    );
    expect(timeline.rows.map((r) => r.id)).toEqual(both);
    expect(store.listAll(main, undefined, 1, 0, legacyScope).total).toBe(2);

    // A write to an old row makes the cached pages stale.
    store.forget(memoryId('old-row'));
    const after = await search.searchIndex(
      { workspaceRoot: main },
      legacyScope,
    );
    expect(ids(after.rows)).toEqual(['main-row']);
  });

  it('stores file paths relative to the worktree folder', async () => {
    await build({
      files: [
        join(worktree, 'libs', 'core', 'index.ts'),
        join(base, 'elsewhere', 'private.ts'),
      ],
    }).svc.curate({
      sessionId: 's-files',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });

    const [row] = alphaRows();
    expect(row.workspace_root).toBe(main);
    expect(JSON.parse(row.files_json ?? 'null')).toEqual([
      'libs/core/index.ts',
    ]);
  });

  function buildKnowledgeAgent(open: string | null = worktree) {
    const corpora = new CorpusStore(logger, fixture.connection);
    const search = new MemorySearchService(
      logger,
      fixture.connection,
      embedder,
      store,
      {} as never,
      { available: false } as never,
    );
    const workspace = open
      ? ({
          getWorkspaceRoot: () => open,
          getWorkspaceFolders: () => [open],
        } as unknown as IWorkspaceProvider)
      : null;
    const agent = new KnowledgeAgentService(
      logger,
      corpora,
      search,
      {} as never,
      {} as never,
      workspace,
    );
    return { corpora, agent };
  }

  it('keeps the corpus in its worktree and selects checkout rows before its own legacy rows', async () => {
    const { corpora, agent } = buildKnowledgeAgent();
    fixture.seedMemory({ id: 'shared', workspaceRoot: main });
    fixture.seedMemory({ id: 'legacy', workspaceRoot: worktree });
    fixture.seedMemory({ id: 'foreign', workspaceRoot: join(base, 'other') });
    fixture.seedBot(FIXTURE_BOT_A);
    for (const workspaceRoot of [main, worktree]) {
      fixture.seedMemory({
        id: workspaceRoot === main ? 'owned-main' : 'owned-legacy',
        workspaceRoot,
        ownerBotId: FIXTURE_BOT_A,
      });
    }

    const notes = await agent.buildCorpus({
      name: 'notes',
      workspaceRoot: worktree,
    });
    expect(corpora.getMemberIds(notes.id)).toEqual(['shared', 'legacy']);
    expect(agent.listCorpora(worktree)).toEqual([
      expect.objectContaining({ name: 'notes', workspaceRoot: worktree }),
    ]);
    expect(agent.listCorpora(main)).toEqual([]);
    const limited = await agent.buildCorpus({
      name: 'limited',
      workspaceRoot: worktree,
      limit: 1,
    });
    expect(corpora.getMemberIds(limited.id)).toEqual(['shared']);

    // The stored owner still scopes a rebuild if the saved filter is damaged.
    fixture.db
      .prepare("UPDATE corpora SET query_json = 'null' WHERE id = ?")
      .run(notes.id);
    await agent.rebuildCorpus(notes.name);
    expect(corpora.getMemberIds(notes.id)).toEqual(['shared', 'legacy']);
  });

  it.each(['unrelated', 'missing'])(
    'keeps explicit linked corpus roots literal when the host is %s',
    async (kind) => {
      const open = kind === 'missing' ? null : join(base, 'other');
      const { corpora, agent } = buildKnowledgeAgent(open);
      fixture.seedMemory({ id: 'shared', workspaceRoot: main });
      fixture.seedMemory({ id: 'legacy', workspaceRoot: worktree });
      const notes = await agent.buildCorpus({
        name: 'notes',
        workspaceRoot: worktree,
      });
      expect(corpora.getMemberIds(notes.id)).toEqual(['legacy']);
      await agent.rebuildCorpus(notes.name);
      expect(corpora.getMemberIds(notes.id)).toEqual(['legacy']);
    },
  );

  it('maps a registered worktree subfolder inside the open checkout scope only', async () => {
    const { corpora, agent } = buildKnowledgeAgent(join(main, 'packages'));
    const folder = join(worktree, 'packages', 'a');
    const mapped = join(main, 'packages', 'a');
    mkdirSync(folder, { recursive: true });
    mkdirSync(mapped, { recursive: true });
    fixture.seedMemory({ id: 'package', workspaceRoot: mapped });
    fixture.seedMemory({ id: 'project', workspaceRoot: main });
    const child = await agent.buildCorpus({
      name: 'child',
      workspaceRoot: folder,
    });
    const parent = await agent.buildCorpus({
      name: 'parent',
      workspaceRoot: worktree,
    });
    expect(corpora.getMemberIds(child.id)).toEqual(['package']);
    expect(corpora.getMemberIds(parent.id)).toEqual([]);
  });

  it('auto-rebuilds checkout and current worktree corpora with the newly curated row', async () => {
    const { corpora, agent } = buildKnowledgeAgent(main);
    const current = corpora.create({
      name: 'current',
      workspaceRoot: worktree,
    });
    const shared = corpora.create({ name: 'shared', workspaceRoot: main });
    corpora.create({ name: 'other', workspaceRoot: join(base, 'other') });
    fixture.seedMemory({ id: 'legacy', workspaceRoot: worktree });
    corpora.setMemberIds(current.id, ['legacy']);
    const rebuild = jest.spyOn(agent, 'rebuildCorpus');
    await build({}, corpora, agent).svc.curate({
      sessionId: 's-corpus',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });
    await Promise.all(rebuild.mock.results.map((result) => result.value));
    expect(rebuild).toHaveBeenCalledTimes(2);
    const [row] = alphaRows();
    expect(corpora.getMemberIds(shared.id)).toEqual([row.id]);
    expect(corpora.getMemberIds(current.id)).toEqual([row.id, 'legacy']);
  });
});
