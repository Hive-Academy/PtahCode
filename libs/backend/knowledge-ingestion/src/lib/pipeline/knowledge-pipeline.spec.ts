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
  EMBED_BATCH_MAX_CHARS,
  FILE_UNSTABLE,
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
const FILES: readonly SpecFile[] = [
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
      Buffer.from(
        '\n\nand the bytes above are not valid text at all, truly.\n',
      ),
    ]),
  },
];

/** A fixture file. The reader turns its bytes into a lazy `read()`. */
interface SpecFile {
  readonly relativePath: string;
  readonly bytes: Uint8Array;
}

class FakeReader implements KnowledgeSourceReader {
  files: readonly SpecFile[] = FILES;
  /** Paths in the order the pipeline asked for their content. */
  readonly reads: string[] = [];
  /** Paths that are gone, or too large, by the time the pipeline reads them. */
  readonly unreadable = new Set<string>();
  /** Paths that exist, but could not be read in a stable state. */
  readonly unstable = new Set<string>();
  async walk(): Promise<readonly DiscoveredFile[]> {
    return this.files.map((file) => ({
      relativePath: file.relativePath,
      read: async () => {
        this.reads.push(file.relativePath);
        if (this.unstable.has(file.relativePath)) return FILE_UNSTABLE;
        return this.unreadable.has(file.relativePath) ? null : file.bytes;
      },
    }));
  }
}

class RecordingEmbedder implements LocalKnowledgeEmbedder {
  readonly texts: string[] = [];
  readonly batches: number[] = [];
  readonly batchChars: number[] = [];
  failAfter: number | null = null;

  async embed(texts: readonly string[]): Promise<readonly Float32Array[]> {
    if (this.failAfter !== null && this.texts.length >= this.failAfter) {
      throw new Error('interrupted');
    }
    this.texts.push(...texts);
    this.batches.push(texts.length);
    this.batchChars.push(texts.reduce((sum, text) => sum + text.length, 0));
    return texts.map(() => Float32Array.from([0.1, 0.2, 0.3]));
  }
}

class RecordingVectorSink implements KnowledgeVectorSink {
  readonly rowids: number[] = [];

  /**
   * Keeps a table of the rowids that hold a vector, with the same
   * `AFTER DELETE` trigger the real index installs. Without it a reused rowid
   * would look embedded because its deleted predecessor was.
   */
  constructor(private readonly db: SqliteDatabase) {
    db.exec(`
      CREATE TABLE fake_vector (chunk_rowid INTEGER PRIMARY KEY);
      CREATE TRIGGER fake_vector_ad AFTER DELETE ON knowledge_chunk BEGIN
        DELETE FROM fake_vector WHERE chunk_rowid = old.rowid;
      END;
    `);
  }

  async write(
    rows: readonly { readonly rowid: number; readonly vector: Float32Array }[],
  ): Promise<void> {
    this.rowids.push(...rows.map((row) => row.rowid));
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO fake_vector(chunk_rowid) VALUES (?)`,
    );
    for (const row of rows) insert.run(row.rowid);
  }

  /** Searchable chunks with no vector. Must be empty once a source is ready. */
  missing(): string[] {
    return (
      this.db
        .prepare(
          `SELECT text FROM knowledge_chunk
            WHERE is_searchable = 1
              AND rowid NOT IN (SELECT chunk_rowid FROM fake_vector)`,
        )
        .all() as { text: string }[]
    ).map((row) => row.text);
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
    await new SqliteMigrationRunner(
      db,
      logger as never,
      undefined,
      root,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: false });

    store = new KnowledgeStore({ db });
    reader = new FakeReader();
    embedder = new RecordingEmbedder();
    vectors = new RecordingVectorSink(db);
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
      db.prepare(`SELECT text FROM knowledge_chunk ORDER BY rowid`).all() as {
        text: string;
      }[]
    ).map((row) => row.text);
  }

  // The model pads a batch to its longest text. A batch with several very long
  // chunks aborted the local worker, so the pipeline bounds the characters of
  // one embed call, not only its chunk count.
  it('bounds the characters of one embed call', async () => {
    const sentence = (part: number, line: number) =>
      `Part ${part} line ${line} explains how the feed handles case ${part * 7 + line} for a client.`;
    const section = (part: number) =>
      `## Part ${part}\n\n${Array.from({ length: 30 }, (_, line) => sentence(part, line)).join(' ')}\n`;
    reader.files = [
      {
        relativePath: 'long.md',
        bytes: Buffer.from(
          '# Long\n\n' +
            Array.from({ length: 40 }, (_, index) => section(index)).join('\n'),
        ),
      },
    ];
    await pipeline.prepare(sourceId);
    expect(embedder.batches.length).toBeGreaterThan(1);
    for (const chars of embedder.batchChars) {
      expect(chars).toBeLessThanOrEqual(EMBED_BATCH_MAX_CHARS);
    }
    expect(vectors.missing()).toEqual([]);
  });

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
    // `knowledge:progress` ties a tick to the run `prepare` returned.
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.every((tick) => tick.runId === outcome.runId)).toBe(true);
  });

  it('reads one file at a time, in walk order, and none after a cancel', async () => {
    // The walk returns paths. The content is read when the pipeline reaches the
    // file, so a large repository is never held in memory as a whole.
    await pipeline.prepare(sourceId, { stopAtReview: true });
    expect(reader.reads).toEqual(FILES.map((file) => file.relativePath));

    reader.reads.length = 0;
    await pipeline.prepare(sourceId, {
      restart: true,
      stopAtReview: true,
      cancelled: () => reader.reads.length >= 1,
    });
    expect(reader.reads).toEqual([FILES[0].relativePath]);
  });

  it('does not mark extraction done when a cancel comes during the last read', async () => {
    // A resume would skip a finished extraction and never remove a document
    // whose file is gone.
    const outcome = await pipeline.prepare(sourceId, {
      stopAtReview: true,
      cancelled: () => reader.reads.length >= FILES.length,
    });

    expect(outcome.cancelled).toBe(true);
    expect(store.getStageCursor(sourceId, 'extract')?.state).not.toBe('done');
    expect(store.listDocuments(sourceId)).toHaveLength(FILES.length - 1);
  });

  it('skips a file that is not readable any more, and removes its older copy', async () => {
    await pipeline.prepare(sourceId, { stopAtReview: true });
    expect(store.listDocuments(sourceId)).toHaveLength(FILES.length);

    reader.unreadable.add('keep-two.md');
    await pipeline.prepare(sourceId, { restart: true, stopAtReview: true });

    expect(
      store.listDocuments(sourceId).map((document) => document.relativePath),
    ).not.toContain('keep-two.md');
    expect(store.getStageCursor(sourceId, 'extract')).toMatchObject({
      state: 'done',
      completed: FILES.length,
      total: FILES.length,
    });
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

  it('a restart that crashes before extraction finishes leaves no stage marked done', async () => {
    await pipeline.prepare(sourceId);
    expect(store.getStageCursor(sourceId, 'dedup')?.state).toBe('done');

    const crash = jest
      .spyOn(reader, 'walk')
      .mockRejectedValueOnce(new Error('crash while reading the folder'));
    await expect(pipeline.prepare(sourceId, { restart: true })).rejects.toThrow(
      'crash while reading the folder',
    );
    crash.mockRestore();

    for (const stage of [
      'extract',
      'quality',
      'dedup',
      'chunk',
      'embed',
    ] as const) {
      expect(store.getStageCursor(sourceId, stage)?.state).toBe('pending');
    }
    expect(store.getSource(sourceId)?.syncState).toBe('error');

    // The next run extracts again instead of reusing the old extraction.
    const rewalk = jest.spyOn(reader, 'walk');
    await pipeline.prepare(sourceId);
    expect(rewalk).toHaveBeenCalled();
    expect(store.getStageCursor(sourceId, 'dedup')?.state).toBe('done');
    rewalk.mockRestore();
  });

  it('counts excluded documents by the same rule the commit applies', async () => {
    await pipeline.prepare(sourceId, { stopAtReview: true });
    const total = store.listDocuments(sourceId).length;
    const agrees = () =>
      expect(store.countExcludedDocuments(sourceId)).toBe(
        total - pipeline.keptDocuments(store.getSource(sourceId)!).length,
      );

    // No verdict: only the damaged document (rejected by the gate) is out.
    expect(store.countExcludedDocuments(sourceId)).toBe(1);
    agrees();

    const own = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'exclude-me.md');
    store.setReviewDecision({
      sourceId,
      documentId: own?.id,
      decision: 'exclude',
    });
    expect(store.countExcludedDocuments(sourceId)).toBe(2);
    agrees();

    // A source-wide keep rescues the rejected one, and the own verdict wins.
    store.setReviewDecision({ sourceId, decision: 'keep' });
    expect(store.countExcludedDocuments(sourceId)).toBe(1);
    agrees();

    store.setReviewDecision({ sourceId, decision: 'exclude' });
    expect(store.countExcludedDocuments(sourceId)).toBe(total);
    agrees();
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
        .prepare(
          `SELECT COUNT(*) AS n FROM knowledge_chunk WHERE document_id = ?`,
        )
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
      embedder.texts.some((text) =>
        text.includes('the user does not want in the base'),
      ),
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

  function documentAt(relativePath: string) {
    const document = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === relativePath);
    if (!document) throw new Error(`no document ${relativePath}`);
    return document;
  }

  function decide(relativePath: string, decision: 'keep' | 'exclude'): void {
    store.setReviewDecision({
      sourceId,
      documentId: documentAt(relativePath).id,
      decision,
    });
  }

  function chunkIdsOf(relativePath: string): string[] {
    return (
      db
        .prepare(
          `SELECT id FROM knowledge_chunk WHERE document_id = ? ORDER BY ord`,
        )
        .all(documentAt(relativePath).id) as { id: string }[]
    ).map((row) => row.id);
  }

  it('chunks and embeds a rejected document the user keeps, on commit', async () => {
    await pipeline.prepare(sourceId, { stopAtReview: true });
    const untouched = chunkIdsOf('keep-one.md');
    expect(chunkIdsOf('damaged.md')).toEqual([]);

    decide('damaged.md', 'keep');
    const outcome = await pipeline.prepare(sourceId);

    expect(outcome.keptDocumentCount).toBe(4);
    expect(chunkIdsOf('damaged.md').length).toBeGreaterThan(0);
    expect(outcome.chunkCount).toBe(chunkTexts().length);
    expect(vectors.missing()).toEqual([]);
    // The documents that already had chunks were not rewritten.
    expect(chunkIdsOf('keep-one.md')).toEqual(untouched);
  });

  it('restores a document whose exclusion is lifted, on commit', async () => {
    await pipeline.prepare(sourceId, { stopAtReview: true });
    decide('keep-two.md', 'exclude');
    await pipeline.prepare(sourceId);
    expect(chunkIdsOf('keep-two.md')).toEqual([]);

    embedder.texts.length = 0;
    decide('keep-two.md', 'keep');
    const outcome = await pipeline.prepare(sourceId);

    const restored = chunkIdsOf('keep-two.md');
    expect(restored.length).toBeGreaterThan(0);
    expect(vectors.missing()).toEqual([]);
    // Only the restored document is embedded; the others keep their vectors.
    expect(outcome.embeddedChunkCount).toBe(restored.length);
    expect(embedder.texts.every((t) => t.includes('Ranking fuses'))).toBe(true);
  });

  it('embeds a chunk that reuses the rowid of a deleted one', async () => {
    reader.files = [FILES[0]];
    await pipeline.prepare(sourceId);
    const firstRowids = [...vectors.rowids];
    vectors.rowids.length = 0;

    const outcome = await pipeline.prepare(sourceId, { restart: true });

    // The rowids really are reused, which is what makes the cursor unsafe.
    expect(vectors.rowids).toEqual(firstRowids);
    expect(outcome.embeddedChunkCount).toBe(firstRowids.length);
    expect(vectors.missing()).toEqual([]);
  });

  it('embeds every chunk when one of two documents changed', async () => {
    reader.files = [FILES[0], FILES[1]];
    await pipeline.prepare(sourceId);

    reader.files = [
      FILES[0],
      {
        relativePath: 'keep-two.md',
        bytes: Buffer.from(
          '# Keep two\n\nThe ranker now fuses three scores instead of two, which is a ' +
            'different claim from the one this document carried before.\n',
        ),
      },
    ];
    const outcome = await pipeline.prepare(sourceId, { restart: true });

    expect(outcome.embeddedChunkCount).toBeGreaterThan(0);
    expect(vectors.missing()).toEqual([]);
  });

  it('embeds a reused rowid without a restart', async () => {
    // The highest rowids are freed by an exclusion and taken again by the
    // document that comes back, so they sit at the cursor of the first run.
    reader.files = [FILES[0], FILES[1]];
    await pipeline.prepare(sourceId);
    const last = Math.max(...vectors.rowids);
    decide('keep-two.md', 'exclude');
    await pipeline.prepare(sourceId);
    decide('keep-two.md', 'keep');
    vectors.rowids.length = 0;

    await pipeline.prepare(sourceId);

    expect(vectors.rowids).toEqual([last]);
    expect(vectors.missing()).toEqual([]);
  });

  it('stores no credential from a title, a version or a URL', async () => {
    // Joined at runtime so a secret scanner does not flag this file.
    const token = ['sk', 'ant', 'api03', 'FAKE0000000000000000'].join('-');
    const prose =
      'The feed endpoint returns at most fifty entries per page, and never a partial page.\n';
    const relativePath = `${token}.md`;
    reader.files = [
      {
        relativePath,
        bytes: Buffer.from(
          `---\nversion: ${token}\nurl: https://user:opaque-pass@docs.example.com/${token}/page?sig=opaque-value#opaque-fragment\n---\n\n# Deploy ${token}\n\n${prose}`,
        ),
      },
      {
        relativePath: 'page.html',
        bytes: Buffer.from(
          `<html><head><title>Admin ${token}</title></head><body><p>${prose}</p></body></html>`,
        ),
      },
      {
        relativePath: 'plain.md',
        bytes: Buffer.from(
          `---\nversion: 2.1.0\nurl: https://docs.example.com/Guides/v2/getting-started-with-the-widget-feed\n---\n\n# Paging the feed\n\nAn event needs a subject, a kind and a timestamp in milliseconds.\n`,
        ),
      },
    ];
    await pipeline.prepare(sourceId);

    // The path is the upsert key, so it stays raw and the lookup still works.
    const markdown = documentAt(relativePath);
    expect(markdown.title).toBe('Deploy [REDACTED]');
    expect(markdown.sourceUrl).toBe('https://docs.example.com/[REDACTED]/page');
    expect(markdown.docVersion).toBe('[REDACTED]');
    expect(documentAt('page.html').title).toBe('Admin [REDACTED]');
    expect(JSON.stringify(ticks)).not.toContain(token);

    expect(documentAt('plain.md')).toMatchObject({
      title: 'Paging the feed',
      sourceUrl:
        'https://docs.example.com/Guides/v2/getting-started-with-the-widget-feed',
      docVersion: '2.1.0',
    });
  });

  it('re-running the whole pipeline does not duplicate chunks or documents', async () => {
    await pipeline.prepare(sourceId);
    const firstChunks = chunkTexts();
    const firstDocuments = store.listDocuments(sourceId).map((d) => d.id);

    await pipeline.prepare(sourceId, { restart: true });
    expect(chunkTexts()).toEqual(firstChunks);
    // The ids are stable too, so review verdicts and citations survive.
    expect(store.listDocuments(sourceId).map((d) => d.id)).toEqual(
      firstDocuments,
    );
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
        .prepare(
          `SELECT COUNT(*) AS n FROM knowledge_chunk WHERE document_id = ?`,
        )
        .get(removed?.id) as { n: number },
    ).toEqual({ n: 0 });
  });

  it('keeps the document and its verdict of a file that could not be read stably', async () => {
    await pipeline.prepare(sourceId);
    const before = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'keep-two.md');
    reader.unstable.add('keep-two.md');

    await pipeline.prepare(sourceId, { restart: true });
    const after = store
      .listDocuments(sourceId)
      .find((d) => d.relativePath === 'keep-two.md');
    expect(after?.id).toBe(before?.id);
    expect(store.getDocument(before?.id ?? '')).not.toBeNull();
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
    const canonical = documents.find(
      (d) => d.id === flagged[0].canonicalDocumentId,
    );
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
    await new SqliteMigrationRunner(
      db,
      logger as never,
      undefined,
      root,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: false });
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
    store.insertLink({
      conceptId,
      sourceId,
      role: 'explains',
      documentId,
      chunkId,
    });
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
    store.setReviewDecision({
      sourceId,
      decision: 'exclude',
      reason: 'changed mind',
    });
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

  it('carries the project decision to a different base, but not the acknowledgement', () => {
    const scopeKey = '/workspace/project';
    const other = store.createBase({ name: 'Second base' }).id;
    const first = store.setBinding({
      baseId,
      scopeKey,
      enabled: true,
      disclosureAcknowledged: true,
      decisionBranch: 'product-accepted',
    });

    // The acknowledgement is per base: the second base needs its own.
    expect(() =>
      store.setBinding({
        baseId: other,
        scopeKey,
        enabled: true,
        disclosureAcknowledged: false,
      }),
    ).toThrow(/disclosure/i);

    const second = store.setBinding({
      baseId: other,
      scopeKey,
      enabled: true,
      disclosureAcknowledged: true,
    });

    // The decision describes the project, so it follows the project.
    expect(second.decisionBranch).toBe('product-accepted');
    expect(store.enabledBinding(scopeKey)?.baseId).toBe(other);
    expect(store.enabledBinding(scopeKey)?.decisionBranch).toBe(
      'product-accepted',
    );
    expect(store.projectBinding(scopeKey).decisionBranch).toBe(
      'product-accepted',
    );
    expect(second.disclosureAckAt).not.toBeNull();
    expect(first.disclosureAckAt).not.toBeNull();
  });

  it('carries the project decision to a different base after the first one was turned off', () => {
    const scopeKey = '/workspace/project';
    const other = store.createBase({ name: 'Second base' }).id;
    store.setBinding({
      baseId,
      scopeKey,
      enabled: true,
      disclosureAcknowledged: true,
      decisionBranch: 'class-accepted',
    });
    store.setBinding({
      baseId,
      scopeKey,
      enabled: false,
      disclosureAcknowledged: false,
    });

    const result = store.setBinding({
      baseId: other,
      scopeKey,
      enabled: true,
      disclosureAcknowledged: true,
    });

    expect(result.decisionBranch).toBe('class-accepted');
    expect(store.enabledBinding(scopeKey)?.decisionBranch).toBe(
      'class-accepted',
    );
  });

  it('does not carry a decision from another project', () => {
    store.setBinding({
      baseId,
      scopeKey: '/workspace/project',
      enabled: true,
      disclosureAcknowledged: true,
      decisionBranch: 'product-accepted',
    });

    const result = store.setBinding({
      baseId,
      scopeKey: '/workspace/other',
      enabled: true,
      disclosureAcknowledged: true,
    });

    expect(result.decisionBranch).toBeNull();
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
    store.insertLink({
      conceptId,
      sourceId,
      role: 'explains',
      documentId,
      chunkId,
    });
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
    const first = store.insertConcept({
      baseId,
      slug: 'same',
      concept: 'Same',
    });
    const second = store.insertConcept({
      baseId,
      slug: 'same',
      concept: 'Same again',
    });
    expect(second).toBe(first);
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM knowledge_concept`).get() as {
        n: number;
      },
    ).toEqual({ n: 1 });
  });
});
