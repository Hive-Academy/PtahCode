import { validRef, validLive, validWork } from './remote-work-validation';
import { Injectable, computed, signal, type Signal } from '@angular/core';
import type {
  Id,
  Live,
  Location,
  Op,
  Ref,
  Session,
  Work,
} from '@ptah-extension/chat-types';
import {
  RemoteChatAdapter,
  type RemoteChatGrant,
  type RemoteChatScope,
  type UITransport,
} from './remote-chat-adapter';

export interface WorkPage {
  readonly epoch: Id;
  readonly revision: number;
  readonly items: readonly Work[];
  readonly next: Id | null;
}

export type LeaseOwner = Readonly<{
  webContentsId: number;
  document: number;
  ownerId: Id;
}>;

export type LeaseKey = Location & Session;

export type Lease = Readonly<{
  key: LeaseKey;
  owner: LeaseOwner;
  leaseId: Id;
}>;

export interface Leases {
  acquire(key: LeaseKey, owner: LeaseOwner): Promise<Lease>;
  release(lease: Lease): void;
  dropDocument(webContentsId: number, document: number): void;
}

export interface WorkView {
  readonly pages: readonly WorkPage[];
  readonly leases: readonly Lease[];
  readonly confirmed: Live | null;
}

export interface RemoteWorkConnection {
  readonly machineId: Id;
  readonly workerId: Id;
  readonly connectionGeneration: number;
}

export interface RemoteWorkScope extends RemoteWorkConnection {
  readonly workspaceId: Id;
}

export interface RemoteWorkTarget {
  readonly machineId: Id;
  readonly workerId: Id;
  readonly workspaceId: Id;
  readonly sessionId?: Id;
  readonly work?: Ref;
}

export type RemoteWorkCatchUpState = 'idle' | 'catching-up' | 'ready' | 'stale';

export interface RemoteWorkSnapshotStatus {
  readonly connectionGeneration: number | null;
  readonly epoch: Id | null;
  readonly revision: number | null;
  readonly catchUp: RemoteWorkCatchUpState;
  readonly enabled: boolean;
}

export interface RemoteWorkReconcileOptions {
  readonly mode?: 'snapshot' | 'watch';
  readonly reset?: boolean;
}

export type LeaseDetachListener = (key: LeaseKey, lease: Lease) => void;

export interface BackgroundWorkEntry {
  readonly machineId: Id;
  readonly workerId: Id;
  readonly work: Work;
}

interface CommittedSnapshot {
  readonly epoch: Id;
  readonly revision: number;
  readonly pages: readonly WorkPage[];
  readonly items: ReadonlyMap<string, Work>;
}

interface StagedSnapshot {
  readonly mode: 'snapshot' | 'watch';
  readonly merge: boolean;
  readonly epoch: Id;
  readonly revision: number;
  readonly pages: readonly WorkPage[];
  readonly cursors: ReadonlySet<Id>;
}

interface MachineWorkRecord {
  readonly machineId: Id;
  readonly workerId: Id;
  readonly connectionGeneration: number;
  readonly authorizedWorkspaces: ReadonlySet<Id> | null;
  readonly catchUp: RemoteWorkCatchUpState;
  readonly committed: CommittedSnapshot | null;
  readonly staging: StagedSnapshot | null;
  readonly confirmedByWork: ReadonlyMap<string, Live>;
  readonly confirmedBySession: ReadonlyMap<string, Live>;
  readonly sessionCaughtUp: ReadonlyMap<string, boolean>;
  readonly mainBackgroundSubscribed: boolean;
}

const ACTIVE_WORK_STATES: ReadonlySet<Work['state']> = new Set([
  'starting',
  'running',
  'waiting',
  'background',
  'sleeping',
  'stopping',
  'unknown',
]);

const isId = (v: unknown): v is Id => typeof v === 'string' && v.length > 0;
const isCounter = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);

const sessionKey = (m: Id, w: Id, ws: Id, s: Id): string =>
  JSON.stringify([m, w, ws, s]);
const workKey = (m: Id, w: Id, r: Ref): string =>
  JSON.stringify([m, w, r.workspaceId, r.workId, r.generation]);
const leaseTargetKey = (k: LeaseKey): string =>
  sessionKey(k.machineId, k.workerId, k.workspaceId, k.sessionId);

function liveAdvances(current: Live | undefined, incoming: Live): boolean {
  if (current === undefined) return true;
  if (incoming.generation !== current.generation) {
    return incoming.generation > current.generation;
  }
  return incoming.revision >= current.revision;
}

function freezePage(
  page: WorkPage,
  authorized: ReadonlySet<Id> | null,
): WorkPage {
  const items = page.items
    .filter(
      (item) =>
        validWork(item) &&
        (authorized === null || authorized.has(item.workspaceId)),
    )
    .map((item) => Object.freeze({ ...item }));
  return Object.freeze({
    epoch: page.epoch,
    revision: page.revision,
    items: Object.freeze(items),
    next: page.next,
  });
}

/**
 * Drops the entries of workspaces that the worker no longer grants. The maps
 * are keyed by `JSON.stringify([machineId, workerId, workspaceId, ...])`.
 */
function restrictByKey<T>(
  entries: ReadonlyMap<string, T>,
  authorized: ReadonlySet<Id>,
): ReadonlyMap<string, T> {
  return new Map(
    [...entries].filter(([key]) =>
      authorized.has((JSON.parse(key) as Id[])[2]),
    ),
  );
}

function restrictCommitted(
  committed: CommittedSnapshot | null,
  authorized: ReadonlySet<Id>,
): CommittedSnapshot | null {
  if (committed === null) return null;
  return {
    ...committed,
    pages: Object.freeze(
      committed.pages.map((page) => freezePage(page, authorized)),
    ),
    items: new Map(
      [...committed.items].filter(([, item]) =>
        authorized.has(item.workspaceId),
      ),
    ),
  };
}

function restrictStaged(
  staged: StagedSnapshot | null,
  authorized: ReadonlySet<Id>,
): StagedSnapshot | null {
  if (staged === null) return null;
  return {
    ...staged,
    pages: Object.freeze(
      staged.pages.map((page) => freezePage(page, authorized)),
    ),
  };
}

function commitFromPages(
  machineId: Id,
  workerId: Id,
  epoch: Id,
  revision: number,
  pages: readonly WorkPage[],
  base?: ReadonlyMap<string, Work>,
): CommittedSnapshot {
  const items = new Map(base);
  for (const page of pages) {
    for (const item of page.items) {
      const key = workKey(machineId, workerId, item);
      const prev = items.get(key);
      if (prev === undefined || item.revision >= prev.revision) {
        items.set(key, item);
      }
    }
  }
  return {
    epoch,
    revision,
    pages: base
      ? pagesFromItems(epoch, revision, items)
      : Object.freeze([...pages]),
    items,
  };
}

function pagesFromItems(
  epoch: Id,
  revision: number,
  items: ReadonlyMap<string, Work>,
): readonly WorkPage[] {
  return Object.freeze([
    Object.freeze({
      epoch,
      revision,
      items: Object.freeze([...items.values()]),
      next: null,
    }),
  ]);
}

function mergeConfirmed(
  machineId: Id,
  workerId: Id,
  items: Iterable<Work>,
  baseWork: ReadonlyMap<string, Live>,
  baseSession: ReadonlyMap<string, Live>,
): Pick<MachineWorkRecord, 'confirmedByWork' | 'confirmedBySession'> {
  const confirmedByWork = new Map(baseWork);
  const confirmedBySession = new Map(baseSession);
  for (const item of items) {
    if (item.live === null) continue;
    const wKey = workKey(machineId, workerId, item);
    if (liveAdvances(confirmedByWork.get(wKey), item.live)) {
      confirmedByWork.set(wKey, item.live);
    }
    if (item.sessionId !== null) {
      const sKey = sessionKey(
        machineId,
        workerId,
        item.workspaceId,
        item.sessionId,
      );
      if (liveAdvances(confirmedBySession.get(sKey), item.live)) {
        confirmedBySession.set(sKey, item.live);
      }
    }
  }
  return { confirmedByWork, confirmedBySession };
}

function sameLeaseBinding(a: Lease, b: Lease): boolean {
  return (
    a.leaseId === b.leaseId &&
    a.owner.webContentsId === b.owner.webContentsId &&
    a.owner.document === b.owner.document &&
    a.owner.ownerId === b.owner.ownerId &&
    leaseTargetKey(a.key) === leaseTargetKey(b.key)
  );
}

function prefersWork(candidate: Work, current: Work | undefined): boolean {
  if (current === undefined) return true;
  const candActive = ACTIVE_WORK_STATES.has(candidate.state);
  const currActive = ACTIVE_WORK_STATES.has(current.state);
  if (candActive !== currActive) return candActive;
  if (candidate.generation !== current.generation) {
    return candidate.generation > current.generation;
  }
  return candidate.revision >= current.revision;
}

type LifecycleOp =
  'retryConnection' | 'open' | 'subscribe' | 'replay' | 'refresh' | 'detach';

const LIFECYCLE_OPS: ReadonlySet<Op> = new Set<LifecycleOp>([
  'retryConnection',
  'open',
  'subscribe',
  'replay',
  'refresh',
  'detach',
]);

function isLifecycleOp(op: Op): op is LifecycleOp {
  return LIFECYCLE_OPS.has(op);
}

/**
 * Signal store for remote profile-2 work snapshots, per-view tab leases, and
 * confirmed live state. Keys every item and lease by structured
 * `(machineId, workerId, workspaceId, ...)` tuples so identical IDs on two
 * projects never collide, reconciles pages by snapshot `(epoch, revision)`,
 * blocks enabling until catch-up finishes, and keeps tab leases independent
 * of main's background work state.
 */
@Injectable({ providedIn: 'root' })
export class RemoteWorkStore implements Leases {
  private readonly _machines = signal<ReadonlyMap<Id, MachineWorkRecord>>(
    new Map(),
  );
  private readonly _leases = signal<ReadonlyMap<Id, Lease>>(new Map());
  private readonly detachListeners = new Set<LeaseDetachListener>();
  private nextLeaseSeq = 1;

  public registerConnection(
    connection: RemoteWorkConnection,
    authorizedWorkspaces?: readonly Id[],
  ): boolean {
    if (
      !isId(connection.machineId) ||
      !isId(connection.workerId) ||
      !isCounter(connection.connectionGeneration)
    ) {
      return false;
    }
    const existing = this._machines().get(connection.machineId);
    if (
      existing !== undefined &&
      connection.connectionGeneration < existing.connectionGeneration
    ) {
      return false;
    }
    const sameWorker =
      existing !== undefined && existing.workerId === connection.workerId;
    const sameGen =
      sameWorker &&
      existing.connectionGeneration === connection.connectionGeneration;
    const authorized =
      authorizedWorkspaces !== undefined
        ? new Set(authorizedWorkspaces.filter(isId))
        : sameWorker
          ? existing.authorizedWorkspaces
          : null;
    this.setMachine(connection.machineId, {
      machineId: connection.machineId,
      workerId: connection.workerId,
      connectionGeneration: connection.connectionGeneration,
      authorizedWorkspaces: authorized,
      catchUp: sameGen ? existing.catchUp : 'catching-up',
      committed: sameWorker
        ? authorized === null
          ? existing.committed
          : restrictCommitted(existing.committed, authorized)
        : null,
      staging: sameGen
        ? authorized === null
          ? existing.staging
          : restrictStaged(existing.staging, authorized)
        : null,
      confirmedByWork: sameWorker
        ? authorized === null
          ? existing.confirmedByWork
          : restrictByKey(existing.confirmedByWork, authorized)
        : new Map(),
      confirmedBySession: sameWorker
        ? authorized === null
          ? existing.confirmedBySession
          : restrictByKey(existing.confirmedBySession, authorized)
        : new Map(),
      sessionCaughtUp: sameGen
        ? authorized === null
          ? existing.sessionCaughtUp
          : restrictByKey(existing.sessionCaughtUp, authorized)
        : new Map(),
      mainBackgroundSubscribed: sameWorker
        ? existing.mainBackgroundSubscribed
        : false,
    });
    return true;
  }

  public markOffline(machineId: Id, connectionGeneration?: number): boolean {
    const existing = this._machines().get(machineId);
    if (
      existing === undefined ||
      (connectionGeneration !== undefined &&
        existing.connectionGeneration !== connectionGeneration)
    ) {
      return false;
    }
    this.setMachine(machineId, {
      ...existing,
      catchUp: 'stale',
      staging: null,
      sessionCaughtUp: new Map(),
    });
    return true;
  }

  public clearMachine(machineId: Id): void {
    const current = this._machines();
    if (!current.has(machineId)) return;
    const next = new Map(current);
    next.delete(machineId);
    this._machines.set(next);
  }

  public setMainBackgroundSubscription(
    connection: RemoteWorkConnection,
    active: boolean,
  ): boolean {
    const record = this.activeRecord(connection);
    if (record === null) return false;
    if (record.mainBackgroundSubscribed !== active) {
      this.setMachine(record.machineId, {
        ...record,
        mainBackgroundSubscribed: active,
      });
    }
    return true;
  }

  public hasMainBackgroundSubscription(
    machineId: Id,
    workerId: Id,
  ): Signal<boolean> {
    return computed(() => {
      const record = this._machines().get(machineId);
      return (
        record !== undefined &&
        record.workerId === workerId &&
        record.mainBackgroundSubscribed
      );
    });
  }

  public reconcilePage(
    connection: RemoteWorkConnection,
    page: WorkPage,
    options?: RemoteWorkReconcileOptions,
  ): boolean {
    const record = this.activeRecord(connection);
    if (
      record === null ||
      !Array.isArray(page?.items) ||
      !isId(page.epoch) ||
      !isCounter(page.revision) ||
      (page.next !== null && !isId(page.next))
    ) {
      return false;
    }

    const mode = options?.mode ?? 'snapshot';
    const current = record.staging;
    if (mode === 'watch' && record.catchUp !== 'ready') {
      if (
        current?.mode !== 'watch' ||
        options?.reset ||
        current.epoch !== page.epoch ||
        current.revision !== page.revision
      )
        return false;
    }
    if (current?.mode === 'watch' && mode === 'snapshot' && !options?.reset)
      return false;

    const frozen = freezePage(page, record.authorizedWorkspaces);
    const committed = record.committed;
    const sameEpoch = committed !== null && committed.epoch === frozen.epoch;

    if (sameEpoch && frozen.revision < committed.revision) return false;
    if (
      sameEpoch &&
      record.staging !== null &&
      record.staging.epoch !== committed.epoch
    ) {
      return false;
    }

    if (
      sameEpoch &&
      frozen.revision === committed.revision &&
      record.catchUp === 'ready' &&
      record.staging === null &&
      options?.reset !== true
    ) {
      return false;
    }

    const staged = this.stagePage(
      current,
      frozen,
      mode,
      mode === 'watch' && sameEpoch && !options?.reset,
      options?.reset,
    );
    if (staged === null) return false;

    if (frozen.next !== null) {
      this.setMachine(record.machineId, {
        ...record,
        catchUp: 'catching-up',
        staging: staged,
      });
      return true;
    }

    const nextCommitted = commitFromPages(
      record.machineId,
      record.workerId,
      frozen.epoch,
      frozen.revision,
      staged.pages,
      staged.merge ? committed?.items : undefined,
    );
    const confirmed = mergeConfirmed(
      record.machineId,
      record.workerId,
      nextCommitted.items.values(),
      sameEpoch ? record.confirmedByWork : new Map(),
      sameEpoch ? record.confirmedBySession : new Map(),
    );
    this.setMachine(record.machineId, {
      ...record,
      committed: nextCommitted,
      staging: null,
      catchUp: 'ready',
      ...confirmed,
    });
    return true;
  }

  public applyWork(connection: RemoteWorkConnection, work: Work): boolean {
    const record = this.activeRecord(connection);
    if (record === null || record.committed === null || !validWork(work)) {
      return false;
    }
    if (
      record.authorizedWorkspaces !== null &&
      !record.authorizedWorkspaces.has(work.workspaceId)
    ) {
      return false;
    }
    const key = workKey(record.machineId, record.workerId, work);
    const existing = record.committed.items.get(key);
    if (existing !== undefined && work.revision < existing.revision) {
      return false;
    }
    const frozen = Object.freeze({ ...work });
    const items = new Map(record.committed.items).set(key, frozen);
    const committed: CommittedSnapshot = {
      ...record.committed,
      pages: pagesFromItems(
        record.committed.epoch,
        record.committed.revision,
        items,
      ),
      items,
    };
    const confirmed = mergeConfirmed(
      record.machineId,
      record.workerId,
      [frozen],
      record.confirmedByWork,
      record.confirmedBySession,
    );
    this.setMachine(record.machineId, { ...record, committed, ...confirmed });
    return true;
  }

  public applyConfirmedLive(
    connection: RemoteWorkConnection,
    target: {
      readonly workspaceId: Id;
      readonly sessionId?: Id;
      readonly work?: Ref;
    },
    live: Live,
  ): boolean {
    const record = this.activeRecord(connection);
    if (record === null || !isId(target.workspaceId) || !validLive(live)) {
      return false;
    }
    if (
      record.authorizedWorkspaces !== null &&
      !record.authorizedWorkspaces.has(target.workspaceId)
    ) {
      return false;
    }
    if (
      target.work !== undefined &&
      (!validRef(target.work) || target.work.workspaceId !== target.workspaceId)
    ) {
      return false;
    }
    if (target.sessionId !== undefined && !isId(target.sessionId)) return false;
    if (target.work === undefined && target.sessionId === undefined) {
      return false;
    }

    const frozen = Object.freeze({
      ...live,
      confirmed: Object.freeze({ ...live.confirmed }),
    });
    const nextWork = new Map(record.confirmedByWork);
    const nextSession = new Map(record.confirmedBySession);
    let changed = false;

    if (target.work !== undefined) {
      const wKey = workKey(record.machineId, record.workerId, target.work);
      if (liveAdvances(nextWork.get(wKey), frozen)) {
        nextWork.set(wKey, frozen);
        changed = true;
      }
    }
    if (target.sessionId !== undefined) {
      const sKey = sessionKey(
        record.machineId,
        record.workerId,
        target.workspaceId,
        target.sessionId,
      );
      if (liveAdvances(nextSession.get(sKey), frozen)) {
        nextSession.set(sKey, frozen);
        changed = true;
      }
    }
    if (!changed) return false;
    this.setMachine(record.machineId, {
      ...record,
      confirmedByWork: nextWork,
      confirmedBySession: nextSession,
    });
    return true;
  }

  public setSessionCaughtUp(
    connection: RemoteWorkConnection,
    target: Session,
    caughtUp: boolean,
  ): boolean {
    const record = this.activeRecord(connection);
    if (
      record === null ||
      !isId(target.workspaceId) ||
      !isId(target.sessionId)
    ) {
      return false;
    }
    const key = sessionKey(
      record.machineId,
      record.workerId,
      target.workspaceId,
      target.sessionId,
    );
    const sessionCaughtUp = new Map(record.sessionCaughtUp).set(key, caughtUp);
    this.setMachine(record.machineId, { ...record, sessionCaughtUp });
    return true;
  }

  public acquire(key: LeaseKey, owner: LeaseOwner): Promise<Lease> {
    if (
      !isId(key.machineId) ||
      !isId(key.workerId) ||
      !isId(key.workspaceId) ||
      !isId(key.sessionId) ||
      !isInt(owner.webContentsId) ||
      !isInt(owner.document) ||
      !isId(owner.ownerId)
    ) {
      return Promise.reject(new Error('Invalid remote session lease request.'));
    }
    const leaseId = `lease-${this.nextLeaseSeq++}`;
    const lease: Lease = Object.freeze({
      key: Object.freeze({ ...key }),
      owner: Object.freeze({ ...owner }),
      leaseId,
    });
    this._leases.update((leases) => new Map(leases).set(leaseId, lease));
    return Promise.resolve(lease);
  }

  public release(lease: Lease): void {
    const stored = this._leases().get(lease.leaseId);
    if (stored === undefined || !sameLeaseBinding(stored, lease)) return;
    const next = new Map(this._leases());
    next.delete(stored.leaseId);
    this._leases.set(next);
    this.notifyIfLastLease(stored, next);
  }

  public dropDocument(webContentsId: number, document: number): void {
    if (!isInt(webContentsId) || !isInt(document)) return;
    const removed: Lease[] = [];
    const next = new Map<Id, Lease>();
    for (const [leaseId, lease] of this._leases()) {
      if (
        lease.owner.webContentsId === webContentsId &&
        lease.owner.document === document
      ) {
        removed.push(lease);
      } else {
        next.set(leaseId, lease);
      }
    }
    if (removed.length === 0) return;
    this._leases.set(next);
    const notified = new Set<string>();
    for (const lease of removed) {
      const key = leaseTargetKey(lease.key);
      if (!notified.has(key) && this.notifyIfLastLease(lease, next)) {
        notified.add(key);
      }
    }
  }

  public onLastLeaseReleased(listener: LeaseDetachListener): () => void {
    this.detachListeners.add(listener);
    return () => {
      this.detachListeners.delete(listener);
    };
  }

  private authorizedRecord(scope: RemoteWorkScope): MachineWorkRecord | null {
    const record = this.activeRecord(scope);
    if (
      record === null ||
      (record.authorizedWorkspaces !== null &&
        !record.authorizedWorkspaces.has(scope.workspaceId))
    )
      return null;
    return record;
  }

  public isEnabled(scope: RemoteWorkScope, sessionId?: Id): boolean {
    const record = this.authorizedRecord(scope);
    if (record === null || record.catchUp !== 'ready') return false;
    if (sessionId !== undefined) {
      const sKey = sessionKey(
        record.machineId,
        record.workerId,
        scope.workspaceId,
        sessionId,
      );
      if (record.sessionCaughtUp.get(sKey) !== true) return false;
    }
    return true;
  }

  public enabled(scope: RemoteWorkScope, sessionId?: Id): Signal<boolean> {
    return computed(() => this.isEnabled(scope, sessionId));
  }

  public snapshotStatus(connection: {
    readonly machineId: Id;
    readonly workerId: Id;
  }): Signal<RemoteWorkSnapshotStatus> {
    return computed(() => {
      const record = this._machines().get(connection.machineId);
      if (record === undefined || record.workerId !== connection.workerId) {
        return {
          connectionGeneration: null,
          epoch: null,
          revision: null,
          catchUp: 'idle',
          enabled: false,
        };
      }
      return {
        connectionGeneration: record.connectionGeneration,
        epoch: record.committed?.epoch ?? null,
        revision: record.committed?.revision ?? null,
        catchUp: record.catchUp,
        enabled: record.catchUp === 'ready',
      };
    });
  }

  public workView(target: RemoteWorkTarget): Signal<WorkView> {
    return computed(() => {
      const record = this._machines().get(target.machineId);
      const matched =
        record !== undefined && record.workerId === target.workerId
          ? record
          : null;
      const pages: WorkPage[] =
        matched?.committed?.pages.map((page) =>
          Object.freeze({
            epoch: page.epoch,
            revision: page.revision,
            items: Object.freeze(
              page.items.filter(
                (item) => item.workspaceId === target.workspaceId,
              ),
            ),
            next: page.next,
          }),
        ) ?? [];
      const leases = [...this._leases().values()].filter(
        (lease) =>
          lease.key.machineId === target.machineId &&
          lease.key.workerId === target.workerId &&
          lease.key.workspaceId === target.workspaceId &&
          (target.sessionId === undefined ||
            lease.key.sessionId === target.sessionId),
      );
      let confirmed: Live | null = null;
      if (matched !== null && target.work !== undefined) {
        confirmed =
          matched.confirmedByWork.get(
            workKey(target.machineId, target.workerId, target.work),
          ) ?? null;
      }
      if (
        confirmed === null &&
        matched !== null &&
        target.sessionId !== undefined
      ) {
        confirmed =
          matched.confirmedBySession.get(
            sessionKey(
              target.machineId,
              target.workerId,
              target.workspaceId,
              target.sessionId,
            ),
          ) ?? null;
      }
      return {
        pages: Object.freeze(pages),
        leases: Object.freeze(leases),
        confirmed,
      };
    });
  }

  public workItems(target: RemoteWorkTarget): Signal<readonly Work[]> {
    return computed(() => {
      const record = this._machines().get(target.machineId);
      if (
        record === undefined ||
        record.workerId !== target.workerId ||
        record.committed === null
      ) {
        return [];
      }
      return Object.freeze(
        [...record.committed.items.values()].filter(
          (item) =>
            item.workspaceId === target.workspaceId &&
            (target.sessionId === undefined ||
              item.sessionId === target.sessionId) &&
            (target.work === undefined ||
              (item.workId === target.work.workId &&
                item.generation === target.work.generation)),
        ),
      );
    });
  }

  public leasesForSession(key: LeaseKey): Signal<readonly Lease[]> {
    const targetKey = leaseTargetKey(key);
    return computed(() =>
      Object.freeze(
        [...this._leases().values()].filter(
          (lease) => leaseTargetKey(lease.key) === targetKey,
        ),
      ),
    );
  }

  public backgroundWork(
    machineId?: Id,
    workerId?: Id,
  ): Signal<readonly BackgroundWorkEntry[]> {
    return computed(() => {
      const entries: BackgroundWorkEntry[] = [];
      for (const record of this._machines().values()) {
        if (
          (machineId !== undefined && record.machineId !== machineId) ||
          (workerId !== undefined && record.workerId !== workerId) ||
          record.committed === null
        ) {
          continue;
        }
        for (const work of record.committed.items.values()) {
          if (ACTIVE_WORK_STATES.has(work.state)) {
            entries.push({
              machineId: record.machineId,
              workerId: record.workerId,
              work,
            });
          }
        }
      }
      return Object.freeze(entries);
    });
  }

  public resolveGrant(scope: RemoteChatScope): RemoteChatGrant | null {
    const { owner, connectionGeneration } = scope;
    if (owner.target.kind !== 'remote') return null;
    const { location, binding } = owner.target;
    const sessionId = binding.phase === 'bound' ? binding.sessionId : undefined;
    if (
      !this.isEnabled(
        {
          machineId: location.machineId,
          workerId: location.workerId,
          workspaceId: location.workspaceId,
          connectionGeneration,
        },
        sessionId,
      )
    ) {
      return null;
    }
    const record = this._machines().get(location.machineId);
    if (record === undefined || record.committed === null) return null;

    let work: Ref | null = null;
    if (binding.phase === 'unbound') {
      if (binding.work.workspaceId !== location.workspaceId) return null;
      const key = workKey(location.machineId, location.workerId, binding.work);
      if (!record.committed.items.has(key)) return null;
      work = Object.freeze({ ...binding.work });
    } else if (binding.phase === 'bound') {
      let best: Work | undefined;
      for (const item of record.committed.items.values()) {
        if (
          item.workspaceId === location.workspaceId &&
          item.sessionId === binding.sessionId &&
          prefersWork(item, best)
        ) {
          best = item;
        }
      }
      if (best !== undefined) {
        work = Object.freeze({
          workspaceId: best.workspaceId,
          workId: best.workId,
          generation: best.generation,
        });
      }
    }
    return Object.freeze({ owner, connectionGeneration, work });
  }

  public createAdapter(
    scope: RemoteChatScope,
    transport?: UITransport,
  ): RemoteChatAdapter {
    return new RemoteChatAdapter(
      scope,
      (purpose, op) => {
        if (purpose === 'action') {
          if (op !== undefined && isLifecycleOp(op)) {
            return this.resolveLifecycleGrant(scope, op);
          }
          return this.resolveGrant(scope);
        }
        const { owner, connectionGeneration } = scope;
        if (
          owner.target.kind !== 'remote' ||
          !this.authorizedRecord({
            ...owner.target.location,
            connectionGeneration,
          })
        )
          return null;
        return { owner, connectionGeneration, work: null };
      },
      transport,
    );
  }

  private resolveLifecycleGrant(
    scope: RemoteChatScope,
    op: LifecycleOp,
  ): RemoteChatGrant | null {
    const { owner, connectionGeneration } = scope;
    if (owner.target.kind !== 'remote') return null;
    const { location } = owner.target;
    const record = this._machines().get(location.machineId);
    if (record === undefined) {
      return op === 'retryConnection' || op === 'detach'
        ? Object.freeze({ owner, connectionGeneration, work: null })
        : null;
    }
    if (
      record.workerId !== location.workerId ||
      record.connectionGeneration !== connectionGeneration
    ) {
      return null;
    }
    if (
      op !== 'retryConnection' &&
      op !== 'detach' &&
      record.authorizedWorkspaces !== null &&
      !record.authorizedWorkspaces.has(location.workspaceId)
    ) {
      return null;
    }
    return Object.freeze({ owner, connectionGeneration, work: null });
  }

  private stagePage(
    current: StagedSnapshot | null,
    page: WorkPage,
    mode: StagedSnapshot['mode'],
    merge: boolean,
    reset?: boolean,
  ): StagedSnapshot | null {
    if (
      current !== null &&
      reset !== true &&
      current.epoch === page.epoch &&
      current.revision === page.revision
    ) {
      if (page.next !== null && current.cursors.has(page.next)) return null;
      const cursors = new Set(current.cursors);
      if (page.next !== null) cursors.add(page.next);
      return {
        ...current,
        pages: [...current.pages, page],
        cursors,
      };
    }
    if (
      current !== null &&
      current.epoch === page.epoch &&
      page.revision < current.revision
    ) {
      return null;
    }
    return {
      epoch: page.epoch,
      revision: page.revision,
      mode,
      merge,
      pages: [page],
      cursors: page.next !== null ? new Set([page.next]) : new Set(),
    };
  }

  private activeRecord(c: RemoteWorkConnection): MachineWorkRecord | null {
    const record = this._machines().get(c.machineId);
    if (
      record === undefined ||
      record.workerId !== c.workerId ||
      record.connectionGeneration !== c.connectionGeneration ||
      record.catchUp === 'stale'
    ) {
      return null;
    }
    return record;
  }

  private setMachine(machineId: Id, record: MachineWorkRecord): void {
    this._machines.update((map) => new Map(map).set(machineId, record));
  }

  private notifyIfLastLease(
    released: Lease,
    remaining: ReadonlyMap<Id, Lease>,
  ): boolean {
    const target = leaseTargetKey(released.key);
    for (const active of remaining.values()) {
      if (leaseTargetKey(active.key) === target) return false;
    }
    for (const listener of [...this.detachListeners]) {
      listener(released.key, released);
    }
    return true;
  }
}
