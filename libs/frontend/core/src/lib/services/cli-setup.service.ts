import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  untracked,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import {
  MESSAGE_TYPES,
  isCliSetupProviderId,
  type CliInstallLine,
  type CliInstallStartResult,
  type CliInstallState,
  type CliInstallStatus,
  type CliSetupProviderId,
  type CliSignInOpenResult,
} from '@ptah-extension/shared';
import { AppStateManager } from './app-state.service';
import { ClaudeRpcService } from './claude-rpc.service';
import type { MessageHandler } from './message-router.types';
import { VSCodeService } from './vscode.service';

const RPC_TIMEOUT_MS = 15_000;
const PROBE_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;
/** How often a sign-in watch re-checks. */
export const CLI_SIGN_IN_POLL_MS = 5_000;
/** How long a sign-in watch keeps re-checking. */
export const CLI_SIGN_IN_WATCH_MS = 5 * 60_000;
const MAX_LINES = 200;
const MAX_LINE_CHARS = 500;

const STATUSES: readonly CliInstallStatus[] = [
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'timeout',
];
const ERROR_CODES = [
  'spawn-failed',
  'exit-nonzero',
  'not-found-after-install',
  'verification-incomplete',
  'kill-failed',
] as const;

export type CliSignInWatchStatus =
  'idle' | 'watching' | 'signed-in' | 'timed-out';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseLine(value: unknown): CliInstallLine | null {
  if (!isRecord(value) || typeof value['text'] !== 'string') return null;
  const stream = value['stream'];
  if (stream !== 'stdout' && stream !== 'stderr') return null;
  return { stream, text: value['text'].slice(0, MAX_LINE_CHARS) };
}

/** Validates an install snapshot from the host; null when its shape is wrong. */
export function parseCliInstallState(value: unknown): CliInstallState | null {
  if (!isRecord(value)) return null;
  const { providerId, runId, status, startedAt, lines } = value;
  if (!isCliSetupProviderId(providerId)) return null;
  if (typeof runId !== 'string' || runId === '') return null;
  if (!STATUSES.includes(status as CliInstallStatus)) return null;
  if (typeof startedAt !== 'number' || !Array.isArray(lines)) return null;
  const parsedLines = lines
    .map(parseLine)
    .filter((line): line is CliInstallLine => line !== null)
    .slice(-MAX_LINES);
  const state: {
    -readonly [K in keyof CliInstallState]: CliInstallState[K];
  } = {
    providerId,
    runId,
    status: status as CliInstallStatus,
    startedAt,
    lines: parsedLines,
  };
  if (typeof value['endedAt'] === 'number') state.endedAt = value['endedAt'];
  const exitCode = value['exitCode'];
  if (typeof exitCode === 'number' || exitCode === null)
    state.exitCode = exitCode;
  const errorCode = value['errorCode'];
  if (ERROR_CODES.includes(errorCode as (typeof ERROR_CODES)[number])) {
    state.errorCode = errorCode as CliInstallState['errorCode'];
  }
  return state;
}

interface SignInWatch {
  timer: ReturnType<typeof setTimeout> | null;
  generation: number;
  deadline: number;
}

/**
 * Renderer side of the guided CLI install and sign-in (TASK_2026_2421).
 *
 * Holds the newest install snapshot per provider (from `agent:installCli`
 * replies and `agent:cliInstallProgress` pushes) and runs the sign-in watch:
 * one re-check timer per provider, every 5 s for at most 5 minutes, released
 * on success, timeout, a new watch or destroy. Electron only: elsewhere
 * `available` is false and every call is a no-op.
 */
@Injectable({ providedIn: 'root' })
export class CliSetupService implements MessageHandler {
  readonly handledMessageTypes = [MESSAGE_TYPES.CLI_INSTALL_PROGRESS] as const;
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscode = inject(VSCodeService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly appState = inject(AppStateManager);
  private readonly localConnection = computed(() =>
    Boolean(
      this.vscode.isElectron &&
      this.vscode.isAvailableRemotely('agent:installCli') &&
      this.vscode.isConnected?.() &&
      this.appState.isConnected?.(),
    ),
  );
  private readonly capabilityConfirmed = signal(false);
  private connectionGeneration = 0;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly snapshotGenerations = new Map<CliSetupProviderId, number>();
  private readonly states = signal<
    Partial<Record<CliSetupProviderId, CliInstallState>>
  >({});
  private readonly watchStatuses = signal<
    Partial<Record<CliSetupProviderId, CliSignInWatchStatus>>
  >({});
  private readonly installViews = new Map<
    CliSetupProviderId,
    Signal<CliInstallState | null>
  >();
  private readonly watchViews = new Map<
    CliSetupProviderId,
    Signal<CliSignInWatchStatus>
  >();
  private readonly watches = new Map<CliSetupProviderId, SignInWatch>();
  private watchGeneration = 0;
  private disposed = false;

  constructor() {
    effect(() => {
      const connected = this.localConnection();
      const generation = ++this.connectionGeneration;
      this.capabilityConfirmed.set(false);
      this.clearProbeTimer();
      if (connected) untracked(() => void this.probe(generation));
    });
    this.destroyRef.onDestroy(() => {
      this.disposed = true;
      this.clearProbeTimer();
      for (const id of [...this.watches.keys()]) this.stopWatch(id);
    });
  }

  /** Whether this host can install and open sign-in terminals (Electron only). */
  get available(): boolean {
    return this.localConnection() && this.capabilityConfirmed();
  }

  /** The newest install snapshot for `id`, or null before any run. */
  installState(id: CliSetupProviderId): Signal<CliInstallState | null> {
    let view = this.installViews.get(id);
    if (!view) {
      view = computed(() => this.states()[id] ?? null);
      this.installViews.set(id, view);
    }
    return view;
  }

  /** Where the sign-in watch for `id` stands. */
  signInWatch(id: CliSetupProviderId): Signal<CliSignInWatchStatus> {
    let view = this.watchViews.get(id);
    if (!view) {
      view = computed(() => this.watchStatuses()[id] ?? 'idle');
      this.watchViews.set(id, view);
    }
    return view;
  }

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (
      !this.localConnection() ||
      this.disposed ||
      message.type !== MESSAGE_TYPES.CLI_INSTALL_PROGRESS
    ) {
      return;
    }
    const state = parseCliInstallState(message.payload);
    if (state) this.accept(state);
  }

  async install(id: CliSetupProviderId): Promise<CliInstallStartResult> {
    if (!this.available || this.disposed)
      return { ok: false, reason: 'unavailable' };
    try {
      const result = await this.rpc.call(
        'agent:installCli',
        { providerId: id },
        { timeout: RPC_TIMEOUT_MS },
      );
      if (!result.isSuccess()) return { ok: false, reason: 'unavailable' };
      const reply = result.data;
      if (reply.ok) {
        const state = parseCliInstallState(reply.state);
        if (state) this.accept(state);
      }
      return reply;
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  }

  async cancel(id: CliSetupProviderId): Promise<boolean> {
    if (!this.available || this.disposed) return false;
    try {
      const result = await this.rpc.call(
        'agent:cancelCliInstall',
        { providerId: id },
        { timeout: RPC_TIMEOUT_MS },
      );
      // The final snapshot arrives as a push: `cancelled`, or `failed` /
      // `kill-failed` (then `cancelled` is false) when the kill failed.
      return result.isSuccess() && result.data.cancelled;
    } catch {
      // degradation-audit: reported - false tells the caller the stop was
      // not confirmed; the host's final state push stays authoritative.
      return false;
    }
  }

  /** Re-reads the host's snapshot, e.g. after the view mounts mid-install. */
  async refreshState(id: CliSetupProviderId): Promise<boolean> {
    if (!this.localConnection() || this.disposed) return false;
    const generation = this.connectionGeneration;
    try {
      const result = await this.rpc.call(
        'agent:getCliInstallState',
        { providerId: id },
        { timeout: RPC_TIMEOUT_MS },
      );
      if (
        !result.isSuccess() ||
        !this.localConnection() ||
        this.disposed ||
        generation !== this.connectionGeneration
      )
        return false;
      const snapshot = result.data.state;
      const state = parseCliInstallState(snapshot);
      if (snapshot !== null && state?.providerId !== id) return false;
      // One valid reply proves the host capability until the connection changes.
      const firstProof = !untracked(this.capabilityConfirmed);
      this.capabilityConfirmed.set(true);
      this.clearProbeTimer();
      if (state) {
        this.accept(state);
      } else if (
        this.states()[id]?.status === 'running' &&
        (this.snapshotGenerations.get(id) ?? 0) < generation
      ) {
        // Clear a pre-disconnect running snapshot when the reconnected host reports none.
        this.states.update((all) => {
          const next = { ...all };
          delete next[id];
          return next;
        });
        this.snapshotGenerations.delete(id);
      }
      if (firstProof) this.refreshRunningProviders(generation, id);
      return true;
    } catch {
      // degradation-audit: reported - false tells the caller that the state is not
      // confirmed. A later refresh or reconnect can prove the capability again.
      return false;
    }
  }

  private clearProbeTimer(): void {
    if (this.probeTimer === null) return;
    clearTimeout(this.probeTimer);
    this.probeTimer = null;
  }

  private async probe(generation: number, attempt = 0): Promise<void> {
    if (
      this.disposed ||
      !this.localConnection() ||
      generation !== this.connectionGeneration
    )
      return;
    const confirmed = await this.refreshState('claude-cli');
    if (
      this.disposed ||
      !this.localConnection() ||
      generation !== this.connectionGeneration
    )
      return;
    if (confirmed || this.capabilityConfirmed()) return;
    const delay = PROBE_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    this.clearProbeTimer();
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      void this.probe(generation, attempt + 1);
    }, delay);
  }

  private refreshRunningProviders(
    generation: number,
    excludeId?: CliSetupProviderId,
  ): void {
    const currentStates = untracked(this.states);
    for (const id of Object.keys(currentStates) as CliSetupProviderId[]) {
      if (
        id !== excludeId &&
        currentStates[id]?.status === 'running' &&
        (this.snapshotGenerations.get(id) ?? 0) < generation
      ) {
        void this.refreshState(id);
      }
    }
  }

  get signInAvailable(): boolean {
    return (
      this.available && this.vscode.isAvailableRemotely('agent:openCliSignIn')
    );
  }

  async openSignIn(id: CliSetupProviderId): Promise<CliSignInOpenResult> {
    if (!this.signInAvailable || this.disposed)
      return { ok: false, reason: 'launch-failed' };
    try {
      const result = await this.rpc.call(
        'agent:openCliSignIn',
        { providerId: id },
        { timeout: RPC_TIMEOUT_MS },
      );
      return result.isSuccess()
        ? result.data
        : { ok: false, reason: 'launch-failed' };
    } catch {
      return { ok: false, reason: 'launch-failed' };
    }
  }

  /**
   * Re-checks sign-in every 5 s until `check` resolves true or 5 minutes pass.
   * A new call for the same provider replaces the running watch.
   */
  watchSignIn(id: CliSetupProviderId, check: () => Promise<boolean>): void {
    if (this.disposed) return;
    this.stopWatch(id);
    const watch: SignInWatch = {
      timer: null,
      generation: ++this.watchGeneration,
      deadline: Date.now() + CLI_SIGN_IN_WATCH_MS,
    };
    this.watches.set(id, watch);
    this.setWatchStatus(id, 'watching');
    const tick = async (): Promise<void> => {
      watch.timer = null;
      let signedIn: boolean;
      try {
        signedIn = await check();
      } catch {
        signedIn = false;
      }
      if (
        this.disposed ||
        this.watches.get(id)?.generation !== watch.generation
      )
        return;
      if (signedIn) {
        this.watches.delete(id);
        this.setWatchStatus(id, 'signed-in');
      } else if (Date.now() + CLI_SIGN_IN_POLL_MS > watch.deadline) {
        this.watches.delete(id);
        this.setWatchStatus(id, 'timed-out');
      } else {
        watch.timer = setTimeout(() => void tick(), CLI_SIGN_IN_POLL_MS);
      }
    };
    watch.timer = setTimeout(() => void tick(), CLI_SIGN_IN_POLL_MS);
  }

  /** Stops the sign-in watch for `id`, if one runs. */
  stopWatch(id: CliSetupProviderId): void {
    const watch = this.watches.get(id);
    if (!watch) return;
    if (watch.timer !== null) clearTimeout(watch.timer);
    this.watches.delete(id);
    if (!this.disposed) this.setWatchStatus(id, 'idle');
  }

  private setWatchStatus(
    id: CliSetupProviderId,
    status: CliSignInWatchStatus,
  ): void {
    this.watchStatuses.update((all) => ({ ...all, [id]: status }));
  }

  private accept(next: CliInstallState): void {
    const current = this.states()[next.providerId];
    if (current) {
      if (current.runId === next.runId) {
        // A late `running` snapshot never reopens a finished run.
        if (current.status !== 'running' && next.status === 'running') return;
      } else if (next.startedAt < current.startedAt) {
        return;
      }
    }
    this.snapshotGenerations.set(next.providerId, this.connectionGeneration);
    this.states.update((all) => ({ ...all, [next.providerId]: next }));
  }
}
