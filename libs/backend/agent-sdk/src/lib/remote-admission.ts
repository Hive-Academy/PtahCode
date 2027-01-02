/**
 * The SDK engine of an admitted remote chat turn.
 *
 * One work item owns one Claude Code process: `prepare` returns its handle
 * synchronously, `ready` resolves after the process is owned and the exact
 * settings are confirmed, and only then can input reach the SDK. When the last
 * turn and all of its background work ended, the engine ends the process, proves
 * it and emits `ended`. The types equal the engine port of the worker runtime
 * structurally; this library does not import that one.
 *
 * Nothing composes this in production yet. The host passes every collaborator
 * explicitly, and an incomplete wiring is refused.
 */

import type { AISessionConfig, PermissionLevel } from '@ptah-extension/shared';
import { EFFORT_LEVELS, type EffortLevel } from '@ptah-extension/shared';
import { SdkError } from './errors';
import type { PtahSpawnedProcess } from './helpers/off-thread-process-spawner';
import {
  createProcessHost,
  createProcessOwnership,
  recoverProcessOwnership,
  type EndProof,
  type ProcessHost,
  type ProcessOwnership,
} from './helpers/session-lifecycle/process-ownership';
import { AUTO_EDIT_TOOLS } from './permission/permission-tool-classifier';
import { createPlanFileBook, type PlanFileBook } from './permission/plan-file';
import {
  IdSchema,
  type Admission,
  type Answer,
  type Card,
  type ChangeOutcome,
  type ConfirmLive,
  type EditFence,
  type EngineHandle,
  type EngineItem,
  type EnginePort,
  type Emit,
  type Id,
  type Live,
  type Mode,
  type PromptSettlement,
  type Ref,
  type RemoteAdmissionWiring,
  type RemoteQueryBinding,
  type RemoteSession,
  type Respondent,
  type SettleChange,
} from './remote-admission.types';
import type {
  HookInput,
  HookJSONOutput,
  Options,
  SDKMessage,
  SpawnOptions,
} from './types/sdk-types/claude-sdk.types';

export class RemoteAdmissionError extends SdkError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RemoteAdmissionError';
  }
}
class TimeoutError extends RemoteAdmissionError {}

const CONTROL_TIMEOUT_MS = 10_000;
const INTERRUPT_TIMEOUT_MS = 5_000;
/** Assignment waits for the pid and for the scope unit. */
const ASSIGN_TIMEOUT_MS = 15_000;
/** Time for a finished background task to wake the session before it ends. */
const WAKE_GRACE_MS = 5_000;
/** Above one drain, one setter wait and one record wait, in seconds. */
const HOOK_TIMEOUT_SEC = 60;

async function bounded<T>(
  work: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new TimeoutError(`${what} did not finish in time`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// --- Exact settings -------------------------------------------------------

/** `Query.getSettings` exists at run time, but `sdk.d.ts` does not declare it. */
export type SettingsProbe = { getSettings(): Promise<unknown> };
type FlagSettings = {
  applyFlagSettings(settings: {
    effortLevel: EffortLevel | null;
  }): Promise<unknown>;
};

function isSettingsProbe(query: object): query is SettingsProbe {
  return 'getSettings' in query && typeof query.getSettings === 'function';
}
function hasFlagSettings(query: object): query is FlagSettings {
  return (
    'applyFlagSettings' in query &&
    typeof query.applyFlagSettings === 'function'
  );
}
function isEffort(value: unknown): value is EffortLevel {
  return EFFORT_LEVELS.some((level) => level === value);
}

/** The effort of the next request, or null when the CLI will send none. */
export async function readAppliedEffort(
  query: object,
): Promise<EffortLevel | null> {
  if (!isSettingsProbe(query))
    throw new RemoteAdmissionError('This SDK cannot report applied settings');
  const response = await bounded(
    query.getSettings(),
    CONTROL_TIMEOUT_MS,
    'The settings check',
  );
  const applied =
    typeof response === 'object' && response !== null && 'applied' in response
      ? response.applied
      : undefined;
  if (typeof applied === 'object' && applied !== null && 'effort' in applied) {
    const { effort } = applied;
    if (effort === null || isEffort(effort)) return effort;
  }
  throw new RemoteAdmissionError('The applied effort is missing or unreadable');
}

/** A setter resolves even when the CLI silently applies a lower tier. */
export async function verifyAppliedEffort(
  query: object,
  expected: EffortLevel | null,
): Promise<void> {
  const applied = await readAppliedEffort(query);
  if (applied !== expected)
    throw new RemoteAdmissionError(
      `Effort ${expected ?? 'none'} was requested, but ${applied ?? 'none'} applies`,
    );
}

/**
 * Applies an effort tier unchanged and proves it, `max` included. On any doubt
 * it sends the previous tier again and rejects.
 */
export async function applyExactEffort(
  query: object,
  effort: EffortLevel | undefined,
  previous: EffortLevel | undefined,
): Promise<void> {
  if (!hasFlagSettings(query))
    throw new RemoteAdmissionError('This SDK cannot change the effort');
  const apply = (level: EffortLevel | undefined) =>
    bounded(
      query.applyFlagSettings({ effortLevel: level ?? null }),
      CONTROL_TIMEOUT_MS,
      'The effort change',
    );
  try {
    await apply(effort);
    // A cleared override goes back to a default that only the CLI knows.
    if (effort === undefined) await readAppliedEffort(query);
    else await verifyAppliedEffort(query, effort);
  } catch (error) {
    try {
      await apply(previous);
    } catch (rollback) {
      throw new RemoteAdmissionError('The effort change could not be undone', {
        cause: new AggregateError([error, rollback]),
      });
    }
    throw error;
  }
}

// --- Edit fence -----------------------------------------------------------

function aborted(signal: AbortSignal | undefined): {
  promise: Promise<void>;
  dispose: () => void;
} {
  let onAbort = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    onAbort = resolve;
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  return {
    promise,
    dispose: () => signal?.removeEventListener('abort', onAbort),
  };
}

export function createEditFence(
  options: {
    readonly drainMs?: number;
    readonly ackMs?: number;
    readonly confirmMs?: number;
    /** Gets the failures that come after the change was already rejected. */
    readonly onError?: (error: unknown) => void;
  } = {},
): EditFence {
  const {
    drainMs = CONTROL_TIMEOUT_MS,
    ackMs = CONTROL_TIMEOUT_MS,
    confirmMs = CONTROL_TIMEOUT_MS,
    onError = () => undefined,
  } = options;
  const released = new Set<string>();
  let gate: { promise: Promise<void>; open: () => void } | null = null;
  let onDrained: (() => void) | null = null;
  let closed = false;
  // Set while the mode of the CLI is unknown, or known but not recorded. Edits
  // are denied until this change, or a later one, is acknowledged and recorded.
  let uncertain = false;
  // The newest change that the CLI acknowledged or left without an answer. A
  // late answer counts only while its own change is still this one.
  let latest: symbol | null = null;
  let tail: Promise<void> = Promise.resolve();

  const drain = async (): Promise<void> => {
    if (released.size === 0) return;
    const drained = new Promise<void>((resolve) => (onDrained = resolve));
    try {
      await bounded(drained, drainMs, 'A running edit');
    } finally {
      onDrained = null;
    }
  };

  const applyBehindGate = async (
    send: () => Promise<void>,
    settle?: SettleChange,
    confirm?: () => Promise<void>,
  ): Promise<void> => {
    if (closed) throw new RemoteAdmissionError('The work was stopped');
    const change = Symbol('permission change');
    // On the tail, so that a change that already runs ends first.
    const settleLate = (step: () => void | Promise<void>): void => {
      // degradation-audit: reported - onError gets the failure; edits stay denied.
      tail = tail
        .then(() => (closed || latest !== change ? undefined : step()))
        .catch(onError);
    };
    const commit = (): void => {
      uncertain = false;
      settle?.('acknowledged');
    };
    // The level relaxes only after its record, also when the record is late.
    const acknowledged = async (): Promise<void> => {
      latest = change;
      uncertain = true;
      if (confirm) {
        const confirmed = confirm();
        try {
          await bounded(confirmed, confirmMs, 'The permission change record');
        } catch (error) {
          if (error instanceof TimeoutError)
            void confirmed.then(() => settleLate(commit), onError);
          throw error;
        }
      }
      commit();
    };
    let open = (): void => undefined;
    const held = new Promise<void>((resolve) => (open = resolve));
    gate = { promise: held, open };
    try {
      await drain();
      if (closed) throw new RemoteAdmissionError('The work was stopped');
      const wasCertain = !uncertain;
      const sent = send();
      try {
        await bounded(sent, ackMs, 'The permission change');
      } catch (error) {
        if (error instanceof TimeoutError) {
          uncertain = true;
          latest = change;
          void sent.then(
            () => settleLate(acknowledged),
            () =>
              settleLate(() => {
                // A refusal proves the earlier mode only when that was certain.
                if (!wasCertain) return;
                uncertain = false;
                settle?.('refused');
              }),
          );
        } else settle?.('refused');
        throw error;
      }
      await acknowledged();
    } finally {
      gate = null;
      open();
    }
  };

  return {
    async enter(toolUseId, signal) {
      const cancelled = aborted(signal);
      try {
        while (gate && !closed && !signal?.aborted)
          await Promise.race([gate.promise, cancelled.promise]);
      } finally {
        cancelled.dispose();
      }
      if (closed || uncertain || signal?.aborted) return false;
      released.add(toolUseId);
      return true;
    },
    settle(toolUseId) {
      if (released.delete(toolUseId) && released.size === 0) onDrained?.();
    },
    change(send, settle, confirm) {
      const next = tail.then(() => applyBehindGate(send, settle, confirm));
      // The caller gets this rejection; it must not block the next change.
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    close() {
      closed = true;
      gate?.open();
      onDrained?.();
    },
  };
}

// --- Query binding --------------------------------------------------------

const REMOTE_QUERY = Symbol('ptah.remote-query');
type RemoteConfig = AISessionConfig & { [REMOTE_QUERY]?: RemoteQueryBinding };

/** A symbol key survives the spreads on the way to the query, and no JSON. */
export function withRemoteQuery(
  config: AISessionConfig,
  binding: RemoteQueryBinding,
): AISessionConfig {
  const bound: RemoteConfig = { ...config, [REMOTE_QUERY]: binding };
  return bound;
}

export function readRemoteQuery(
  config: AISessionConfig | undefined,
): RemoteQueryBinding | undefined {
  const bound: RemoteConfig | undefined = config;
  return bound?.[REMOTE_QUERY];
}

/** Adds the hooks, the callback mark and the owned spawn to built options. */
export function bindRemoteQuery(
  options: Options,
  binding: RemoteQueryBinding,
): void {
  const { canUseTool } = options;
  if (!canUseTool)
    throw new RemoteAdmissionError(
      'A remote query needs a permission callback',
    );
  options.canUseTool = (tool, input, context) => {
    binding.permissionReached(context.toolUseID);
    return canUseTool(tool, input, context);
  };
  const hooks = { ...options.hooks };
  for (const event of [
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'Stop',
  ] as const)
    hooks[event] = [...(binding.hooks[event] ?? []), ...(hooks[event] ?? [])];
  options.hooks = hooks;
  options.spawnClaudeCodeProcess = (launch) =>
    binding.spawn(launch, options.stderr);
}

// --- Work -----------------------------------------------------------------

function denyEdit(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

function isEditDenial(output: HookJSONOutput): boolean {
  const specific =
    'hookSpecificOutput' in output ? output.hookSpecificOutput : undefined;
  return (
    ('decision' in output && output.decision === 'block') ||
    (specific?.hookEventName === 'PreToolUse' &&
      specific.permissionDecision === 'deny')
  );
}

function isFromSubagent(message: object): boolean {
  return (
    'parent_tool_use_id' in message &&
    typeof message.parent_tool_use_id === 'string'
  );
}

/** Each tool call that a user message carries a result for. */
function toolResultIds(
  message: Extract<SDKMessage, { type: 'user' }>,
): string[] {
  const { content } = message.message;
  if (typeof content === 'string') return [];
  return content.flatMap((block) =>
    block.type === 'tool_result' ? [block.tool_use_id] : [],
  );
}

type Phase = 'live' | 'finishing' | 'stopping' | 'ended';

class RemoteWork implements EngineHandle {
  readonly ready: Promise<Live>;
  private readonly fence: EditFence;
  private readonly abort = new AbortController();
  private readonly ownership: ProcessOwnership;
  private readonly prompts: PromptSettlement;
  private readonly binding: RemoteQueryBinding;
  private phase: Phase = 'live';
  private tail: Promise<void> = Promise.resolve();
  private live: Live | null = null;
  private mode: Mode = 'ask';
  private query: { interrupt(): Promise<unknown> } | null = null;
  private session: RemoteSession | null = null;
  private assigned: Promise<void> | null = null;
  private ownershipTimedOut = false;
  private settling: Promise<EndProof> | null = null;
  private submitted = false;
  /** The first input waits for its check, so no turn can have ended yet. */
  private submitting = false;
  /** The change that the worker asked for, while it runs. */
  private asked: { mode: Mode; confirm?: ConfirmLive } | null = null;
  /** The newest revision given out. One that was not recorded is not reused. */
  private revision = 1;
  /**
   * The state whose record runs, or ended without its commit. The plan state
   * that the CLI reports meanwhile waits here, so that the commit keeps it.
   */
  private recording: { readonly next: Live; planning: boolean | null } | null =
    null;
  private sessionId: Id | null;
  private turnOpen = false;
  private cycle = 0;
  private tasks: ReadonlySet<string> = new Set();
  private wakeups = 0;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly wiring: RemoteAdmissionWiring,
    host: ProcessHost,
    private readonly input: Admission,
    private readonly emit: Emit,
    private readonly onEnded: () => void,
    private readonly planFileBook: PlanFileBook,
  ) {
    this.sessionId = input.sessionId;
    this.fence = createEditFence({ onError: wiring.onError });
    this.ownership = createProcessOwnership({
      containerName: input.containerName,
      host,
      // Reject inside the ownership journal so it remembers a missed write.
      // The send queue still preserves the order of any late writes.
      sync: (item) =>
        bounded(this.send(item), CONTROL_TIMEOUT_MS, 'The ownership write'),
      onError: wiring.onError,
    });
    this.prompts = wiring.prompts(input, (item) => this.send(item));
    this.binding = this.createBinding();
    // A later microtask, so that the caller holds the handle before any event.
    this.ready = Promise.resolve().then(() => this.start());
    // Stop can come before anyone awaits `ready`; its waiters still reject.
    this.ready.then(undefined, () => undefined);
  }

  async submit(text: string): Promise<void> {
    const { confirmed } = await this.ready;
    this.requireLive();
    if (this.submitted)
      throw new RemoteAdmissionError('This work already has its input');
    this.submitted = true;
    const { query, session } = this;
    if (!query || !session)
      throw new RemoteAdmissionError('This work has no session');
    this.submitting = true;
    try {
      await verifyAppliedEffort(query, confirmed.effort);
      this.requireLive();
    } finally {
      this.submitting = false;
    }
    this.cancelFinish();
    this.turnOpen = true;
    await session.send(text);
  }

  async change(
    mode: Mode,
    _operationId: Id,
    confirm?: ConfirmLive,
  ): Promise<Live> {
    await this.ready;
    if (this.phase === 'finishing') await this.settling;
    // No process is left to disagree: the choice is for the next start.
    if (this.phase === 'ended') {
      const next = this.nextLive(mode, true);
      await (confirm ? confirm(next) : this.send(next));
      return this.commit(next);
    }
    this.requireLive();
    const before = this.live;
    this.asked = { mode, confirm };
    try {
      await this.session?.setMode(mode);
    } finally {
      this.asked = null;
    }
    const { live } = this;
    if (!live || live === before || live.confirmed.mode !== mode)
      throw new RemoteAdmissionError('The permission change was not confirmed');
    return live;
  }

  answer(requestId: Id, value: Answer, by: Respondent): Promise<Card> {
    return this.prompts.answer(requestId, value, by);
  }

  setQuestionWait(ms: number | null): Promise<void> {
    return this.prompts.setQuestionWait(ms);
  }

  async stop(): Promise<EndProof> {
    if (this.settling && this.phase === 'stopping') return this.settling;
    // A natural end already runs the same proof; repeat only an unproved one.
    if (this.settling && (await this.settling) === 'ended') return 'ended';
    if (this.phase === 'ended') return 'ended';
    return this.settle(() => this.halt());
  }

  private settle(end: () => Promise<EndProof>): Promise<EndProof> {
    if (this.settling) return this.settling;
    const settling = end().finally(() => (this.settling = null));
    this.settling = settling;
    return settling;
  }

  private async start(): Promise<Live> {
    const { input, wiring } = this;
    this.requireLive();
    const settings = input.settings ?? (await wiring.defaults(input));
    this.mode = settings.mode;
    await this.ownership.prepare();
    this.requireLive();
    const session = await wiring.open(
      input,
      settings,
      this.binding,
      this.abort.signal,
    );
    this.session = session;
    if (this.phase !== 'live') {
      // The stop came first. This late session gets no work and no identity.
      await session.abort();
      throw new RemoteAdmissionError('The work was stopped');
    }
    if (!this.assigned || !this.query)
      throw new RemoteAdmissionError('The session has no owned process');
    await this.assigned;
    await verifyAppliedEffort(this.query, settings.effort);
    this.requireLive();
    this.live = {
      generation: input.ref.generation,
      revision: this.revision,
      confirmed: { ...settings, mode: this.mode },
      planning: this.mode === 'plan',
      changedBy: null,
    };
    return this.live;
  }

  private requireLive(): void {
    if (this.phase !== 'live')
      throw new RemoteAdmissionError('The work was stopped');
  }

  /** Items reach the worker one at a time, in the order they happened. */
  private send(item: EngineItem): Promise<void> {
    const next = this.tail.then(() => this.emit(item));
    // The sender handles this rejection; later items still go out.
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private notify(item: EngineItem): void {
    void this.send(item).catch(this.wiring.onError);
  }

  /** The only source of a new revision, so that no two states share a number. */
  private nextRevision(): number {
    this.revision = Math.max(this.revision, this.live?.revision ?? 0) + 1;
    return this.revision;
  }

  /** The state after a change. It applies only from its {@link commit}. */
  private nextLive(mode: Mode, byClient: boolean): Live {
    const { live } = this;
    if (!live) throw new RemoteAdmissionError('The work is not ready');
    return {
      ...live,
      revision: this.nextRevision(),
      confirmed: { ...live.confirmed, mode },
      planning: mode === 'plan',
      // The worker replaces the name and derives `mine` for each reader.
      changedBy: byClient ? { mine: false, displayName: 'Controller' } : null,
    };
  }

  private commit(live: Live): Live {
    this.mode = live.confirmed.mode;
    this.live = live;
    return live;
  }

  /** After a failure, the plan state that came meanwhile goes to the old state. */
  private async record(
    next: Live,
    confirm: (live: Live) => Promise<void>,
  ): Promise<void> {
    this.recording = { next, planning: null };
    try {
      await confirm(next);
    } catch (error) {
      this.endRecording(next);
      throw error;
    }
  }

  private endRecording(next: Live): void {
    const { recording } = this;
    if (recording?.next !== next) return;
    this.recording = null;
    if (recording.planning !== null) this.reportPlanning(recording.planning);
  }

  /** The agent entered or left plan mode by itself. The chosen mode stays. */
  private reportPlanning(planning: boolean): void {
    if (this.recording) {
      this.recording.planning = planning;
      return;
    }
    const { live } = this;
    if (!live || live.planning === planning) return;
    this.live = { ...live, revision: this.nextRevision(), planning };
    this.notify(this.live);
  }

  // --- Binding ---

  private createBinding(): RemoteQueryBinding {
    return {
      hooks: {
        PreToolUse: [
          {
            matcher: AUTO_EDIT_TOOLS.join('|'),
            timeout: HOOK_TIMEOUT_SEC,
            hooks: [(input, _id, { signal }) => this.holdEdit(input, signal)],
          },
        ],
        PostToolUse: [
          {
            timeout: HOOK_TIMEOUT_SEC,
            hooks: [(input) => this.recordToolResult(input)],
          },
        ],
        PostToolUseFailure: [
          {
            timeout: HOOK_TIMEOUT_SEC,
            hooks: [(input) => this.recordToolResult(input)],
          },
        ],
        Stop: [{ hooks: [(input) => this.countOutstanding(input)] }],
      },
      spawn: (options, onStderr) => this.spawn(options, onStderr),
      permissionReached: (toolUseId) => this.fence.settle(toolUseId),
      changeLevel: (level, send, settle) =>
        this.changeLevel(level, send, settle),
      attachQuery: (query) => (this.query = query),
      observe: (message) => this.observe(message),
      streamEnded: () => {
        // Before the input, the next request to the CLI fails and refuses it.
        if (this.submitted)
          this.finish(
            this.turnOpen
              ? 'The engine ended during a turn'
              : 'The engine ended',
          );
      },
    };
  }

  private didAttemptSpawn = false;

  get spawnAttempted(): boolean {
    return this.didAttemptSpawn;
  }

  private spawn(
    options: SpawnOptions,
    onStderr?: (data: string) => void,
  ): PtahSpawnedProcess {
    this.requireLive();
    if (this.assigned)
      throw new RemoteAdmissionError('This work already owns a process');
    this.didAttemptSpawn = true;
    const child = this.wiring.spawner.spawn(
      this.ownership.wrap(options),
      onStderr ? { onStderr } : {},
    );
    this.assigned = this.ownership.assign(child);
    this.assigned.catch(this.wiring.onError);
    return child;
  }

  private async changeLevel(
    level: PermissionLevel,
    send: () => Promise<void>,
    settle?: (outcome: ChangeOutcome) => void,
  ): Promise<void> {
    // Another change can run at the same time, so the mode must match too.
    const own = this.asked?.mode === level ? this.asked : null;
    let next: Live | null = null;
    await this.fence.change(
      send,
      (outcome) => {
        settle?.(outcome);
        if (outcome !== 'acknowledged' || !next) return;
        this.commit(next);
        this.endRecording(next);
      },
      async () => {
        if (!this.live) {
          // Nothing is recorded yet: `ready` publishes this mode.
          this.mode = level;
          return;
        }
        next = this.nextLive(level, own !== null);
        // The worker records the change that it asked for, with its author.
        await this.record(next, own?.confirm ?? ((state) => this.send(state)));
      },
    );
  }

  private async holdEdit(
    input: HookInput,
    signal: AbortSignal,
  ): Promise<HookJSONOutput> {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const toolUseId = input.tool_use_id;
    try {
      if (!(await this.fence.enter(toolUseId, signal)))
        return denyEdit(
          'Ptah could not confirm the permission mode for this edit.',
        );
      const output: unknown = await this.wiring.decideEdit(
        this.mode,
        input,
        this.planFileBook.of(input.session_id),
      );
      if (typeof output !== 'object' || output === null)
        throw new RemoteAdmissionError('Invalid edit decision');
      // A denied edit reaches no callback, so the fence must not wait for it.
      if (isEditDenial(output)) this.fence.settle(toolUseId);
      return output;
    } catch (error) {
      // A hook that throws lets the CLI run the edit, so always deny instead.
      this.fence.settle(toolUseId);
      this.wiring.onError(error);
      return denyEdit('Ptah could not decide this edit.');
    }
  }

  private async recordToolResult(input: HookInput): Promise<HookJSONOutput> {
    if (
      input.hook_event_name === 'PostToolUse' ||
      input.hook_event_name === 'PostToolUseFailure'
    ) {
      this.fence.settle(input.tool_use_id);
      await this.attempt(() => this.planFileBook.settle(input));
    }
    await this.attempt(() => this.ownership.record());
    return {};
  }

  private async countOutstanding(input: HookInput): Promise<HookJSONOutput> {
    if (input.hook_event_name !== 'Stop') return {};
    if (input.background_tasks)
      this.tasks = new Set(
        input.background_tasks
          // The hook type does not declare `ambient`.
          .filter((task) => !('ambient' in task && task.ambient === true))
          .map((task) => task.id),
      );
    this.wakeups = input.session_crons?.length ?? 0;
    return {};
  }

  // --- Turns ---

  private get outstanding(): number {
    return this.tasks.size + this.wakeups;
  }

  private observe(message: SDKMessage): void {
    if (this.phase === 'stopping' || this.phase === 'ended') return;
    if ('session_id' in message) this.bindSession(message.session_id);
    if (message.type === 'user') {
      // Also covers an edit that another hook or a rule denied.
      for (const id of toolResultIds(message)) this.fence.settle(id);
      return;
    }
    if (message.type === 'system') {
      this.observeSystem(message);
      return;
    }
    if (isFromSubagent(message)) return;
    if (message.type === 'result') this.endTurn(message.subtype);
    // A CLI without state frames shows a wake only through its output.
    else if (message.type === 'assistant' || message.type === 'stream_event')
      this.wake();
  }

  private observeSystem(
    message: Extract<SDKMessage, { type: 'system' }>,
  ): void {
    switch (message.subtype) {
      case 'session_state_changed':
        if (message.state === 'running') this.wake();
        // Authoritative: no queued notification can start another turn.
        else if (message.state === 'idle' && this.canFinish())
          this.finish('Completed');
        return;
      case 'background_tasks_changed':
        this.tasks = new Set(
          message.tasks
            .filter((task) => task.ambient !== true)
            .map((task) => task.task_id),
        );
        if (this.submitted && !this.turnOpen) {
          this.notify({ kind: 'background', outstanding: this.outstanding });
          this.scheduleFinish();
        }
        return;
      case 'status':
        if (message.permissionMode)
          this.reportPlanning(message.permissionMode === 'plan');
        return;
      default:
        return;
    }
  }

  private bindSession(value: unknown): void {
    if (value === this.sessionId) return;
    const parsed = IdSchema.safeParse(value);
    if (!parsed.success) return;
    this.sessionId = parsed.data;
    this.notify({ kind: 'session', sessionId: parsed.data });
  }

  /** Background work continued the session by itself. Never refused. */
  private wake(): void {
    if (!this.submitted || this.turnOpen) return;
    this.cancelFinish();
    this.turnOpen = true;
    this.cycle += 1;
    this.notify({ kind: 'wake', cycle: this.cycle });
  }

  private endTurn(reason: string): void {
    if (!this.turnOpen) return;
    this.turnOpen = false;
    this.notify({
      kind: 'turn-ended',
      cycle: this.cycle,
      reason,
      outstanding: this.outstanding,
    });
    this.scheduleFinish();
  }

  private canFinish(): boolean {
    return (
      this.submitted &&
      !this.submitting &&
      !this.turnOpen &&
      this.outstanding === 0
    );
  }

  private scheduleFinish(): void {
    this.cancelFinish();
    if (!this.canFinish()) return;
    this.finishTimer = setTimeout(() => {
      this.finishTimer = null;
      if (this.canFinish()) this.finish('Completed');
    }, WAKE_GRACE_MS);
  }

  private cancelFinish(): void {
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
  }

  // --- End ---

  private async awaitOwnership(
    step: Promise<void>,
    timeout: number,
    name: string,
  ): Promise<void> {
    try {
      await bounded(step, timeout, name);
    } catch (error) {
      // A queued snapshot can time out before its write even starts. An
      // earlier successful record cannot prove the missing interval.
      if (error instanceof TimeoutError) this.ownershipTimedOut = true;
      this.wiring.onError(error);
    }
  }

  private recordBeforeEnd(): Promise<void> {
    return this.awaitOwnership(
      this.ownership.record(),
      CONTROL_TIMEOUT_MS,
      'The process snapshot',
    );
  }

  private async attempt(step: () => unknown): Promise<void> {
    try {
      await step();
    } catch (error) {
      // degradation-audit: reported - an end must go on after a failed step.
      this.wiring.onError(error);
    }
  }

  /** The natural end: no turn and no background work is left. */
  private finish(reason: string): void {
    if (this.phase !== 'live') return;
    this.cancelFinish();
    this.phase = 'finishing';
    void this.settle(async () => {
      await this.recordBeforeEnd();
      const proof = await this.end();
      if (proof === 'ended') this.notify({ kind: 'ended', reason });
      else
        this.wiring.onError(
          new RemoteAdmissionError('The end of the engine is not proved'),
        );
      return proof;
    });
  }

  /** The requested end. The order of the steps is the ownership contract. */
  private async halt(): Promise<EndProof> {
    this.phase = 'stopping';
    this.cancelFinish();
    this.fence.close();
    const { assigned, query } = this;
    if (assigned)
      await this.awaitOwnership(
        assigned,
        ASSIGN_TIMEOUT_MS,
        'The process assignment',
      );
    // Before the interrupt: a child that detaches later is then known.
    await this.recordBeforeEnd();
    await this.attempt(() =>
      bounded(
        this.prompts.cancel('The work was stopped'),
        CONTROL_TIMEOUT_MS,
        'The prompt cancellation',
      ),
    );
    if (query)
      await this.attempt(() =>
        bounded(query.interrupt(), INTERRUPT_TIMEOUT_MS, 'The interrupt'),
      );
    // Before the abort: the interrupt can leave new children behind.
    await this.recordBeforeEnd();
    return this.end();
  }

  private async end(): Promise<EndProof> {
    this.fence.close();
    this.abort.abort();
    // Not awaited: it can wait for a process that only `terminate` ends.
    void this.attempt(() => this.session?.abort());
    const proof = await this.ownership.terminate();
    if (this.ownershipTimedOut) return 'unknown';
    if (proof === 'ended') {
      this.phase = 'ended';
      this.onEnded();
    }
    return proof;
  }
}

const REQUIRED_WIRING = [
  'open',
  'defaults',
  'prompts',
  'decideEdit',
  'onError',
] as const;

/** Builds the engine port. Throws when a collaborator is missing. */
export function createRemoteAdmission(
  wiring: RemoteAdmissionWiring,
): EnginePort {
  for (const name of REQUIRED_WIRING)
    if (typeof wiring[name] !== 'function')
      throw new RemoteAdmissionError(`Remote admission needs "${name}"`);
  if (typeof wiring.spawner?.spawn !== 'function')
    throw new RemoteAdmissionError('Remote admission needs "spawner"');
  const host = wiring.host ?? createProcessHost();
  const active = new Map<string, RemoteWork>();
  const planFileBook = createPlanFileBook();
  const keyOf = (ref: Ref) =>
    JSON.stringify([ref.workspaceId, ref.workId, ref.generation]);
  return {
    prepare(input, emit) {
      const key = keyOf(input.ref);
      if (active.has(key))
        throw new RemoteAdmissionError('This work already has an engine');
      const work = new RemoteWork(
        wiring,
        host,
        input,
        emit,
        () => active.delete(key),
        planFileBook,
      );
      active.set(key, work);
      return work;
    },
    recover(owner) {
      // This process still holds the work, so its own evidence is the better one.
      const work = active.get(keyOf(owner.ref));
      return work
        ? work.stop()
        : recoverProcessOwnership(owner, host, wiring.onError);
    },
  };
}
