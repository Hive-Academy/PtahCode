/**
 * Lane spend ledger wiring shared by the Electron and CLI composition roots.
 *
 * The ledger is owner-keyed (one Anthropic key or Codex home across every
 * workspace) and loads its table once at construction, so it sits on the
 * GLOBAL state storage, like auth-providers' plan-limit ledger, never on the
 * workspace-scoped one that swaps folders at runtime.
 *
 * COMPILER-ENFORCEABLE BOUNDARY, as in `register-platform-agnostic.ts`: this
 * file must NOT import `vscode` at runtime.
 */

import type { DependencyContainer } from 'tsyringe';
import {
  CompositeSessionUsageSink,
  PLATFORM_TOKENS,
  type IStateStorage,
  type SessionUsageSink,
} from '@ptah-extension/platform-core';
import type { Logger } from '../logging/logger';
import { LaneSpendLedgerService } from '../services/lane-spend-ledger.service';
import { LANE_SPEND_LEDGER, LANE_SPEND_READER } from './tokens';

/**
 * Bind `LANE_SPEND_LEDGER`/`LANE_SPEND_READER` and rebind
 * `PLATFORM_TOKENS.SESSION_USAGE_SINK` to a fan-out over `primaryUsageSink`
 * (the session store's sink) and the ledger.
 *
 * Call it right after `registerSessionStoreServices`, with that call's
 * `usageSink`, before anything resolves the usage sink. tsyringe's `resolve`
 * returns the LAST registration of a token (`Registry.get` reads the tail of
 * the token's registration list), so the composite supersedes the plain sink
 * for every consumer; no consumer reads this token with `resolveAll`.
 */
export function registerLaneSpendServices(
  container: DependencyContainer,
  primaryUsageSink: SessionUsageSink,
  logger: Logger,
): LaneSpendLedgerService {
  const ledger = new LaneSpendLedgerService(
    container.resolve<IStateStorage>(PLATFORM_TOKENS.STATE_STORAGE),
    logger,
  );
  container.register(LANE_SPEND_LEDGER, { useValue: ledger });
  container.register(LANE_SPEND_READER, { useValue: ledger });
  container.register(PLATFORM_TOKENS.SESSION_USAGE_SINK, {
    useValue: new CompositeSessionUsageSink(primaryUsageSink, [ledger], logger),
  });
  return ledger;
}
