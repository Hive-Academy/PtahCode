import 'reflect-metadata';
import {
  VectorIndexRegistry,
  VectorIndexSchemaService,
} from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import { createMemoryOwnershipFixture } from './testing/memory-ownership.fixture';
import { localSpace } from './scoped-vector-search';
import {
  normalizeCodeHashes,
  countCodeHashes,
  readCodePage,
  publishCodePage,
} from './code-vector-backfill';

it('normalizes old hashes, rejects changed representatives and retries one vector per text', async () => {
  const fixture = await createMemoryOwnershipFixture({
    logger: {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger,
    prefix: 'ptah-hashes-',
  });
  const { db } = fixture;
  try {
    const route = new VectorIndexSchemaService(db).ensure(localSpace(), 'code');
    if (!route) throw new Error('Missing route');
    const registry = new VectorIndexRegistry(db);
    const lease = registry.claim(route, 'test', 60000);
    if (!lease) throw new Error('Missing lease');
    for (const id of ['a', 'b'])
      db.prepare(
        `INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,text_hash,token_count,created_at,updated_at) VALUES (?,?,'x','function','f','f','same',?,1,1,1)`,
      ).run(id, id, id);
    const progress = { stage: 'hash', cursor: null, completed: 0, total: 2 };
    db.exec(
      "CREATE TRIGGER reject_rewrite BEFORE UPDATE OF text_hash ON code_symbols WHEN old.text_hash=new.text_hash BEGIN SELECT RAISE(ABORT,'redundant hash write'); END",
    );
    const first = normalizeCodeHashes(db, lease, progress);
    if (!first) throw new Error('Missing first page');
    const next = normalizeCodeHashes(db, first, progress);
    if (!next) throw new Error('Missing next');
    expect(countCodeHashes(db)).toBe(1);
    const page = readCodePage(db, next, null);
    if (!page) throw new Error('Missing page');
    expect(page.sources).toHaveLength(1);
    const vector = [new Float32Array(route.dim)];
    db.prepare('DELETE FROM code_symbols WHERE id=?').run(page.sources[0].id);
    expect(publishCodePage(db, next, progress, page, vector)).toBeNull();
    const retry = readCodePage(db, next, null);
    if (!retry) throw new Error('Missing retry');
    const done = publishCodePage(db, next, progress, retry, vector);
    if (!done) throw new Error('Missing done');
    expect(readCodePage(db, done, null)?.sources).toEqual([]);
  } finally {
    fixture.close();
  }
});
