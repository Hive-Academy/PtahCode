/**
 * A folder name may end in a space, so `/w/p ` and `/w/p` are two workspaces.
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import { MemoryStore } from '../memory.store';
import {
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from '../testing/memory-ownership.fixture';
import { MemoryExchangeRedactor } from './memory-exchange-redaction';
import { buildMemoryExportSection } from './memory-exporter';

const PLAIN_ROOT = '/w/p';
const SPACED_ROOT = '/w/p ';

describe('memory export of a root that ends in a space', () => {
  let fixture: MemoryOwnershipFixture;
  let store: MemoryStore;

  beforeEach(async () => {
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger;
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-memory-root-',
    });
    store = new MemoryStore(
      logger,
      fixture.connection,
      {
        dim: 384,
        modelId: 'test',
        embed: async () => [],
      } as unknown as IEmbedder,
      {
        available: false,
        getStatus: () => ({ available: false }),
      } as unknown as VecStatusService,
      null,
      fixture.liveness,
    );
  });

  afterEach(() => fixture.close());

  const add = (content: string, workspaceRoot: string | null) =>
    store.insertMemoryWithChunks(
      { tier: 'recall', kind: 'fact', content, workspaceRoot },
      [{ ord: 0, text: content, tokenCount: 1 }],
    );

  const exported = (workspaceRoot: string | null) => {
    const { section } = buildMemoryExportSection(store, { workspaceRoot });
    return {
      scope: section.scope,
      contents: section.items.map((item) => item.content),
    };
  };

  it('exports nothing of the sibling folder without the space', async () => {
    await add('sibling', PLAIN_ROOT);
    expect(exported(SPACED_ROOT)).toEqual({ scope: 'workspace', contents: [] });
  });

  it('exports the rows of exactly that folder', async () => {
    await add('sibling', PLAIN_ROOT);
    await add('own', SPACED_ROOT);
    expect(exported(SPACED_ROOT).contents).toEqual(['own']);
    expect(exported(PLAIN_ROOT).contents).toEqual(['sibling']);
  });

  it.each([[null], ['']])('reads %j as no workspace', async (root) => {
    await add('unscoped', null);
    await add('sibling', PLAIN_ROOT);
    expect(exported(root)).toEqual({
      scope: 'unscoped',
      contents: ['unscoped'],
    });
  });

  it('removes both spellings of the root from text', () => {
    const redactor = new MemoryExchangeRedactor(SPACED_ROOT);
    expect(redactor.text('open /w/p /src/a.ts')).toBe('open [path]/src/a.ts');
    expect(redactor.text('open /w/p%20/src/a.ts')).toBe('open [path]/src/a.ts');
    expect(redactor.text('open /w/p/src/a.ts')).toBe('open [path]/src/a.ts');
  });

  it('makes the files of exactly that root relative', () => {
    const redactor = new MemoryExchangeRedactor(SPACED_ROOT);
    expect(redactor.files(['/w/p /src/a.ts', '/w/p/src/b.ts'])).toEqual([
      'src/a.ts',
    ]);
  });
});
