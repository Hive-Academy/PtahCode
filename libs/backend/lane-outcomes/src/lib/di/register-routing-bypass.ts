import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import { PERSISTENCE_TOKENS, type SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS, type IWorkspaceProvider } from '@ptah-extension/platform-core';
import { RoutingBypassReader } from '../bypass/routing-bypass-reader.service';
import { RoutingBypassRecorder } from '../bypass/routing-bypass-recorder.service';
import { SqliteRoutingBypassStore } from '../bypass/sqlite-routing-bypass.store';
import type { LaneOutcomeLogger } from '../lane-outcome-logger';
import { LANE_OUTCOME_TOKENS } from './tokens';

export function registerRoutingBypassServices(
  container: DependencyContainer,
  logger: LaneOutcomeLogger,
): boolean {
  const connectionToken = PERSISTENCE_TOKENS.SQLITE_CONNECTION;
  if (!container.isRegistered(connectionToken, true)) return false;

  const { BYPASS_STORE, BYPASS_RECORDER, BYPASS_READER } = LANE_OUTCOME_TOKENS;
  container.register(BYPASS_STORE, {
    useFactory: instanceCachingFactory((c) =>
      new SqliteRoutingBypassStore(c.resolve<SqliteConnectionService>(connectionToken))),
  });
  container.register(BYPASS_RECORDER, {
    useFactory: instanceCachingFactory((c) =>
      new RoutingBypassRecorder(c.resolve<SqliteRoutingBypassStore>(BYPASS_STORE), logger)),
  });
  container.register(BYPASS_READER, {
    useFactory: instanceCachingFactory((c) => new RoutingBypassReader(
      c.resolve<SqliteRoutingBypassStore>(BYPASS_STORE),
      c.resolve<RoutingBypassRecorder>(BYPASS_RECORDER),
      c.isRegistered(PLATFORM_TOKENS.WORKSPACE_PROVIDER, true)
        ? c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
        : undefined,
    )),
  });
  return true;
}
