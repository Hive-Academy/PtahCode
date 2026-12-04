/**
 * Null implementations of the memory ports.
 *
 * Hosts without a memory subsystem (no SQLite, no embedder worker) still have
 * always-on consumers that inject these tokens — `MemoryPromptInjector` and
 * `CodeSymbolIndexerService`. They register these no-ops instead, which keeps
 * the "missing capability" decision in one place next to the contract rather
 * than re-inlined per host.
 *
 * Stateless and immutable, so a single frozen instance is shared.
 */

import type { IMemoryLister, IMemoryReader } from './memory-reader.port';
import type { IMemoryUsageRecorder } from './memory-usage-recorder.port';
import type { ISymbolSink } from './symbol-sink.port';
import {
  assertAdmitted,
  MemoryOwnershipError,
  type IBotMemoryAccess,
} from './memory-owner';

/** Recalls nothing. `bm25Only` is true — there is no vector index to consult. */
export const NullMemoryReader: IMemoryReader = Object.freeze({
  search: () => Promise.resolve({ hits: [], bm25Only: true }),
});

/** Lists nothing. */
export const NullMemoryLister: IMemoryLister = Object.freeze({
  listAll: () => ({ memories: [], total: 0 }),
});

/** Accepts explicit-use notifications without persisting them. */
export const NullMemoryUsageRecorder: IMemoryUsageRecorder = Object.freeze({
  recordUse: () => undefined,
});

/** Swallows symbol chunks; nothing is persisted and nothing was deleted. */
export const NullSymbolSink: ISymbolSink = Object.freeze({
  deleteSymbolsForFile: () => 0,
  insertSymbols: () => Promise.resolve(undefined),
  replaceFileSymbols: () => Promise.resolve(undefined),
  purgeMissing: () => 0,
});

/**
 * Refuses every bot memory call. Owned access is never served as empty
 * success by a host without the memory subsystem: a missing or invalid access
 * is `OWNER_CONTEXT_MISSING` first, then every call is `MEMORY_UNAVAILABLE`.
 * Promise-returning methods reject instead of throwing synchronously.
 */
function refuseBotMemory(access: unknown): never {
  assertAdmitted(access);
  throw new MemoryOwnershipError(
    'MEMORY_UNAVAILABLE',
    'Bot memory is not available on this host',
  );
}

export const NullBotMemoryAccess: IBotMemoryAccess = Object.freeze({
  search: async (access) => refuseBotMemory(access),
  searchIndex: async (access) => refuseBotMemory(access),
  timeline: async (access) => refuseBotMemory(access),
  getObservations: async (access) => refuseBotMemory(access),
  listSnapshot: async (access) => refuseBotMemory(access),
  listAll: (access) => refuseBotMemory(access),
  getRevision: (access) => refuseBotMemory(access),
  getById: (access) => refuseBotMemory(access),
  getChunks: async (access) => refuseBotMemory(access),
  setPinned: (access) => refuseBotMemory(access),
  forget: (access) => refuseBotMemory(access),
  restoreQuarantined: (access) => refuseBotMemory(access),
  appendChunks: async (access) => refuseBotMemory(access),
  recordUse: (access) => refuseBotMemory(access),
  upsertOwned: async (access) => refuseBotMemory(access),
} satisfies IBotMemoryAccess);
