import type {
  Actor,
  Card,
  Id,
  Live,
  Receipt,
  Ref,
  Session,
  V2,
  Work,
  Admin2,
} from '@ptah-extension/worker-protocol';
import type { WorkRegistry } from './work-registry';
import type { WorkerGrant } from '@ptah-extension/worker-protocol';
import { workerError, type WorkerError } from '@ptah-extension/worker-protocol';
import { WorkerSessionIndex } from './worker-session-index';

export type WorkerResource =
  | { readonly kind: 'machine' }
  | { readonly kind: 'workspace'; readonly workspaceId: string }
  | { readonly kind: 'session'; readonly sessionId: string }
  | { readonly kind: 'token' };

export class WorkerAuthorizer {
  constructor(
    private readonly machineId: string,
    private readonly sessions: WorkerSessionIndex,
  ) {}

  async check(
    grant: WorkerGrant,
    resources: readonly WorkerResource[],
  ): Promise<WorkerError | undefined> {
    const denied = workerError('NOT_FOUND_OR_FORBIDDEN');
    if (grant.machineId !== this.machineId) return denied;
    for (const resource of resources) {
      if (
        resource.kind === 'workspace' &&
        !grant.workspaceIds.includes(resource.workspaceId)
      )
        return denied;
      if (
        resource.kind === 'session' &&
        !(await this.sessions.workspaceOf(resource.sessionId, grant))
      )
        return denied;
    }
    return undefined;
  }
}

type Input = V2[keyof V2][0] | Admin2[keyof Admin2][0];
function sameRef(a: Ref, b: Ref): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.workId === b.workId &&
    a.generation === b.generation
  );
}
function label(actor: Actor, mine: boolean): Actor {
  return {
    mine,
    displayName:
      actor.displayName
        .replace(/[\p{C}\u2028\u2029]/gu, '')
        .trim()
        .slice(0, 128) || 'Worker',
  };
}

/** Access for one immutable socket grant. A null grant is reserved for local admin. */
export class ProfileAccess {
  constructor(
    private readonly sessions: WorkerSessionIndex,
    private readonly registry: WorkRegistry,
    readonly grant: WorkerGrant | null,
    readonly actorKey: string | null,
    readonly current: () => boolean,
    private readonly liveActor?: (
      target: Session | Ref,
      live: Live,
    ) => string | null,
    private readonly hasWorkspace: (workspaceId: string) => boolean = () =>
      false,
  ) {}
  allows(workspaceId: string): boolean {
    return (
      this.current() &&
      (!this.grant ||
        (this.hasWorkspace(workspaceId) &&
          this.grant.workspaceIds.includes(workspaceId)))
    );
  }
  hasLiveWorkspace(): boolean {
    return (
      this.current() &&
      (!this.grant || this.grant.workspaceIds.some((id) => this.allows(id)))
    );
  }
  async session(session: Session): Promise<boolean> {
    if (!this.allows(session.workspaceId)) return false;
    if (this.grant) {
      try {
        if (!(await this.sessions.includes(session, this.grant))) return false;
      } catch (error) {
        if (!this.allows(session.workspaceId)) return false;
        throw error;
      }
    }
    return this.allows(session.workspaceId);
  }
  async permits(method: string, input: Input): Promise<boolean> {
    if (!this.current()) return false;
    if (method === 'capacity.set' && !this.hasLiveWorkspace()) return false;
    const target = 'target' in input ? input.target : input;
    if (!('workspaceId' in target) || target.workspaceId === null) return true;
    if (!this.allows(target.workspaceId)) return false;
    if ('sessionId' in target)
      return this.session({
        workspaceId: target.workspaceId,
        sessionId: target.sessionId,
      });
    if (!('workId' in target)) return true;
    const ref = {
      workId: target.workId,
      generation: target.generation,
      workspaceId: target.workspaceId,
    };
    const entry = this.registry.getWorkEntry(ref);
    if (!entry || !sameRef(entry.work, ref)) return false;
    if ('requestId' in input) {
      const card = entry.cards.get(input.requestId)?.card;
      if (
        !card ||
        !sameRef(card, ref) ||
        card.requestId !== input.requestId ||
        method !== card.kind + '.respond'
      )
        return false;
    }
    return (
      !entry.work.sessionId ||
      this.session({
        workspaceId: target.workspaceId,
        sessionId: entry.work.sessionId,
      })
    );
  }
  live(target: Session | Ref, value: Live | null): Live | null {
    if (!value?.changedBy) return value;
    return {
      ...value,
      changedBy: label(
        value.changedBy,
        this.actorKey !== null &&
          this.liveActor?.(target, value) === this.actorKey,
      ),
    };
  }
  async work(ref: Ref, session?: Session): Promise<Work | undefined> {
    if (!this.allows(ref.workspaceId)) return;
    const work = this.registry.projectWork(ref, this.actorKey);
    if (
      !work ||
      !sameRef(work, ref) ||
      (session &&
        (work.workspaceId !== session.workspaceId ||
          work.sessionId !== session.sessionId))
    )
      return;
    if (
      work.sessionId &&
      !(await this.session({
        workspaceId: work.workspaceId,
        sessionId: work.sessionId,
      }))
    )
      return;
    if (work.cards.some((card) => !sameRef(card, work))) return;
    if (!this.allows(ref.workspaceId)) return;
    return {
      ...work,
      initiator: work.initiator
        ? label(work.initiator, work.initiator.mine)
        : null,
      live: this.live(work, work.live),
      cards: work.cards.map((card) => this.cleanCard(card)),
    };
  }
  private cleanCard(card: Card): Card {
    const outcome = card.outcome;
    return outcome
      ? {
          ...card,
          outcome: { ...outcome, by: label(outcome.by, outcome.by.mine) },
        }
      : card;
  }
  async card(value: Card, session?: Session): Promise<Card | undefined> {
    const work = await this.work(value, session);
    return work?.cards.find(
      (c) => c.requestId === value.requestId && c.kind === value.kind,
    );
  }
  async receipt(
    receipt: Receipt,
    workspaceId: Id | null,
    target?: Session | Ref,
  ): Promise<Receipt | undefined> {
    if (!this.current()) return;
    if (workspaceId !== null && !this.allows(workspaceId)) return;
    if ('work' in receipt && receipt.work) {
      if (
        receipt.work.workspaceId !== workspaceId ||
        (target && 'workId' in target && !sameRef(target, receipt.work))
      )
        return;
      const work = await this.work(receipt.work);
      if (
        !work ||
        (target &&
          'sessionId' in target &&
          work.sessionId !== target.sessionId) ||
        ('sessionId' in receipt &&
          receipt.sessionId !== null &&
          receipt.sessionId !== work.sessionId)
      )
        return;
    }
    if (receipt.state === 'refused')
      return this.current() &&
        (workspaceId === null || this.allows(workspaceId))
        ? {
            ...receipt,
            error: { ...receipt.error, reason: receipt.error.code },
          }
        : undefined;
    if (receipt.state !== 'applied')
      return this.current() &&
        (workspaceId === null || this.allows(workspaceId))
        ? receipt
        : undefined;
    const value = receipt.result;
    if ('workId' in value) {
      if (
        value.workspaceId !== workspaceId ||
        (target && 'workId' in target && !sameRef(target, value))
      )
        return;
      const result =
        'requestId' in value ? await this.card(value) : await this.work(value);
      return result ? { ...receipt, result } : undefined;
    }
    if (!this.current() || (workspaceId !== null && !this.allows(workspaceId)))
      return;
    if ('changedBy' in value && value.changedBy) {
      return {
        ...receipt,
        result: target
          ? (this.live(target, value) ?? value)
          : { ...value, changedBy: label(value.changedBy, false) },
      };
    }
    return receipt;
  }
}
