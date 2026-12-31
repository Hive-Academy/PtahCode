import type { Id, TabOwner, Target } from '@ptah-extension/chat-types';
import { z } from 'zod';

export type { TabOwner } from '@ptah-extension/chat-types';

/** Looks up the owner of one tab. Null means refuse, never use another tab. */
export type ResolveOwner = (tabId: Id) => TabOwner | null;

/**
 * The identity fields of a tab record. They are `unknown` because a restored
 * record is external input; a `TabState` is assignable as it is.
 */
export interface TabTargetRecord {
  readonly target?: unknown;
  readonly claudeSessionId?: unknown;
}

const id = z.string().refine((value) => value.trim().length > 0);
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const machine = { machineId: id, workerId: id, label: z.string() };

const binding = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('draft') }).strict(),
  z.object({ phase: z.literal('starting'), operationId: id }).strict(),
  z
    .object({
      phase: z.literal('unbound'),
      work: z
        .object({ workspaceId: id, workId: id, generation: counter })
        .strict(),
    })
    .strict(),
  z.object({ phase: z.literal('bound'), sessionId: id }).strict(),
]);

const remote = z
  .object({
    kind: z.literal('remote'),
    location: z
      .object({ ...machine, workspaceId: id, workspaceLabel: z.string() })
      .strict(),
    binding,
  })
  .strict();

/** Unknown keys are refused: they can carry identity this version cannot read. */
const targetSchema: z.ZodType<Target> = z
  .discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('local'),
        workspaceKey: id.nullable(),
        sessionId: id.nullable(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('choosing'),
        machine: z.object(machine).strict(),
      })
      .strict(),
    remote,
    z.object({ kind: z.literal('quarantined'), reason: z.string() }).strict(),
  ])
  .refine(
    (target) =>
      target.kind !== 'remote' ||
      target.binding.phase !== 'unbound' ||
      target.binding.work.workspaceId === target.location.workspaceId,
  );

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** A validated, detached and frozen copy, or null when the value is malformed. */
function parseTarget(value: unknown): Target | null {
  const parsed = targetSchema.safeParse(value);
  return parsed.success ? deepFreeze(parsed.data) : null;
}

function quarantined(reason: string): Target {
  return deepFreeze<Target>({ kind: 'quarantined', reason });
}

/**
 * Read the target of a tab record.
 *
 * Only a record without a target and with a recognized local session identity
 * (a session id, or null for a draft) becomes a local target. Everything else
 * that cannot be trusted is quarantined, so it never falls back to a local
 * chat. `target: undefined` counts as absent, because JSON cannot store it.
 *
 * `workspaceKey` is the partition the record came from and is used only for
 * that migration.
 */
export function readTabTarget(
  record: TabTargetRecord,
  workspaceKey: Id | null,
): Target {
  const { target: stored, claudeSessionId } = record;
  if (stored === undefined) {
    return (
      parseTarget({
        kind: 'local',
        workspaceKey,
        sessionId: claudeSessionId,
      }) ?? quarantined('The saved session identity is not valid.')
    );
  }

  const target = parseTarget(stored);
  if (target === null) {
    return quarantined('The saved chat location is not valid.');
  }
  if (target.kind === 'quarantined') return target;

  // claudeSessionId is the local session only: it repeats a local target's
  // session and is null for every other kind.
  const expected = target.kind === 'local' ? target.sessionId : null;
  return claudeSessionId === expected
    ? target
    : quarantined('The saved chat location does not match its session.');
}

/** First snapshot of an owner. Null when an identity or the target is malformed. */
export function createTabOwner(
  tabId: Id,
  ownerId: Id,
  target: Target,
): TabOwner | null {
  const parsed = parseTarget(target);
  if (
    parsed === null ||
    !id.safeParse(tabId).success ||
    !id.safeParse(ownerId).success
  ) {
    return null;
  }
  return deepFreeze({ tabId, ownerId, revision: 0, target: parsed });
}

/**
 * Compare-and-swap: a new frozen snapshot at the next revision, or null when
 * `expected` is not the current owner or `target` is malformed. `current` never
 * changes; the caller stores the result.
 *
 * This checks identity only. Whether a tab may move from its current target to
 * the new one is the decision of the caller.
 */
export function replaceTabOwner(
  current: TabOwner | null,
  expected: TabOwner,
  target: Target,
): TabOwner | null {
  if (
    current === null ||
    current.tabId !== expected.tabId ||
    current.ownerId !== expected.ownerId ||
    current.revision !== expected.revision ||
    !counter.safeParse(current.revision + 1).success
  ) {
    return null;
  }
  const parsed = parseTarget(target);
  if (parsed === null) return null;
  return deepFreeze({
    tabId: current.tabId,
    ownerId: current.ownerId,
    revision: current.revision + 1,
    target: parsed,
  });
}
