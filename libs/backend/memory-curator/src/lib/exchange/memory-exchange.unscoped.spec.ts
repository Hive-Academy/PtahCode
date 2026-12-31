/**
 * With no folder open there is no workspace to hold a workspace memory, and an
 * unscoped memory would be read in every workspace once it is accepted.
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

const parse = (scope: 'workspace' | 'unscoped', ...items: MemoryExportItem[]) =>
  parseMemoryExportSection({ scope, items });

describe('memory import without a workspace', () => {
  let fixture: MemoryOwnershipFixture;
  let store: MemoryStore;

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-memory-unscoped-',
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

  it.each([[undefined], [null], ['']])(
    'refuses workspace memories for the root %j',
    async (workspaceRoot) => {
      await expect(
        importMemoryExportSection(store, parse('workspace', item()), {
          workspaceRoot,
        }),
      ).rejects.toMatchObject({
        name: 'MemoryExchangeError',
        message: 'Open a folder to import the memories in this file',
      });
      expect(store.all()).toEqual([]);
    },
  );

  it('accepts a workspace section that has no memories', async () => {
    expect(await importMemoryExportSection(store, parse('workspace'))).toEqual({
      importedCount: 0,
      duplicateCount: 0,
    });
  });

  it('keeps unscoped memories unscoped', async () => {
    await importMemoryExportSection(store, parse('unscoped', item()));
    expect(store.all()).toMatchObject([{ workspaceRoot: null }]);
  });

  it('holds workspace memories in the open workspace', async () => {
    await importMemoryExportSection(store, parse('workspace', item()), {
      workspaceRoot: FIXTURE_ROOT_W1,
    });
    expect(store.all()).toMatchObject([{ workspaceRoot: FIXTURE_ROOT_W1 }]);
  });
});
