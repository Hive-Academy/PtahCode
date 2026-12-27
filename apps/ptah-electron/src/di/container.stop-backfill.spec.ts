import 'reflect-metadata';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { ElectronDIContainer } from './container';
import { RepositoryIdentityBackfillService } from '@ptah-extension/usage-analytics';

type RootStub = {
  isRegistered: jest.Mock;
  resolve: jest.Mock;
};

function setRoot(root: RootStub | undefined): void {
  (ElectronDIContainer as unknown as { _root: unknown })._root = root;
}

describe('ElectronDIContainer.stopRepositoryIdentityBackfill', () => {
  afterEach(() => setRoot(undefined));

  it('does not resolve the backfill service when SQLite is not registered', () => {
    const stop = jest.fn();
    const root: RootStub = {
      // The service entry exists, but its SQLite dependency does not.
      isRegistered: jest.fn(
        (token: unknown) => token === RepositoryIdentityBackfillService,
      ),
      resolve: jest.fn(() => {
        throw new Error('unregistered dependency');
      }),
    };
    setRoot(root);
    expect(() =>
      ElectronDIContainer.stopRepositoryIdentityBackfill(),
    ).not.toThrow();
    expect(root.resolve).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it('stops the service when SQLite and the service are registered', () => {
    const stop = jest.fn();
    const root: RootStub = {
      isRegistered: jest.fn(
        (token: unknown) =>
          token === PERSISTENCE_TOKENS.SQLITE_CONNECTION ||
          token === RepositoryIdentityBackfillService,
      ),
      resolve: jest.fn(() => ({ stop })),
    };
    setRoot(root);
    ElectronDIContainer.stopRepositoryIdentityBackfill();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
