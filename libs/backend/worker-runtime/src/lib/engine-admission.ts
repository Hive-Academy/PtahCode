import { randomUUID } from 'node:crypto';
import {
  IdSchema,
  LiveSchema,
  type Answers,
  type Card,
  type Command,
  type Failure,
  type Id,
  type Live,
  type Mode,
  type Permission,
  type Picked,
  type Profile,
  type Receipt,
  type Ref,
  type Session,
  type Turn,
  type V2,
  type Wait,
  type Work,
} from '@ptah-extension/worker-protocol';
import { DecisionProjection, WorkViews } from './event-capture';
import { acquireFileLock, type FileLockHandle } from './file-lock';
import {
  ensureWorkerDirectory,
  workerDirectoryLockPath,
  type WorkerPaths,
} from './paths';
import { answerEngineCard, recordEngineCard } from './pending-permissions';
import type { ProfileContext, ProfileOptions } from './profile-dispatch';
import {
  SessionExecutor,
  provedEngineEnd,
  exactWorkRef,
  reserveEngineControl,
  reserveEngineTurn,
} from './session-driver';
import type { SessionLogWriter } from './session-log-writer';
import {
  computeCommandFingerprint,
  refKey,
  type OwnerRecord,
} from './work-journal';
import { WorkRegistry, type WorkRegistryOptions } from './work-registry';
import type { AdminAddress } from './worker-server';
import type { WorkerSessionIndex } from './worker-session-index';
import type { WorkspaceRegistry } from './workspace-registry';

export interface Admission {
  ref: Ref;
  containerName: string;
  tabId: Id;
  sessionId: Id | null;
  wait: Wait;
  profile: Profile;
  settings: Picked | null;
}
export type Answer = Permission | { answers: Answers };
export interface Respondent {
  operationId: Id;
  actorKey: Id;
  displayName: string;
}
export type EngineItem =
  | Card
  | Live
  | { kind: 'processes'; records: OwnerRecord['records'] }
  | { kind: 'ownership'; form: NonNullable<OwnerRecord['form']> }
  | { kind: 'session'; sessionId: Id }
  | { kind: 'background'; outstanding: number }
  | { kind: 'wake'; cycle: number }
  | { kind: 'turn-ended'; cycle: number; reason: string; outstanding: number }
  | { kind: 'ended'; reason: string };
export type Emit = (item: EngineItem) => Promise<void>;
export type RecoveryOwner = OwnerRecord;
type Proof = 'ended' | 'unknown';
export interface EngineHandle {
  /** False certifies no spawn was attempted; inspect only after stop completes. */
  readonly spawnAttempted: boolean | undefined;
  ready: Promise<Live>;
  submit(text: string): Promise<void>;
  /**
   * The engine awaits `confirm` with the new revision before the new mode
   * releases any decision, also when it can do so only after this call rejected.
   */
  change(
    mode: Mode,
    operationId: Id,
    confirm?: (live: Live) => Promise<void>,
  ): Promise<Live>;
  answer(requestId: Id, value: Answer, by: Respondent): Promise<Card>;
  setQuestionWait(ms: number | null): Promise<void>;
  /** Ended certifies the container or every recorded PID/start pair, including children. */
  stop(): Promise<Proof>;
}
export interface EnginePort {
  recover(owner: RecoveryOwner): Promise<Proof>;
  prepare(input: Admission, emit: Emit): EngineHandle;
}
export interface EndpointExtension {
  admin?: AdminAddress;
}
export type AdmissionTurn = Turn & { sessionId?: Id };
export interface EngineAdmissionOptions extends Omit<
  WorkRegistryOptions,
  'writeDurableChange'
> {
  engine: EnginePort;
  sessions: WorkerSessionIndex;
  openSession: (session: Session) => Promise<SessionLogWriter>;
  /** Check catalog, provider, lock and unique session mapping at admission. */
  validate: (
    turn: AdmissionTurn,
    profile: Profile,
  ) => Promise<Failure | undefined>;
  displayName?: (context: ProfileContext) => string;
  onError: (error: unknown) => void;
}
type HostHandlers = Pick<
  ProfileOptions['handlers'],
  'session.attach' | 'session.detach' | 'models.list' | 'admin.grants.revoke'
>;
type Stop = Command & Ref & { force?: boolean };
interface Route {
  ref: Ref;
  handle?: EngineHandle;
  stopping: boolean;
  unsafe: boolean;
  submitting: boolean;
  stop?: Promise<Proof>;
}
function command({ controllerId, operationId }: Command): Command {
  return { controllerId, operationId };
}
function failure(code: Failure['code']): Failure {
  return { code, reason: code };
}
function sessionKey(workspaceId: Id, sessionId: Id): string {
  return JSON.stringify([workspaceId, sessionId]);
}

/** Optional engine composition. No handle or recovery is installed by the legacy host. */
export class EngineAdmission {
  private readonly routes = new Map<string, Route>();
  private readonly idle = new Map<string, Route>();
  private readonly actors = new Map<string, string>();
  private readonly bindings = new SessionExecutor();
  private readonly events = new SessionExecutor();
  private readonly controls = new SessionExecutor();
  private readonly stops = new SessionExecutor();
  private readonly views: WorkViews;
  private boot?: Promise<void>;
  private closing = false;
  private closePromise?: Promise<void>;

  private constructor(
    readonly registry: WorkRegistry,
    private readonly options: EngineAdmissionOptions,
    private readonly lock: FileLockHandle,
  ) {
    this.views = new WorkViews(registry);
  }

  static async open(
    paths: WorkerPaths,
    options: EngineAdmissionOptions,
  ): Promise<EngineAdmission> {
    await ensureWorkerDirectory(paths);
    const lock = await acquireFileLock(workerDirectoryLockPath(paths), {
      timeoutMs: 0,
    });
    try {
      const projection = new DecisionProjection(options.openSession);
      const registry: WorkRegistry = await WorkRegistry.open(paths, {
        journal: options.journal,
        capacity: options.capacity,
        writeDurableChange: async (change) => {
          const work = registry.getWorkEntry(change.ref)?.work;
          if (!work) throw new Error('Missing work during projection');
          await projection.write(change, work);
        },
      });
      return new EngineAdmission(registry, options, lock);
    } catch (error) {
      try {
        await lock.release();
      } catch (releaseError) {
        options.onError(releaseError);
      }
      throw error;
    }
  }

  profile(
    host: HostHandlers,
    workspaces?: Pick<WorkspaceRegistry, 'has'>,
  ): ProfileOptions {
    return {
      registry: this.registry,
      ...(workspaces ? { workspaces } : {}),
      sessions: this.options.sessions,
      liveActor: (_, live) =>
        this.actors.get(JSON.stringify([live.generation, live.revision])) ??
        null,
      handlers: {
        ...host,
        'session.start': (p, c) => this.admit(p, c),
        'session.continue': (p, c) => this.admit(p, c),
        'session.mode.set': (p, c) => this.change(p, c),
        'work.policy.set': (p, c) => this.policy(p, c),
        'permission.respond': (p, c) => this.answer(p, p.value, c),
        'question.respond': (p, c) => this.answer(p, { answers: p.answers }, c),
        'work.stop': (p, c) => this.stop(p, c, false),
        'admin.work.stop': (p, c) => this.stop(p, c, true),
      },
    };
  }

  recover(): Promise<void> {
    return (this.boot ??= this.restore());
  }
  private async restore(): Promise<void> {
    for (const work of this.registry.journal.listWorkEntries()) {
      if (work.work.sessionId)
        this.options.sessions.remember(
          work.work.sessionId,
          work.work.workspaceId,
        );
      this.views.refresh(work.work);
    }
    await this.registry.publishPending();
    for (const owner of this.registry.recovery.unresolvedOwners) {
      const proof = await this.recoverOwner(owner);
      await this.registry.resolveRecoveredOwner(owner.ref, proof);
    }
  }
  private async recoverOwner(owner: RecoveryOwner): Promise<Proof> {
    try {
      const ref = exactWorkRef(owner.ref);
      const proof = await this.options.engine.recover({ ...owner, ref });
      return provedEngineEnd(owner, proof) ? 'ended' : 'unknown';
    } catch (error) {
      // degradation-audit: reported - engine.recover failures are forwarded
      // to options.onError and fail closed as 'unknown'.
      this.options.onError(error);
      return 'unknown';
    }
  }

  async admit(
    turn: AdmissionTurn,
    context: ProfileContext,
    profile: Profile = 2,
  ): Promise<Receipt> {
    await this.recover();
    const key = turn.sessionId
      ? sessionKey(turn.workspaceId, turn.sessionId)
      : randomUUID();
    return this.controls.run(key, async () => {
      const cmd = command(turn);
      const result = await reserveEngineTurn(
        this.registry,
        turn,
        profile,
        context,
        this.label(context),
        async () =>
          this.closing
            ? failure('CLOSING')
            : this.options.validate(turn, profile),
      );
      if (!('entry' in result)) return result;
      const { containerName } = result.entry.owner;
      const ref = exactWorkRef(result.entry.work);
      const route: Route = {
        ref,
        stopping: false,
        unsafe: false,
        submitting: false,
      };
      this.routes.set(refKey(ref), route);
      this.idle.delete(key);
      this.views.notify(ref);
      try {
        await this.registry.recordLaunchIntent(ref);
        await context.check();
        if (route.stopping || this.closing)
          throw new Error('Admission cancelled');
        const input: Admission = {
          ref,
          containerName,
          tabId: IdSchema.parse(randomUUID()),
          sessionId: turn.sessionId ?? null,
          wait: turn.wait,
          settings: turn.settings,
          profile,
        };
        route.handle = this.options.engine.prepare(input, this.emitFor(ref));
        void this.submit(route, turn, context).catch((error) =>
          this.abort(route, error),
        );
      } catch (error) {
        await this.abort(route, error);
      }
      return this.registry.journal.getReceipt(cmd) ?? result.receipt;
    });
  }
  private label(context: ProfileContext): string {
    return (
      this.options.displayName?.(context) ??
      (context.actorKey ? 'Controller' : 'Operator')
    );
  }

  private active(route: Route): boolean {
    return this.routes.get(refKey(route.ref)) === route;
  }

  private async submit(
    route: Route,
    turn: AdmissionTurn,
    context: ProfileContext,
  ): Promise<void> {
    const { ref, handle } = route;
    if (!handle) return;
    const live = await handle.ready;
    if (route.stopping || !this.active(route)) return;
    const expected = turn.settings;
    if (
      live.confirmed.model !== expected.model ||
      live.confirmed.effort !== expected.effort ||
      live.confirmed.mode !== expected.mode ||
      live.confirmed.catalogRevision !== expected.catalogRevision
    ) {
      await this.registry.journal.recordApplied(command(turn), {
        state: 'refused',
        operationId: turn.operationId,
        error: failure('SETTINGS_REFUSED'),
      });
      throw new Error('Engine settings differ from requested settings');
    }
    await this.emitFor(ref)(live);
    await context.check();
    if (route.stopping || !this.active(route) || this.closing) return;
    route.submitting = true;
    try {
      await handle.submit(turn.prompt);
    } catch (error) {
      await this.registry.journal.recordApplied(command(turn), {
        state: 'unknown',
        operationId: turn.operationId,
        work: ref,
      });
      throw error;
    }
    await this.events.run(refKey(ref), async () => {
      if (this.active(route)) await this.registry.recordSubmitted(ref);
    });
  }

  private async abort(route: Route, error: unknown): Promise<void> {
    this.options.onError(error);
    if (!this.active(route) || route.stopping) return;
    try {
      const proof = await this.signal(route);
      await this.events.run(refKey(route.ref), async () => {
        if (!this.active(route)) return;
        if (proof === 'ended' && !route.unsafe)
          await this.finish(
            route,
            'interrupted',
            route.handle?.spawnAttempted === false &&
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              error.code === 'named-unavailable' &&
              'summary' in error &&
              typeof error.summary === 'string'
              ? error.summary
              : 'Engine admission interrupted',
          );
        else this.unknown(route.ref);
      });
    } catch (failure) {
      this.options.onError(failure);
    }
  }

  emitFor(ref: Ref): Emit {
    const key = refKey(ref);
    return async (item) => {
      const route = this.routes.get(key);
      if (!route) return;
      try {
        await this.events.run(key, async () => {
          if (!this.active(route)) return;
          try {
            await this.receive(route, item);
          } catch (error) {
            if (
              'kind' in item &&
              (item.kind === 'processes' || item.kind === 'ownership')
            )
              route.unsafe = true;
            throw error;
          }
        });
      } catch (error) {
        void this.abort(route, error);
        throw error;
      }
    };
  }
  private async receive(route: Route, item: EngineItem): Promise<void> {
    const { ref } = route;
    const entry = this.registry.getWorkEntry(ref);
    if (!entry || entry.stage === 'terminal') return;
    if (!('kind' in item)) {
      if (!route.stopping) await this.confirm(ref, item);
      return;
    }
    switch (item.kind) {
      case 'ownership':
        await this.registry.recordOwnership(ref, item.form);
        this.views.notify(ref);
        return;
      case 'processes':
        await this.registry.recordProcesses(ref, item.records);
        this.views.notify(ref);
        return;
      case 'ended':
        if (!route.unsafe && provedEngineEnd(entry.owner, 'ended'))
          await this.finish(route, 'ended', item.reason);
        else {
          route.stopping = true;
          this.unknown(ref);
        }
        return;
      case 'session': {
        if (route.stopping || entry.work.sessionId === item.sessionId) return;
        const id = IdSchema.parse(item.sessionId);
        return this.bindings.run(id, async () => {
          if (
            entry.work.sessionId ||
            this.registry.journal
              .listWorkEntries()
              .some(
                (e) =>
                  e.work.sessionId === id &&
                  (e.work.workspaceId !== ref.workspaceId ||
                    e.stage !== 'terminal'),
              )
          )
            throw new Error('Conflicting session identity');
          this.options.sessions.remember(id, ref.workspaceId);
          await this.registry.bindSession(ref, id);
        });
      }
      case 'question':
      case 'permission':
        if (!route.stopping || item.outcome)
          await recordEngineCard(this.registry, ref, item);
        return;
      case 'wake':
        if (
          !route.stopping &&
          Number.isSafeInteger(item.cycle) &&
          item.cycle > Math.max(0, ...entry.closedCycles, ...entry.activeCycles)
        ) {
          const wake = await this.registry.recordWake({
            ...ref,
            cycle: item.cycle,
          });
          if (wake.ok && wake.counted) this.views.notify(ref);
        }
        return;
      case 'background':
        if (!route.stopping && !entry.activeCycles.length)
          this.views.notify(ref, {
            state: item.outstanding ? 'background' : 'sleeping',
          });
        return;
      case 'turn-ended':
        if (!route.stopping && entry.activeCycles.includes(item.cycle)) {
          await this.registry.recordTurnEnded(
            ref,
            item.cycle,
            item.outstanding,
            item.outstanding ? 'background' : 'sleeping',
            item.reason,
          );
        }
    }
  }
  private async confirm(ref: Ref, value: Live): Promise<void> {
    const live = LiveSchema.parse(value);
    if (live.generation !== ref.generation)
      throw new Error('Wrong live generation');
    const current = this.registry.getWork(ref)?.live;
    if (current && current.revision >= live.revision) return;
    await this.registry.confirmLive(ref, live);
  }

  private async finish(
    route: Route,
    state: 'ended' | 'failed' | 'interrupted',
    reason: string,
  ): Promise<void> {
    if (!this.active(route)) return;
    const { work } = await this.registry.recordEnded(route.ref, state, reason, {
      submitInFlight: route.submitting,
    });
    this.routes.delete(refKey(route.ref));
    if (state === 'ended' && !route.stopping && work.sessionId && work.live)
      this.idle.set(sessionKey(work.workspaceId, work.sessionId), route);
  }
  private unknown(ref: Ref): void {
    this.views.notify(ref, {
      state: 'unknown',
      reason: 'Process end could not be confirmed',
    });
  }
  private async signal(route: Route): Promise<Proof> {
    if (route.stop) return route.stop;
    route.stopping = true;
    const stop = async (): Promise<Proof> => {
      try {
        // After stop completes the engine rejects new spawns, so no-spawn evidence is final.
        const proof = await route.handle?.stop();
        const owner = this.registry.getOwnerRecord(route.ref);
        return !route.unsafe &&
          owner &&
          proof &&
          provedEngineEnd(owner, proof, route.handle?.spawnAttempted === false)
          ? 'ended'
          : 'unknown';
      } catch (error) {
        // degradation-audit: reported - handle.stop failures are forwarded
        // to options.onError and fail closed as 'unknown'.
        this.options.onError(error);
        return 'unknown';
      }
    };
    route.stop = stop();
    try {
      return await route.stop;
    } finally {
      route.stop = undefined;
    }
  }

  private async stop(
    p: Stop,
    context: ProfileContext,
    operator: boolean,
  ): Promise<Receipt> {
    const ref = exactWorkRef(p);
    const cmd = command(p);
    const fingerprint = computeCommandFingerprint(
      operator ? 'admin.work.stop' : 'work.stop',
      ref,
      p,
    );
    if (
      (!operator && p.force) ||
      (operator && (context.grant || context.tokenId || context.actorKey))
    )
      throw new Error('Local operator required');
    return this.stops.run(refKey(ref), async () => {
      const existing = await reserveEngineControl(
        this.registry,
        context,
        cmd,
        ref,
        fingerprint,
        p.force,
      );
      if (existing) return existing;
      const route = this.routes.get(refKey(ref));
      if (p.force) {
        return this.events.run(refKey(ref), async () => {
          await context.check();
          const result = await this.registry.forceInterrupt(
            cmd,
            ref,
            fingerprint,
            undefined,
            { submitInFlight: route?.submitting },
          );
          if (result.status === 'interrupted') this.routes.delete(refKey(ref));
          return result.receipt;
        });
      }
      await context.check();
      const entry = this.registry.getWorkEntry(ref);
      if (!entry) throw new Error('Missing work');
      const proof =
        entry.stage === 'terminal'
          ? 'ended'
          : route
            ? await this.signal(route)
            : await this.recoverOwner(entry.owner);
      return this.events.run(refKey(ref), async () => {
        const terminal = this.registry.getWorkEntry(ref)?.stage === 'terminal';
        if (!terminal && proof === 'ended' && !route?.unsafe) {
          if (route) await this.finish(route, 'interrupted', 'Stopped');
          else await this.registry.resolveRecoveredOwner(ref, 'ended');
        } else if (!terminal) this.unknown(ref);
        const work = this.registry.getWork(ref);
        if (!work) throw new Error('Missing work');
        return this.registry.journal.recordApplied(
          cmd,
          work.state === 'unknown'
            ? { state: 'unknown', operationId: p.operationId, work: ref }
            : { state: 'applied', operationId: p.operationId, result: work },
        );
      });
    });
  }

  private route(target: Ref | Session): Route | undefined {
    if ('workId' in target) return this.routes.get(refKey(target));
    for (const route of this.routes.values()) {
      if (
        route.ref.workspaceId === target.workspaceId &&
        this.registry.getWork(route.ref)?.sessionId === target.sessionId
      )
        return route;
    }
    return this.idle.get(sessionKey(target.workspaceId, target.sessionId));
  }

  private async control(
    method: string,
    p: Command,
    target: Ref | Session,
    context: ProfileContext,
    apply: (
      route: Route,
      handle: EngineHandle,
      work: Work,
    ) => Promise<Work | Live | undefined>,
  ): Promise<Receipt> {
    const cmd = command(p);
    const fingerprint = computeCommandFingerprint(method, target, p);
    const bound =
      'sessionId' in target
        ? target.sessionId
        : this.registry.getWork(target)?.sessionId;
    const key = bound
      ? sessionKey(target.workspaceId, bound)
      : 'workId' in target
        ? refKey(target)
        : randomUUID();
    return this.controls.run(key, async () => {
      const old = await reserveEngineControl(
        this.registry,
        context,
        cmd,
        target,
        fingerprint,
      );
      if (old) return old;
      const route = this.route(target);
      await context.check();
      const work = route && this.registry.getWork(route.ref);
      const result =
        route?.handle && work && !route.stopping
          ? await apply(route, route.handle, work)
          : undefined;
      return this.registry.journal.recordApplied(
        cmd,
        result
          ? { state: 'applied', operationId: p.operationId, result }
          : {
              state: 'refused',
              operationId: p.operationId,
              error: failure('STALE'),
            },
      );
    });
  }

  private change(
    p: V2['session.mode.set'][0],
    context: ProfileContext,
  ): Promise<Receipt> {
    return this.control(
      'session.mode.set',
      p,
      p.target,
      context,
      async (route, handle, work) => {
        if (work.live?.revision !== p.revision) return;
        let recorded = 0;
        const confirm = async (live: Live): Promise<void> => {
          if (
            live.confirmed.mode !== p.mode ||
            live.revision <= p.revision ||
            live.generation !== route.ref.generation
          )
            throw new Error('Unverified mode change');
          await this.events.run(refKey(route.ref), async () => {
            if (this.route(p.target) !== route || route.stopping)
              throw new Error('Mode target changed');
            // `confirm` skips a number it already holds. For this change that
            // is a record only when the number holds the same mode.
            const stored = this.registry.getWork(route.ref)?.live;
            if (
              stored &&
              stored.revision >= live.revision &&
              (stored.revision !== live.revision ||
                stored.confirmed.mode !== live.confirmed.mode ||
                stored.planning !== live.planning)
            )
              throw new Error('Mode change was not recorded');
            if (context.actorKey)
              this.actors.set(
                JSON.stringify([live.generation, live.revision]),
                context.actorKey,
              );
            await this.confirm(route.ref, live);
          });
          recorded = live.revision;
        };
        const live = await handle.change(p.mode, p.operationId, confirm);
        // Covers an engine that holds no decisions and did not call it.
        if (recorded !== live.revision) await confirm(live);
        return live;
      },
    );
  }
  private policy(
    p: V2['work.policy.set'][0],
    context: ProfileContext,
  ): Promise<Receipt> {
    return this.control(
      'work.policy.set',
      p,
      exactWorkRef(p),
      context,
      async (route, handle, work) => {
        if (
          !context.actorKey ||
          context.actorKey !==
            this.registry.getWorkEntry(route.ref)?.initiatorActorKey
        )
          return;
        await handle.setQuestionWait(p.questionMs);
        return this.events.run(refKey(route.ref), async () => {
          if (!this.active(route) || route.stopping)
            throw new Error('Wait target changed');
          return this.views.notify(route.ref, {
            wait: { ...work.wait, questionMs: p.questionMs },
          });
        });
      },
    );
  }
  private answer(
    p: Command & Ref & { requestId: Id },
    value: Answer,
    context: ProfileContext,
  ) {
    return answerEngineCard(
      this.registry,
      (ref) => {
        const route = this.route(ref);
        return route?.stopping ? undefined : route?.handle;
      },
      this.emitFor(p),
      this.label(context),
      p,
      value,
      context,
    );
  }

  async close(): Promise<void> {
    this.closing = true;
    return (this.closePromise ??= this.shutdown());
  }

  private async shutdown(): Promise<void> {
    try {
      for (const route of this.routes.values()) {
        const proof = await this.signal(route);
        await this.events.run(refKey(route.ref), async () => {
          if (proof === 'ended' && !route.unsafe)
            await this.finish(route, 'interrupted', 'Worker shutdown');
          else this.routes.delete(refKey(route.ref));
        });
      }
    } finally {
      try {
        await this.registry.close();
      } finally {
        await this.lock.release();
      }
    }
  }
}
