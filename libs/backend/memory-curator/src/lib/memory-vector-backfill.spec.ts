import 'reflect-metadata';
import {
  VectorIndexRegistry,
  VectorIndexSchemaService,
} from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import { createMemoryOwnershipFixture } from './testing/memory-ownership.fixture';
import { localSpace } from './scoped-vector-search';
import {
  countMemoryChunks,
  readMemoryPage,
  publishMemoryPage,
} from './memory-vector-backfill';

it('rolls back stale pages after text, owner, root and reused rowid changes, then retries', async () => {
  const fixture = await createMemoryOwnershipFixture({
    logger: {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger,
    prefix: 'ptah-memory-page-',
  });
  const { db } = fixture;
  try {
    fixture.seedOwnershipCorpus();
    const route = new VectorIndexSchemaService(db).ensure(
      localSpace(),
      'memory',
    );
    if (!route) throw new Error('Missing route');
    const registry = new VectorIndexRegistry(db);
    const lease = registry.claim(route, 'test', 60000);
    if (!lease) throw new Error('Missing lease');
    const progress = {
      stage: 'embedding',
      cursor: null,
      completed: 0,
      total: countMemoryChunks(db),
    };
    const page = readMemoryPage(db, lease, null);
    if (!page) throw new Error('Missing page');
    expect(page.rows.length).toBeGreaterThan(1);
    const vectors = page.rows.map(() => new Float32Array(route.dim));
    const last = page.rows[page.rows.length - 1];
    for (const change of [
      { owner_bot_id: 'foreign' },
      { workspace_root: 'foreign' },
      { text: 'different' },
    ]) {
      const rows = [...page.rows.slice(0, -1), { ...last, ...change }];
      expect(
        publishMemoryPage(db, lease, progress, { ...page, rows }, vectors),
      ).toBeNull();
    }
    db.prepare('DELETE FROM memory_chunks WHERE id=?').run(last.id);
    db.prepare(
      `INSERT INTO memory_chunks(rowid,id,memory_id,text,owned,ord,created_at,token_count) VALUES (?,'replacement',?,?,?,99,1,1)`,
    ).run(last.rowid, last.memory_id, last.text, last.owned);
    expect(publishMemoryPage(db, lease, progress, page, vectors)).toBeNull();
    expect(
      db.prepare('SELECT COUNT(*) n FROM memory_chunks_vec').get(),
    ).toEqual({ n: 0 });
    const fresh = readMemoryPage(db, lease, null);
    if (!fresh) throw new Error('Missing fresh');
    expect(
      publishMemoryPage(db, lease, progress, fresh, vectors),
    ).not.toBeNull();
    expect(
      db.prepare('SELECT COUNT(*) n FROM memory_chunks_vec').get(),
    ).toEqual({ n: progress.total });
  } finally {
    fixture.close();
  }
});
