/**
 * Turns an exchange file into a NEW knowledge base that waits for review.
 *
 * The file is never trusted as reviewed. Its text goes through this machine's
 * own secret scan, quality gate, dedup, chunker and classifier, and the run
 * stops at the review step. Nothing is embedded, no link is confirmed and no
 * project gets the base until the user acts.
 */
import { setImmediate as yieldToHost } from 'node:timers/promises';
import type {
  KnowledgeOrigin,
  KnowledgePipelineStage,
} from '@ptah-extension/knowledge-contracts';
import { DerivedBudget } from '../pipeline/derived-limits';
import { sha256 } from '../pipeline/extractors';
import type { KnowledgePipeline } from '../pipeline/knowledge-pipeline';
import { judgeQuality } from '../pipeline/quality-gate';
import type { KnowledgeStore } from '../store/knowledge.store';
import {
  IMPORTED_SOURCE_ROOT_PREFIX,
  type ExportedConcept,
  type ExportedDocument,
  type ExportedLink,
  type ExportedSource,
  type KnowledgeExportFile,
} from './exchange-format';
import { ExchangeRedactor, uniqueName } from './exchange-redaction';

export interface KnowledgeImportDeps {
  readonly store: KnowledgeStore;
  readonly pipeline: Pick<KnowledgePipeline, 'prepare'>;
  /** Called with each new source, before the import yields for the first time. */
  readonly onSourceAdded?: (sourceId: string) => void;
}

export interface KnowledgeImportResult {
  readonly baseId: string;
  readonly sourceCount: number;
  readonly documentCount: number;
  /** Links whose target does not exist in the new base. */
  readonly droppedLinkCount: number;
  /** `true` when the name was taken and a suffix was added. */
  readonly renamed: boolean;
}

/** Marked done by the import, so the pipeline never asks its reader for files. */
const IMPORTED_STAGES = [
  'discover',
  'extract',
  'quality',
] as const satisfies readonly KnowledgePipelineStage[];

/**
 * The origin of every imported document. The file states its sender's view: a
 * text the sender wrote is not `user-authored` for the user who imports it.
 */
const IMPORTED_ORIGIN: KnowledgeOrigin = 'third-party';

/**
 * Part of the name until the import ends. If the app exits before that, no code
 * runs to remove the half-written base, so its name has to say what it is.
 */
const UNFINISHED_SUFFIX = ' (import not finished)';

/** Documents prepared before the main process gets a turn. */
const DOCUMENTS_PER_TURN = 20;

type DocumentWrite = Omit<
  Parameters<KnowledgeStore['upsertDocument']>[0],
  'sourceId'
>;

interface PreparedDocument {
  readonly ref: string;
  readonly write: DocumentWrite;
  readonly reason: string | null;
}

/** Where the refs of one file source ended up in the new base. */
interface ImportedSource {
  readonly sourceId: string;
  readonly documentIds: ReadonlyMap<string, string>;
}

/**
 * The passages of one document by anchor, by anchor and digest, and by both
 * with the ordinal. `null` marks a key that more than one passage has.
 */
type PassageIndex = ReadonlyMap<string, string | null>;

function indexPassages(
  passages: ReturnType<KnowledgeStore['listPassages']>,
): PassageIndex {
  const index = new Map<string, string | null>();
  for (const { id, ord, anchor, text } of passages) {
    const digest = sha256(text);
    for (const key of [
      anchor,
      `${anchor}\n${digest}`,
      `${anchor}\n${digest}\n${ord}`,
    ]) {
      index.set(key, index.has(key) ? null : id);
    }
  }
  return index;
}

/**
 * The passage a link means, or `null`. The digest decides, and the ordinal only
 * between equal texts. A text that this machine redacted differently has
 * another digest; then, as without a `passage`, only a unique anchor resolves.
 */
function findPassage(
  index: PassageIndex,
  { anchor, passage }: Extract<ExportedLink, { role: 'explains' }>,
): string | null {
  if (passage) {
    const text = `${anchor}\n${passage.digest}`;
    const exact = index.get(`${text}\n${passage.ordinal}`) ?? index.get(text);
    if (exact !== undefined) return exact;
  }
  return index.get(anchor) ?? null;
}

function availableName(
  store: KnowledgeStore,
  wanted: string,
): { readonly name: string; readonly renamed: boolean } {
  const taken = new Set(store.listBases().map((base) => base.name));
  if (!taken.has(wanted)) return { name: wanted, renamed: false };
  let name = `${wanted} (imported)`;
  for (let n = 2; taken.has(name); n += 1) name = `${wanted} (imported ${n})`;
  return { name, renamed: true };
}

class BaseImporter {
  private readonly imported = new Map<string, ImportedSource>();
  private readonly derivedBudget = new DerivedBudget();
  private readonly passages = new Map<string, PassageIndex>();

  constructor(
    private readonly deps: KnowledgeImportDeps,
    private readonly redact: ExchangeRedactor,
    private readonly baseId: string,
  ) {}

  async source(source: ExportedSource, position: number): Promise<void> {
    const { store, pipeline } = this.deps;
    const sourceId = store.addSource({
      baseId: this.baseId,
      kind: source.kind,
      title: this.redact.text(source.title),
      rootPath: `${IMPORTED_SOURCE_ROOT_PREFIX}${this.baseId}:${position}`,
      sourceUrl: this.redact.url(source.sourceUrl),
      capturedDate: source.capturedDate,
      revision:
        source.revision === null ? null : this.redact.revision(source.revision),
    }).id;
    this.deps.onSourceAdded?.(sourceId);
    const documents = await this.prepareDocuments(source.documents);
    const documentIds = new Map<string, string>();
    store.inTransaction(() => {
      for (const document of documents) {
        documentIds.set(document.ref, this.writeDocument(sourceId, document));
      }
      for (const stage of IMPORTED_STAGES) {
        store.setStageCursor({
          sourceId,
          stage,
          completed: documents.length,
          total: documents.length,
          state: 'done',
        });
      }
    });
    this.imported.set(source.ref, { sourceId, documentIds });
    await pipeline.prepare(sourceId, {
      stopAtReview: true,
      derivedBudget: this.derivedBudget,
    });
  }

  private async prepareDocuments(
    documents: readonly ExportedDocument[],
  ): Promise<readonly PreparedDocument[]> {
    const paths = new Map<string, number>();
    const prepared: PreparedDocument[] = [];
    for (const document of documents) {
      prepared.push(this.prepareDocument(document, paths));
      if (prepared.length % DOCUMENTS_PER_TURN === 0) await yieldToHost();
    }
    return prepared;
  }

  private prepareDocument(
    document: ExportedDocument,
    paths: Map<string, number>,
  ): PreparedDocument {
    const scanned = this.redact.body(document.text);
    const contentHash = sha256(scanned.text);
    const title = this.redact.text(document.title);
    const sourceUrl = this.redact.url(document.sourceUrl);
    const docVersion = this.redact.nullableText(document.docVersion);
    const verdict = judgeQuality(
      {
        text: scanned.text,
        title,
        contentHash,
        sourceUrl,
        docDate: document.docDate,
        docVersion,
        origin: IMPORTED_ORIGIN,
        hadInvalidBytes: false,
        hadUnterminatedFence: false,
        removedControlCharacters: scanned.removedControlCharacters,
      },
      scanned.redactedCount,
    );
    return {
      ref: document.ref,
      reason: this.redact.prose(document.review.reason),
      write: {
        relativePath: uniqueName(
          this.redact.relativePath(document.relativePath),
          paths,
        ),
        title,
        sourceUrl,
        contentHash,
        extractedText: scanned.text,
        language: 'en',
        origin: IMPORTED_ORIGIN,
        docDate: document.docDate,
        docVersion,
        qualityStatus: verdict.status,
        qualityReason: verdict.message,
      },
    };
  }

  private writeDocument(sourceId: string, prepared: PreparedDocument): string {
    const { store } = this.deps;
    const { document } = store.upsertDocument({ sourceId, ...prepared.write });
    // The sender's `keep` must not lift a rejection by the local quality gate.
    if (document.qualityStatus !== 'rejected') {
      store.setReviewDecision({
        sourceId,
        documentId: document.id,
        decision: 'keep',
        reason: prepared.reason,
        decidedBy: 'import',
      });
    }
    return document.id;
  }

  /** Writes the concepts and returns how many links did not resolve. */
  concepts(concepts: readonly ExportedConcept[]): number {
    const slugs = new Map<string, number>();
    let dropped = 0;
    this.deps.store.inTransaction(() => {
      for (const concept of concepts) dropped += this.concept(concept, slugs);
    });
    return dropped;
  }

  private concept(
    concept: ExportedConcept,
    slugs: Map<string, number>,
  ): number {
    const { store } = this.deps;
    const links = concept.links.flatMap((link) => this.resolve(link) ?? []);
    // The store removes a concept that lost its last link, so one that never
    // had a link is not written.
    if (links.length > 0) {
      const conceptId = store.insertConcept({
        baseId: this.baseId,
        slug: uniqueName(this.redact.text(concept.slug), slugs),
        concept: this.redact.text(concept.concept),
        capability: this.redact.text(concept.capability),
        binding: concept.binding,
        whenNotToUse: this.redact.prose(concept.whenNotToUse),
        agreement: concept.agreement,
        agreementNote: this.redact.prose(concept.agreementNote),
      });
      // No confirmation status is passed: every link starts `pending`.
      for (const link of links) store.insertLink({ conceptId, ...link });
    }
    return concept.links.length - links.length;
  }

  private resolve(
    link: ExportedLink,
  ): Omit<Parameters<KnowledgeStore['insertLink']>[0], 'conceptId'> | null {
    const source = this.imported.get(link.sourceRef);
    if (!source) return null;
    const { sourceId } = source;
    const conditions = this.redact.prose(link.conditions);
    if (link.role === 'implements') {
      return {
        role: link.role,
        sourceId,
        filePath: this.redact.relativePath(link.filePath),
        lineStart: link.lineStart,
        lineEnd: link.lineEnd,
        commitSha: this.redact.revision(link.commitSha),
        codeLanguage: this.redact.nullableText(link.codeLanguage) ?? undefined,
        conditions,
      };
    }
    const documentId = source.documentIds.get(link.documentRef);
    if (documentId === undefined) return null;
    const chunkId = findPassage(this.passagesOf(documentId), link);
    if (chunkId === null) return null;
    return { role: link.role, sourceId, documentId, chunkId, conditions };
  }

  private passagesOf(documentId: string): PassageIndex {
    const known = this.passages.get(documentId);
    if (known) return known;
    const index = indexPassages(this.deps.store.listPassages(documentId));
    this.passages.set(documentId, index);
    return index;
  }
}

/**
 * Imports a file that {@link parseKnowledgeExport} accepted.
 *
 * `file.memories` is ignored; the caller passes it to the library that owns it.
 *
 * Always creates a new base. A failure after that point removes the new base
 * again, so the user never finds half of an import.
 */
export async function importKnowledgeExport(
  deps: KnowledgeImportDeps,
  file: KnowledgeExportFile,
): Promise<KnowledgeImportResult> {
  const { store } = deps;
  const redact = new ExchangeRedactor();
  const wantedName = redact.text(file.base.name);
  const baseId = store.createBase({
    name: availableName(store, wantedName + UNFINISHED_SUFFIX).name,
    description: redact.prose(file.base.description) ?? undefined,
  }).id;
  try {
    const importer = new BaseImporter(deps, redact, baseId);
    for (const [index, source] of file.base.sources.entries()) {
      await importer.source(source, index + 1);
    }
    const droppedLinkCount = importer.concepts(file.base.concepts);
    const { name, renamed } = availableName(store, wantedName);
    store.renameBase(baseId, name);
    return {
      baseId,
      sourceCount: file.base.sources.length,
      documentCount: file.base.sources.reduce(
        (total, source) => total + source.documents.length,
        0,
      ),
      droppedLinkCount,
      renamed,
    };
  } catch (error) {
    try {
      store.deleteBase(baseId);
    } catch {
      // The import error is the one to report. The base keeps its visible
      // "(import not finished)" name, so the user can tell what is left.
    }
    throw error;
  }
}
