import { randomUUID } from 'node:crypto';
import {
  Record2Schema,
  type Ref,
  type Profile,
  CAPTURED_EVENT_TYPES,
  type CapturedEventType,
  type Record2,
  type Card,
  type Session,
  type Work,
} from '@ptah-extension/worker-protocol';
import type { DurableChange, WorkRegistry } from './work-registry';
import type { SessionLogWriter } from './session-log-writer';
import { refKey } from './work-journal';

import { withRemotePermissionDeadline } from './pending-permissions';

export interface CapturedEvent {
  type: CapturedEventType;
  payload: unknown;
}

const CAPTURED = new Set<string>(CAPTURED_EVENT_TYPES);

/** Synchronous, I/O-free tap. Routing is supplied by the session driver. */
export class WorkerEventCapture {
  dropped = 0;
  constructor(
    private readonly resolveSession: (payload: unknown) => string | null,
    private readonly enqueue: (sessionId: string, event: CapturedEvent) => void,
    private readonly profile: Profile = 1,
  ) {}

  capture(type: string, payload: unknown): void {
    if (!CAPTURED.has(type)) return;
    const sessionId = this.resolveSession(payload);
    if (!sessionId) {
      this.dropped += 1;
      return;
    }
    this.enqueue(sessionId, {
      type: type as CapturedEventType,
      // A worker denies an unanswered request after 60 s; the logged copy
      // carries that deadline so a controller can count it down.
      payload:
        this.profile === 1 && type === 'permission:request'
          ? withRemotePermissionDeadline(payload)
          : payload,
    });
  }
}

/** Project journal decisions. Published journal entries can predate the session ID. */
export class DecisionProjection {
  private readonly spool = new Map<string, Record2[]>();
  private readonly seen = new WeakMap<SessionLogWriter, Set<string>>();

  constructor(
    private readonly open: (session: Session) => Promise<SessionLogWriter>,
  ) {}

  async write(change: DurableChange, work: Work): Promise<void> {
    const key = refKey(work);
    const records = this.spool.get(key) ?? [];
    if (change.kind === 'live.confirmed')
      records.push({ type: 'worker:settings.confirmed', payload: change.live });
    if (change.kind === 'card.registered' || change.kind === 'card.settled')
      this.addCard(records, change.card);
    if (!work.sessionId) {
      if (['ended', 'failed', 'interrupted'].includes(work.state))
        this.spool.delete(key);
      else this.spool.set(key, records);
      return;
    }
    // Catch up after a crash between binding and spool flush. Terminal records
    // also contain cancellations created by the journal itself.
    if (change.kind === 'work.changed') {
      if (work.live)
        records.push({ type: 'worker:settings.confirmed', payload: work.live });
      for (const card of work.cards) this.addCard(records, card);
    }
    if (!records.length) return;
    const writer = await this.open({
      workspaceId: work.workspaceId,
      sessionId: work.sessionId,
    });
    let seen = this.seen.get(writer);
    if (!seen) {
      seen = new Set();
      for (const frame of writer.log.replayCanonical()) {
        const parsed = Record2Schema.safeParse({
          type: frame.type,
          payload: frame.payload,
        });
        if (parsed.success) seen.add(this.identity(parsed.data));
        else if (frame.type === 'worker:permission.answered') {
          const payload: unknown = frame.payload;
          if (
            payload &&
            typeof payload === 'object' &&
            'requestId' in payload &&
            'decision' in payload &&
            'by' in payload
          )
            seen.add(
              JSON.stringify([
                'legacy',
                payload.requestId,
                payload.decision,
                payload.by,
              ]),
            );
        }
      }
      this.seen.set(writer, seen);
    }
    for (const record of records) {
      const id = this.identity(record);
      if (seen.has(id)) continue;
      // A crash between legacy and canonical sync leaves an imported v1
      // answer. Its richer outcome remains in the journal and attach snapshot.
      if (
        record.type === 'worker:permission.outcome' &&
        record.payload.outcome?.kind === 'permission'
      ) {
        const { requestId, outcome } = record.payload;
        const legacy = JSON.stringify([
          'legacy',
          requestId,
          outcome.value.decision === 'deny' ? 'deny' : 'allow',
          outcome.by.displayName.slice(0, 128) || 'Worker',
        ]);
        if (seen.delete(legacy)) {
          seen.add(id);
          continue;
        }
      }
      await writer.enqueue2(record);
      seen.add(id);
    }
    this.spool.delete(key);
  }

  private identity({ type, payload }: Record2): string {
    return JSON.stringify(
      'requestId' in payload
        ? [type, refKey(payload), payload.requestId]
        : [type, payload.generation, payload.revision],
    );
  }
  private addCard(records: Record2[], card: Card): void {
    if (card.kind === 'question') {
      records.push({
        type: 'worker:question.request',
        payload: { ...card, outcome: null },
      });
      if (card.outcome)
        records.push({ type: 'worker:question.outcome', payload: card });
    } else if (card.outcome)
      records.push({ type: 'worker:permission.outcome', payload: card });
  }
}
/** R2 owns durable mutations. Gate its public projections while R1 is syncing. */
export class WorkViews {
  private readonly listeners = new Set<(change: DurableChange) => void>();
  private readonly overrides = new Map<
    string,
    Partial<Pick<Work, 'state' | 'reason' | 'wait'>>
  >();
  private readonly revisions = new Map<string, number>();
  private readonly committed = new Map<string, Work>();
  constructor(private readonly registry: WorkRegistry) {
    const project = registry.projectWork.bind(registry);
    const list = registry.listWorks.bind(registry);

    registry.onPublish((change) => {
      this.refresh(change.ref);
      for (const listener of this.listeners) listener(change);
    });
    registry.onPublish = (listener) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    };
    registry.listWorks = (workspace) =>
      list(workspace).flatMap((work) => this.committed.get(refKey(work)) ?? []);
    registry.getWork = (ref) => this.committed.get(refKey(ref));
    registry.projectWork = (ref, actor) => {
      const work = this.committed.get(refKey(ref));

      const projected = project(ref, actor);
      if (!work || !projected) return undefined;
      return {
        ...work,
        initiator: projected.initiator,
        operationId: projected.operationId,
        cards: work.cards.map((card) =>
          card.outcome
            ? (projected.cards.find((c) => c.requestId === card.requestId) ??
              card)
            : card,
        ),
      };
    };
  }
  refresh(ref: Ref): Work | undefined {
    const entry = this.registry.getWorkEntry(ref);
    if (!entry) return;
    const key = refKey(ref);
    const patch = this.overrides.get(key);
    if (
      patch &&
      (entry.stage === 'terminal' ||
        (patch.state !== 'unknown' && entry.activeCycles.length > 0))
    ) {
      this.overrides.set(key, patch.wait ? { wait: patch.wait } : {});
    }
    const work = {
      ...entry.work,
      ...this.overrides.get(key),
      revision: entry.work.revision + (this.revisions.get(key) ?? 0),
    };
    if (entry.owner.form === 'tree' && !entry.owner.records.length)
      work.stopOwnership = 'unconfirmed';
    this.committed.set(key, work);
    return work;
  }
  notify(
    ref: Ref,
    patch?: Partial<Pick<Work, 'state' | 'reason' | 'wait'>>,
  ): Work {
    const key = refKey(ref);
    if (patch) {
      this.overrides.set(key, { ...this.overrides.get(key), ...patch });
      this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1);
    }
    const work = this.refresh(ref);
    if (!work) throw new Error('Missing work');
    for (const listener of this.listeners)
      listener({ kind: 'work.changed', ref, work, changeId: randomUUID() });
    return work;
  }
}
