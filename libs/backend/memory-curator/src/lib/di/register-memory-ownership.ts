/**
 * Bot-private memory ownership wiring (bots phase 2a, plan section 4).
 *
 * `registerMemoryOwnershipServices` runs at the end of
 * `registerMemoryCuratorServices`, so Electron and the CLI get identical
 * bindings. Owner services are gated, not trusted by presence: a registrar
 * that throws part-way leaves `MEMORY_OWNERSHIP_GATE` incomplete, and
 * `MemoryOwnerLiveness.assertAvailable()` then refuses every owned call with
 * `MEMORY_UNAVAILABLE`.
 *
 * Hosts that catch a registrar failure (the CLI) call
 * `registerUnavailableMemoryOwnership` when `isMemoryOwnershipComplete` is
 * false. It registers refusing implementations over the owner tokens whether
 * or not they are already bound: tsyringe resolves the last registration, and
 * `resolveAll` of the participant token then yields only participants that
 * refuse (the gated real one reports unsupported).
 */
import { Lifecycle, type DependencyContainer } from 'tsyringe';
import { BOTS_TOKENS } from '@ptah-extension/bots';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  NullBotMemoryAccess,
  type AdmittedBotAccess,
  type CaptureOwnerResolution,
  type IBotMemoryAdmission,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import { MEMORY_TOKENS } from './tokens';
import { MemoryOwnerLiveness } from '../memory-owner-liveness';
import type { MemoryOwnershipGate } from '../memory-owner-liveness';
import { SqliteBotSessionProvenance } from '../sqlite-bot-session-provenance';
import { MemoryOwnerResolver } from '../memory-owner-resolver';
import { BotMemoryAccess } from '../bot-memory-access';
import { BotMemoryAdmission } from '../bot-memory-admission';
import { MemoryBotRetentionParticipant } from '../retention/memory-bot-retention.participant';
import { UnavailableMemoryRetentionParticipant } from '../retention/unavailable-memory-retention.participant';

/**
 * Binds the owner services. Requires the shared memory registrations
 * (`MEMORY_SEARCH`, `MEMORY_STORE`, `PLATFORM_TOKENS.MEMORY_WRITER`,
 * `MEMORY_LIFECYCLE_STORE`, `MEMORY_OWNERSHIP_GATE`) and the persistence
 * registrations (`SQLITE_CONNECTION`, `BOT_REPOSITORY`) plus `TOKENS.LOGGER`.
 */
export function registerMemoryOwnershipServices(
  container: DependencyContainer,
): void {
  // The full instance, not an `isLive`-only view: admission, access, the
  // resolver and the participant call `assertAvailable()` on it.
  container.register(
    MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS,
    { useClass: MemoryOwnerLiveness },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION,
    { useClass: SqliteBotSessionProvenance },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION,
    { useClass: BotMemoryAdmission },
    { lifecycle: Lifecycle.Singleton },
  );
  // Owned upsert goes through `PLATFORM_TOKENS.MEMORY_WRITER`, the singleton
  // `MemoryWriterAdapter` the shared registrar binds.
  container.register(
    MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS,
    { useClass: BotMemoryAccess },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
    { useClass: MemoryOwnerResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  // Multi-registration token: bots consumers read it with `resolveAll`.
  container.register(
    BOTS_TOKENS.RETENTION_PARTICIPANT,
    { useClass: MemoryBotRetentionParticipant },
    { lifecycle: Lifecycle.Singleton },
  );
}

/** True when the ownership gate is registered and registration completed. */
export function isMemoryOwnershipComplete(
  container: DependencyContainer,
): boolean {
  if (!container.isRegistered(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE, true)) {
    return false;
  }
  const gate = container.resolve<MemoryOwnershipGate>(
    MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE,
  );
  return gate.registrationComplete === true;
}

function memoryUnavailable(): MemoryOwnershipError {
  return new MemoryOwnershipError(
    'MEMORY_UNAVAILABLE',
    'Bot memory ownership is not available on this host',
  );
}

/** Admission for hosts without complete ownership wiring: always refuses. */
export const UnavailableBotMemoryAdmission: IBotMemoryAdmission =
  Object.freeze({
    admit(): AdmittedBotAccess {
      throw memoryUnavailable();
    },
  });

/**
 * Resolver for hosts without complete ownership wiring: always refuses, never
 * `none`, so a bot session is never captured as ordinary.
 */
export const UnavailableMemoryOwnerResolver: IMemoryOwnerResolver =
  Object.freeze({
    resolveForSession(): CaptureOwnerResolution {
      throw memoryUnavailable();
    },
  });

/**
 * Registers refusing owner implementations over `BOT_MEMORY_ACCESS`,
 * `BOT_MEMORY_ADMISSION`, `MEMORY_OWNER_RESOLVER` and
 * `BOTS_TOKENS.RETENTION_PARTICIPANT`, whether or not they are already bound.
 * Ordinary reader/lister fallbacks are untouched.
 */
export function registerUnavailableMemoryOwnership(
  container: DependencyContainer,
): void {
  container.register(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS, {
    useValue: NullBotMemoryAccess,
  });
  container.register(MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ADMISSION, {
    useValue: UnavailableBotMemoryAdmission,
  });
  container.register(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, {
    useValue: UnavailableMemoryOwnerResolver,
  });
  container.register(
    BOTS_TOKENS.RETENTION_PARTICIPANT,
    { useClass: UnavailableMemoryRetentionParticipant },
    { lifecycle: Lifecycle.Singleton },
  );
}
