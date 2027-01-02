import type {
  Delivery,
  Intent,
  Op,
  Owner,
  Ref,
  RenderRow,
} from '@ptah-extension/chat-types';
import { z } from 'zod';
import { createRemoteTranscriptProject } from '../utils/remote-transcript';

export type UITransport = ((
  owner: Owner,
  intent: Intent,
) => Promise<Delivery>) & {
  /**
   * Transports with the same scope share their submitted drafts. Without a
   * scope, only the adapters of this transport share them.
   */
  readonly draftScope?: object;
};

export interface RemoteChatScope {
  readonly owner: Owner;
  readonly connectionGeneration: number;
}

/** Resolved by the store for this view, never supplied by the intent. */
export interface RemoteChatGrant extends RemoteChatScope {
  readonly work: Ref | null;
}

const id = z.string().min(1);
const counter = z.int().nonnegative();
const work = z
  .strictObject({ workspaceId: id, workId: id, generation: counter })
  .readonly();
const binding = z
  .discriminatedUnion('phase', [
    z.strictObject({ phase: z.literal('draft') }),
    z.strictObject({ phase: z.literal('starting'), operationId: id }),
    z.strictObject({ phase: z.literal('unbound'), work }),
    z.strictObject({ phase: z.literal('bound'), sessionId: id }),
  ])
  .readonly();
const ownerSchema = z
  .strictObject({
    ownerId: id,
    revision: counter,
    tabId: id.optional(),
    target: z
      .strictObject({
        kind: z.literal('remote'),
        location: z
          .strictObject({
            machineId: id,
            workerId: id,
            workspaceId: id,
            label: z.string(),
            workspaceLabel: z.string(),
          })
          .readonly(),
        binding,
      })
      .readonly(),
  })
  .readonly();

type RemoteOwner = z.infer<typeof ownerSchema>;

function viewKey(owner: RemoteOwner): string {
  const { location, binding } = owner.target;
  return JSON.stringify([
    owner.ownerId,
    owner.revision,
    location.machineId,
    location.workerId,
    location.workspaceId,
    binding,
  ]);
}

function operation<K extends Op, S extends z.ZodType>(op: K, input: S) {
  return z.strictObject({ owner: ownerSchema, op: z.literal(op), input });
}

// Only machine operations reach the transport. Destination selection, shell
// actions, presentation and local handles stay with the dispatcher.
const command = z.discriminatedUnion('op', [
  operation('catalog', z.null()),
  operation(
    'selectModel',
    z.strictObject({
      model: id,
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable(),
    }),
  ),
  operation(
    'selectMode',
    z.strictObject({ mode: z.enum(['ask', 'auto-edit', 'plan', 'yolo']) }),
  ),
  operation(
    'send',
    z.strictObject({ text: z.string(), draftRevision: counter }),
  ),
  operation('stop', z.strictObject({ work })),
  operation(
    'permission',
    z.strictObject({
      requestId: id,
      work,
      value: z.union([
        z.strictObject({ decision: z.enum(['allow', 'always']) }),
        z.strictObject({
          decision: z.literal('deny'),
          reason: z.string().optional(),
        }),
      ]),
    }),
  ),
  operation(
    'question',
    z.strictObject({ requestId: id, work, answers: z.record(id, z.string()) }),
  ),
  operation('list', z.null()),
  operation('open', z.null()),
  operation('refresh', z.null()),
  operation('subscribe', z.null()),
  operation('replay', z.strictObject({ epoch: id, afterSeq: counter })),
  operation('detach', z.null()),
  operation('retryConnection', z.null()),
]);

const blockedTransport: UITransport = async () => ({
  state: 'blocked',
  reason: 'Remote chat transport is unavailable.',
});

function sameWork(expected: Ref, current: Ref | null): boolean {
  return (
    current !== null &&
    expected.workspaceId === current.workspaceId &&
    expected.workId === current.workId &&
    expected.generation === current.generation
  );
}

/**
 * Submitted draft revisions of each view owner and project. They outlive an
 * adapter, because a reconnect or a rebind builds a new adapter for the same
 * draft while the first delivery can still be uncertain.
 */
const submittedDrafts = new WeakMap<object, Map<string, Set<number>>>();

function submittedBy(
  { ownerId, target: { location } }: RemoteOwner,
  transport: UITransport,
): Set<number> {
  const scope = transport.draftScope ?? transport;
  const owners = submittedDrafts.get(scope) ?? new Map<string, Set<number>>();
  submittedDrafts.set(scope, owners);
  const key = JSON.stringify([
    ownerId,
    location.machineId,
    location.workerId,
    location.workspaceId,
  ]);
  const revisions = owners.get(key) ?? new Set<number>();
  owners.set(key, revisions);
  return revisions;
}

const LIFECYCLE_OPS: ReadonlySet<Op> = new Set<Op>([
  'retryConnection',
  'open',
  'subscribe',
  'replay',
  'refresh',
  'detach',
]);

/** One adapter per view lifetime. Replace it on rebind or reconnect. */
export class RemoteChatAdapter {
  private readonly owner: RemoteOwner;
  private readonly generation: number;
  private readonly key: string;
  private readonly sentDrafts: Set<number>;
  private project: ReturnType<typeof createRemoteTranscriptProject> | null;

  public constructor(
    scope: RemoteChatScope,
    private readonly resolveGrant: (
      purpose: 'event' | 'action',
      op?: Op,
    ) => RemoteChatGrant | null,
    private readonly transport: UITransport = blockedTransport,
  ) {
    this.owner = ownerSchema.parse(scope.owner);
    this.generation = counter.parse(scope.connectionGeneration);
    this.key = viewKey(this.owner);
    this.sentDrafts = submittedBy(this.owner, transport);
    this.project = createRemoteTranscriptProject(this.owner);
  }

  public release(): void {
    this.project = null;
  }

  private matches(scope: RemoteChatScope): boolean {
    const parsed = ownerSchema.safeParse(scope.owner);
    return (
      parsed.success &&
      scope.connectionGeneration === this.generation &&
      viewKey(parsed.data) === this.key
    );
  }

  private hasGrant(
    purpose: 'event' | 'action',
    expected?: Ref,
    op?: Op,
  ): boolean {
    if (!this.project) return false;
    try {
      const grant = this.resolveGrant(purpose, op);
      if (!grant || !this.matches(grant)) return false;
      const { location, binding } = this.owner.target;
      if (grant.work && grant.work.workspaceId !== location.workspaceId)
        return false;
      const bypassWorkBinding = op !== undefined && LIFECYCLE_OPS.has(op);
      if (
        !bypassWorkBinding &&
        binding.phase === 'unbound' &&
        !sameWork(binding.work, grant.work)
      )
        return false;
      return !expected || sameWork(expected, grant.work);
    } catch {
      // degradation-audit: optional-capability - fail closed to false when grant resolution
      // throws so unverified actions and events remain blocked.
      return false;
    }
  }

  /** Source is captured at subscription time, never reconstructed from focus. */
  public projectEvent(
    source: RemoteChatScope,
    event: unknown,
  ): readonly RenderRow[] | null {
    if (
      !this.hasGrant('event') ||
      !this.matches(source) ||
      this.owner.target.binding.phase !== 'bound'
    )
      return null;
    return this.project?.(this.owner, event) ?? null;
  }

  public async dispatch(intent: Intent): Promise<Delivery> {
    const parsed = command.safeParse(intent);
    if (!parsed.success || viewKey(parsed.data.owner) !== this.key) {
      return { state: 'blocked', reason: 'Invalid remote chat intent.' };
    }
    const { op, input } = parsed.data;
    const expected = input && 'work' in input ? input.work : undefined;
    if (!this.hasGrant('action', expected, op)) {
      return {
        state: 'blocked',
        reason: 'Remote chat access or work is no longer current.',
      };
    }
    // Reserve before entering transport. Only a definite refusal permits retry.
    const revision =
      parsed.data.op === 'send' ? parsed.data.input.draftRevision : undefined;
    if (revision !== undefined) {
      if (this.sentDrafts.has(revision))
        return {
          state: 'blocked',
          reason: 'This draft has already been submitted.',
        };
      this.sentDrafts.add(revision);
    }
    try {
      const result = await this.transport(this.owner, {
        ...parsed.data,
        owner: this.owner,
      });
      // A definite refusal frees the draft for a later adapter too, also
      // when this view went stale meanwhile.
      if (revision !== undefined && result.state === 'blocked')
        this.sentDrafts.delete(revision);
      if (this.hasGrant('action', expected, op)) return result;
    } catch {
      // The worker may have received the command. Never retry from the view.
    }
    return {
      state: 'unknown',
      reason: 'Remote chat delivery could not be confirmed.',
    };
  }
}
