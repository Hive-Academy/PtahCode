import {
  formatAgentActionNotice,
  formatProviderInputClosed,
} from '@ptah-extension/shared';
import type {
  HookCallbackMatcher,
  HookEvent,
  HookInput,
  SDKMessage,
} from '../types/sdk-types/claude-sdk.types';
import { COMPACTION_MAX_DWELL_MS } from './compaction/compaction-state.types';

/**
 * One quiet window. A silent period gets this window plus ONE grace window of
 * the same length (see {@link NoActivityWatchdog}), so a provider that never
 * answers is stopped after twice this value, not after it.
 */
export const NO_ACTIVITY_TIMEOUT_MS = 180_000;
export const BACKGROUND_TASK_QUIET_TIMEOUT_MS = 600_000;
export const API_RETRY_MARGIN_MS = 30_000;
export const API_RETRY_MAX_ACCOUNTED_MS = 900_000;
const BACKGROUND_CAPABLE_TOOLS = new Set(['Agent', 'Task', 'Bash', 'PowerShell']);
const WAKEUP_TOOLS = new Set(['ScheduleWakeup', 'CronCreate']);

export type WatchdogTimeoutCause = 'provider-no-response';

/** The phase of a silent period that {@link WatchdogSilenceDiagnostic} describes. */
export type WatchdogSilencePhase = 'grace-started' | 'about-to-stop';

/**
 * What the guard knew about one silent period, for the host log. Counts and
 * durations only: no prompt, message or tool content ever reaches it.
 */
export interface WatchdogSilenceDiagnostic {
  /**
   * Time since the window last reset. A hold for a person resets it on release,
   * because that wait is never charged to the provider, so this is the silence
   * the guard timed rather than the wall time since the last provider frame.
   */
  readonly silentMs: number;
  /** The window one phase lasts. The stop happens after two of them. */
  readonly windowMs: number;
  readonly openTools: number;
  readonly openTasks: number;
  readonly openHooks: number;
  readonly openCompaction: boolean;
  readonly openWakeups: number;
  /** An `api_retry` frame accounted for this silence. */
  readonly retryAnnounced: boolean;
  /** Time the announced retry still accounts for, 0 when it has run out. */
  readonly retryRemainingMs: number;
  /** The host rendered at least one event of this query. */
  readonly sawOutwardEvent: boolean;
  /** The query showed provider work at least once. */
  readonly sawWork: boolean;
  /**
   * The grace of this silent period is spent. True from the moment the grace
   * starts. False at `about-to-stop` means the stop needed no grace, because an
   * `api_retry` frame already accounted for the silence.
   */
  readonly graceUsed: boolean;
}

/**
 * The quiet window of the provider-hang guard for an SDK whose first-byte wait
 * is `firstByteTimeoutMs`. The SDK announces its own retry (`api_retry`) only
 * when that wait ends, so the guard must wait longer than the SDK, plus the
 * retry margin. A shorter guard ended child f7ea7de9 1.6 s before the SDK
 * retry (incident 2026-11-23: guard 180 s, SDK wait 181 s).
 *
 * This is ONE window. {@link NoActivityWatchdog} grants a second one as a grace
 * before it stops a silent turn, so a stop needs twice this value. Size the
 * window from the SDK wait all the same: the grace covers a retry the CLI never
 * announces, and it must not become the room an announced one needs.
 */
export function noActivityWindowMs(firstByteTimeoutMs: number): number {
  // No upper clamp: a guard shorter than the SDK wait recreates the race.
  return Math.max(
    NO_ACTIVITY_TIMEOUT_MS,
    nonNegativeMs(firstByteTimeoutMs) + API_RETRY_MARGIN_MS,
  );
}

export class ProviderTurnEndError extends Error {
  readonly startedAt = Date.now();

  /**
   * `measuredMs` is the silence the guard actually observed, which is the quiet
   * window plus its grace. A caller that never measured it omits it, and the
   * message then names no duration: a window length is not a measurement.
   */
  constructor(
    readonly endCause: WatchdogTimeoutCause | 'provider-input-closed',
    measuredMs?: number,
  ) {
    super(
      endCause === 'provider-input-closed'
        ? formatProviderInputClosed()
        : formatAgentActionNotice({
            actor: 'ptah-watchdog',
            action: 'ended',
            reason: endCause,
            nextStep: 'retry-first-turn',
            measured: measuredMs,
            unit: 'milliseconds',
          }),
    );
    this.name = 'ProviderTurnEndError';
  }
}

interface OverdueWindow {
  nextAt: number;
  interval: number;
}

interface OpenTask {
  ambient?: boolean;
  runId?: string;
  toolUseId?: string;
  background: boolean;
  kind?: string;
  overdue: OverdueWindow;
}

function isRootHook(message: object): boolean {
  return !('parent_tool_use_id' in message && message.parent_tool_use_id) &&
    !('agent_id' in message && message.agent_id);
}

function overdueWindow(interval: number): OverdueWindow {
  return { nextAt: performance.now() + interval, interval };
}

function backOff(window: OverdueWindow, now: number): void {
  window.interval = Math.min(window.interval * 2, 3_600_000);
  window.nextAt = now + window.interval;
}

function nonNegativeMs(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

function isToolLifecycleHook(event: string): boolean {
  return event === 'PreToolUse' ||
    event === 'PostToolUse' ||
    event === 'PostToolUseFailure';
}

function showsSdkWork(message: SDKMessage): boolean {
  switch (message.type) {
    case 'assistant':
    case 'stream_event':
    case 'tool_progress':
    case 'tool_use_summary':
    case 'result':
      return true;
    case 'user': {
      const { content } = message.message;
      return Array.isArray(content) &&
        content.some((block) => block.type === 'tool_use' || block.type === 'tool_result');
    }
    case 'system':
      switch (message.subtype) {
        case 'local_command_output':
        case 'files_persisted':
        case 'permission_denied':
          return true;
        case 'hook_started':
        case 'hook_progress':
        case 'hook_response':
          return isToolLifecycleHook(message.hook_event) || isRootHook(message);
        case 'compact_boundary':
          return true;
        case 'status':
          return message.status === 'compacting' || !!message.compact_result;
        default:
          return message.subtype.startsWith('task_') ||
            message.subtype === 'background_tasks_changed' ||
            message.subtype === 'thinking_tokens';
      }
    default:
      return false;
  }
}

/**
 * Accounts for work within one SDK query, including tasks that span turns.
 *
 * A silent period gets ONE grace window after its quiet window, because the CLI
 * can retry a request without announcing it. Incident 2026-12-21: the CLI
 * reissued the identical request 133 s and 137 s into two silent periods and
 * sent no `api_retry` frame, so the guard read a live retry as a dead provider
 * and stopped the turn at 180 s. The grace rules:
 *
 * - at most one grace per silent period;
 * - only real provider activity ({@link showsSdkWork} and the tool and
 *   compaction lifecycle hooks) restores it, never the grace itself;
 * - a provider that stays silent is still stopped, after `2 x timeoutMs`;
 * - no grace while an `api_retry` frame accounts for the silence, and none
 *   while a tool, task, hook or compaction is open. Those already account for
 *   their own time, and the grace must neither add to it nor shorten it.
 */
export class NoActivityWatchdog {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private started = false;
  private holds = 0;
  private turnOpen = false;
  private quietUntil = 0;
  private retryUntil = 0;
  /** End of the grace window of this silent period, 0 while none is running. */
  private graceUntil = 0;
  /** The grace of this silent period is spent until real activity restores it. */
  private graceUsed = false;
  /** Real provider work arrived; the next window reset takes the grace back. */
  private graceRestorePending = false;
  /** When the current quiet window last reset, for the measured silence. */
  private silenceStartedAt = 0;
  private toolNoticeAt = 0;
  private compaction: OverdueWindow | null = null;
  private readonly tools = new Map<string, string>();
  private readonly hooks = new Map<string, { event: string; overdue: OverdueWindow }>();
  private readonly tasks = new Map<string, OpenTask>();
  private readonly launchedTasks = new Set<string>();
  private stopTasks = new Set<string>();
  private wakeups = new Set<string>();
  // Run ids sort in launch order. Keep terminal ids to reject late frames
  // after a task is removed, including stale entries in a replacement snapshot.
  private readonly taskRuns = new Map<string, string>();
  private readonly finishedTasks = new Set<string>();
  private readonly finishedTools = new Set<string>();
  private sawWork = false;
  private sawOutwardEvent = false;
  private terminalError?: ProviderTurnEndError;
  private readonly interruptedTools = new Set<string>();

  constructor(
    private readonly timeoutMs: number,
    /**
     * `measuredSilenceMs` is the whole silence the guard observed, the quiet
     * window plus its grace, so the person reads the true total and not one
     * window. A hold for a person restarts the measurement on release, in line
     * with the window itself: that wait is not charged to the provider.
     */
    private readonly onTimeout: (
      cause: WatchdogTimeoutCause,
      measuredSilenceMs: number,
    ) => void,
    private readonly onOverdue: (operations: readonly string[]) => void = () =>
      undefined,
    /**
     * Called once after an overdue report when the session shows activity again, closes its
     * turn or stops. Lets the host withdraw the overdue notice. Never stops the session.
     */
    private readonly onRecovered: () => void = () => undefined,
    /**
     * Called when the grace of a silent period starts and again just before the
     * stop, so the host log explains both. Informational only.
     */
    private readonly onSilence: (
      phase: WatchdogSilencePhase,
      detail: WatchdogSilenceDiagnostic,
    ) => void = () => undefined,
  ) {}

  /** An overdue report is outstanding and the host has not yet been told it cleared. */
  private overdueReported = false;

  private recovered(): void {
    if (!this.overdueReported) return;
    this.overdueReported = false;
    try {
      this.onRecovered();
    } catch {
      // The notice is informational; a failing subscriber never changes the watchdog.
    }
  }

  get firedCause(): WatchdogTimeoutCause | null {
    return this.terminalError?.endCause === 'provider-no-response' ? 'provider-no-response' : null;
  }

  get failure(): ProviderTurnEndError | undefined {
    return this.terminalError;
  }

  recordFailure(error: ProviderTurnEndError): void {
    if (!this.terminalError) {
      this.terminalError = error;
      for (const id of this.tools.keys()) this.interruptedTools.add(id);
    }
    this.stop();
  }

  noteOutwardEvent(): void {
    if (!this.terminalError) this.sawOutwardEvent = true;
  }

  get zeroOutwardEvents(): boolean {
    return !this.sawOutwardEvent && !this.sawWork;
  }

  get isTurnOpen(): boolean {
    return this.turnOpen;
  }

  /** Query-local task IDs and launch tool IDs that must survive a handoff. */
  readLiveWork(options?: { includeWakeups?: boolean }): readonly string[] | undefined {
    if (this.stopped || this.terminalError) return undefined;
    const linkedTools = new Set(Array.from(this.tasks.values(), (task) => task.toolUseId));
    return [...new Set([
      ...Array.from(this.tasks.keys()).filter((id) => !this.tasks.get(id)?.ambient),
      ...Array.from(this.stopTasks).filter((id) => !this.tasks.get(id)?.ambient),
      ...this.launchedTasks,
      ...(options?.includeWakeups === false ? [] : this.wakeups),
      ...Array.from(this.tools)
        .filter(([id, name]) =>
          !linkedTools.has(id) && (BACKGROUND_CAPABLE_TOOLS.has(name) ||
            (options?.includeWakeups !== false && WAKEUP_TOOLS.has(name)) || name === 'Monitor' || name === 'Workflow'))
        .map(([id]) => id),
    ])];
  }

  beginTurn(): void {
    if (this.stopped || this.turnOpen) return;
    this.turnOpen = true;
    this.kick();
  }

  endTurn(): void {
    this.recovered();
    this.turnOpen = false;
    this.tools.clear();
    this.finishedTools.clear();
    this.retryUntil = 0;
    // A turn boundary starts a new silent period, so the next one is graced too.
    this.graceUntil = 0;
    this.graceUsed = false;
    this.graceRestorePending = false;
    this.compaction = null;
    this.clear();
  }

  /**
   * Notes real provider activity. The grace returns at the next window reset,
   * not here: a frame that shows work without resetting the window, such as the
   * progress of another query's task, leaves the silent period where it was.
   * That keeps the limit at one grace per silent period, and, with the clear in
   * the grace branch of {@link onTimer}, it keeps the grace from renewing
   * itself on a later bare `kick()`.
   */
  private restoreGrace(): void {
    this.graceRestorePending = true;
  }

  start(): void {
    if (this.stopped || this.started) return;
    this.started = true;
    this.kick();
  }

  kick(): void {
    this.recovered();
    if (this.graceRestorePending) {
      this.graceRestorePending = false;
      this.graceUntil = 0;
      this.graceUsed = false;
    }
    const now = performance.now();
    this.silenceStartedAt = now;
    this.quietUntil = now + this.timeoutMs;
    this.toolNoticeAt = this.quietUntil;
    this.arm();
  }

  hold(): void {
    if (this.stopped) return;
    this.holds += 1;
    // A hold is a wait for the person (a permission or an approval), not a hang.
    this.recovered();
    this.clear();
  }

  release(): void {
    if (this.holds === 0) return;
    this.holds -= 1;
    this.kick();
  }

  get isHeld(): boolean {
    return !this.stopped && (this.holds > 0 || !this.turnOpen);
  }

  stop(): void {
    this.stopped = true;
    this.holds = 0;
    this.endTurn();
    this.hooks.clear();
    this.tasks.clear();
    this.stopTasks.clear();
    this.launchedTasks.clear();
    this.wakeups.clear();
    this.taskRuns.clear();
    this.finishedTasks.clear();
  }

  interruptedRootTools(): ReadonlySet<string> {
    return this.interruptedTools;
  }

  /** SDK hooks are scoped to this query, never a mutable session-id lookup. */
  lifecycleHooks(): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
    const events: HookEvent[] = [
      'PreToolUse',
      'PostToolUse',
      'PostToolUseFailure',
      'PreCompact',
      'PostCompact',
      'Stop',
      'StopFailure',
      'SessionEnd',
    ];
    const hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {};
    for (const event of events) {
      hooks[event] = [
        {
          hooks: [
            async (input, _toolId, options) => {
              if (!options.signal.aborted && !this.terminalError) {
                if (isToolLifecycleHook(input.hook_event_name) ||
                    input.hook_event_name === 'PreCompact' ||
                    input.hook_event_name === 'PostCompact') {
                  this.sawWork = true;
                  this.restoreGrace();
                }
                this.observeHook(input);
              }
              return { continue: true };
            },
          ],
        },
      ];
    }
    return hooks;
  }

  private observeHook(input: HookInput): void {
    if (this.stopped || input.agent_id) return;
    switch (input.hook_event_name) {
      case 'PreToolUse':
        if (!input.tool_use_id) return;
        this.beginTurn();
        this.openTool(input.tool_use_id, input.tool_name);
        break;
      case 'PostToolUse':
      case 'PostToolUseFailure':
        if (input.hook_event_name === 'PostToolUse') {
          const { tool_name: name, tool_use_id: id } = input;
          if (WAKEUP_TOOLS.has(name)) this.wakeups.add(id);
          const options = input.tool_input as { run_in_background?: boolean } | undefined;
          const launchesTask = name === 'Monitor' ||
            (BACKGROUND_CAPABLE_TOOLS.has(name) && options?.run_in_background === true);
          if (launchesTask && !this.finishedTools.has(id) &&
              !Array.from(this.tasks.values()).some((task) => task.toolUseId === id)) {
            this.launchedTasks.add(id);
          }
        }
        if (!this.turnOpen) return;
        this.closeTool(input.tool_use_id);
        break;
      case 'PreCompact':
        this.compaction ??= overdueWindow(COMPACTION_MAX_DWELL_MS);
        break;
      case 'PostCompact':
        this.compaction = null;
        break;
      case 'Stop':
      case 'StopFailure':
        if (input.hook_event_name === 'Stop' && input.background_tasks) {
          this.launchedTasks.clear();
          this.stopTasks = new Set(input.background_tasks
            .map((task) => task.id)
            .filter((id) => !this.finishedTasks.has(id)));
        }
        if (input.hook_event_name === 'Stop' && input.session_crons) {
          this.wakeups = new Set(input.session_crons.map((cron) => cron.id));
        }
        // The result, rather than a hook, releases the host's input pump.
        this.endTurn();
        return;
      case 'SessionEnd':
        this.stop();
        return;
    }
    this.kick();
  }

  /** Stream callers defer turn closure until they have matched the result to its owner. */
  observe(message: SDKMessage, { deferResult = false } = {}): void {
    if (this.terminalError) return;
    // Evaluated on every message, not only until the first one: real provider
    // activity is also what restores the grace of the next silent period.
    if (showsSdkWork(message)) {
      this.sawWork = true;
      this.restoreGrace();
    }
    if (this.stopped) return;
    if (message.type === 'system') {
      this.observeSystem(message);
      return;
    }
    if ('parent_tool_use_id' in message && message.parent_tool_use_id) {
      let changed = false;
      for (const task of this.tasks.values()) {
        if (task.toolUseId === message.parent_tool_use_id) {
          task.overdue = overdueWindow(BACKGROUND_TASK_QUIET_TIMEOUT_MS);
          changed = true;
        }
      }
      if (changed) {
        this.recovered();
        this.arm();
      }
      return;
    }
    switch (message.type) {
      case 'stream_event':
        if (message.event.type === 'message_start') this.beginTurn();
        if (!this.turnOpen) return;
        this.retryUntil = 0;
        break;
      case 'assistant':
        if (!this.turnOpen) return;
        this.retryUntil = 0;
        for (const block of message.message.content) {
          if (block.type === 'tool_use') this.openTool(block.id, block.name);
        }
        break;
      case 'user':
        if (!this.turnOpen || !Array.isArray(message.message.content)) return;
        for (const block of message.message.content) {
          if (block.type === 'tool_result') this.closeTool(block.tool_use_id);
        }
        break;
      case 'tool_progress':
        if (!this.tools.has(message.tool_use_id)) return;
        break;
      case 'result':
        if (deferResult) this.kick();
        else this.endTurn();
        return;
      default:
        return;
    }
    this.kick();
  }

  private observeSystem(
    message: Extract<SDKMessage, { type: 'system' }>,
  ): void {
    switch (message.subtype) {
      case 'hook_started':
      case 'hook_progress':
      case 'hook_response': {
        if (!isRootHook(message) || isToolLifecycleHook(message.hook_event)) return;
        const hook = this.hooks.get(message.hook_id);
        if (message.subtype === 'hook_started') {
          this.hooks.set(message.hook_id, hook ?? {
            event: message.hook_event,
            overdue: overdueWindow(this.timeoutMs),
          });
        } else if (message.subtype === 'hook_progress') {
          if (hook) hook.overdue = overdueWindow(this.timeoutMs);
        } else if (!this.hooks.delete(message.hook_id)) {
          return;
        }
        break;
      }
      case 'background_tasks_changed': {
        let changed = false;
        this.stopTasks.clear();
        const retained = new Set(message.tasks.map((task) => task.task_id));
        for (const [id, task] of this.tasks) {
          if (task.background && !retained.has(id)) changed = this.tasks.delete(id) || changed;
        }
        for (const task of message.tasks) {
          if (!task.run_id && this.finishedTasks.has(task.task_id)) continue;
          changed = this.openTask(task.task_id, task.run_id, true, undefined, false, task.task_type, task.ambient === true) || changed;
        }
        if (!changed) return;
        break;
      }
      case 'task_started':
        if (!this.openTask(
          message.task_id,
          message.run_id,
          message.is_backgrounded === true,
          message.tool_use_id,
          true,
          message.task_type,
        )) return;
        this.finishedTasks.delete(message.task_id);
        break;
      case 'task_updated':
        if (['completed', 'failed', 'killed'].includes(message.patch.status ?? '')) {
          if (!this.finishTask(message.task_id, message.run_id)) return;
        } else if (!this.openTask(
          message.task_id,
          message.run_id,
          message.patch.is_backgrounded === true,
          undefined,
          true,
        )) {
          return;
        }
        break;
      case 'task_notification':
        if (!this.finishTask(message.task_id, message.run_id, message.tool_use_id)) return;
        break;
      case 'task_progress': {
        const task = this.tasks.get(message.task_id);
        if (!task || (message.run_id && task.runId && message.run_id !== task.runId)) return;
        task.overdue = overdueWindow(BACKGROUND_TASK_QUIET_TIMEOUT_MS);
        this.recovered();
        this.arm();
        return;
      }
      case 'api_retry': {
        if (!this.turnOpen) return;
        const accountedMs =
          nonNegativeMs(message.retry_delay_ms) +
          nonNegativeMs(message.no_response?.retry_wait_ms) +
          API_RETRY_MARGIN_MS;
        this.retryUntil = performance.now() + Math.min(
          API_RETRY_MAX_ACCOUNTED_MS,
          Math.max(this.timeoutMs, accountedMs),
        );
        this.arm();
        return;
      }
      case 'thinking_tokens':
        if (!this.turnOpen) return;
        break;
      case 'status':
        if (message.status === 'compacting') {
          this.compaction ??= overdueWindow(COMPACTION_MAX_DWELL_MS);
        } else if (message.compact_result) {
          this.compaction = null;
        } else {
          return;
        }
        break;
      case 'compact_boundary':
        this.compaction = null;
        break;
      default:
        return;
    }
    this.kick();
  }

  private openTask(
    id: string,
    runId: string | undefined,
    background: boolean,
    toolUseId?: string,
    progress = false,
    kind?: string,
    ambient?: boolean,
  ): boolean {
    const current = this.tasks.get(id);
    const latest = this.taskRuns.get(id);
    if (runId && latest && (runId < latest || (runId === latest && !current))) return false;
    const task = current && (!runId || !current.runId || runId === current.runId)
      ? current
      : { background: false, overdue: overdueWindow(BACKGROUND_TASK_QUIET_TIMEOUT_MS) };
    task.runId = runId ?? task.runId;
    if (task.runId) this.taskRuns.set(id, task.runId);
    task.background ||= background;
    task.kind = kind ?? task.kind;
    task.ambient = ambient ?? task.ambient;
    task.toolUseId ??= toolUseId;
    if (task.toolUseId) this.launchedTasks.delete(task.toolUseId);
    if (progress) task.overdue = overdueWindow(BACKGROUND_TASK_QUIET_TIMEOUT_MS);
    this.tasks.set(id, task);
    if (this.turnOpen && task.background && task.toolUseId) this.closeTool(task.toolUseId);
    return true;
  }

  private finishTask(id: string, runId?: string, toolUseId?: string): boolean {
    const latest = this.taskRuns.get(id);
    if (runId && latest && runId < latest) return false;
    const task = this.tasks.get(id);
    const tool = toolUseId ?? task?.toolUseId;
    if (runId) this.taskRuns.set(id, runId);
    this.finishedTasks.add(id);
    this.stopTasks.delete(id);
    if (tool) this.launchedTasks.delete(tool);
    this.tasks.delete(id);
    if (this.turnOpen && tool) this.closeTool(tool);
    return task !== undefined || tool !== undefined;
  }

  private openTool(id: string, name: string): void {
    // A background snapshot or terminal result can precede the full assistant
    // tool-use block. A release for that call wins over the buffered block.
    if (!this.finishedTools.has(id)) this.tools.set(id, name);
  }

  private closeTool(id: string): void {
    this.finishedTools.add(id);
    this.tools.delete(id);
  }

  private arm(): void {
    this.clear();
    if (this.isHeld || this.stopped || !this.started) return;
    let nextAt = this.hasOpenWork() ? Infinity : this.silentDeadline();
    if (this.tools.size) nextAt = Math.min(nextAt, this.toolNoticeAt);
    if (this.compaction) nextAt = Math.min(nextAt, this.compaction.nextAt);
    for (const hook of this.hooks.values()) nextAt = Math.min(nextAt, hook.overdue.nextAt);
    for (const task of this.tasks.values()) nextAt = Math.min(nextAt, task.overdue.nextAt);
    this.timer = setTimeout(() => this.onTimer(), Math.ceil(nextAt - performance.now()));
    this.timer.unref?.();
  }

  private hasOpenWork(): boolean {
    return this.tools.size > 0 || this.tasks.size > 0 ||
      this.hooks.size > 0 || this.compaction !== null;
  }

  /** The moment a silence with nothing open becomes a stop or a grace. */
  private silentDeadline(): number {
    return Math.max(this.quietUntil, this.retryUntil, this.graceUntil);
  }

  /** Never throws into the timer: the diagnostic is informational. */
  private reportSilence(phase: WatchdogSilencePhase, now: number): void {
    try {
      this.onSilence(phase, {
        silentMs: Math.max(0, Math.round(now - this.silenceStartedAt)),
        windowMs: this.timeoutMs,
        openTools: this.tools.size,
        openTasks: this.tasks.size,
        openHooks: this.hooks.size,
        openCompaction: this.compaction !== null,
        openWakeups: this.wakeups.size,
        retryAnnounced: this.retryUntil !== 0,
        retryRemainingMs: Math.max(0, Math.round(this.retryUntil - now)),
        sawOutwardEvent: this.sawOutwardEvent,
        sawWork: this.sawWork,
        graceUsed: this.graceUsed,
      });
    } catch {
      // A failing subscriber never changes the watchdog.
    }
  }

  private onTimer(): void {
    this.timer = null;
    if (this.stopped || this.isHeld) return;
    const now = performance.now();
    const operations = new Set<string>();
    if (this.tools.size && this.toolNoticeAt <= now) {
      for (const tool of this.tools.values()) operations.add(tool);
      this.toolNoticeAt = now + this.timeoutMs;
    }
    if (this.compaction && this.compaction.nextAt <= now) {
      operations.add('compaction');
      backOff(this.compaction, now);
    }
    for (const hook of this.hooks.values()) {
      if (hook.overdue.nextAt <= now) {
        operations.add(`${hook.event} hook`);
        backOff(hook.overdue, now);
      }
    }
    let taskOverdue = false;
    for (const task of this.tasks.values()) {
      if (task.overdue.nextAt <= now) {
        taskOverdue = true;
        backOff(task.overdue, now);
      }
    }
    if (taskOverdue) {
      const kinds = new Set([...this.tasks.values()].map((task) => task.kind ?? 'unknown'));
      const count = this.tasks.size;
      operations.add(`${count} open task${count === 1 ? '' : 's'} (${[...kinds].sort().join(', ')})`);
    }
    if (!this.hasOpenWork() && now >= this.silentDeadline()) {
      // One grace window before the stop. The CLI can reissue a request without
      // an `api_retry` frame, and that retry needs room to answer. An announced
      // retry already accounts for its own wait, so it gets no grace on top:
      // `retryUntil >= quietUntil` means the retry, not the quiet window, is
      // what this deadline waited for. A `retryUntil` left over from an earlier
      // silent period is smaller than this window's `quietUntil`, so it cannot
      // deny the grace to a later silence, which would be the incident again.
      if (!this.graceUsed && this.retryUntil < this.quietUntil) {
        this.graceUsed = true;
        this.graceUntil = now + this.timeoutMs;
        // Only activity after this point can hand the grace back; a note from
        // before it must not, or a later bare kick would renew the grace.
        this.graceRestorePending = false;
        this.reportSilence('grace-started', now);
        this.arm();
        return;
      }
      this.reportSilence('about-to-stop', now);
      const measuredSilenceMs = Math.max(0, Math.round(now - this.silenceStartedAt));
      // Only the session owner records the failure after accepting the verdict.
      this.stop();
      this.onTimeout('provider-no-response', measuredSilenceMs);
      return;
    }
    try {
      if (operations.size) {
        this.overdueReported = true;
        this.onOverdue([...operations]);
      }
    } finally {
      this.arm();
    }
  }

  private clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

export interface ActivityHold {
  hold(): void;
  release(): void;
  readLiveWork?(options?: { includeWakeups?: boolean }): readonly string[] | undefined;
  lifecycleHooks?(): Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  endTurn?(): void;
  beginTurn?(): void;
}
