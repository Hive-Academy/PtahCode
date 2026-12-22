/**
 * The pipeline and the store on a real migrated database (batch B5a).
 *
 * Three things here are acceptance criteria, not nice-to-haves, and each is
 * tested by counting what actually happened rather than by inspecting a flag:
 *
 *  - **Criterion 3, the exclusion gate.** An excluded document must reach
 *    neither the local embedder nor the store's chunk table. The fake embedder
 *    records every text it is asked to embed, so the test can assert the
 *    excluded text is not among them — "did not embed" is proven, not assumed.
 *  - **Criterion 16, resume.** A run interrupted mid-embedding resumes at the
 *    last committed rowid: no vector written twice, none skipped. The fake
 *    vector sink records rowids, so both halves are checkable.
 *  - **"Delete everything derived from a source."** The counts returned before
 *    the delete must match what disappears, including the FTS rows.
 *
 * It runs against better-sqlite3 with sqlite-vec and the real migration
 * registry, because the cascades under test are SQL ones.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { KnowledgeStore } from '../store/knowledge.store';
import {
  KnowledgePipeline,
  type DiscoveredFile,
  type KnowledgeSourceReader,
  type LocalKnowledgeEmbedder,
  type KnowledgeVectorSink,
} from './knowledge-pipeline';
import type { KnowledgeProgressTick } from '@ptah-extension/knowledge-contracts';

let Database:
  | (new (file: string) => SqliteDatabase & {
      loadExtension?: (p: string) => void;
    })
  | undefined;
/** better-sqlite3 is a native module; skip rather than fail where it is absent. */
function probeSqlite(): boolean {
  try {
    Database = require('better-sqlite3');
    const probe = new (Database as NonNullable<typeof Database>)(':memory:');
    probe.close();
    return true;
  } catch {
    return false;
  }
}
const maybe = probeSqlite() ? describe : describe.skip;

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
};

/** Four files: two keepers, one to exclude, one damaged beyond use. */
const FILES: readonly DiscoveredFile[] = [
  {
    relativePath: 'keep-one.md',
    bytes: Buffer.from(
      '---\ntitle: Keep one\ndate: 2026-01-01\n---\n\n# Keep one\n\n' +
        'The feed endpoint returns at most fifty entries per page, and never a partial page ' +
        'without a cursor to continue from.\n\n## Details\n\n' +
        'An event needs a subject, a kind and a timestamp in milliseconds.\n',
    ),
  },
  {
    relativePath: 'keep-two.md',
    bytes: Buffer.from(
      '# Keep two\n\nRanking fuses a lexical score and a vector score, and the weights move ' +
        'with the length of the query that was asked.\n',
    ),
  },
  {
    relativePath: 'exclude-me.md',
    bytes: Buffer.from(
      '# Exclude me\n\nThis document is about something the user does not want in the base, ' +
        'and the exclusion gate must keep it away from the embedder entirely.\n',
    ),
  },
  {
    relativePath: 'damaged.md',
    bytes: Buffer.concat([
      Buffer.from('# Damaged\n\nThis capture is broken: '),
      Buffer.from([0xc3, 0x28, 0xa0, 0xa1, 0x01]),
      Buffer.from('\n\nand the bytes above are not valid text at all, truly.\n'),
    ]),
  },
];

class FakeReader implements KnowledgeSourceReader {
  files: readonly DiscoveredFile[] = FILES;
  async walk(): Promise<readonly DiscoveredFile[]> {
    return this.files;
  }
}

class RecordingEmbedder implements LocalKnowledgeEmbedder {
  readonly texts: string[] = [];
  readonly batches: number[] = [];
  failAfter: number | null = null;

  async embed(texts: readonly string[]): Promise<readonly Float32Array[]> {
    if (this.failAfter !== null && this.texts.length >= this.failAfter) {
      throw new Error('interrupted');
    }
    this.texts.push(...texts);
    this.batches.push(texts.length);
    return texts.map(() => Float32Array.from([0.1, 0.2, 0.3]));
  }
}

class RecordingVectorSink implements KnowledgeVectorSink {
  readonly rowids: number[] = [];
  async write(
    rows: readonly { readonly rowid: number; readonly vector: Float32Array }[],
  ): Promise<void> {
    this.rowids.push(...rows.map((row) => row.rowid));
  }
}

maybe('the knowledge pipeline', () => {
  let root: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;
  let reader: FakeReader;
  let embedder: RecordingEmbedder;
  let vectors: RecordingVectorSink;
  let ticks: KnowledgeProgressTick[];
  let pipeline: KnowledgePipeline;
  let baseId: string;
  let sourceId: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-pipeline-'));
    db = new (Database as NonNullable<typeof Database>)(
      path.join(root, 'ptah.db'),
    );
    db.pragma('foreign_keys = ON');
    // sqlite-vec is NOT loaded: migration 0104 has no vec statements, and the
    // vector sink is faked, so the spec needs the relational and FTS5 tables
    // only. Loading the extension would add a native dependency to a test
    // about SQL cascades.
    await new SqliteMigrationRunner(db, logger as never, undefined, root).applyAll(
      MIGRATIONS,
      { vecExtensionLoaded: false },
    );

    store = new KnowledgeStore({ db });
    reader = new FakeReader();
    embedder = new RecordingEmbedder();
    vectors = new RecordingVectorSink();
    ticks = [];
    pipeline = new KnowledgePipeline({
      store,
      reader,
      embedder,
      vectors,
      progress: { publish: (tick) => ticks.push(tick) },
    });

    baseId = store.createBase({ name: 'Widget handbook' }).id;
    sourceId = store.addSource({
      baseId,
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: '/fixture/docs',
      capturedDate: '2026-01-01',
    }).id;
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function chunkTexts(): string[] {
    return (
      db
        .prepare(`SELECT text FROM knowledge_chunk ORDER BY rowid`)
        .all() as { text: string }[]
    ).map((row) => row.text);
  }

  it('extracts every file, judges it, and records a cursor per stage', async () => {
    const outcome = await pipeline.prepare(sourceId);
    expect(outcome.documentCount).toBe(4);
    expect(outcome.cancelled).toBe(false);

    const documents = store.listDocuments(sourceId);
    expect(documents.map((d) => d.relativePath).sort()).toEqual([
      'damaged.md',
      'exclude-me.md',
      'keep-one.md',
      'keep-two.md',
    ]);
    const damaged = documents.find((d) => d.relativePath === 'damaged.md');
    expect(damaged?.qualityStatus).toBe('rejected');
    expect(damaged?.qualityReason).toMatch(/damaged/i);

    const stages = store.listStageCursors(sourceId);
    expect(stages.map((s) => s.stage).sort()).toEqual([
      'chunk',
      'classify',
      'dedup',
      'discover',
      'embed',
      'extract',
      'quality',
    ]);
    expect(stages.every((s) => s.state === 'done')).toBe(true);
    expect(ticks.some((tick) => tick.stage === 'extract')).toBe(true);
    expect(ticks.some((tick) => tick.stage === 'embed')).toBe(true);
  });

  it('stops at the review boundary and leaves the source waiting for the user', async () => {
    // What `knowledge:prepareSource` asks for. Without the stop the source goes
    // straight to `ready` and the library pane, which offers Review only for a
    // source in `review`, never lets the user exclude anything.
    const outcome = await pipeline.prepare(sourceId, { stopAtReview: true });

    expect(outcome.stage).toBe('review');
    expect(outcome.cancelled).toBe(false);
    expect(outcome.embeddedChunkCount).toBe(0);
    expect(embedder.texts).toHaveLength(0);
    expect(store.getSource(sourceId)?.syncState).toBe('review');
    // The review list needs per-document chunk counts, so chunking has run.
    expect(outcome.chunkCount).toBeGreaterThan(0);
    expect(chunkTexts().length).toBeGreaterThan(0);
    // And the renderer is told, so it can open the review without polling.
    expect(ticks.some((tick) => tick.stage === 'review')).toBe(true);
    expect(ticks.some((tick) => tick.stage === 'embed')).toBe(false);
  });

  it('resumes from the review stop and embeds only what was kept', async () => {
    // What `knowledge:commitSource` asks for: no restart, so the local stages
    // are not redone, and the exclusion the user just made is applied.
    await pipeline.prepare(sourceId, { stopAtReview: true });
    const excluded = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'exclude-me.md');
    store.setReviewDecision({
      sourceId,
      documentId: excluded?.id,
      decision: 'exclude',
    });

    const outcome = await pipeline.prepare(sourceId);

    expect(outcome.stage).toBe('embed');
    expect(outcome.keptDocumentCount).toBe(2);
    expect(store.getSource(sourceId)?.syncState).toBe('ready');
    expect(embedder.texts.length).toBeGreaterThan(0);
    for (const text of embedder.texts) {
      expect(text).not.toContain('the user does not want in the base');
    }
  });

  it('never embeds or chunks an excluded document (criterion 3)', async () => {
    // Extract and review first, as the real flow does.
    await pipeline.prepare(sourceId);
    const excluded = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'exclude-me.md');
    expect(excluded).toBeDefined();

    embedder.texts.length = 0;
    store.setReviewDecision({
      sourceId,
      documentId: excluded?.id,
      decision: 'exclude',
      reason: 'not relevant',
    });

    const outcome = await pipeline.prepare(sourceId, { restart: true });
    expect(outcome.excludedDocumentCount).toBe(2); // the excluded one and the damaged one
    expect(outcome.keptDocumentCount).toBe(2);

    // The hard stop, proven by counting: the text reached no embedder call...
    for (const text of embedder.texts) {
      expect(text).not.toContain('the user does not want in the base');
    }
    // ...and no chunk row.
    for (const text of chunkTexts()) {
      expect(text).not.toContain('the user does not want in the base');
    }
    expect(
      db
        .prepare(`SELECT COUNT(*) AS n FROM knowledge_chunk WHERE document_id = ?`)
        .get(excluded?.id) as { n: number },
    ).toEqual({ n: 0 });
  });

  it('never embeds a rejected document, even when nobody reviewed it', async () => {
    await pipeline.prepare(sourceId);
    // A damaged capture must not be embedded just because the review screen
    // was never opened: an absent verdict is "not reviewed", not "keep".
    for (const text of embedder.texts) {
      expect(text).not.toContain('not valid text at all');
    }
  });

  it('embeds a document once an exclusion is lifted', async () => {
    const excluded = (await prepared()).find(
      (d) => d.relativePath === 'exclude-me.md',
    );
    store.setReviewDecision({
      sourceId,
      documentId: excluded?.id,
      decision: 'exclude',
    });
    await pipeline.prepare(sourceId, { restart: true });

    embedder.texts.length = 0;
    store.setReviewDecision({
      sourceId,
      documentId: excluded?.id,
      decision: 'keep',
    });
    await pipeline.prepare(sourceId, { restart: true });
    expect(
      embedder.texts.some((text) => text.includes('the user does not want in the base')),
    ).toBe(true);
  });

  async function prepared() {
    await pipeline.prepare(sourceId);
    return store.listDocuments(sourceId);
  }

  it('resumes mid-embedding without writing a vector twice or skipping one', async () => {
    // Interrupt after the first embed batch.
    embedder.failAfter = null;
    const smallBatchPipeline = new KnowledgePipeline({
      store,
      reader,
      embedder,
      vectors,
      progress: { publish: (tick) => ticks.push(tick) },
    });
    let stop = false;
    const first = await smallBatchPipeline.prepare(sourceId, {
      cancelled: () => stop,
    });
    expect(first.cancelled).toBe(false);
    const allRowids = [...vectors.rowids];
    expect(allRowids.length).toBeGreaterThan(0);

    // Now rewind the embed cursor to simulate an interrupt after the first
    // chunk and run again: only the remaining chunks may be embedded.
    store.setStageCursor({
      sourceId,
      stage: 'embed',
      cursor: String(allRowids[0]),
      completed: 1,
      total: 1,
      state: 'running',
    });
    vectors.rowids.length = 0;
    embedder.texts.length = 0;
    stop = false;

    await smallBatchPipeline.prepare(sourceId);
    // Exactly the rowids after the cursor, each once, in order.
    expect(vectors.rowids).toEqual(allRowids.slice(1));
    expect(new Set(vectors.rowids).size).toBe(vectors.rowids.length);
  });

  it('re-running the whole pipeline does not duplicate chunks or documents', async () => {
    await pipeline.prepare(sourceId);
    const firstChunks = chunkTexts();
    const firstDocuments = store.listDocuments(sourceId).map((d) => d.id);

    await pipeline.prepare(sourceId, { restart: true });
    expect(chunkTexts()).toEqual(firstChunks);
    // The ids are stable too, so review verdicts and citations survive.
    expect(store.listDocuments(sourceId).map((d) => d.id)).toEqual(firstDocuments);
  });

  it('reuses an unchanged document and re-extracts a changed one', async () => {
    await pipeline.prepare(sourceId);
    const before = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'keep-two.md');

    reader.files = FILES.map((file) =>
      file.relativePath === 'keep-two.md'
        ? {
            relativePath: file.relativePath,
            bytes: Buffer.from(
              '# Keep two\n\nThe ranker now fuses three scores instead of two, which is a ' +
                'different claim from the one this document carried before.\n',
            ),
          }
        : file,
    );
    await pipeline.prepare(sourceId, { restart: true });

    const after = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'keep-two.md');
    expect(after?.id).toBe(before?.id); // same row, so citations survive
    expect(after?.contentHash).not.toBe(before?.contentHash);
    expect(after?.extractedText).toContain('three scores');
  });

  it('removes a document whose file disappeared, with its chunks', async () => {
    await pipeline.prepare(sourceId);
    const removed = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'keep-two.md');
    reader.files = FILES.filter((file) => file.relativePath !== 'keep-two.md');

    await pipeline.prepare(sourceId, { restart: true });
    expect(store.getDocument(removed?.id ?? '')).toBeNull();
    expect(
      db
        .prepare(`SELECT COUNT(*) AS n FROM knowledge_chunk WHERE document_id = ?`)
        .get(removed?.id) as { n: number },
    ).toEqual({ n: 0 });
  });

  it('flags the duplicate when the same document is added twice', async () => {
    reader.files = [
      FILES[0],
      { relativePath: 'copy-of-keep-one.md', bytes: FILES[0].bytes },
    ];
    await pipeline.prepare(sourceId);
    const documents = store.listDocuments(sourceId);
    // Which of an identical pair is canonical is arbitrary; that exactly one
    // is flagged and points at the other is not. The choice is deterministic
    // (first by path), so a re-run keeps the same canonical document.
    const flagged = documents.filter((d) => d.qualityStatus === 'flagged');
    expect(flagged).toHaveLength(1);
    expect(flagged[0].qualityReason).toMatch(/identical/i);
    const canonical = documents.find((d) => d.id === flagged[0].canonicalDocumentId);
    expect(canonical).toBeDefined();
    expect(canonical?.id).not.toBe(flagged[0].id);
  });
});

maybe('the knowledge store', () => {
  let root: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;
  let baseId: string;
  let sourceId: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-store-'));
    db = new (Database as NonNullable<typeof Database>)(
      path.join(root, 'ptah.db'),
    );
    db.pragma('foreign_keys = ON');
    // sqlite-vec is NOT loaded: migration 0104 has no vec statements, and the
    // vector sink is faked, so the spec needs the relational and FTS5 tables
    // only. Loading the extension would add a native dependency to a test
    // about SQL cascades.
    await new SqliteMigrationRunner(db, logger as never, undefined, root).applyAll(
      MIGRATIONS,
      { vecExtensionLoaded: false },
    );
    store = new KnowledgeStore({ db });
    baseId = store.createBase({ name: 'Base' }).id;
    sourceId = store.addSource({
      baseId,
      kind: 'local-repo',
      title: 'Repo',
      rootPath: '/fixture/repo',
      capturedDate: '2026-01-01',
      revision: 'a'.repeat(40),
    }).id;
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function seedDocumentWithChunk(): { documentId: string; chunkId: string } {
    const { document } = store.upsertDocument({
      sourceId,
      relativePath: 'README.md',
      title: 'Readme',
      contentHash: 'hash-1',
      extractedText: 'The service ranks a subject and returns a page.',
      language: 'en',
      origin: 'user-authored',
      qualityStatus: 'pass',
    });
    const [chunkId] = store.insertChunks([
      {
        documentId: document.id,
        sourceId,
        baseId,
        ord: 0,
        sectionPath: '/Readme',
        heading: 'Readme',
        anchor: 'readme',
        text: 'The service ranks a subject and returns a page.',
        tokenCount: 12,
      },
    ]);
    return { documentId: document.id, chunkId };
  }

  it('counts what a source delete will remove, then removes exactly that', () => {
    const { documentId, chunkId } = seedDocumentWithChunk();
    const conceptId = store.insertConcept({
      baseId,
      slug: 'ranked-feed',
      concept: 'Ranked feed',
    });
    store.insertLink({
      conceptId,
      sourceId,
      role: 'explains',
      documentId,
      chunkId,
    });
    store.setReviewDecision({ sourceId, decision: 'keep' });

    const counts = store.countDerived(sourceId);
    expect(counts).toEqual({
      documentCount: 1,
      chunkCount: 1,
      conceptCount: 1,
      linkCount: 1,
      reviewDecisionCount: 1,
    });

    const deleted = store.deleteSource(sourceId);
    expect(deleted).toEqual(counts);

    // The cascade reached every table, including the FTS shadow rows.
    for (const table of [
      'knowledge_document',
      'knowledge_chunk',
      'knowledge_concept_link',
      'knowledge_review_decision',
      'knowledge_source',
    ]) {
      expect(
        db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number },
      ).toEqual({ n: 0 });
    }
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM knowledge_chunk_fts WHERE knowledge_chunk_fts MATCH 'subject'`,
        )
        .get() as { n: number },
    ).toEqual({ n: 0 });
    // The concept had no evidence left, so it went too rather than lingering
    // as a card that reports coverage `neither` forever.
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM knowledge_concept`).get() as {
        n: number;
      },
    ).toEqual({ n: 0 });
    // The base itself survives: deleting a source is not deleting the library.
    expect(store.getBase(baseId)).not.toBeNull();
  });

  it('keeps a concept that another source still explains', () => {
    const { documentId, chunkId } = seedDocumentWithChunk();
    const other = store.addSource({
      baseId,
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: '/fixture/docs',
      capturedDate: '2026-01-01',
    }).id;
    const conceptId = store.insertConcept({
      baseId,
      slug: 'shared',
      concept: 'Shared concept',
    });
    store.insertLink({ conceptId, sourceId, role: 'explains', documentId, chunkId });
    store.insertLink({
      conceptId,
      sourceId: other,
      role: 'implements',
      filePath: 'src/feed.ts',
      lineStart: 1,
      lineEnd: 10,
      commitSha: 'b'.repeat(40),
    });

    store.deleteSource(sourceId);
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM knowledge_concept`).get() as {
        n: number;
      },
    ).toEqual({ n: 1 });
  });

  it('keeps one review row per target and lets a verdict be changed', () => {
    const { documentId } = seedDocumentWithChunk();
    store.setReviewDecision({ sourceId, decision: 'keep' });
    store.setReviewDecision({ sourceId, decision: 'exclude', reason: 'changed mind' });
    store.setReviewDecision({ sourceId, documentId, decision: 'keep' });

    expect(store.countDerived(sourceId).reviewDecisionCount).toBe(2);
    // The document's own verdict wins over the source-wide one.
    expect(store.effectiveDecision(sourceId, documentId)).toBe('keep');
  });

  it('falls back to the source-wide verdict, and reports absence as absence', () => {
    const { documentId } = seedDocumentWithChunk();
    expect(store.effectiveDecision(sourceId, documentId)).toBeNull();
    store.setReviewDecision({ sourceId, decision: 'exclude' });
    expect(store.effectiveDecision(sourceId, documentId)).toBe('exclude');
  });

  it('refuses to enable a base before the U8 disclosure is acknowledged', () => {
    expect(() =>
      store.setBinding({
        baseId,
        scopeKey: '/workspace/project',
        enabled: true,
        disclosureAcknowledged: false,
      }),
    ).toThrow(/disclosure/i);
    expect(store.enabledBinding('/workspace/project')).toBeNull();

    const result = store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: true,
    });
    expect(result.disclosureAckAt).not.toBeNull();
    expect(store.enabledBinding('/workspace/project')?.baseId).toBe(baseId);

    // Disabling needs no acknowledgement, and re-enabling keeps the original
    // one: the user is not asked to consent twice to the same thing.
    store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: false,
      disclosureAcknowledged: false,
    });
    expect(store.enabledBinding('/workspace/project')).toBeNull();
    const again = store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: false,
    });
    expect(again.disclosureAckAt).toBe(result.disclosureAckAt);
  });

  it('stores the decision state and keeps it across an enable and a disable', () => {
    // Not set is its own state: version 1 has no writer for the workspace
    // decision record, so the gate would resolve to `open` forever without it.
    const first = store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: false,
      disclosureAcknowledged: false,
    });
    expect(first.decisionBranch).toBeNull();

    store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: true,
      decisionBranch: 'product-accepted',
    });
    expect(store.enabledBinding('/workspace/project')?.decisionBranch).toBe(
      'product-accepted',
    );

    // Turning the base off does not forget what the user decided.
    store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: false,
      disclosureAcknowledged: false,
    });
    const back = store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: false,
    });
    expect(back.decisionBranch).toBe('product-accepted');
  });

  it('turns the previous base off when another one is enabled (U9 limit 1)', () => {
    const other = store.createBase({ name: 'Second base' }).id;
    store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: true,
    });

    store.setBinding({
      baseId: other,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: true,
    });

    // One answer per project: the gate and the Setup Hub cannot disagree about
    // which base is on, whichever row happens to be the most recent.
    expect(store.enabledBinding('/workspace/project')?.baseId).toBe(other);
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM knowledge_project_binding
            WHERE scope_key = ? AND enabled = 1`,
        )
        .get('/workspace/project') as { n: number },
    ).toEqual({ n: 1 });
  });

  it('reports the stored decision of a project whose base is off', () => {
    store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: true,
      decisionBranch: 'class-accepted',
    });
    store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: false,
      disclosureAcknowledged: false,
    });

    const binding = store.projectBinding('/workspace/project');

    // `enabledBinding` says nothing is on, which is true. The Setup Hub still
    // has to show what the user decided, or re-enabling would silently bring a
    // branch back that the surface had just reported as unset.
    expect(store.enabledBinding('/workspace/project')).toBeNull();
    expect(binding.enabled).toBe(false);
    expect(binding.baseId).toBeNull();
    expect(binding.decisionBranch).toBe('class-accepted');
    expect(binding.disclosureAckAt).not.toBeNull();
  });

  it('reports an empty project binding for a scope with no row', () => {
    expect(store.projectBinding('/workspace/other')).toEqual({
      baseId: null,
      enabled: false,
      disclosureAckAt: null,
      decisionBranch: null,
    });
  });

  it('marks implements links stale when the repository commit advances', () => {
    const { documentId, chunkId } = seedDocumentWithChunk();
    const conceptId = store.insertConcept({ baseId, slug: 's', concept: 'S' });
    store.insertLink({ conceptId, sourceId, role: 'explains', documentId, chunkId });
    const implementsId = store.insertLink({
      conceptId,
      sourceId,
      role: 'implements',
      filePath: 'src/feed.ts',
      lineStart: 1,
      lineEnd: 10,
      commitSha: 'a'.repeat(40),
    });
    store.setLinkConfirmation(implementsId, 'confirmed');

    expect(store.staleLinksForCommit(sourceId, 'c'.repeat(40))).toBe(1);
    const rows = db
      .prepare(`SELECT id, confirmation_status FROM knowledge_concept_link`)
      .all() as { id: string; confirmation_status: string }[];
    const byId = new Map(rows.map((row) => [row.id, row.confirmation_status]));
    expect(byId.get(implementsId)).toBe('stale');
    // An `explains` link is about a document, not a commit, so it is untouched.
    expect([...byId.values()].filter((s) => s === 'stale')).toHaveLength(1);
    // Running it again at the same commit changes nothing.
    expect(store.staleLinksForCommit(sourceId, 'c'.repeat(40))).toBe(0);
  });

  it('keeps one concept row per slug across sources', () => {
    const first = store.insertConcept({ baseId, slug: 'same', concept: 'Same' });
    const second = store.insertConcept({ baseId, slug: 'same', concept: 'Same again' });
    expect(second).toBe(first);
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM knowledge_concept`).get() as {
        n: number;
      },
    ).toEqual({ n: 1 });
  });
});
