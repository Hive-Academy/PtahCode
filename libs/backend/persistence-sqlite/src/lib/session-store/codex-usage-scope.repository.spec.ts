import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { container } from 'tsyringe';
import type { Logger } from '@ptah-extension/vscode-core';
import { SqliteMigrationRunner } from '../migration-runner';
import type { SqliteDatabase } from '../sqlite-connection.service';
import { CodexUsageScopeRepository } from './codex-usage-scope.repository';
import { registerSessionStoreServices } from './register-session-store';
import { SessionStatsRepository } from './session-stats-repository';
import { SESSION_STORE_MIGRATIONS } from './session-store-migrations';

const firstFingerprint = 'a'.repeat(64);
const secondFingerprint = 'b'.repeat(64);
const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

function migrate(raw: DatabaseSync) {
  const db = raw as unknown as SqliteDatabase;
  return new SqliteMigrationRunner(db, logger).applyAll(SESSION_STORE_MIGRATIONS, { vecExtensionLoaded: false });
}

function repositoryFor(raw: DatabaseSync) {
  const store = { ready: async () => raw as unknown as SqliteDatabase };
  return new CodexUsageScopeRepository(store, new SessionStatsRepository(store));
}

function scopeRows(raw: DatabaseSync) {
  return raw.prepare(`SELECT route_fingerprint, legacy_keys, claimed_at
    FROM codex_import_key_scope ORDER BY legacy_keys DESC, route_fingerprint`).all();
}

describe('CodexUsageScopeRepository', () => {
  it('leaves ownership open when an unregistered home asks first', async () => {
    const raw = new DatabaseSync(':memory:');
    try {
      await migrate(raw);
      const repository = repositoryFor(raw);
      expect(await repository.claimLegacyScope(secondFingerprint)).toEqual({ ownerExists: false, legacyOwner: false });
      expect(scopeRows(raw)).toEqual([
        { route_fingerprint: secondFingerprint, legacy_keys: 0, claimed_at: expect.any(Number) },
      ]);
      expect(await repository.claimLegacyScope(firstFingerprint, { eligible: true })).toEqual({
        ownerExists: true, legacyOwner: true,
      });
      expect(await repository.claimLegacyScope(secondFingerprint)).toEqual({ ownerExists: true, legacyOwner: false });
    } finally {
      raw.close();
    }
  });

  it('keeps the first owner and records subsequent fingerprints without changing either row on repeat claims', async () => {
    const raw = new DatabaseSync(':memory:');
    try {
      await migrate(raw);
      const repository = repositoryFor(raw);
      expect(await repository.claimLegacyScope(firstFingerprint, { eligible: true })).toEqual({ ownerExists: true, legacyOwner: true });
      expect(await repository.claimLegacyScope(secondFingerprint)).toEqual({ ownerExists: true, legacyOwner: false });
      const rows = scopeRows(raw);
      expect(rows).toEqual([
        { route_fingerprint: firstFingerprint, legacy_keys: 1, claimed_at: expect.any(Number) },
        { route_fingerprint: secondFingerprint, legacy_keys: 0, claimed_at: expect.any(Number) },
      ]);

      const now = jest.spyOn(Date, 'now').mockReturnValue(1);
      try {
        expect(await repository.claimLegacyScope(secondFingerprint)).toEqual({ ownerExists: true, legacyOwner: false });
        expect(await repository.claimLegacyScope(firstFingerprint)).toEqual({ ownerExists: true, legacyOwner: true });
        expect(scopeRows(raw)).toEqual(rows);
      } finally {
        now.mockRestore();
      }
    } finally {
      raw.close();
    }
  });

  it.each([
    [firstFingerprint, secondFingerprint],
    [secondFingerprint, firstFingerprint],
  ])('persists a single winner across connections and restart (%s first)', async (first, second) => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-codex-scope-'));
    const file = join(dir, 'sessions.sqlite');
    try {
      const firstDb = new DatabaseSync(file);
      try {
        await migrate(firstDb);
        const secondDb = new DatabaseSync(file);
        try {
          const results = await Promise.all([
            repositoryFor(firstDb).claimLegacyScope(first, { eligible: true }),
            repositoryFor(secondDb).claimLegacyScope(second, { eligible: true }),
          ]);
          expect(results).toEqual([{ ownerExists: true, legacyOwner: true }, { ownerExists: true, legacyOwner: false }]);
          expect(scopeRows(secondDb).map(({ route_fingerprint, legacy_keys }) => ({ route_fingerprint, legacy_keys })))
            .toEqual([
              { route_fingerprint: first, legacy_keys: 1 },
              { route_fingerprint: second, legacy_keys: 0 },
            ]);
        } finally {
          secondDb.close();
        }
      } finally {
        firstDb.close();
      }

      const reopenedDb = new DatabaseSync(file);
      try {
        const reopened = repositoryFor(reopenedDb);
        expect(await reopened.claimLegacyScope(second)).toEqual({ ownerExists: true, legacyOwner: false });
        expect(await reopened.claimLegacyScope(first)).toEqual({ ownerExists: true, legacyOwner: true });
      } finally {
        reopenedDb.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('propagates a busy ledger error and claims ownership after the write lock is released', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptah-codex-scope-'));
    const file = join(dir, 'sessions.sqlite');
    try {
      const firstDb = new DatabaseSync(file);
      try {
        await migrate(firstDb);
        const secondDb = new DatabaseSync(file);
        try {
          secondDb.exec('PRAGMA busy_timeout = 20');
          const repository = repositoryFor(secondDb);

          firstDb.exec('BEGIN IMMEDIATE');
          try {
            await expect(repository.claimLegacyScope(secondFingerprint)).rejects.toThrow('database is locked');
            expect(scopeRows(secondDb)).toEqual([]);
          } finally {
            firstDb.exec('ROLLBACK');
          }

          expect(await repository.claimLegacyScope(secondFingerprint, { eligible: true })).toEqual({ ownerExists: true, legacyOwner: true });
          expect(scopeRows(firstDb)).toEqual([
            { route_fingerprint: secondFingerprint, legacy_keys: 1, claimed_at: expect.any(Number) },
          ]);
        } finally {
          secondDb.close();
        }
      } finally {
        firstDb.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['empty', ''],
    ['short', firstFingerprint.slice(1)],
    ['long', firstFingerprint + 'a'],
    ['uppercase', firstFingerprint.toUpperCase()],
    ['non-hex', 'z' + firstFingerprint.slice(1)],
    ['newline', '\n' + firstFingerprint.slice(1)],
  ])('rejects a %s fingerprint before opening the ledger', async (_name, fingerprint) => {
    const store = { ready: jest.fn() };
    const repository = new CodexUsageScopeRepository(store, new SessionStatsRepository(store));
    await expect(repository.claimLegacyScope(fingerprint)).rejects.toThrow(/^Invalid Codex route fingerprint$/);
    expect(store.ready).not.toHaveBeenCalled();
  });

  it('rolls back the provisional owner when the second insert fails', async () => {
    const raw = new DatabaseSync(':memory:');
    try {
      await migrate(raw);
      const repository = repositoryFor(raw);
      raw.exec(`CREATE TRIGGER reject_scoped_insert BEFORE INSERT ON codex_import_key_scope
        WHEN NEW.legacy_keys = 0 BEGIN
          SELECT RAISE(ABORT, 'scope insert failed');
        END`);
      await expect(repository.claimLegacyScope(firstFingerprint, { eligible: true })).rejects.toThrow('scope insert failed');
      expect(scopeRows(raw)).toEqual([]);

      raw.exec('DROP TRIGGER reject_scoped_insert');
      expect(await repository.claimLegacyScope(secondFingerprint, { eligible: true })).toEqual({ ownerExists: true, legacyOwner: true });
    } finally {
      raw.close();
    }
  });

  it('registers the returned repository by class', () => {
    jest.useFakeTimers();
    try {
      const child = container.createChildContainer();
      const registered = registerSessionStoreServices(child, logger as unknown as Logger, {
        host: 'cli',
        dbPath: ':memory:',
      });
      expect(child.resolve(CodexUsageScopeRepository)).toBe(registered.codexUsageScope);
    } finally {
      jest.useRealTimers();
    }
  });
});
