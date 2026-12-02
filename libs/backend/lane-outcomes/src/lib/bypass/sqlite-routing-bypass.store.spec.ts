import 'reflect-metadata';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, type SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import type { RoutingBypassEvent } from '@ptah-extension/shared';
import { SqliteRoutingBypassStore } from './sqlite-routing-bypass.store';

const event: RoutingBypassEvent = {
  eventId: 'event', kind: 'pinned', sessionId: 'session', workspaceRoot: '/workspace',
  policy: 'enforce', hasPinReason: true, occurredAt: 10,
};

it('scopes the inclusive window, fills policy and reason buckets, and totals beyond the sorted 50-session cap', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(MIGRATIONS.find(({ version }) => version === 84)?.sql ?? '');
    const store = new SqliteRoutingBypassStore({ db: db as unknown as SqliteDatabase });
    await store.insertIfAbsent(event);
    await store.insertIfAbsent({ ...event, policy: 'off' });
    await store.insertIfAbsent({ ...event, eventId: 'off', policy: 'off', hasPinReason: false });
    await store.insertIfAbsent({ ...event, eventId: 'advise', policy: 'advise', hasPinReason: true });
    await store.insertIfAbsent({ ...event, eventId: 'other', workspaceRoot: '/workspace/sub' });
    await store.insertIfAbsent({ ...event, eventId: 'older', occurredAt: 9 });
    for (let index = 0; index < 51; index++) {
      const id = String(index).padStart(2, '0');
      await store.insertIfAbsent({ ...event, eventId: id, sessionId: id, kind: 'routed', occurredAt: 11 });
    }
    const { totals, sessions } = await store.aggregate({ sinceMs: 10, workspaceRoot: '/Workspace/' });
    expect(totals).toMatchObject({
      routedSpawns: 51, pinnedWithoutRoute: 3, enforceRefusals: 0, unroutedSubagentRuns: 0,
      pinnedByPolicy: { off: 1, advise: 1, enforce: 1 },
      pinnedByPinReason: { withPinReason: 2, withoutPinReason: 1 },
    });
    expect(sessions.map(({ sessionId }) => sessionId)).toEqual(
      Array.from({ length: 50 }, (_, i) => String(i).padStart(2, '0')),
    );
    expect((await store.aggregate({ sinceMs: 10, workspaceRoot: '/workspace/sub' })).sessions)
      .toEqual([expect.objectContaining({ sessionId: 'session', latestAt: 10, pinnedWithoutRoute: 1 })]);
  } finally {
    db.close();
  }
});

it('deduplicates a refusal across database reopen independently of a matching start suffix', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bypass-store-'));
  const file = join(dir, 'audit.sqlite');
  const refusal = { ...event, eventId: 'refusal:digest', kind: 'refusal' } as const;
  try {
    const first = new DatabaseSync(file);
    try {
      first.exec(MIGRATIONS.find(({ version }) => version === 84)?.sql ?? '');
      await new SqliteRoutingBypassStore({ db: first as unknown as SqliteDatabase }).insertIfAbsent(refusal);
    } finally {
      first.close();
    }
    const second = new DatabaseSync(file);
    try {
      const store = new SqliteRoutingBypassStore({ db: second as unknown as SqliteDatabase });
      await store.insertIfAbsent(refusal);
      await store.insertIfAbsent({ ...event, eventId: 'digest', kind: 'routed' });
      expect((await store.aggregate({ sinceMs: 0, workspaceRoot: event.workspaceRoot })).totals)
        .toMatchObject({ enforceRefusals: 1, routedSpawns: 1 });
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
