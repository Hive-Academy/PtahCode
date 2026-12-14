import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CodexUsageScopeRepository,
  SessionStatsRepository,
  SessionStoreDatabase,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { container } from 'tsyringe';
import { CodexUsageRefResolver } from './codex-usage-ref.resolver';

const firstRoute = { routeFingerprint: 'a'.repeat(64), profileId: null, legacyEligible: true };
const secondRoute = { routeFingerprint: 'b'.repeat(64), profileId: null };
const secondRef = `ambient:${secondRoute.routeFingerprint}`;
const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};
const unavailableStorageError = {
  name: 'ProviderAccountStoreError',
  code: 'unavailable-storage',
  message: 'The local account operation could not be completed.',
};

describe('CodexUsageRefResolver', () => {
  let directory: string;
  let database: SessionStoreDatabase;
  let repository: CodexUsageScopeRepository;

  function openLedger() {
    database = new SessionStoreDatabase(
      join(directory, 'sessions.sqlite'),
      logger,
      (path) => new DatabaseSync(path) as unknown as SqliteDatabase,
    );
    repository = new CodexUsageScopeRepository(
      database,
      new SessionStatsRepository(database),
    );
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ptah-codex-usage-ref-'));
    openLedger();
  });

  afterEach(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('keeps the first ambient owner when the ledger and resolver reopen', async () => {
    const resolver = new CodexUsageRefResolver(repository);
    await expect(resolver.resolve(firstRoute)).resolves.toBe('ambient');
    await expect(resolver.resolve(secondRoute)).resolves.toBe(secondRef);

    database.close();
    openLedger();
    const restarted = new CodexUsageRefResolver(repository);
    await expect(restarted.resolve(secondRoute)).resolves.toBe(secondRef);
    await expect(restarted.resolve(firstRoute)).resolves.toBe('ambient');
  });

  it.each([
    ['live', 'import'],
    ['import', 'live'],
  ] as const)(
    'agrees across resolvers when %s runs before %s',
    async (first, second) => {
      const callers = {
        live: new CodexUsageRefResolver(repository),
        import: new CodexUsageRefResolver(repository),
      };

      await expect(callers[first].resolve(firstRoute)).resolves.toBe('ambient');
      await expect(callers[second].resolve(secondRoute)).resolves.toBe(
        secondRef,
      );
      await expect(callers[second].resolve(firstRoute)).resolves.toBe(
        'ambient',
      );
      await expect(callers[first].resolve(secondRoute)).resolves.toBe(
        secondRef,
      );
    },
  );

  it('resolves an ambient route with only the ledger repository registered', async () => {
    const child = container.createChildContainer();
    child.registerInstance(CodexUsageScopeRepository, repository);

    await expect(
      child.resolve(CodexUsageRefResolver).resolve(firstRoute),
    ).resolves.toBe('ambient');
  });

  it.each(['x', 'x'.repeat(128)])(
    'returns a named profile ID without claiming the ledger',
    async (profileId) => {
      const claim = jest.spyOn(repository, 'claimLegacyScope');

      await expect(
        new CodexUsageRefResolver(repository).resolve({
          ...firstRoute,
          profileId,
        }),
      ).resolves.toBe(profileId);
      expect(claim).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['empty', ''],
    ['undefined', undefined as unknown as string],
    ['too long', 'x'.repeat(129)],
    ['legacy reference', 'ambient'],
    ['bare ambient prefix', 'ambient:'],
    ['scoped ambient reference', secondRef],
  ])(
    'rejects a %s profile ID without claiming the ledger',
    async (_label, profileId) => {
      const claim = jest.spyOn(repository, 'claimLegacyScope');

      await expect(
        new CodexUsageRefResolver(repository).resolve({
          ...firstRoute,
          profileId,
        }),
      ).rejects.toThrow(/^Invalid Codex usage profile ID$/);
      expect(claim).not.toHaveBeenCalled();
    },
  );

  it('redacts the ledger failure and retries the same fingerprint', async () => {
    const claim = jest.spyOn(repository, 'claimLegacyScope');
    const resolver = new CodexUsageRefResolver(repository);
    const privatePath = '/private/codex/sessions.sqlite';
    const db = await database.ready();
    db.exec(`CREATE TRIGGER reject_scope_claim BEFORE INSERT ON codex_import_key_scope
      BEGIN
        SELECT RAISE(ABORT, 'scope claim failed at ${privatePath} for ${firstRoute.routeFingerprint}');
      END`);

    const failure = resolver.resolve(firstRoute);
    await expect(failure).rejects.toMatchObject(unavailableStorageError);
    await expect(failure).rejects.not.toThrow(privatePath);
    await expect(failure).rejects.not.toThrow(firstRoute.routeFingerprint);
    db.exec('DROP TRIGGER reject_scope_claim');

    await expect(resolver.resolve(firstRoute)).resolves.toBe('ambient');
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it('rejects an invalid fingerprint on each attempt without memoizing the failure', async () => {
    const claim = jest.spyOn(repository, 'claimLegacyScope');
    const resolver = new CodexUsageRefResolver(repository);
    const route = { ...firstRoute, routeFingerprint: 'invalid-fingerprint' };

    await expect(resolver.resolve(route)).rejects.toMatchObject(
      unavailableStorageError,
    );
    await expect(resolver.resolve(route)).rejects.toMatchObject(
      unavailableStorageError,
    );
    expect(claim.mock.calls).toEqual([
      [route.routeFingerprint, { eligible: true }],
      [route.routeFingerprint, { eligible: true }],
    ]);
  });

  it('returns the same legacy reference for concurrent first calls for one fingerprint', async () => {
    const resolver = new CodexUsageRefResolver(repository);

    await expect(
      Promise.all([resolver.resolve(firstRoute), resolver.resolve(firstRoute)]),
    ).resolves.toEqual(['ambient', 'ambient']);
    await expect(resolver.resolve(secondRoute)).resolves.toBe(secondRef);
  });

  it('assigns the legacy reference to one fingerprint when two first calls run concurrently', async () => {
    const resolver = new CodexUsageRefResolver(repository);

    await expect(
      Promise.all([
        resolver.resolve(firstRoute),
        resolver.resolve(secondRoute),
      ]),
    ).resolves.toEqual(['ambient', secondRef]);
  });

  it('rechecks an unowned scope when the same home becomes registered', async () => {
    const claim = jest.spyOn(repository, 'claimLegacyScope');
    const resolver = new CodexUsageRefResolver(repository);
    await expect(resolver.resolve(secondRoute)).resolves.toBe(secondRef);
    await expect(resolver.resolve({ ...secondRoute, legacyEligible: true })).resolves.toBe('ambient');
    await expect(resolver.resolve(secondRoute)).resolves.toBe('ambient');
    expect(claim.mock.calls).toEqual([
      [secondRoute.routeFingerprint, { eligible: false }],
      [secondRoute.routeFingerprint, { eligible: true }],
    ]);
  });

  it('memoizes a successful ambient claim by fingerprint', async () => {
    const claim = jest.spyOn(repository, 'claimLegacyScope');
    const resolver = new CodexUsageRefResolver(repository);

    await expect(resolver.resolve(firstRoute)).resolves.toBe('ambient');
    await expect(resolver.resolve(secondRoute)).resolves.toBe(secondRef);
    await expect(resolver.resolve(firstRoute)).resolves.toBe('ambient');
    await expect(resolver.resolve(secondRoute)).resolves.toBe(secondRef);
    expect(claim.mock.calls).toEqual([
      [firstRoute.routeFingerprint, { eligible: true }],
      [secondRoute.routeFingerprint, { eligible: false }],
    ]);
  });
});
