import 'reflect-metadata';
import { renameSync, symlinkSync, unlinkSync, mkdirSync } from 'node:fs';
import { embeddingDirectories } from '../testing/embedding-directories.fixture';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from '../testing/memory-ownership.fixture';
import {
  authorize,
  configure,
  readSelection,
} from './workspace-embedding-settings';
const folder = embeddingDirectories(() => fixture.dbPath);
const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;
const config = {
  providerId: 'openai-compat',
  endpoint: 'https://one.example',
  model: 'model',
  dimension: 32,
} as const;
let fixture: MemoryOwnershipFixture;
beforeEach(async () => {
  fixture = await createMemoryOwnershipFixture({ logger });
});
afterEach(() => fixture.close());
it('starts local and requires a fresh decision for each selection, across repeated reads', () => {
  const { db } = fixture;
  expect(readSelection(db, folder('a'))).toEqual({
    revision: 0,
    config: { providerId: 'local' },
  });
  expect(configure(db, folder('a'), 0, config, false)).toBe(true);
  expect(authorize(db, folder('a'))).toBeUndefined();
  expect(configure(db, folder('a'), 0, config, true)).toBe(false);
  expect(configure(db, folder('a'), 1, config, true)).toBe(true);
  expect(authorize(db, folder('a'))?.config.endpoint).toBe(
    'https://one.example/v1/embeddings',
  );
  expect(authorize(db, folder('b'))).toBeUndefined();
  expect(
    configure(db, folder('a'), 2, { ...config, model: 'other' }, false),
  ).toBe(true);
  expect(authorize(db, folder('a'))).toBeUndefined();
  expect(configure(db, folder('a'), 3, { providerId: 'local' }, false)).toBe(
    true,
  );
  expect(readSelection(db, folder('a')).revision).toBe(4);
});
it.each([
  'workspace_root=?,source_root=?',
  "endpoint='https://other.example/v1/embeddings'",
  'dim=64',
  "model_id='other'",
  "provider_id='jina'",
])('rejects a copied consent after %s', (change) => {
  const { db } = fixture;
  configure(db, folder('a'), 0, config, true);
  if (change.includes('?'))
    db.prepare('UPDATE embedding_workspace SET ' + change).run(
      folder('b'),
      folder('b'),
    );
  else db.exec('UPDATE embedding_workspace SET ' + change);
  expect(
    authorize(db, folder('a')) ?? authorize(db, folder('b')),
  ).toBeUndefined();
});
it('binds native rerank and displays the actual loopback destination', () => {
  const { db } = fixture;
  configure(
    db,
    folder('a'),
    0,
    {
      ...config,
      providerId: 'voyage',
      endpoint: 'https://api.voyageai.com',
      rerankModel: 'rank',
    },
    true,
  );
  expect(authorize(db, folder('a'))).toBeDefined();
  db.exec("UPDATE embedding_workspace SET rerank_model='other'");
  expect(authorize(db, folder('a'))).toBeUndefined();
  configure(
    db,
    folder('a'),
    1,
    { ...config, endpoint: 'http://localhost:1234' },
    false,
  );
  expect(authorize(db, folder('a'))?.config.endpoint).toBe(
    'http://localhost:1234/v1/embeddings',
  );
});

it('shares consent and revocation across aliases and refuses a retargeted link', () => {
  const { db } = fixture;
  const a = folder('a'),
    alias = a + '-link';
  symlinkSync(a, alias, 'junction');
  configure(db, alias, 0, config, true);
  expect(authorize(db, a)).toBeDefined();
  expect(configure(db, a, 1, { providerId: 'local' }, false)).toBe(true);
  expect(authorize(db, alias)).toBeUndefined();
  configure(db, alias, 2, config, true);
  unlinkSync(alias);
  symlinkSync(folder('b'), alias, 'junction');
  expect(authorize(db, alias)).toBeUndefined();
  expect(authorize(db, a)).toBeUndefined();
});
it('fails closed on missing or replaced directories', () => {
  const { db } = fixture;
  const root = folder('a');
  configure(db, root, 0, config, true);
  renameSync(root, root + '-old');
  expect(authorize(db, root)).toBeUndefined();
  expect(() => configure(db, root, 1, config, true)).toThrow();
  mkdirSync(root);
  expect(authorize(db, root)).toBeUndefined();
  expect(configure(db, root, 1, config, true)).toBe(true);
  expect(authorize(db, root)).toBeDefined();
});
