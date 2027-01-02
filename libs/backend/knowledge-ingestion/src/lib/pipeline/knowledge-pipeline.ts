/**
 * The local preparation pipeline (batch B5a).
 *
 * Two phases with ONE boundary between them, which is the whole design:
 *
 *   discover → extract → quality → dedup   [ REVIEW ]   chunk → classify → embed
 *
 * Everything left of the boundary is write-once and repeatable. Everything
 * right of it runs only for documents the user kept. The gate is enforced in
 * one place, {@link KnowledgePipeline.keptDocuments}, and the embed stage calls
 * no embedder at all for an excluded document — not "embeds and discards", not
 * "embeds into a quarantine". Criterion 3 is a hard stop, and the test for it
 * counts embedder calls.
 *
 * **Resume.** Every stage records its cursor in `knowledge_stage_cursor` before
 * returning. A run that is interrupted resumes at the stage after the last
 * committed one and, inside the embed stage, after the last committed rowid.
 * Re-running a completed stage is a no-op rather than a duplicate write, so
 * "interrupt and resume" and "run twice" are the same thing to the store.
 *
 * **U8.** Nothing here can reach the network: the only collaborators are the
 * file system, the store and a local embedder port.
 */
import {
  KNOWLEDGE_PIPELINE_STAGES,
  type KnowledgePipelineStage,
  type KnowledgeProgressTick,
  type IKnowledgeProgressSink,
} from '@ptah-extension/knowledge-contracts';
import type {
  KnowledgeDocumentRow,
  KnowledgeSourceRow,
  KnowledgeStore,
} from '../store/knowledge.store';
import { isImportedSourceRoot } from '../exchange/exchange-format';
import {
  extractHtml,
  extractMarkdown,
  extractRepositoryFile,
  parseFrontMatter,
  type ExtractedDocument,
} from './extractors';
import { judgeQuality, scanSecrets } from './quality-gate';
import {
  findDuplicates,
  preferContainerAsCanonical,
  type DedupInput,
} from './dedup';
import { chunkDocument, classifyPassage } from './chunker';
import { DerivedBudget } from './derived-limits';
import { redactPath, redactUrl } from './display-redaction';

/**
 * One file the walker found.
 *
 * It carries the path, not the content. A large repository holds more bytes
 * than the main process can keep, so the pipeline reads one file at a time
 * and lets each buffer go before it reads the next.
 */
export interface DiscoveredFile {
  /** Path relative to the source root, forward slashes. */
  readonly relativePath: string;
  /**
   * Reads the content of this one file. The caller does not keep the result.
   * `null`: the file is gone, or it grew above the size limit after the walk.
   * The reader has reported the second case, and the pipeline skips the file.
   * `FILE_UNSTABLE`: the file exists, but its name kept changing, so it could not
   * be read now. The pipeline keeps what it indexed for it, and the next run
   * reads it.
   */
  read(): Promise<Uint8Array | typeof FILE_UNSTABLE | null>;
}

/** The file exists, but it could not be read in a stable state. It is not a delete. */
export const FILE_UNSTABLE = 'unstable' as const;

/** Reads a source root. Injected so a spec needs no temporary directory. */
export interface KnowledgeSourceReader {
  /** Every ingestible file under the root, in a stable order. */
  walk(source: KnowledgeSourceRow): Promise<readonly DiscoveredFile[]>;
  /** `HEAD` of a repository source, or `null` for a document folder. */
  headCommit?(source: KnowledgeSourceRow): Promise<string | null>;
}

/**
 * The LOCAL embedder. Deliberately not `IEmbedder` from `persistence-sqlite`:
 * this port takes text and returns vectors and nothing else, so no hosted
 * provider can be passed where a local one is required (U8).
 */
export interface LocalKnowledgeEmbedder {
  embed(texts: readonly string[]): Promise<readonly Float32Array[]>;
}

/** Writes vectors for chunk rowids. The vector table belongs to the base. */
export interface KnowledgeVectorSink {
  write(
    rows: readonly { readonly rowid: number; readonly vector: Float32Array }[],
  ): Promise<void>;
}

export interface PipelineDeps {
  readonly store: KnowledgeStore;
  readonly reader: KnowledgeSourceReader;
  readonly embedder: LocalKnowledgeEmbedder;
  readonly vectors: KnowledgeVectorSink;
  readonly progress?: IKnowledgeProgressSink;
  readonly now?: () => number;
}

export interface PrepareOptions {
  /** Ignore the stage cursor and run every stage again. */
  readonly restart?: boolean;
  /** Checked between items; a cancelled run leaves the cursor intact. */
  readonly cancelled?: () => boolean;
  readonly runId?: string;
  /**
   * End the run after `classify` and wait for the user's review.
   *
   * `knowledge:prepareSource` sets it, because U4 requires a review-and-exclude
   * step and the review list shows per-document chunk counts, which exist only
   * once chunking has run. `knowledge:commitSource` leaves it unset, so the same
   * method resumes at the cursor and embeds what the user kept. A caller that
   * wants the whole pipeline in one go — the eval harness, a test fixture —
   * also leaves it unset.
   */
  readonly stopAtReview?: boolean;
  /**
   * The size limits of an import that has several sources. An imported source
   * that is prepared without one, at a commit, gets a budget of its own.
   */
  readonly derivedBudget?: DerivedBudget;
}

export interface PrepareOutcome {
  readonly runId: string;
  /** The last stage that committed. */
  readonly stage: KnowledgePipelineStage;
  readonly documentCount: number;
  readonly keptDocumentCount: number;
  readonly excludedDocumentCount: number;
  readonly chunkCount: number;
  readonly embeddedChunkCount: number;
  readonly cancelled: boolean;
}

/** Chunks written per embed batch. Small enough to resume cheaply. */
export const EMBED_BATCH_SIZE = 32;

/**
 * Characters embedded in one call. The model pads a batch to its longest
 * text, so a count alone does not bound memory: a batch with a few very long
 * chunks aborted the local worker. A single chunk may still pass this budget.
 */
export const EMBED_BATCH_MAX_CHARS = 24_000;

/** The stages a restart sends back to pending (see the restart block in `prepare`). */
const RESTART_RESET_STAGES = [
  'embed',
  'classify',
  'chunk',
  'dedup',
  'quality',
  'extract',
] as const satisfies readonly KnowledgePipelineStage[];

const MARKDOWN = /\.(md|markdown)$/i;
const HTML = /\.(html?|xhtml)$/i;

export class KnowledgePipeline {
  private readonly now: () => number;

  constructor(private readonly deps: PipelineDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Runs preparation up to and including the embed stage.
   *
   * Returns rather than throws on cancellation: a cancelled run is a normal
   * outcome with a resume point, not an error.
   */
  async prepare(
    sourceId: string,
    options: PrepareOptions = {},
  ): Promise<PrepareOutcome> {
    const runId = options.runId ?? `run-${this.now()}`;
    const source = this.deps.store.getSource(sourceId);
    if (!source) throw new Error(`unknown knowledge source ${sourceId}`);

    const cancelled = options.cancelled ?? (() => false);
    // Reassigned as each stage commits; the value it ends on is the resume
    // point a cancelled or failed run reports.
    let lastStage: KnowledgePipelineStage;
    const outcome = {
      documentCount: 0,
      keptDocumentCount: 0,
      excludedDocumentCount: 0,
      chunkCount: 0,
      embeddedChunkCount: 0,
    };

    this.deps.store.setSourceState(sourceId, 'running');

    try {
      if (options.restart) {
        // A restart redoes every local stage and the embedding, so no earlier
        // finish counts. Every cursor goes back to pending before anything
        // runs: a restart that
        // crashes before it commits `quality` or `dedup` must not leave the
        // old `done` there, or the next run would reuse the old extraction.
        for (const stage of RESTART_RESET_STAGES) {
          this.deps.store.setStageCursor({
            sourceId,
            stage,
            cursor: null,
            state: 'pending',
          });
        }
      }

      // -- phase 1: write-once extraction -----------------------------------
      if (this.shouldRun(sourceId, 'extract', options.restart)) {
        const extracted = await this.runExtraction(source, runId, cancelled);
        outcome.documentCount = extracted;
        if (cancelled()) {
          return this.cancelledOutcome(runId, 'quality', outcome);
        }
      } else {
        outcome.documentCount = this.deps.store.listDocuments(sourceId).length;
      }

      if (this.shouldRun(sourceId, 'dedup', options.restart)) {
        this.runDedup(source);
        this.commit(sourceId, 'dedup', outcome.documentCount);
      }
      lastStage = 'dedup';

      // -- the review boundary ----------------------------------------------
      // Nothing beyond this point runs for an excluded document.
      const kept = this.keptDocuments(source);
      const all = this.deps.store.listDocuments(sourceId);
      outcome.keptDocumentCount = kept.length;
      outcome.excludedDocumentCount = all.length - kept.length;

      // Excluding is RETROACTIVE. A document that was prepared before the user
      // excluded it already has chunks, and those chunks are in the FTS index,
      // so skipping it in phase 2 would leave its text searchable — the exact
      // thing criterion 3 forbids. The gate therefore also removes what an
      // earlier run stored. The vectors follow the chunks through the
      // `AFTER DELETE ON knowledge_chunk` trigger.
      const keptIds = new Set(kept.map((document) => document.id));
      for (const document of all) {
        if (!keptIds.has(document.id)) {
          this.deps.store.deleteChunksOfDocument(document.id);
        }
      }

      // -- phase 2: chunk, classify, embed ----------------------------------
      // A finished chunk stage covers only the documents that were kept when it
      // ran. The user can keep a rejected document, or lift an exclusion,
      // afterwards; such a document has no chunks yet and is chunked now, while
      // the documents that already have chunks are left alone.
      const chunked = this.deps.store.documentIdsWithChunks(sourceId);
      const toChunk = this.shouldRun(sourceId, 'chunk', options.restart)
        ? kept
        : kept.filter((document) => !chunked.has(document.id));
      this.runChunking(source, toChunk, runId, options.derivedBudget);
      outcome.chunkCount = this.deps.store.countChunks(sourceId);
      this.commit(sourceId, 'chunk', outcome.chunkCount);
      this.commit(sourceId, 'classify', outcome.chunkCount);
      lastStage = 'classify';
      if (cancelled()) return this.cancelledOutcome(runId, lastStage, outcome);

      // -- the review stop ---------------------------------------------------
      // Without this, a prepared source goes straight to `ready` and the
      // library pane — which offers Review only for a source in `review` —
      // never lets the user exclude anything. The stage cursor is already at
      // `classify`, so the commit that follows resumes here and embeds.
      if (options.stopAtReview) {
        this.deps.store.setSourceState(sourceId, 'review');
        this.publish({
          runId,
          sourceId,
          baseId: source.baseId,
          stage: 'review',
          done: outcome.keptDocumentCount,
          total: outcome.documentCount,
          current: null,
          at: this.now(),
        });
        return { runId, stage: 'review', cancelled: false, ...outcome };
      }

      outcome.embeddedChunkCount = await this.runEmbedding(
        source,
        runId,
        cancelled,
      );
      lastStage = 'embed';

      if (cancelled()) return this.cancelledOutcome(runId, lastStage, outcome);

      this.deps.store.setSourceState(sourceId, 'ready');
      return { runId, stage: lastStage, cancelled: false, ...outcome };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.store.setSourceState(sourceId, 'error', message);
      throw error;
    }
  }

  /**
   * The documents phase 2 may touch.
   *
   * A document is kept when its own verdict is `keep`, or when no verdict
   * exists AND the quality gate did not reject it. An absent verdict therefore
   * means "not reviewed yet", and a rejected document is excluded whether or
   * not anybody looked at it — a damaged capture must not be embedded because
   * the user never opened the review screen.
   */
  keptDocuments(source: KnowledgeSourceRow): readonly KnowledgeDocumentRow[] {
    return this.deps.store.listDocuments(source.id).filter((document) => {
      const decision = this.deps.store.effectiveDecision(
        source.id,
        document.id,
      );
      if (decision === 'exclude') return false;
      if (decision === 'keep') return true;
      return document.qualityStatus !== 'rejected';
    });
  }

  private shouldRun(
    sourceId: string,
    stage: KnowledgePipelineStage,
    restart?: boolean,
  ): boolean {
    if (restart) return true;
    const cursor = this.deps.store.getStageCursor(sourceId, stage);
    return cursor?.state !== 'done';
  }

  private commit(
    sourceId: string,
    stage: KnowledgePipelineStage,
    completed: number,
    cursor?: string | null,
  ): void {
    this.deps.store.setStageCursor({
      sourceId,
      stage,
      completed,
      total: completed,
      state: 'done',
      cursor: cursor ?? null,
    });
  }

  private publish(tick: KnowledgeProgressTick): void {
    // `current` is a file path shown in the UI, so it is a display form.
    this.deps.progress?.publish({
      ...tick,
      current: tick.current === null ? null : redactPath(tick.current),
    });
  }

  private cancelledOutcome(
    runId: string,
    stage: KnowledgePipelineStage,
    outcome: Omit<PrepareOutcome, 'runId' | 'stage' | 'cancelled'>,
  ): PrepareOutcome {
    // `review` is the honest state for an interrupted run: the work so far is
    // committed and the user can look at it.
    return { runId, stage, cancelled: true, ...outcome };
  }

  // -- stages --------------------------------------------------------------

  private async runExtraction(
    source: KnowledgeSourceRow,
    runId: string,
    cancelled: () => boolean,
  ): Promise<number> {
    const files = await this.deps.reader.walk(source);
    this.deps.store.setStageCursor({
      sourceId: source.id,
      stage: 'discover',
      completed: files.length,
      total: files.length,
      state: 'done',
    });

    let done = 0;
    // Files that were listed but are no longer readable: gone, or grown above
    // the size limit since the walk. They count as handled, so the cursor can
    // still finish, and they are not "seen", so an older copy is removed. An
    // unstable file is the exception: it exists, so its older copy is kept.
    let skipped = 0;
    const seen: string[] = [];
    const advance = (file: DiscoveredFile): void => {
      const handled = done + skipped;
      this.deps.store.setStageCursor({
        sourceId: source.id,
        stage: 'extract',
        cursor: file.relativePath,
        completed: handled,
        total: files.length,
        state: handled === files.length ? 'done' : 'running',
      });
      this.publish({
        runId,
        sourceId: source.id,
        baseId: source.baseId,
        stage: 'extract',
        done: handled,
        total: files.length,
        current: file.relativePath,
        at: this.now(),
      });
    };
    for (const file of files) {
      if (cancelled()) break;
      const bytes = await file.read();
      // A cancel that came during the read must not mark the last file done:
      // a resume would then skip the clean-up of removed documents.
      if (cancelled()) break;
      if (bytes === null || bytes === FILE_UNSTABLE) {
        // An unstable file still exists: its old copy and its review verdict stay.
        if (bytes === FILE_UNSTABLE) seen.push(file.relativePath);
        skipped += 1;
        advance(file);
        continue;
      }
      const extracted = this.extractOne(source, file, bytes);
      const secrets = scanSecrets(extracted.text);
      const verdict = judgeQuality(
        { ...extracted, text: secrets.text },
        secrets.redactedCount,
      );
      const sourceUrl = extracted.sourceUrl ?? source.sourceUrl;
      // The metadata reaches citations and the injected prompt just as the text
      // does. The path stays raw because it is the upsert key; it is redacted
      // wherever it is shown.
      const { document } = this.deps.store.upsertDocument({
        sourceId: source.id,
        relativePath: file.relativePath,
        title: scanSecrets(extracted.title).text,
        sourceUrl: sourceUrl === null ? null : redactUrl(sourceUrl),
        contentHash: extracted.contentHash,
        extractedText: secrets.text,
        language: 'en',
        origin: extracted.origin,
        docDate: extracted.docDate,
        docVersion:
          extracted.docVersion === null
            ? null
            : scanSecrets(extracted.docVersion).text,
        qualityStatus: verdict.status,
        qualityReason: verdict.message,
      });
      seen.push(document.relativePath);
      done += 1;
      advance(file);
    }

    if (!cancelled()) {
      // A file that disappeared from the source takes its chunks and links
      // with it; its review verdict goes too, through the cascade.
      this.deps.store.deleteDocumentsNotIn(source.id, seen);
      this.commit(source.id, 'quality', done);
    }
    return done;
  }

  private extractOne(
    source: KnowledgeSourceRow,
    file: DiscoveredFile,
    bytes: Uint8Array,
  ): ExtractedDocument {
    if (source.kind === 'local-repo') {
      return extractRepositoryFile(bytes, file.relativePath);
    }
    if (source.kind === 'html-folder' || HTML.test(file.relativePath)) {
      return extractHtml(bytes, file.relativePath);
    }
    if (MARKDOWN.test(file.relativePath)) {
      return extractMarkdown(bytes, file.relativePath);
    }
    return extractRepositoryFile(bytes, file.relativePath);
  }

  /** Flags duplicates. Never deletes: every duplicate keeps a valid citation. */
  private runDedup(source: KnowledgeSourceRow): void {
    const documents = this.deps.store
      .listDocuments(source.id)
      .filter((document) => document.qualityStatus !== 'rejected');
    const inputs: DedupInput[] = documents.map((document) => ({
      documentId: document.id,
      text: document.extractedText,
      relativePath: document.relativePath,
    }));
    const lengthById = new Map(
      documents.map((document) => [document.id, document.extractedText.length]),
    );
    const { duplicates } = findDuplicates(inputs);
    const resolved = preferContainerAsCanonical(
      duplicates,
      (id) => lengthById.get(id) ?? 0,
    );

    for (const verdict of resolved) {
      this.deps.store.markDedup({
        documentId: verdict.documentId,
        dedupGroupId: verdict.groupId,
        canonicalDocumentId: verdict.canonicalDocumentId,
        containmentRatio: verdict.kind === 'containment' ? verdict.ratio : null,
        qualityStatus: 'flagged',
        qualityReason:
          verdict.kind === 'exact'
            ? 'An identical document is already in this base. Both keep their citations.'
            : verdict.kind === 'containment'
              ? `Another document already contains ${Math.round(verdict.ratio * 100)}% of this one.`
              : `Another document is ${Math.round(verdict.ratio * 100)}% similar to this one.`,
      });
    }
  }

  /** Chunks and classifies the given kept documents, replacing old chunks. */
  private runChunking(
    source: KnowledgeSourceRow,
    documents: readonly KnowledgeDocumentRow[],
    runId: string,
    importBudget?: DerivedBudget,
  ): void {
    // A user's own folder has no budget: no limit refuses local material.
    const budget =
      importBudget ??
      (isImportedSourceRoot(source.rootPath) ? new DerivedBudget() : null);
    let done = 0;
    for (const document of documents) {
      const { data } = parseFrontMatter(document.extractedText);
      const drafts = chunkDocument(
        document.extractedText,
        budget?.forDocument(Buffer.byteLength(document.extractedText)),
      );
      // Replace, never append: a re-run of the chunk stage for the same
      // document must not double its chunks.
      this.deps.store.replaceChunksOfDocument(
        source.id,
        document.id,
        drafts.map((draft) => {
          const classification = classifyPassage(draft.text, data);
          return {
            documentId: document.id,
            sourceId: source.id,
            baseId: source.baseId,
            ord: draft.ord,
            sectionPath: draft.sectionPath,
            heading: draft.heading,
            anchor: draft.anchor,
            text: draft.text,
            tokenCount: draft.tokenCount,
            capability: classification.capability,
            binding: classification.binding,
            classes: classification.classes,
            vendors: classification.vendors,
            origin: document.origin,
            docDate: document.docDate,
            docVersion: document.docVersion,
            isSearchable: classification.isSearchable,
          };
        }),
      );
      done += 1;
      this.publish({
        runId,
        sourceId: source.id,
        baseId: source.baseId,
        stage: 'chunk',
        done,
        total: documents.length,
        current: document.relativePath,
        at: this.now(),
      });
    }
  }

  /**
   * Embeds the searchable chunks of the kept documents, resuming at the last
   * committed rowid.
   *
   * The rowid cursor is what makes a mid-embedding interrupt cheap: the next
   * run asks the store for searchable chunks after that rowid and writes only
   * those, so no vector is written twice and none is skipped. The cursor is only
   * valid while the chunks below it stay put; `replaceChunksOfDocument` lowers
   * it when it writes new chunks.
   */
  private async runEmbedding(
    source: KnowledgeSourceRow,
    runId: string,
    cancelled: () => boolean,
  ): Promise<number> {
    const cursor = this.deps.store.getStageCursor(source.id, 'embed');
    let afterRowid = cursor?.cursor ? Number(cursor.cursor) : 0;
    if (!Number.isFinite(afterRowid)) afterRowid = 0;
    let embedded = 0;

    for (;;) {
      if (cancelled()) break;
      const fetched = this.deps.store.searchableChunks(
        source.id,
        EMBED_BATCH_SIZE,
        afterRowid,
      );
      if (fetched.length === 0) break;
      const batch = withinCharBudget(fetched);

      const vectors = await this.deps.embedder.embed(
        batch.map((chunk) => chunk.text),
      );
      if (vectors.length !== batch.length) {
        throw new Error(
          `local embedder returned ${vectors.length} vectors for ${batch.length} chunks`,
        );
      }
      await this.deps.vectors.write(
        batch.map((chunk, index) => ({
          rowid: chunk.rowid,
          vector: vectors[index],
        })),
      );

      afterRowid = batch[batch.length - 1].rowid;
      embedded += batch.length;
      this.deps.store.setStageCursor({
        sourceId: source.id,
        stage: 'embed',
        cursor: String(afterRowid),
        completed: embedded,
        total: embedded,
        state: 'running',
      });
      this.publish({
        runId,
        sourceId: source.id,
        baseId: source.baseId,
        stage: 'embed',
        done: embedded,
        total: null,
        current: null,
        at: this.now(),
      });
    }

    if (!cancelled()) {
      this.deps.store.setStageCursor({
        sourceId: source.id,
        stage: 'embed',
        cursor: String(afterRowid),
        completed: embedded,
        total: embedded,
        state: 'done',
      });
    }
    return embedded;
  }
}

/** The longest prefix of `chunks` within the batch budget, never fewer than one. */
function withinCharBudget<T extends { readonly text: string }>(
  chunks: readonly T[],
): readonly T[] {
  let chars = 0;
  let count = 0;
  for (const chunk of chunks) {
    if (count > 0 && chars + chunk.text.length > EMBED_BATCH_MAX_CHARS) break;
    chars += chunk.text.length;
    count += 1;
  }
  return chunks.slice(0, count);
}

/** The stages, in order, for a caller that wants to show them. */
export const PIPELINE_STAGE_ORDER = KNOWLEDGE_PIPELINE_STAGES;
