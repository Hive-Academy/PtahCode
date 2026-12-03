/**
 * Bot-access helpers of a curation pass: the capture-time owner resolution,
 * the partition binding and coalescing key of a bot pass, and the
 * partition-aware merge-target check. Pure functions over their arguments, so
 * `MemoryCuratorService` and the boot-scan runner share one implementation.
 */
import type { Logger } from '@ptah-extension/vscode-core';
import {
  MemoryOwnershipError,
  assertAdmitted,
  type AdmittedBotAccess,
  type CaptureOwnerResolution,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import { blankToUndefined } from '@ptah-extension/shared';
import { memoryId, type MemoryId } from './memory.types';
import type { MemoryStore } from './memory.store';

/** The resolution of a bot-owned session. */
export type BotCaptureOwner = Extract<CaptureOwnerResolution, { kind: 'bot' }>;

/** The resolver surface a capture entry needs. */
export type CaptureOwnerResolver = Pick<
  IMemoryOwnerResolver,
  'resolveForSession'
>;

const ORDINARY_OWNER: CaptureOwnerResolution = { kind: 'none' };

/**
 * Resolve a capture entry's owner before it reads a transcript or drains a
 * queue. `null` means DEFER: the resolver refused (`MemoryOwnershipError`, a
 * lookup error or an incomplete gate included) and the caller must read,
 * drain, mark and write nothing. The refusal is logged here with its code.
 *
 * Without a resolver (a host that registers no bot memory) every session is
 * ordinary, which is today's behaviour. Any other error is rethrown: the
 * resolver maps untyped failures to `MEMORY_UNAVAILABLE` itself.
 */
export function resolveCaptureOwner(
  resolver: CaptureOwnerResolver | null | undefined,
  sessionId: string,
  cwd: string | null,
  logger: Logger,
  source: 'precompact' | 'boot-scan',
): CaptureOwnerResolution | null {
  if (!resolver) return ORDINARY_OWNER;
  try {
    return resolver.resolveForSession(sessionId, cwd);
  } catch (error: unknown) {
    if (!(error instanceof MemoryOwnershipError)) throw error;
    logger.warn('[memory-curator] capture deferred; session owner refused', {
      source,
      sessionId,
      code: error.code,
    });
    return null;
  }
}

/**
 * Whether a re-resolution names the same capture owner as the first one: the
 * same kind and, for a bot, the same principal, partition kind, owner and
 * root. `null` (a refusal or a hold) never matches. A capture entry that
 * resolved its owner before an `await` re-resolves after it and defers on a
 * mismatch.
 */
export function sameCaptureOwner(
  before: CaptureOwnerResolution,
  after: CaptureOwnerResolution | null,
): boolean {
  if (after === null) return false;
  if (before.kind === 'none' || after.kind === 'none') {
    return before.kind === after.kind;
  }
  const a = before.access.partition;
  const b = after.access.partition;
  return (
    before.access.principalBotId === after.access.principalBotId &&
    a.kind === b.kind &&
    a.root === b.root &&
    (a.kind === 'owned' ? a.ownerBotId : '') ===
      (b.kind === 'owned' ? b.ownerBotId : '')
  );
}

/** The fields of a curate input the bot binding reads and rewrites. */
interface PartitionBoundInput {
  readonly sessionId: string;
  readonly workspaceRoot?: string | null;
  readonly access?: AdmittedBotAccess;
}

/**
 * Entry checks of a bot pass, before any queueing or provider call: the
 * access must be a minted admission, and the pass may only write to the
 * partition's own root. A pass that names no root takes the partition root.
 * The access object is passed on as is, never rebuilt. An input without
 * access is returned unchanged.
 */
export function bindToPartition<T extends PartitionBoundInput>(input: T): T {
  const access = input.access;
  if (access === undefined) return input;
  assertAdmitted(access);
  const root = access.partition.root;
  if (
    input.workspaceRoot !== undefined &&
    input.workspaceRoot !== null &&
    input.workspaceRoot !== root
  ) {
    throw new MemoryOwnershipError(
      'ROOT_RULE_VIOLATION',
      'curate workspaceRoot does not match the bot memory partition root',
    );
  }
  return { ...input, workspaceRoot: root };
}

/**
 * The coalescing-key prefix of a bot pass: principal, partition kind and owner.
 * Ordinary passes have none, so their keys are unchanged.
 */
function botKeyPrefix(access: AdmittedBotAccess): string {
  const owner =
    access.partition.kind === 'owned' ? access.partition.ownerBotId : '';
  return `bot:${access.principalBotId}:${access.partition.kind}:${owner}|`;
}

/**
 * The in-flight coalescing key of a curate pass, or `null` when this run must
 * NOT coalesce.
 *
 * Coalescing is keyed on identity, and an empty session id is not one. Two
 * unrelated sessions in the same workspace both arriving with `''` produced
 * the identical key `"/ws::"`, so the second caller was handed the FIRST
 * session's promise: session B's transcript was never curated, while its
 * caller received A's `CuratorRunStats` and reported success. Silent
 * cross-session curation loss, indistinguishable from a clean run.
 *
 * Returning `null` lets both runs proceed independently. It is deliberately
 * not a rejection — the transcript is still real work, and the memories it
 * produces are stored with a NULL session (see {@link MemoryStore}), which is
 * the honest record of "we do not know which session this came from".
 *
 * A bot pass carries its partition and principal in a prefix, so it never
 * coalesces with an ordinary pass (or another partition's pass) of the same
 * session. The prefix sits before the root, and `rekeySession` splits on the
 * LAST `::`, so the suffix migration is unaffected.
 */
export function curateCoalesceKey(input: PartitionBoundInput): string | null {
  const sessionId = blankToUndefined(input.sessionId);
  if (sessionId === undefined) return null;
  const prefix = input.access === undefined ? '' : botKeyPrefix(input.access);
  return `${prefix}${input.workspaceRoot ?? ''}::${sessionId}`;
}

/**
 * The merge target the resolver chose, or `null` when the draft must be
 * inserted as new (TASK_2026_563 M5 criterion 8). The id must be in the
 * candidate list this pass sent, and `getMergeTarget` must confirm an active
 * (not quarantined) row in exactly this workspace — and, for a bot pass, in
 * the access partition.
 */
export function eligibleMergeTarget(
  store: Pick<MemoryStore, 'getMergeTarget'>,
  logger: Logger,
  mergeTargetId: string,
  candidateIds: ReadonlySet<string>,
  workspaceRoot: string | null,
  access: AdmittedBotAccess | undefined,
): MemoryId | null {
  const refused = (reason: string): void =>
    logger.info(
      '[memory-curator] resolver merge target refused; inserting the draft as new',
      { mergeTargetId, reason },
    );
  if (!candidateIds.has(mergeTargetId)) {
    refused('not-in-candidates');
    return null;
  }
  const target = store.getMergeTarget(
    memoryId(mergeTargetId),
    workspaceRoot,
    ...(access === undefined ? [] : [access.partition]),
  );
  if (target === null) refused('ineligible');
  return target;
}
