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
import type { ICuratorLLM } from './curator-llm/curator-llm.interface';
import type { CorpusStore } from './knowledge-agents/corpus.store';
import type { KnowledgeAgentService } from './knowledge-agents/knowledge-agent.service';
import { MemoryCuratorService } from './memory-curator.service';
import { MemoryStore } from './memory.store';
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
      {
        dim: 384,
        embed: async (texts: readonly string[]) =>
          texts.map(() => new Float32Array(384)),
      } as unknown as IEmbedder,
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

  it('rebuilds the corpora of the main checkout, which hold the new row', async () => {
    const list = jest.fn(() => [{ name: 'notes' }]);
    const rebuildCorpus = jest.fn().mockResolvedValue(undefined);

    await build(
      {},
      { list } as unknown as CorpusStore,
      { rebuildCorpus } as unknown as KnowledgeAgentService,
    ).svc.curate({
      sessionId: 's-corpus',
      workspaceRoot: worktree,
      transcript: TRANSCRIPT,
    });

    expect(list).toHaveBeenCalledWith({ workspaceRoot: main });
    expect(rebuildCorpus).toHaveBeenCalledWith('notes');
  });
});
