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

  /**
   * `SqliteConnectionService` publishes its handle before it applies the
   * migrations, so `isOpen` is true while the schema is still incomplete. This
   * fixture reproduces that order: the handle opens at once, the migrations
   * finish only when the test releases them.
   */
  function migratingConnection(): {
    connection: { isOpen: boolean; openAndMigrate: jest.Mock };
    finish: () => void;
  } {
    let release: () => void = () => undefined;
    const migrated = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = { open: false };
    const connection = {
      get isOpen(): boolean {
        return state.open;
      },
      openAndMigrate: jest.fn(async () => {
        state.open = true;
        await migrated;
      }),
    };
    return {
      connection: connection as unknown as {
        isOpen: boolean;
        openAndMigrate: jest.Mock;
      },
      finish: release,
    };
  }

  it('waits for the migrations of an open in flight instead of the open state', async () => {
    const scope = rootContainer.createChildContainer();
    try {
      const { connection, finish } = migratingConnection();
      scope.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        useValue: connection,
      });
      const openDatabase = createCliAccountDatabaseOpener(scope);
      let firstDone = false;
      let secondDone = false;
      const first = openDatabase().then(() => {
        firstDone = true;
      });
      // The handle is published, so `isOpen` is true while the schema is still
      // incomplete. A caller that honored that state would query it now.
      await Promise.resolve();
      expect(connection.isOpen).toBe(true);
      const second = openDatabase().then(() => {
        secondDone = true;
      });
      await Promise.resolve();
      expect(firstDone).toBe(false);
      expect(secondDone).toBe(false);

      finish();
      await Promise.all([first, second]);
      expect(firstDone).toBe(true);
      expect(secondDone).toBe(true);
      expect(connection.openAndMigrate).toHaveBeenCalledTimes(1);
    } finally {
      scope.dispose();
    }
  });

  it('shares one open between the lane opener and the reconciliation opener', async () => {
    const scope = rootContainer.createChildContainer();
    try {
      const { connection, finish } = migratingConnection();
      scope.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        useValue: connection,
      });
      // The lane factory and the reconciliation sources build one opener each.
      const laneOpen = createCliAccountDatabaseOpener(scope);
      const passOpen = createCliAccountDatabaseOpener(scope);
      let passDone = false;
      const launch = laneOpen();
      await Promise.resolve();
      const pass = passOpen().then(() => {
        passDone = true;
      });
      await Promise.resolve();
      expect(passDone).toBe(false);

      finish();
      await Promise.all([launch, pass]);
      expect(passDone).toBe(true);
      expect(connection.openAndMigrate).toHaveBeenCalledTimes(1);
    } finally {
      scope.dispose();
    }
  });
});
