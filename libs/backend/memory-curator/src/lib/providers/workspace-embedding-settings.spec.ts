import 'reflect-metadata';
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
  expect(readSelection(db, '/a')).toEqual({
    revision: 0,
    config: { providerId: 'local' },
  });
  expect(configure(db, '/a', 0, config, false)).toBe(true);
  expect(authorize(db, '/a')).toBeUndefined();
  expect(configure(db, '/a', 0, config, true)).toBe(false);
  expect(configure(db, '/a', 1, config, true)).toBe(true);
  expect(authorize(db, '/a')?.config.endpoint).toBe(
    'https://one.example/v1/embeddings',
  );
  expect(authorize(db, '/b')).toBeUndefined();
  expect(configure(db, '/a', 2, { ...config, model: 'other' }, false)).toBe(
    true,
  );
  expect(authorize(db, '/a')).toBeUndefined();
  expect(configure(db, '/a', 3, { providerId: 'local' }, false)).toBe(true);
  expect(readSelection(db, '/a').revision).toBe(4);
});
it.each([
  "workspace_root='/b'",
  "endpoint='https://other.example/v1/embeddings'",
  'dim=64',
  "model_id='other'",
  "provider_id='jina'",
])('rejects a copied consent after %s', (change) => {
  const { db } = fixture;
  configure(db, '/a', 0, config, true);
  db.exec('UPDATE embedding_workspace SET ' + change);
  expect(authorize(db, '/a') ?? authorize(db, '/b')).toBeUndefined();
});
it('binds native rerank and displays the actual loopback destination', () => {
  const { db } = fixture;
  configure(
    db,
    '/a',
    0,
    {
      ...config,
      providerId: 'voyage',
      endpoint: 'https://api.voyageai.com',
      rerankModel: 'rank',
    },
    true,
  );
  expect(authorize(db, '/a')).toBeDefined();
  db.exec("UPDATE embedding_workspace SET rerank_model='other'");
  expect(authorize(db, '/a')).toBeUndefined();
  configure(
    db,
    '/a',
    1,
    { ...config, endpoint: 'http://localhost:1234' },
    false,
  );
  expect(authorize(db, '/a')?.config.endpoint).toBe(
    'http://localhost:1234/v1/embeddings',
  );
});
