import 'reflect-metadata';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { container as rootContainer } from 'tsyringe';
import {
  closeAccountDatabase,
  createCliAccountDatabaseOpener,
} from './cli-account-database';

describe('closeAccountDatabase', () => {
  it('closes an open connection and leaves a closed one alone', () => {
    const scope = rootContainer.createChildContainer();
    try {
      let open = true;
      const close = jest.fn(() => { open = false; });
      scope.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        useValue: { get isOpen() { return open; }, close },
      });
      closeAccountDatabase(scope);
      expect(close).toHaveBeenCalledTimes(1);
      closeAccountDatabase(scope);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      scope.dispose();
    }
  });

  it('does nothing when the host registers no connection', () => {
    const scope = rootContainer.createChildContainer();
    try {
      expect(() => closeAccountDatabase(scope)).not.toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('opens a connection again after the host closed it', async () => {
    const scope = rootContainer.createChildContainer();
    try {
      let open = false;
      const openAndMigrate = jest.fn(async () => { open = true; });
      scope.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        useValue: {
          get isOpen() { return open; },
          openAndMigrate,
          close: () => { open = false; },
        },
      });
      const openDatabase = createCliAccountDatabaseOpener(scope);
      await openDatabase();
      expect(openAndMigrate).toHaveBeenCalledTimes(1);
      await openDatabase();
      expect(openAndMigrate).toHaveBeenCalledTimes(1);
      // A database reset closes the connection: the next caller must open it again.
      closeAccountDatabase(scope);
      await openDatabase();
      expect(openAndMigrate).toHaveBeenCalledTimes(2);
    } finally {
      scope.dispose();
    }
  });
});
