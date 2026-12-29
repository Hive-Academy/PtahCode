import type {
  BotDefinition,
  BotScope,
  BotRetention,
  BotAvatarMediaType,
} from '@ptah-extension/shared';

/** Raw storage is always returned, including unsupported or damaged snapshots. */
export interface StoredBot {
  raw: unknown;
  definition: BotDefinition | null;
  diagnostics: readonly string[];
}
export interface BotRevision {
  botId: string;
  revision: number;
  schemaVersion: number;
  definitionJson: string;
  createdAt: number;
}
export interface InvalidBotRevision {
  raw: unknown;
  diagnostics: readonly string[];
}
export interface BotAvatarImage {
  imageId: string;
  mediaType: BotAvatarMediaType;
  bytes: Uint8Array;
  ownerBotId: string | null;
  expiresAt: number | null;
}
export interface BotWriteResult {
  changed: boolean;
  definition: BotDefinition;
}
export interface BotDeleteResult {
  revisionsRemoved: number;
  imagesRemoved: number;
}
export type BotRepositoryErrorCode =
  'conflict' | 'not-found' | 'invalid' | 'scope-denied' | 'quota';
export class BotRepositoryError extends Error {
  constructor(
    readonly code: BotRepositoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BotRepositoryError';
  }
}
/**
 * Runs synchronously inside `BotRepository.delete`'s transaction. It returns
 * nothing: a caller that needs a result captures it in its own closure.
 */
export type BotDeleteHook = (botId: string, retention: BotRetention) => void;
/**
 * Scope-free liveness lookup for owners of bot data. Returns the bot whether
 * or not it is archived, and null when it does not exist or is tombstoned.
 */
export interface BotLivenessReader {
  findLiveById(id: string): StoredBot | null;
}
/** Scope roots must already be canonicalized and authorized by the caller.
 * workspace_root is compared exactly, except that Windows ignores case (the
 * platform is case-insensitive): any casing of the stored spelling matches,
 * but the separators must match. The 20 MiB quota covers staged images only;
 * claimed images are retained for immutable history without that quota.
 * list/get exclude tombstones; revisions returns [] for a deleted bot.
 * A later authorized retained-history read path is outside this port.
 * Every mutation is synchronous and atomic on the shared connection.
 * This repository owns only definitions, revisions and avatars. Memory and run
 * ownership belong to the application, which may pass `inTransaction` hooks to
 * `delete`: they run synchronously inside the delete transaction, on the same
 * connection, after the revision check and before the tombstone write. A hook
 * throw rolls back the tombstone and every purge; a failed tombstone write
 * rolls back every hook statement. A hook must not open its own transaction.
 */
export interface BotRepository {
  list(scope: BotScope): StoredBot[];
  get(id: string, scope: BotScope): StoredBot | null;
  revisions(id: string, scope: BotScope): (BotRevision | InvalidBotRevision)[];
  save(
    definition: BotDefinition,
    expectedRevision: number | null,
  ): BotWriteResult;
  delete(
    id: string,
    scope: BotScope,
    expectedRevision: number,
    retention: BotRetention,
    inTransaction?: readonly BotDeleteHook[],
  ): BotDeleteResult;
  stageAvatar(
    imageId: string,
    scope: BotScope,
    mediaType: BotAvatarMediaType,
    bytes: Uint8Array,
  ): BotAvatarImage;
  readAvatar(imageId: string, scope: BotScope): BotAvatarImage | null;
}
