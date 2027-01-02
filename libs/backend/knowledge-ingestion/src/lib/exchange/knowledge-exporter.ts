/**
 * Writes one knowledge base as an exchange file.
 *
 * Only what the user reviewed AND stored leaves the machine: sources in state
 * `ready`, their kept documents, and links the user confirmed. Database ids are
 * replaced with file-local refs, because a ULID carries a timestamp.
 */
import { chunkDocument, headingAnchor } from '../pipeline/chunker';
import { DERIVED_LIMITS, DerivedBudget } from '../pipeline/derived-limits';
import { sha256 } from '../pipeline/extractors';
import type {
  KnowledgeConceptRow,
  KnowledgeDocumentRow,
  KnowledgeLinkRow,
  KnowledgeSourceRow,
  KnowledgeStore,
} from '../store/knowledge.store';
import {
  EXCHANGE_LIMITS,
  KNOWLEDGE_EXCHANGE_FORMAT,
  KNOWLEDGE_EXCHANGE_VERSION,
  KnowledgeExchangeError,
  MAX_EXCHANGE_FILE_BYTES,
  calendarDateOrNull,
  digestOfContent,
  exchangeLinkSchema,
  isSafeRelativePath,
  validateExchangeFile,
  type ExportedBase,
  type ExportedConcept,
  type ExportedDocument,
  type ExportedLink,
  type ExportedSource,
} from './exchange-format';
import { ExchangeRedactor, uniqueName } from './exchange-redaction';

export interface KnowledgeExportOptions {
  /** More local folders to remove from the text. The home folder always is. */
  readonly extraLocalRoots?: readonly string[];
  readonly now?: () => Date;
  /**
   * Written as the `memories` section, as it is. The caller redacts it: this
   * library does not know its shape.
   */
  readonly memoriesSection?: unknown;
}

export interface KnowledgeExportResult {
  readonly json: string;
  readonly byteSize: number;
  readonly sourceCount: number;
  readonly documentCount: number;
}

/** Below the label cap, so a suffix for a repeated slug still fits. */
const SLUG_LENGTH = EXCHANGE_LIMITS.label - 20;

const INVALID_EXPORT_MESSAGE =
  'The knowledge base could not be exported because it holds invalid data.';

/** Maps database ids to file-local refs. */
interface ExportedRefs {
  readonly sources: Map<string, string>;
  readonly documents: Map<string, string>;
}

/** The rule of `KnowledgePipeline.keptDocuments`. */
function isKept(
  store: KnowledgeStore,
  document: KnowledgeDocumentRow,
): boolean {
  const decision = store.effectiveDecision(document.sourceId, document.id);
  return decision === null
    ? document.qualityStatus !== 'rejected'
    : decision === 'keep';
}

function limitError(count: number, limit: number, what: string): void {
  if (count <= limit) return;
  throw new KnowledgeExchangeError(
    'too-large',
    `This knowledge base has more than ${limit} ${what}, which is the limit for one file.`,
  );
}

class BaseExporter {
  private readonly refs: ExportedRefs = {
    sources: new Map(),
    documents: new Map(),
  };
  private textBytes = 0;
  /** One for the whole file, as the import has one for all its sources. */
  private readonly derivedBudget = new DerivedBudget();

  constructor(
    private readonly store: KnowledgeStore,
    private readonly redact: ExchangeRedactor,
  ) {}

  sources(rows: readonly KnowledgeSourceRow[]): ExportedSource[] {
    const exported: ExportedSource[] = [];
    for (const row of rows) {
      if (row.syncState !== 'ready') continue;
      const ref = `s${exported.length + 1}`;
      const documents = this.documents(row);
      if (documents.length === 0) continue;
      this.refs.sources.set(row.id, ref);
      exported.push({
        ref,
        kind: row.kind,
        title: this.redact.text(row.title),
        sourceUrl: this.redact.url(row.sourceUrl),
        capturedDate: row.capturedDate,
        revision:
          row.revision === null ? null : this.redact.revision(row.revision),
        documents,
      });
      limitError(exported.length, EXCHANGE_LIMITS.sources, 'sources');
    }
    return exported;
  }

  private documents(source: KnowledgeSourceRow): ExportedDocument[] {
    const paths = new Map<string, number>();
    const kept = this.store
      .listDocuments(source.id)
      .filter((document) => isKept(this.store, document));
    const sectionCounts = this.store.documentChunkCounts(source.id);
    return kept.map((row, index) => {
      // The import refuses a document with more sections than this, so a file
      // that holds one could be written but never read.
      const sections = sectionCounts.get(row.id) ?? 0;
      if (sections > DERIVED_LIMITS.chunksPerDocument) {
        throw new KnowledgeExchangeError(
          'too-large',
          `One document of this knowledge base has ${sections} sections, and a ` +
            `file can hold at most ${DERIVED_LIMITS.chunksPerDocument} sections ` +
            'for one document.',
        );
      }
      const ref = `d${index + 1}`;
      this.refs.documents.set(row.id, ref);
      limitError(
        this.refs.documents.size,
        EXCHANGE_LIMITS.documents,
        'documents',
      );
      return this.document(row, ref, paths);
    });
  }

  private document(
    row: KnowledgeDocumentRow,
    ref: string,
    paths: Map<string, number>,
  ): ExportedDocument {
    const { text } = this.redact.body(row.extractedText);
    this.countText(text);
    // The import derives these sections from this text and refuses the file
    // above its budget, so such a file could be written but never read.
    chunkDocument(
      text,
      this.derivedBudget.forDocument(Buffer.byteLength(text)),
    );
    return {
      ref,
      relativePath: uniqueName(
        this.redact.relativePath(row.relativePath),
        paths,
      ),
      title: this.redact.text(row.title),
      sourceUrl: this.redact.url(row.sourceUrl),
      origin: row.origin,
      docDate: calendarDateOrNull(row.docDate),
      docVersion: this.redact.nullableText(row.docVersion),
      text,
      review: {
        decision: 'keep',
        reason: this.redact.prose(
          this.store.effectiveReviewReason(row.sourceId, row.id),
        ),
      },
    };
  }

  /** Stops early, before a base far above the cap is held in memory twice. */
  private countText(text: string): void {
    const bytes = Buffer.byteLength(text);
    if (bytes > EXCHANGE_LIMITS.documentTextBytes) {
      throw new KnowledgeExchangeError(
        'too-large',
        'One document of this knowledge base is larger than the limit of 5 MiB.',
      );
    }
    this.textBytes += bytes;
    if (this.textBytes > MAX_EXCHANGE_FILE_BYTES) {
      throw new KnowledgeExchangeError('too-large');
    }
  }

  /**
   * Concepts that keep at least one confirmed link into exported material. A
   * concept without one may describe a source the user did not store.
   */
  concepts(rows: readonly KnowledgeConceptRow[]): ExportedConcept[] {
    const slugs = new Map<string, number>();
    const exported = rows.flatMap((row) => {
      const links = this.store
        .listLinks(row.id)
        .filter((link) => link.confirmationStatus === 'confirmed')
        .flatMap((link) => this.link(link) ?? []);
      return links.length === 0 ? [] : [this.concept(row, links, slugs)];
    });
    limitError(exported.length, EXCHANGE_LIMITS.concepts, 'concepts');
    limitError(
      exported.reduce((total, concept) => total + concept.links.length, 0),
      EXCHANGE_LIMITS.links,
      'links',
    );
    return exported;
  }

  private concept(
    row: KnowledgeConceptRow,
    links: ExportedLink[],
    slugs: Map<string, number>,
  ): ExportedConcept {
    return {
      slug: uniqueName(this.redact.text(row.slug, SLUG_LENGTH), slugs),
      concept: this.redact.text(row.concept),
      capability: this.redact.text(row.capability),
      binding: row.binding,
      whenNotToUse: this.redact.prose(row.whenNotToUse),
      agreement: row.agreement,
      agreementNote: this.redact.prose(row.agreementNote),
      links,
    };
  }

  /** `null` when the target is not in the file or cannot be expressed in it. */
  private link(row: KnowledgeLinkRow): ExportedLink | null {
    const sourceRef = this.refs.sources.get(row.sourceId);
    if (sourceRef === undefined) return null;
    const candidate =
      row.role === 'explains'
        ? this.explainsLink(row, sourceRef)
        : this.implementsLink(row, sourceRef);
    const parsed = exchangeLinkSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  }

  private explainsLink(row: KnowledgeLinkRow, sourceRef: string): unknown {
    const passage = this.store.getPassage(row.chunkId ?? '');
    if (passage === null) return null;
    return {
      role: 'explains',
      sourceRef,
      documentRef: this.refs.documents.get(row.documentId ?? ''),
      // Taken from the redacted heading: the receiver derives its anchors from
      // the redacted text, and a stored anchor could spell out a removed path.
      anchor: headingAnchor(this.redact.body(row.chunkHeading ?? '').text),
      passage: {
        ordinal: passage.ord,
        digest: sha256(this.redact.body(passage.text).text),
      },
      conditions: this.redact.prose(row.conditions),
    };
  }

  private implementsLink(row: KnowledgeLinkRow, sourceRef: string): unknown {
    const filePath = row.filePath ?? '';
    return {
      role: 'implements',
      sourceRef,
      // An unsafe path fails the schema, so the link is left out rather than
      // shortened to a file name that would point at another file.
      filePath: isSafeRelativePath(filePath)
        ? this.redact.relativePath(filePath)
        : '',
      lineStart: row.lineStart,
      lineEnd: row.lineEnd,
      commitSha: this.redact.revision(row.commitSha ?? ''),
      codeLanguage: this.redact.nullableText(row.codeLanguage),
      conditions: this.redact.prose(row.conditions),
    };
  }
}

/** What a reader will parse, so the digest does not cover an `undefined`. */
function asJson(section: unknown): unknown {
  return section === undefined
    ? undefined
    : JSON.parse(JSON.stringify(section));
}

function serialize(
  base: ExportedBase,
  now: Date,
  memoriesSection: unknown,
): string {
  const memories = asJson(memoriesSection);
  const content = memories === undefined ? { base } : { base, memories };
  // The exporter obeys the schema the importer enforces, so a file that is
  // written can always be read.
  const file = validateExchangeFile(
    {
      format: KNOWLEDGE_EXCHANGE_FORMAT,
      formatVersion: KNOWLEDGE_EXCHANGE_VERSION,
      exportedAt: now.toISOString().slice(0, 10),
      integrity: { algorithm: 'sha256', digest: digestOfContent(content) },
      embedding: { policy: 'reembed-locally' },
      ...content,
    },
    INVALID_EXPORT_MESSAGE,
  );
  return JSON.stringify(file, null, 2);
}

export function buildKnowledgeExport(
  store: KnowledgeStore,
  baseId: string,
  options: KnowledgeExportOptions = {},
): KnowledgeExportResult {
  const row = store.getBase(baseId);
  if (!row) throw new KnowledgeExchangeError('nothing-to-export');
  const sourceRows = store.listSources(baseId);
  const redact = new ExchangeRedactor([
    ...sourceRows.map((source) => source.rootPath),
    ...(row.workspaceRoot === null ? [] : [row.workspaceRoot]),
    ...store.listSourceWorkspaceRoots(baseId),
    ...(options.extraLocalRoots ?? []),
  ]);

  const exporter = new BaseExporter(store, redact);
  const sources = exporter.sources(sourceRows);
  if (sources.length === 0) {
    throw new KnowledgeExchangeError('nothing-to-export');
  }
  const json = serialize(
    {
      name: redact.text(row.name),
      description: redact.prose(row.description),
      sources,
      // After the sources: a link needs the refs they were given.
      concepts: exporter.concepts(store.listConcepts(baseId)),
    },
    options.now?.() ?? new Date(),
    options.memoriesSection,
  );
  const byteSize = Buffer.byteLength(json);
  if (byteSize > MAX_EXCHANGE_FILE_BYTES) {
    throw new KnowledgeExchangeError('too-large');
  }
  return {
    json,
    byteSize,
    sourceCount: sources.length,
    documentCount: sources.reduce(
      (total, source) => total + source.documents.length,
      0,
    ),
  };
}
