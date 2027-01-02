/**
 * A JSON file can carry control characters as escapes. They are not stored, and
 * they do not hide a duplicate, a path or a credential.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import { MemoryStore } from '../memory.store';
import {
  FIXTURE_ROOT_W1,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from '../testing/memory-ownership.fixture';
import type { MemoryExportItem } from './memory-exchange-format';
import {
  importMemoryExportSection,
  parseMemoryExportSection,
} from './memory-importer';

const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;

function item(overrides: Partial<MemoryExportItem> = {}): MemoryExportItem {
  return {
    ref: 'm1',
    tier: 'recall',
    kind: 'fact',
    type: 'discovery',
    subject: 'paging',
    content: 'Pages start at one.',
    chunks: [],
    salience: 0.4,
    decayRate: 0.01,
    request: null,
    investigated: null,
    learned: null,
    completed: null,
    nextSteps: null,
    concepts: [],
    files: [],
    ...overrides,
  };
}

/** What a host does: the section comes from JSON text. */
const fromJson = (...items: MemoryExportItem[]) =>
  parseMemoryExportSection(
    JSON.parse(JSON.stringify({ scope: 'workspace', items })),
  );

describe('control characters in imported memories', () => {
  let fixture: MemoryOwnershipFixture;
  let store: MemoryStore;

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-memory-controls-',
    });
    store = new MemoryStore(
      logger,
      fixture.connection,
      { dim: 384, modelId: '', embed: async () => [] } as unknown as IEmbedder,
      {
        available: false,
        getStatus: () => ({ available: false }),
      } as unknown as VecStatusService,
      null,
      fixture.liveness,
    );
  });

  afterEach(() => fixture.close());

  const importItems = (...items: MemoryExportItem[]) =>
    importMemoryExportSection(store, fromJson(...items), {
      workspaceRoot: FIXTURE_ROOT_W1,
    });

  it('stores no field with a control character, and keeps line breaks and tabs', async () => {
    const dirty = 'a\u0007b\u0000c\u001b[31m\u007f\td\r\ne';
    const clean = 'abc[31m\td\r\ne';
    await importItems(
      item({
        subject: `s${dirty}`,
        content: dirty,
        chunks: [{ ord: 0, text: dirty }],
        request: dirty,
        investigated: dirty,
        learned: dirty,
        completed: dirty,
        nextSteps: dirty,
        concepts: [dirty],
        files: ['src/a\u0007.ts'],
      }),
    );
    const [row] = store.all();
    expect(row).toMatchObject({
      subject: `s${clean}`,
      content: clean,
      request: clean,
      investigated: clean,
      learned: clean,
      completed: clean,
      nextSteps: clean,
      concepts: [clean],
      files: ['src/a.ts'],
    });
    expect(store.getChunks(row.id).map((chunk) => chunk.text)).toEqual([clean]);
  });

  it('counts a memory as a duplicate of its clean text', async () => {
    await importItems(item());
    const dirty = item({
      subject: 'pag\u0007ing',
      content: 'Pages\u0007 start at one.',
    });
    expect(await importItems(dirty)).toEqual({
      importedCount: 0,
      duplicateCount: 1,
    });
  });

  it('removes a path and a credential that a control character splits', async () => {
    // Invented, and split so no scanner takes it for a real one.
    const secret = ['ghp', 'x1Y2z3'.repeat(6)].join('_');
    await importItems(
      item({
        content: `/ho\u0007me/dev/a.ts ${secret.slice(0, 9)}\u0007${secret.slice(9)}`,
      }),
    );
    const [row] = store.all();
    expect(row.content).toBe('[path] [REDACTED]');
  });
});
