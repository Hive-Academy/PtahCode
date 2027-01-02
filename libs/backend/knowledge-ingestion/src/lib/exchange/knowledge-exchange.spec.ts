/**
 * Export and import of a knowledge base on a real migrated database.
 *
 * The privacy tests seed hostile data and search the whole exported text, so
 * a new field that leaks is caught without a test of its own. "Did not embed"
 * is proven by counting the calls of the fake embedder.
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
import {
  KnowledgePipeline,
  type LocalKnowledgeEmbedder,
} from '../pipeline/knowledge-pipeline';
import { DERIVED_LIMITS } from '../pipeline/derived-limits';
import { redactLocalPaths } from '../pipeline/display-redaction';
import { extractMarkdown } from '../pipeline/extractors';
import { judgeQuality } from '../pipeline/quality-gate';
import { KnowledgeStore } from '../store/knowledge.store';
import {
  EXCHANGE_LIMITS,
  KnowledgeExchangeError,
  MAX_EXCHANGE_FILE_BYTES,
  digestOfContent,
  isImportedSourceRoot,
  parseKnowledgeExport,
  validateExchangeFile,
  type KnowledgeExchangeErrorCode,
  type KnowledgeExportFile,
} from './exchange-format';
import { ExchangeRedactor, uniqueName } from './exchange-redaction';
import { buildKnowledgeExport } from './knowledge-exporter';
import { importKnowledgeExport } from './knowledge-importer';

type DatabaseConstructor = new (file: string) => SqliteDatabase;

/** better-sqlite3 is a native module; skip rather than fail where it is absent. */
function loadSqlite(): DatabaseConstructor | null {
  try {
    const Database: DatabaseConstructor = require('better-sqlite3');
    new Database(':memory:').close();
    return Database;
  } catch {
    return null;
  }
}
const Database = loadSqlite();
const maybe = Database ? describe : describe.skip;

const HOME = os.homedir();
const ROOT = '/srv/fixture-person/docs-root';
const WORKSPACE = '/srv/fixture-person/workspace-root';
const EXTRA = 'C:\\Users\\dev';
// Assembled at run time, so no scanner sees a credential in this file.
const SECRET = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const PROSE =
  'The feed endpoint returns at most fifty entries for each page, and it does not ' +
  'return a partial page when the cursor is missing from the request.';
const NOW = () => new Date('2026-05-04T23:30:00Z');

interface World {
  readonly db: SqliteDatabase;
  readonly store: KnowledgeStore;
  readonly pipeline: KnowledgePipeline;
  readonly embedded: string[];
}

interface Seeded {
  readonly baseId: string;
  readonly sourceId: string;
  readonly document: (relativePath: string) => string;
}

function codeOf(run: () => unknown): KnowledgeExchangeErrorCode | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof KnowledgeExchangeError) return error.code;
    throw error;
  }
}

describe('redactLocalPaths', () => {
  it('replaces absolute paths and keeps URLs and relative paths', () => {
    expect(redactLocalPaths('see /srv/a/b.md and C:\\x\\y')).toBe(
      'see [path] and [path]',
    );
    expect(redactLocalPaths('https://example.test/a and guides/a.md')).toBe(
      'https://example.test/a and guides/a.md',
    );
  });
});

describe('the exchange redactor', () => {
  const redact = new ExchangeRedactor([ROOT, WORKSPACE, EXTRA, '/', 'docs']);

  it('removes every spelling of a known root from a body, and no route', () => {
    const { text } = redact.body(
      `GET /api/users in docs, ${ROOT}/a, file://${ROOT}/b, ` +
        'C:/Users/dev/c, C:\\\\Users\\\\dev\\\\d',
    );
    expect(text).toBe(
      'GET /api/users in docs, [path]/a, file://[path]/b, [path]/c, [path]\\\\d',
    );
  });

  it('removes home-folder shapes of places no caller named, and no route', () => {
    const { text } = redact.body(
      'see /Users/someone/work/notes.md, /mnt/c/Users/someone/x, ' +
        '/home/other/.ssh/config, D:\\clients\\acme\\x.cs, ' +
        '\\\\nas\\team\\x, file:///Users/someone/y and GET /api/users/1',
    );
    expect(text).not.toMatch(/someone|other|acme|nas|clients/);
    expect(text).toContain('GET /api/users/1');
  });

  it('removes absolute paths outside known roots and keeps punctuation', () => {
    const { text } = redact.body(
      'See /var/log/customer-a/service.log, "/custom-mount/tenant/private" ' +
        '(/etc/passwd) and file:///custom/path.',
    );
    expect(text).toBe('See [path], "[path]" ([path]) and file://[path].');
    expect(redact.body(text).text).toBe(text);
  });

  it('keeps routes, web URLs, relative paths and known-root suffixes', () => {
    const sample =
      '/api/users GET /api/users/1 https://example.test/var/log/a.txt ' +
      'guides/a.md ./docs/b.md [path]/a';
    expect(redact.body(sample).text).toBe(sample);
    expect(redact.body('file:///api/users').text).toBe('file://[path]');
  });

  it('redacts paths in angle brackets and keeps closing tags', () => {
    const { text } = redact.body(
      '<div></var/log/customer-a/service.log> </home/other/private.txt></div>',
    );
    expect(text).toBe('<div><[path]> <[path]></div>');
  });

  it('keeps code delimiters, bare words and explicit route examples', () => {
    const sample =
      '<b>ok</b> /* note */ /** docs */ /\\d+/g a /b /health /graphql ' +
      'GET /v1/users POST /auth/login /api /api?x=1 /API/users ' +
      "app.get('/users/:id') location /v1/users { } location = /auth/login { }";
    expect(redact.body(sample).text).toBe(sample);
    expect(redact.body('/file.txt /api/../../home/other/key').text).toBe(
      '[path] [path]',
    );
  });

  it('keeps compact nginx routes but masks paths inside the block', () => {
    const { text } = redact.body(
      'location /v1/users{ root /etc/company/private.conf; } see /custom/private{',
    );
    expect(text).toBe('location /v1/users{ root [path]; } see [path]');
  });

  it('masks ambiguous absolute Markdown destinations, including images', () => {
    const { text } = redact.body(
      '[x](/etc/company/private.conf) [y](/custom/tenant) ![img](/media/a.png) ' +
        '[z](/private) [guide](/docs/guide) [read](docs/guide) ' +
        '[site](https://example.test/docs/guide) [users](/api/users)',
    );
    expect(text).toBe(
      '[x]([path]) [y]([path]) ![img]([path]) [z]([path]) [guide]([path]) ' +
        '[read](docs/guide) [site](https://example.test/docs/guide) [users](/api/users)',
    );
    expect(redact.body(text).text).toBe(text);
  });

  it('redacts paths after ordinary verbs in prose', () => {
    const { text } = redact.body(
      'delete /var/log/customer-a/service.log and get /etc/passwd at location /custom/tenant',
    );
    expect(text).toBe('delete [path] and get [path] at location [path]');
  });

  it('redacts explicit file URLs even when they look like routes', () => {
    const { text } = redact.body(
      'FILE:///etc/passwd file://host/Users/bob/x file:////server/share/secret ' +
        'file:/api/users file:///api/users',
    );
    expect(text).toBe(Array(5).fill('file://[path]').join(' '));
    expect(redact.body(text).text).toBe(text);
  });

  it('reduces unsafe relative paths and keeps safe ones', () => {
    expect(redact.relativePath('guides/./a.md')).toBe('guides/a.md');
    expect(redact.relativePath('../../etc/a.md')).toBe('a.md');
    expect(redact.relativePath('/srv/x/a.md')).toBe('a.md');
    expect(redact.relativePath('C:\\x\\a.md')).toBe('a.md');
    expect(redact.relativePath('..')).toBe('document');
  });

  it('keeps only web addresses, without credentials', () => {
    expect(redact.url('https://u:p@example.test/a?sig=1#x')).toBe(
      'https://example.test/a',
    );
    expect(redact.url('file:///srv/x/a.md')).toBeNull();
    expect(redact.url('/srv/x/a.md')).toBeNull();
  });

  it('keeps a commit id and makes repeated names unique', () => {
    expect(redact.revision(COMMIT)).toBe(COMMIT);
    expect(redact.revision(SECRET)).not.toContain(SECRET);
    const used = new Map<string, number>();
    const names = ['g/a.md', 'g/a (2).md', 'g/a.md', 'g/a.md', '.env', '.env'];
    expect(names.map((name) => uniqueName(name, used))).toEqual([
      'g/a.md',
      'g/a (2).md',
      'g/a (3).md',
      'g/a (4).md',
      '.env',
      '.env (2)',
    ]);
  });
});

maybe('the knowledge exchange file', () => {
  let folder: string;
  let worlds: World[];
  let sender: World;
  let receiver: World;

  beforeEach(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-exchange-'));
    worlds = [];
    sender = await createWorld();
    receiver = await createWorld();
  });

  afterEach(() => {
    for (const world of worlds) world.db.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  async function createWorld(): Promise<World> {
    const db = new (Database as DatabaseConstructor)(':memory:');
    db.pragma('foreign_keys = ON');
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      error: jest.fn(),
    };
    await new SqliteMigrationRunner(
      db,
      logger as never,
      undefined,
      folder,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    const store = new KnowledgeStore({ db });
    const embedded: string[] = [];
    const embedder: LocalKnowledgeEmbedder = {
      embed: async (texts) => {
        embedded.push(...texts);
        return texts.map(() => Float32Array.from([0.1, 0.2]));
      },
    };
    const pipeline = new KnowledgePipeline({
      store,
      reader: {
        walk: async () => {
          throw new Error('an exchange test must never walk a folder');
        },
      },
      embedder,
      vectors: { write: async () => undefined },
    });
    const world = { db, store, pipeline, embedded };
    worlds.push(world);
    return world;
  }

  function addDocument(
    world: World,
    sourceId: string,
    relativePath: string,
    text: string,
    extra: Partial<Parameters<KnowledgeStore['upsertDocument']>[0]> = {},
  ): string {
    return world.store.upsertDocument({
      sourceId,
      relativePath,
      title: relativePath,
      contentHash: `hash-${relativePath}`,
      extractedText: text,
      language: 'en',
      origin: 'user-authored',
      qualityStatus: 'pass',
      ...extra,
    }).document.id;
  }

  function addSource(world: World, baseId: string, rootPath: string): string {
    return world.store.addSource({
      baseId,
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath,
      capturedDate: '2026-01-02',
      revision: COMMIT,
      workspaceRoot: WORKSPACE,
    }).id;
  }

  async function commit(world: World, sourceId: string): Promise<void> {
    for (const stage of ['discover', 'extract', 'quality'] as const) {
      world.store.setStageCursor({ sourceId, stage, state: 'done' });
    }
    await world.pipeline.prepare(sourceId);
  }

  /** A stored base with a clean document, a hostile one and confirmed links. */
  async function seed(world: World = sender): Promise<Seeded> {
    const { store } = world;
    const baseId = store.createBase({
      name: 'Widget handbook',
      description: `Copied from ${ROOT}/readme`,
      workspaceRoot: WORKSPACE,
    }).id;
    const sourceId = addSource(world, baseId, ROOT);
    const ids = new Map<string, string>();
    ids.set(
      'guides/a.md',
      addDocument(
        world,
        sourceId,
        'guides/a.md',
        `# Paging\n\n${PROSE}\n\n## Cursor Rules\n\nCall GET /api/users with a cursor.`,
        { docDate: '2026-01-01', docVersion: '1.2' },
      ),
    );
    ids.set(
      'hostile.md',
      addDocument(
        world,
        sourceId,
        'hostile.md',
        `# Notes from ${ROOT}/x\n\n${PROSE}\n\nKept in ${HOME}/notes and ${WORKSPACE}/src ` +
          `and ${EXTRA}\\notes with ${SECRET} inside.`,
        {
          title: `Notes ${HOME}/n ${SECRET}`,
          sourceUrl: `file://${ROOT}/hostile.html`,
          docVersion: SECRET,
        },
      ),
    );
    store.setReviewDecision({
      sourceId,
      documentId: ids.get('hostile.md'),
      decision: 'keep',
      reason: `Checked in ${ROOT}`,
    });
    await commit(world, sourceId);
    return { baseId, sourceId, document: (name) => ids.get(name) as string };
  }

  function link(
    world: World,
    base: Seeded,
    slug: string,
    options: {
      readonly anchor?: string;
      readonly filePath?: string;
      readonly confirm?: boolean;
      readonly documentPath?: string;
      /** Which of the passages that share the anchor, from 0. */
      readonly nth?: number;
    } = {},
  ): void {
    const { store } = world;
    const conceptId = store.insertConcept({
      baseId: base.baseId,
      slug,
      concept: `Concept ${slug}`,
      whenNotToUse: `Not under ${HOME}/work`,
      agreement: 'agree',
      binding: 'class-bound',
    });
    const documentId = base.document(options.documentPath ?? 'guides/a.md');
    const chunks = world.db
      .prepare(
        'SELECT id FROM knowledge_chunk WHERE document_id = ? AND anchor = ? ORDER BY ord',
      )
      .all(documentId, options.anchor ?? 'cursor-rules') as { id: string }[];
    const chunkId = chunks[options.nth ?? 0]?.id;
    if (options.filePath === undefined && chunkId === undefined) {
      throw new Error('the seeded chunk is missing');
    }
    const id = store.insertLink(
      options.filePath === undefined
        ? {
            conceptId,
            sourceId: base.sourceId,
            role: 'explains',
            documentId,
            chunkId,
          }
        : {
            conceptId,
            sourceId: base.sourceId,
            role: 'implements',
            filePath: options.filePath,
            lineStart: 3,
            lineEnd: 9,
            commitSha: COMMIT,
          },
    );
    if (options.confirm !== false) store.setLinkConfirmation(id, 'confirmed');
  }

  function exportFile(
    baseId: string,
    world: World = sender,
  ): KnowledgeExportFile {
    return parseKnowledgeExport(
      buildKnowledgeExport(world.store, baseId, {
        extraLocalRoots: [EXTRA],
        now: NOW,
      }).json,
    );
  }

  /** Changes a file and signs it again, as a hostile author would. */
  function forge(
    file: KnowledgeExportFile,
    change: (base: KnowledgeExportFile['base']) => void,
  ): KnowledgeExportFile {
    const copy = structuredClone(file);
    change(copy.base);
    copy.integrity.digest = digestOfContent(copy);
    return copy;
  }

  function dump(world: World, baseId: string): string {
    const rows = [
      'SELECT * FROM knowledge_base WHERE id = ?',
      'SELECT * FROM knowledge_source WHERE base_id = ? ORDER BY id',
      'SELECT * FROM knowledge_chunk WHERE base_id = ? ORDER BY id',
      'SELECT * FROM knowledge_concept WHERE base_id = ? ORDER BY id',
      ...['document', 'review_decision', 'stage_cursor', 'concept_link'].map(
        (table) =>
          `SELECT * FROM knowledge_${table} WHERE source_id IN
             (SELECT id FROM knowledge_source WHERE base_id = ?)`,
      ),
    ].map((sql) => world.db.prepare(sql).all(baseId));
    return JSON.stringify(rows);
  }

  function storedTexts(world: World, baseId: string): readonly string[] {
    return world.store
      .listSources(baseId)
      .flatMap((source) => world.store.listDocuments(source.id))
      .map((document) => document.extractedText);
  }

  function rowCount(world: World, table: string): number {
    const row = world.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    return (row as { n: number }).n;
  }

  describe('export', () => {
    it('holds no path, home, workspace root, secret or database id', async () => {
      const base = await seed();
      link(sender, base, 'cursor');
      link(sender, base, 'hostile', {
        documentPath: 'hostile.md',
        anchor: 'notes-from-srvfixture-persondocs-rootx',
      });
      const { json } = buildKnowledgeExport(sender.store, base.baseId, {
        extraLocalRoots: [EXTRA],
        now: NOW,
      });

      for (const secret of [
        HOME,
        ROOT,
        WORKSPACE,
        'fixture-person',
        SECRET,
        'file:',
        '23:30',
      ]) {
        expect(json).not.toContain(secret);
      }
      expect(json).not.toMatch(/\b[0-9A-HJKMNP-TV-Z]{26}\b/);
      // The generic path rule must not reach a body.
      expect(json).toContain('GET /api/users');
      const file = parseKnowledgeExport(json);
      expect(file.exportedAt).toBe('2026-05-04');
      expect(file.base.concepts[1].links).toEqual([
        expect.objectContaining({ anchor: 'notes-from-pathx' }),
      ]);
    });

    it('leaves out what was not kept, stored or confirmed', async () => {
      const base = await seed();
      const { store } = sender;
      const excluded = addDocument(
        sender,
        base.sourceId,
        'no.md',
        `NO-1 ${PROSE}`,
      );
      store.setReviewDecision({
        sourceId: base.sourceId,
        documentId: excluded,
        decision: 'exclude',
      });
      addDocument(sender, base.sourceId, 'bad.md', `NO-2 ${PROSE}`, {
        qualityStatus: 'rejected',
      });
      const waiting = addSource(sender, base.baseId, '/srv/other');
      addDocument(sender, waiting, 'wait.md', `NO-3 ${PROSE}`);
      store.setSourceState(waiting, 'review');
      link(sender, base, 'pending-one', { confirm: false });
      link(sender, base, 'unsafe-one', { filePath: '/srv/x/a.ts' });

      const result = buildKnowledgeExport(store, base.baseId);
      expect(result).toMatchObject({ sourceCount: 1, documentCount: 2 });
      expect(result.byteSize).toBe(Buffer.byteLength(result.json));
      expect(result.json).not.toMatch(/NO-[123]|pending-one|unsafe-one/);
    });

    it('follows a source-wide verdict unless a document has its own', async () => {
      const base = await seed();
      sender.store.setReviewDecision({
        sourceId: base.sourceId,
        decision: 'exclude',
      });
      const [source] = exportFile(base.baseId).base.sources;
      expect(source.documents.map((d) => d.relativePath)).toEqual([
        'hostile.md',
      ]);
      expect(source.documents[0].review.reason).toBe('Checked in [path]');
    });

    it('keeps two documents apart when redaction gives them one path', async () => {
      const base = await seed();
      addDocument(sender, base.sourceId, '../one/same.md', PROSE);
      addDocument(sender, base.sourceId, '../two/same.md', `${PROSE} Two.`);
      const [source] = exportFile(base.baseId).base.sources;
      const paths = source.documents.map((document) => document.relativePath);
      expect(paths).toEqual(expect.arrayContaining(['same.md', 'same (2).md']));
    });

    it.each([
      ['2024-02-28', '2024-02-28'],
      ['2024-02-29', '2024-02-29'],
      ['2023-02-29', null],
      ['2024-02-30', null],
      ['0000-00-00', null],
      ['0000-01-01', null],
    ])('writes the document date %s as %s', async (docDate, expected) => {
      const base = await seed();
      addDocument(sender, base.sourceId, 'dated.md', PROSE, { docDate });

      const [source] = exportFile(base.baseId).base.sources;
      expect(
        source.documents.find((d) => d.relativePath === 'dated.md')?.docDate,
      ).toBe(expected);
    });

    it('reports invalid stored data as a failed export, not a failed import', async () => {
      const base = await seed();
      // The capture date is required, so it has no `null` to fall back to.
      sender.db
        .prepare('UPDATE knowledge_source SET captured_date = ? WHERE id = ?')
        .run('2024-02-30', base.sourceId);

      const run = () => buildKnowledgeExport(sender.store, base.baseId);
      expect(codeOf(run)).toBe('invalid');
      expect(run).toThrow(
        'The knowledge base could not be exported because it holds invalid data.',
      );
    });

    it('refuses a document that the import would refuse for its sections', async () => {
      const base = await seed();
      const documentId = addDocument(
        sender,
        base.sourceId,
        'glossary.md',
        '# Glossary\n\nShort entries.',
      );
      const insertSections = (from: number, to: number) =>
        sender.store.insertChunks(
          Array.from({ length: to - from }, (_, n) => ({
            documentId,
            sourceId: base.sourceId,
            baseId: base.baseId,
            ord: from + n,
            sectionPath: 'Glossary',
            heading: 'term',
            anchor: `term-${from + n}`,
            text: 'A short entry.',
            tokenCount: 4,
          })),
        );

      // Exactly at the limit: the file is written, and the import reads it.
      insertSections(0, DERIVED_LIMITS.chunksPerDocument);
      expect(() =>
        buildKnowledgeExport(sender.store, base.baseId),
      ).not.toThrow();

      insertSections(
        DERIVED_LIMITS.chunksPerDocument,
        DERIVED_LIMITS.chunksPerDocument + 1,
      );
      const run = () => buildKnowledgeExport(sender.store, base.baseId);
      expect(codeOf(run)).toBe('too-large');
      expect(run).toThrow(
        `One document of this knowledge base has ${DERIVED_LIMITS.chunksPerDocument + 1} ` +
          `sections, and a file can hold at most ${DERIVED_LIMITS.chunksPerDocument} ` +
          'sections for one document.',
      );
    });

    it('refuses a document that the import would refuse for its headings', async () => {
      const base = await seed();
      // Every small section repeats the long heading above it in its path.
      const sections = (count: number) =>
        `# ${'h'.repeat(200)}\n\n${PROSE}\n\n` + '## c\nthe\n'.repeat(count);
      addDocument(sender, base.sourceId, 'few.md', sections(100));
      const file = exportFile(base.baseId);
      expect(file.base.sources[0].documents).toHaveLength(3);

      const text = sections(25_000);
      const forged = forge(file, ({ sources }) => {
        sources[0].documents[0].text = text;
      });
      const refusal = {
        code: 'too-large',
        message:
          'This knowledge base file cannot be imported, because its documents ' +
          'have too many sections or headings that are too long.',
      };
      await expect(
        importKnowledgeExport(receiver, forged),
      ).rejects.toMatchObject(refusal);

      addDocument(sender, base.sourceId, 'many.md', text);
      const run = () => buildKnowledgeExport(sender.store, base.baseId);
      expect(codeOf(run)).toBe(refusal.code);
      expect(run).toThrow(refusal.message);
    });

    it('refuses an empty base and one above a cap', async () => {
      const { store } = sender;
      const empty = store.createBase({ name: 'Empty' }).id;
      expect(codeOf(() => buildKnowledgeExport(store, empty))).toBe(
        'nothing-to-export',
      );
      const base = await seed();
      addDocument(
        sender,
        base.sourceId,
        'big.md',
        'word '.repeat(EXCHANGE_LIMITS.documentTextBytes / 5 + 1),
      );
      expect(codeOf(() => buildKnowledgeExport(store, base.baseId))).toBe(
        'too-large',
      );
    });
  });

  describe('parse', () => {
    async function rawFile(): Promise<Record<string, unknown>> {
      return structuredClone(exportFile((await seed()).baseId));
    }

    it('names an unknown version before it checks the schema', async () => {
      const raw = { ...(await rawFile()), formatVersion: 7, future: true };
      const run = () => parseKnowledgeExport(JSON.stringify(raw));
      expect(codeOf(run)).toBe('unsupported-version');
      expect(run).toThrow(
        'This file uses format version 7. This Ptah reads version 1. Update Ptah to import it.',
      );
      expect(
        codeOf(() =>
          parseKnowledgeExport(JSON.stringify({ ...raw, formatVersion: 'x' })),
        ),
      ).toBe('invalid');
    });

    it.each(['{"format":"other"}', '[]', 'null', 'not json', '{"format":'])(
      'refuses %s as no knowledge file',
      (raw) => {
        const run = () => parseKnowledgeExport(raw);
        expect(codeOf(run)).toBe('not-a-knowledge-file');
        expect(run).toThrow('This is not a Ptah knowledge base file.');
      },
    );

    it('refuses bytes that are not UTF-8', () => {
      expect(
        codeOf(() => parseKnowledgeExport(Uint8Array.from([0x7b, 0xff]))),
      ).toBe('not-a-knowledge-file');
    });

    it('refuses a raw input above the size cap before it reads it', () => {
      expect(
        codeOf(() =>
          parseKnowledgeExport(new Uint8Array(MAX_EXCHANGE_FILE_BYTES + 1)),
        ),
      ).toBe('too-large');
    });

    it('refuses too many lists and objects before it parses the JSON', () => {
      const raw = Buffer.from(
        '{"format":"ptah-knowledge-base","formatVersion":1,"memories":[' +
          '[],'.repeat(3_000_000) +
          '[]]}',
      );
      const parse = jest.spyOn(JSON, 'parse');
      try {
        for (const input of [raw, raw.toString()]) {
          expect(codeOf(() => parseKnowledgeExport(input))).toBe('too-large');
        }
        expect(parse).not.toHaveBeenCalled();
      } finally {
        parse.mockRestore();
      }
    });

    it('accepts any number of brackets, quotes and backslashes in a text', async () => {
      const brackets = '[{"\\'.repeat(EXCHANGE_LIMITS.containers / 2 + 1);
      const file = forge(exportFile((await seed()).baseId), ({ sources }) => {
        sources[0].documents[0].text = brackets;
      });
      const parsed = parseKnowledgeExport(Buffer.from(JSON.stringify(file)));
      expect(parsed.base.sources[0].documents[0].text === brackets).toBe(true);
    });

    it('refuses a file that breaks the schema, even with a valid digest', async () => {
      const base = await seed();
      link(sender, base, 'cursor');
      link(sender, base, 'code', { filePath: 'src/feed.ts' });
      const file = exportFile(base.baseId);
      const code = file.base.concepts.findIndex((c) => c.slug === 'code');
      type Loose = (target: KnowledgeExportFile['base']) => void;
      const changes: Readonly<Record<string, Loose>> = {
        'unknown key': (b) => Object.assign(b, { trusted: true }),
        'nested unknown key': (b) =>
          Object.assign(b.sources[0].documents[0], { vector: [1] }),
        'bad enum': (b) => Object.assign(b.sources[0], { kind: 'web' }),
        'exclude verdict': (b) =>
          Object.assign(b.sources[0].documents[0].review, {
            decision: 'exclude',
          }),
        'oversize document': (b) =>
          Object.assign(b.sources[0].documents[0], {
            text: 'x'.repeat(EXCHANGE_LIMITS.documentTextBytes + 1),
          }),
        'repeated ref': (b) => void b.sources.push(b.sources[0]),
        'absolute code path': (b) =>
          Object.assign(b.concepts[code].links[0], { filePath: '/etc/x' }),
        'escaping code path': (b) =>
          Object.assign(b.concepts[code].links[0], { filePath: 'a\\..\\x' }),
        'reversed line range': (b) =>
          Object.assign(b.concepts[code].links[0], { lineEnd: 1 }),
      };
      expect(code).toBeGreaterThanOrEqual(0);
      for (const [name, change] of Object.entries(changes)) {
        const raw = JSON.stringify(forge(file, change));
        expect([name, codeOf(() => parseKnowledgeExport(raw))]).toEqual([
          name,
          'invalid',
        ]);
      }
    });

    it('refuses too many entries before it checks one of them', async () => {
      const base = await seed();
      link(sender, base, 'cursor');
      const file = exportFile(base.baseId);
      type Change = (target: KnowledgeExportFile['base']) => void;
      const empty = (length: number) => Array.from({ length }, () => ({}));
      const changes: readonly Change[] = [
        (b) =>
          Object.assign(b, { sources: empty(EXCHANGE_LIMITS.sources + 1) }),
        (b) =>
          Object.assign(b, { concepts: empty(EXCHANGE_LIMITS.concepts + 1) }),
        (b) =>
          Object.assign(b.concepts[0], {
            links: empty(EXCHANGE_LIMITS.links + 1),
          }),
        // Each list is within the limit, and only the sum is not.
        (b) =>
          Object.assign(b, {
            sources: [1, 2].map((n) => ({
              ref: `s${n}`,
              documents: empty(EXCHANGE_LIMITS.documents / 2 + 1),
            })),
          }),
      ];
      for (const change of changes) {
        const raw = JSON.stringify(forge(file, change));
        // An entry would fail the schema, so only the count can report this.
        const run = () => parseKnowledgeExport(raw);
        expect(codeOf(run)).toBe('too-large');
        expect(run).toThrow(
          'This knowledge base file has more sources, documents, concepts or links than the limit.',
        );
      }
    });

    it('stops at the first bad entry of a list', async () => {
      const base = await seed();
      link(sender, base, 'cursor');
      const file = exportFile(base.baseId);
      let read = 0;
      const links = Array.from({ length: 5_000 }, () => ({
        get role() {
          read += 1;
          return undefined;
        },
      }));
      Object.assign(file.base.concepts[0], { links });
      expect(codeOf(() => validateExchangeFile(file))).toBe('invalid');
      expect(read).toBeGreaterThan(0);
      expect(read).toBeLessThan(10);
    });

    it('detects a changed base, whatever the key order', async () => {
      const file = exportFile((await seed()).baseId);
      const reordered = {
        ...file,
        base: Object.fromEntries(Object.entries(file.base).reverse()),
      };
      expect(parseKnowledgeExport(JSON.stringify(reordered))).toEqual(file);

      const changed = structuredClone(file);
      changed.base.sources[0].documents[0].text += ' More.';
      expect(codeOf(() => parseKnowledgeExport(JSON.stringify(changed)))).toBe(
        'integrity',
      );
    });
  });

  describe('the memories section', () => {
    it('is carried as it is, covered by the digest, and not imported', async () => {
      const base = await seed();
      const memoriesSection = {
        version: 1,
        items: [{ text: 'a', gone: undefined }],
      };
      const result = buildKnowledgeExport(sender.store, base.baseId, {
        memoriesSection,
      });
      expect(result).toMatchObject({ sourceCount: 1, documentCount: 2 });
      const file = parseKnowledgeExport(result.json);
      expect(file.memories).toEqual({ version: 1, items: [{ text: 'a' }] });
      await expect(
        importKnowledgeExport(receiver, file),
      ).resolves.toMatchObject({
        documentCount: 2,
      });

      const { memories, ...without } = file;
      const codes = [
        { ...without, memories: { version: 1, items: [{ text: 'b' }] } },
        { ...without, memories: null },
        without,
      ].map((changed) =>
        codeOf(() => parseKnowledgeExport(JSON.stringify(changed))),
      );
      // Build the hostile JSON directly: serializing a 5,000-deep array can
      // overflow the test runner's stack before the parser gets to reject it.
      const nested = `${'['.repeat(5_000)}1${']'.repeat(5_000)}`;
      const withoutJson = JSON.stringify(without);
      codes.push(
        codeOf(() =>
          parseKnowledgeExport(
            `${withoutJson.slice(0, -1)},"memories":${nested}}`,
          ),
        ),
      );
      expect(memories).toBeDefined();
      expect(codes).toEqual(['integrity', 'integrity', 'integrity', 'invalid']);
    });

    it('is refused above its size limit, by the export and by the import', async () => {
      const base = await seed();
      const file = exportFile(base.baseId);
      // Nested, so a count of the top level alone would accept it.
      const half = Array(500_000).fill(0);
      const memoriesSection = { items: [half, half] };
      const message =
        'The memories of this knowledge base file are larger than the limit.';
      expect(() =>
        buildKnowledgeExport(sender.store, base.baseId, { memoriesSection }),
      ).toThrow(message);
      const raw = JSON.stringify({ ...file, memories: memoriesSection });
      expect(() => parseKnowledgeExport(raw)).toThrow(message);
    });

    it('is optional: a file without it still round-trips', async () => {
      const file = exportFile((await seed()).baseId);
      expect(file).not.toHaveProperty('memories');
      expect(parseKnowledgeExport(JSON.stringify(file))).toEqual(file);
      const added = JSON.stringify({ ...file, memories: { items: [] } });
      expect(codeOf(() => parseKnowledgeExport(added))).toBe('integrity');
      const result = await importKnowledgeExport(receiver, file);
      expect(storedTexts(receiver, result.baseId)).toEqual(
        file.base.sources[0].documents.map((document) => document.text),
      );
    });
  });

  describe('import', () => {
    it('makes a new base that waits for review, and embeds on commit', async () => {
      const base = await seed();
      link(sender, base, 'cursor');
      link(sender, base, 'code', { filePath: 'src/feed.ts' });
      const file = exportFile(base.baseId);

      const result = await importKnowledgeExport(receiver, file);
      expect(result).toEqual({
        baseId: expect.any(String),
        sourceCount: 1,
        documentCount: 2,
        droppedLinkCount: 0,
        renamed: false,
      });
      const { store } = receiver;
      expect(store.getBase(result.baseId)?.name).toBe('Widget handbook');
      const [source] = store.listSources(result.baseId);
      expect(source.syncState).toBe('review');
      expect(isImportedSourceRoot(source.rootPath)).toBe(true);
      expect(source.revision).toBe(COMMIT);
      expect(receiver.embedded).toEqual([]);
      expect(rowCount(receiver, 'knowledge_project_binding')).toBe(0);

      const texts = store.listDocuments(source.id).map((d) => d.extractedText);
      expect(texts).toEqual(file.base.sources[0].documents.map((d) => d.text));
      const deciders = receiver.db
        .prepare(
          'SELECT DISTINCT decided_by AS by FROM knowledge_review_decision',
        )
        .all();
      expect(deciders).toEqual([{ by: 'import' }]);

      const links = store
        .listConcepts(result.baseId)
        .flatMap((concept) => store.listLinks(concept.id));
      expect(links.map((entry) => entry.confirmationStatus)).toEqual([
        'pending',
        'pending',
      ]);
      expect(links.find((l) => l.role === 'explains')?.chunkHeading).toBe(
        'Cursor Rules',
      );
      expect(links.find((l) => l.role === 'implements')).toMatchObject({
        filePath: 'src/feed.ts',
        lineStart: 3,
        lineEnd: 9,
        commitSha: COMMIT,
      });

      // The user stores the source: only now does the embedder run.
      await receiver.pipeline.prepare(source.id);
      expect(store.getSource(source.id)?.syncState).toBe('ready');
      expect(receiver.embedded).toHaveLength(store.countChunks(source.id));
      expect(receiver.embedded.length).toBeGreaterThan(0);
    });

    it('renames on a collision and leaves the existing base as it was', async () => {
      const base = await seed();
      link(sender, base, 'cursor');
      const file = exportFile(base.baseId);
      const before = dump(sender, base.baseId);
      const embeddedBefore = sender.embedded.length;

      const names: (string | undefined)[] = [];
      for (let run = 0; run < 3; run += 1) {
        const result = await importKnowledgeExport(sender, file);
        expect(result.renamed).toBe(true);
        expect(result.baseId).not.toBe(base.baseId);
        names.push(sender.store.getBase(result.baseId)?.name);
      }
      expect(names).toEqual([
        'Widget handbook (imported)',
        'Widget handbook (imported 2)',
        'Widget handbook (imported 3)',
      ]);
      expect(dump(sender, base.baseId)).toBe(before);
      expect(sender.embedded).toHaveLength(embeddedBefore);
    });

    it('cleans hostile text again and never lifts a local rejection', async () => {
      const file = forge(exportFile((await seed()).baseId), (base) => {
        base.name = `Base ${HOME}/b`;
        const [first, second] = base.sources[0].documents;
        first.text = `${PROSE} Use ${SECRET} from ${HOME}/keys.`;
        first.title = `T /srv/other-person/x ${SECRET}`;
        first.relativePath = '../../up/evil.md';
        first.sourceUrl = `https://u:${SECRET}@example.test/p?t=${SECRET}`;
        second.relativePath = '/srv/x/evil.md';
        second.text = 'short';
      });
      const { baseId } = await importKnowledgeExport(
        receiver,
        parseKnowledgeExport(JSON.stringify(file)),
      );
      const stored = dump(receiver, baseId);
      expect(stored).not.toContain(SECRET);
      expect(stored).not.toContain(HOME);
      expect(stored).not.toContain('other-person');

      const { store } = receiver;
      const [source] = store.listSources(baseId);
      const documents = store.listDocuments(source.id);
      expect(documents.map((d) => [d.relativePath, d.qualityStatus])).toEqual([
        ['evil (2).md', 'rejected'],
        ['evil.md', 'flagged'],
      ]);
      expect(documents[1].sourceUrl).toBe('https://example.test/p');
      expect(store.effectiveDecision(source.id, documents[0].id)).toBeNull();

      await receiver.pipeline.prepare(source.id);
      expect(receiver.embedded.join()).not.toContain('short');
      expect(store.documentIdsWithChunks(source.id)).toEqual(
        new Set([documents[1].id]),
      );
    });

    it('judges a text with control characters as a local file is judged', async () => {
      const bells = '\u0007'.repeat(100);
      const damaged = PROSE.replace('fifty', `fi${bells}fty`);
      const split = `${SECRET.slice(0, 12)}\u0007${SECRET.slice(12)}`;
      const file = forge(exportFile((await seed()).baseId), (base) => {
        const [first, second] = base.sources[0].documents;
        first.text = damaged;
        second.text = `${PROSE} Use ${split} here.`;
        second.title = `Bell ${split}`;
      });
      const { baseId } = await importKnowledgeExport(
        receiver,
        parseKnowledgeExport(JSON.stringify(file)),
      );

      const local = extractMarkdown(Buffer.from(damaged), 'a.md');
      expect(local.removedControlCharacters).toBe(100);
      const verdict = judgeQuality(local, 0);
      expect(verdict.reason).toBe('damaged-encoding');

      const { store } = receiver;
      const [source] = store.listSources(baseId);
      const [first, second] = store.listDocuments(source.id);
      expect(first).toMatchObject({
        extractedText: local.text,
        qualityStatus: verdict.status,
        qualityReason: verdict.message,
      });
      expect(store.effectiveDecision(source.id, first.id)).toBeNull();
      // One stray character is no damage, but it must not hide a credential.
      expect(second.qualityStatus).toBe('flagged');
      const shown = `${second.title} ${second.extractedText}`;
      expect(shown).not.toContain('\u0007');
      expect(shown).not.toContain('A1b2C3d4');
    });

    it('labels every document and passage as third-party, whatever the file says', async () => {
      const file = forge(exportFile((await seed()).baseId), (base) => {
        base.sources[0].documents[0].origin = 'user-authored';
        base.sources[0].documents[1].origin = 'unknown';
      });
      const { baseId } = await importKnowledgeExport(
        receiver,
        parseKnowledgeExport(JSON.stringify(file)),
      );
      const { store } = receiver;
      const [source] = store.listSources(baseId);
      expect(store.listDocuments(source.id).map((d) => d.origin)).toEqual([
        'third-party',
        'third-party',
      ]);
      expect(
        receiver.db
          .prepare('SELECT DISTINCT origin FROM knowledge_chunk')
          .all(),
      ).toEqual([{ origin: 'third-party' }]);
    });

    it('drops and counts a link that has no target here', async () => {
      const base = await seed();
      link(sender, base, 'cursor');
      const file = forge(exportFile(base.baseId), ({ concepts }) => {
        const [good] = concepts[0].links;
        concepts[0].links.push(
          Object.assign({}, good, { anchor: 'no-such-heading' }),
          Object.assign({}, good, { documentRef: 'd99' }),
        );
        concepts.push({
          ...concepts[0],
          slug: 'lost',
          links: [Object.assign({}, good, { sourceRef: 's99' })],
        });
      });
      const result = await importKnowledgeExport(receiver, file);
      expect(result.droppedLinkCount).toBe(3);
      const concepts = receiver.store.listConcepts(result.baseId);
      expect(concepts.map((concept) => concept.slug)).toEqual(['cursor']);
      expect(receiver.store.listLinks(concepts[0].id)).toHaveLength(1);
    });

    /** A long parent heading that every one of the short sections repeats. */
    function explosive(heading: string, line: string): string {
      return `# ${heading}\n${`## c\n${line}\n`.repeat(2_000)}`;
    }

    it('refuses a small text that would derive a huge one, and leaves nothing', async () => {
      const text = explosive('h'.repeat(10_000), 'text');
      expect(text).toHaveLength(30_003);
      const file = forge(exportFile((await seed()).baseId), ({ sources }) => {
        sources.push(structuredClone({ ...sources[0], ref: 's2' }));
        sources[1].documents[0].text = text;
      });
      const failure = importKnowledgeExport(receiver, file);
      await expect(failure).rejects.toMatchObject({
        code: 'too-large',
        message:
          'This knowledge base file cannot be imported, because its documents ' +
          'have too many sections or headings that are too long.',
      });
      for (const table of ['base', 'source', 'document', 'chunk']) {
        expect(rowCount(receiver, `knowledge_${table}`)).toBe(0);
      }
    });

    it('reports the import error when the cleanup fails too', async () => {
      const text = explosive('h'.repeat(10_000), 'text');
      const file = forge(exportFile((await seed()).baseId), ({ sources }) => {
        sources.push(structuredClone({ ...sources[0], ref: 's2' }));
        sources[1].documents[0].text = text;
      });
      jest.spyOn(receiver.store, 'deleteBase').mockImplementation(() => {
        throw new Error('database is locked');
      });
      await expect(importKnowledgeExport(receiver, file)).rejects.toMatchObject(
        { code: 'too-large' },
      );
    });

    it('applies the same limits to a rejected text that the user keeps later', async () => {
      const file = forge(exportFile((await seed()).baseId), ({ sources }) => {
        // Not English, so the import rejects it and makes no chunk of it.
        sources[0].documents[0].text = explosive('zz '.repeat(3_330), 'zzzz');
      });
      const { baseId } = await importKnowledgeExport(receiver, file);
      const { store } = receiver;
      const [source] = store.listSources(baseId);
      const rejected = store
        .listDocuments(source.id)
        .find((document) => document.qualityStatus === 'rejected');
      if (!rejected) throw new Error('no document was rejected');
      store.setReviewDecision({
        sourceId: source.id,
        documentId: rejected.id,
        decision: 'keep',
      });
      await expect(receiver.pipeline.prepare(source.id)).rejects.toMatchObject({
        code: 'too-large',
      });
      expect(store.documentIdsWithChunks(source.id)).not.toContain(rejected.id);
    });

    describe('a link to one of several passages under one anchor', () => {
      const LONG = Array.from(
        { length: 60 },
        (_, index) => `Step ${index} of the setup. ${PROSE}`,
      ).join('\n\n');
      const REPEATED = [
        `# Setup\n\nInstall the client from ${ROOT}/pkg first.`,
        '## Example\n\nThe first example.',
        '## Example\n\nThe second example.',
        '## Same\n\nEqual text.',
        '## Same\n\nEqual text.',
        `## Long\n\n${LONG}`,
      ].join('\n\n');

      async function seedRepeated(): Promise<Seeded> {
        const base = await seed();
        const id = addDocument(sender, base.sourceId, 'twice.md', REPEATED);
        await sender.pipeline.prepare(base.sourceId);
        return { ...base, document: () => id };
      }

      /** The linked passages of the import, as text and position. */
      function linkedPassages(baseId: string): unknown[] {
        return receiver.db
          .prepare(
            `SELECT c.ord AS ord, c.text AS text, l.confirmation_status AS status
               FROM knowledge_concept_link l
               JOIN knowledge_concept k ON k.id = l.concept_id
               JOIN knowledge_chunk c ON c.id = l.chunk_id
              WHERE k.base_id = ? ORDER BY k.slug`,
          )
          .all(baseId);
      }

      it('resolves to the same passage after a round trip', async () => {
        const base = await seedRepeated();
        link(sender, base, 'a-second', { anchor: 'example', nth: 1 });
        link(sender, base, 'b-equal', { anchor: 'same', nth: 1 });
        link(sender, base, 'c-part', { anchor: 'long', nth: 2 });
        link(sender, base, 'd-redacted', { anchor: 'setup' });

        const result = await importKnowledgeExport(
          receiver,
          exportFile(base.baseId),
        );
        expect(result.droppedLinkCount).toBe(0);
        const part = sender.db
          .prepare(
            `SELECT ord, text FROM knowledge_chunk
              WHERE document_id = ? AND anchor = 'long' ORDER BY ord LIMIT 1 OFFSET 2`,
          )
          .get(base.document('')) as { ord: number; text: string };
        expect(linkedPassages(result.baseId)).toEqual([
          { ord: 2, text: 'The second example.', status: 'pending' },
          { ord: 4, text: 'Equal text.', status: 'pending' },
          { ...part, status: 'pending' },
          {
            ord: 0,
            text: 'Install the client from [path]/pkg first.',
            status: 'pending',
          },
        ]);
      });

      it('drops and counts an ambiguous anchor without the passage', async () => {
        const base = await seedRepeated();
        link(sender, base, 'ambiguous', { anchor: 'example', nth: 1 });
        link(sender, base, 'unique', { anchor: 'setup' });
        const file = forge(exportFile(base.baseId), ({ concepts }) => {
          for (const { links } of concepts) {
            for (const entry of links) Reflect.deleteProperty(entry, 'passage');
          }
        });

        const result = await importKnowledgeExport(
          receiver,
          parseKnowledgeExport(JSON.stringify(file)),
        );
        expect(result.droppedLinkCount).toBe(1);
        expect(linkedPassages(result.baseId)).toEqual([
          expect.objectContaining({ ord: 0 }),
        ]);
      });

      it('drops a passage that no text under the anchor matches', async () => {
        const base = await seedRepeated();
        link(sender, base, 'unknown', { anchor: 'example', nth: 1 });
        const file = forge(exportFile(base.baseId), ({ concepts }) => {
          Object.assign(concepts[0].links[0], {
            passage: { ordinal: 2, digest: 'a'.repeat(64) },
          });
        });
        const result = await importKnowledgeExport(receiver, file);
        expect(result.droppedLinkCount).toBe(1);
      });
    });

    it('names a base as unfinished until its import ends', async () => {
      const file = exportFile((await seed()).baseId);
      const { store } = receiver;
      const names = () => store.listBases().map((base) => base.name);
      // The app exits here: `prepare` never settles and nothing cleans up.
      let entered = false;
      void importKnowledgeExport(
        {
          store,
          pipeline: {
            prepare: () => {
              entered = true;
              return new Promise(() => undefined);
            },
          },
        },
        file,
      );
      while (!entered) await new Promise((resolve) => setImmediate(resolve));
      expect(names()).toEqual(['Widget handbook (import not finished)']);

      // What it left behind does not stop or rename the next import.
      const result = await importKnowledgeExport(receiver, file);
      expect(result.renamed).toBe(false);
      expect(names()).toEqual([
        'Widget handbook',
        'Widget handbook (import not finished)',
      ]);
    });

    it('removes the half-built base when a later source fails', async () => {
      const file = forge(exportFile((await seed()).baseId), ({ sources }) => {
        sources.push({ ...sources[0], ref: 's2' });
      });
      const other = await seed(receiver);
      const before = dump(receiver, other.baseId);
      let runs = 0;
      const pipeline: Pick<KnowledgePipeline, 'prepare'> = {
        prepare: (sourceId, options) => {
          runs += 1;
          if (runs === 2) return Promise.reject(new Error('disk full'));
          return receiver.pipeline.prepare(sourceId, options);
        },
      };
      await expect(
        importKnowledgeExport({ store: receiver.store, pipeline }, file),
      ).rejects.toThrow('disk full');
      expect(runs).toBe(2);
      expect(receiver.store.listBases().map((b) => b.id)).toEqual([
        other.baseId,
      ]);
      expect(rowCount(receiver, 'knowledge_source')).toBe(1);
      expect(rowCount(receiver, 'knowledge_document')).toBe(2);
      expect(dump(receiver, other.baseId)).toBe(before);
    });
  });
});
