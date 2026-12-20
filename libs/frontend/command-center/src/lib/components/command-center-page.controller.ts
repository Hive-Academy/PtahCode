import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { durationMsOf } from '@ptah-extension/chat-ui';
import { AppStateManager, ThemeService } from '@ptah-extension/core';
import {
  CommandCenterStore,
  type CommandWorkNode,
} from '../model/command-center.store';
import { CommandCenterSessionCoordinator } from '../model/session-coordinator';
import type { DraftSource } from '../model/narration-draft';
import type {
  CommandVoiceLoop,
  SubmitDraftResult,
} from '../voice/command-voice-loop';
import { CommandCenterVoiceService } from '../voice/command-center-voice.service';
import {
  shownSessionStatus,
  trackMarkedTabVisibility,
} from './command-center-turn-status';

/** Page-only presentation state over the shared voice session. */
// eslint-disable-next-line @angular-eslint/use-injectable-provided-in -- page-scoped provider
@Injectable()
export class CommandCenterPageController {
  public readonly store = inject(CommandCenterStore);
  public readonly tabs = inject(TabManagerService);
  public readonly coordinator = inject(CommandCenterSessionCoordinator);
  private readonly service = inject(CommandCenterVoiceService);
  public readonly voice = this.service.voice;
  public readonly turnAbortable = this.service.turnAbortable;
  /** Wide Stop-work scope (streaming or pending speech); only Stop reads this. */
  public readonly stopAvailable = this.service.stopAvailable;
  public readonly ordinaryQuestion = this.service.ordinaryQuestion;
  public readonly ordinaryChoices = this.service.ordinaryChoices;
  public readonly permissionRequest = this.service.permissionRequest;
  public readonly shownInput = this.service.shownInput;
  private readonly theme = inject(ThemeService, { optional: true });
  public readonly darkMode = computed(() => this.theme?.isDarkMode() ?? true);

  public toggleTheme(): void {
    this.theme?.toggleTheme();
  }
  private readonly appState = inject(AppStateManager, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  public readonly now = this.service.now;
  public readonly shownSessionStatus = shownSessionStatus(
    this.tabs,
    this.store,
  );
  public readonly canvasUnavailable = signal(false);
  public readonly hoveredNodeId = signal<string | null>(null);
  public readonly recordWriteFailure =
    this.tabs.commandCenterRecordWriteFailure;
  public readonly projection = this.service.projection;
  /** Selected Command Center session: the marked root tab's bound session. */
  public readonly selectedSessionId = computed(() => {
    const tabId = this.store.markedTabId();
    const root = this.tabs.tabs().find((tab) => tab.id === tabId);
    return root?.claudeSessionId ?? this.store.sessionId() ?? null;
  });
  /** Elapsed time of a settled run, captured once per session and anchor. */
  private readonly settledDurations = signal<
    ReadonlyMap<string, { anchor: number; elapsedMs: number }>
  >(new Map());
  private lastRunningKey: { key: string; anchor: number } | null = null;
  private readonly durationRun = computed(() => {
    const tabId = this.store.markedTabId();
    const root = this.tabs.tabs().find((tab) => tab.id === tabId);
    const sessionKey = root?.claudeSessionId ?? tabId ?? null;
    const projection = this.projection();
    const running =
      root?.status === 'streaming' || projection.nodes[0]?.state === 'running';
    const anchor = root
      ? liveDurationAnchor(root, projection.nodes, untracked(this.now))
      : null;
    return {
      sessionKey,
      anchor,
      running,
      measured: durationMsOf(root?.sessionStats ?? null),
    };
  });
  /**
   * Renderer-clock Duration for the selected session (R-P1-6c): ticks from the
   * run anchor while running, settles on the measured total (or the elapsed
   * time captured once at the terminal transition) and never reuses another
   * session's anchor.
   */
  public readonly liveDurationMs = computed<number | null>(() => {
    const run = this.durationRun();
    if (run.running)
      return run.anchor === null ? null : Math.max(0, this.now() - run.anchor);
    if (run.measured !== null) return run.measured;
    return run.sessionKey === null
      ? null
      : (this.settledDurations().get(run.sessionKey)?.elapsedMs ?? null);
  });

  public constructor() {
    this.service.pageEntered();
    this.destroyRef.onDestroy(() => this.service.pageLeft());
    effect(() =>
      this.store.setTheme(this.theme?.isDarkMode() ? 'dark' : 'light'),
    );
    if (typeof window !== 'undefined' && window.matchMedia) {
      const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
      const update = () => this.store.setReducedMotion(motion.matches);
      update();
      motion.addEventListener('change', update);
      this.destroyRef.onDestroy(() =>
        motion.removeEventListener('change', update),
      );
    }
    trackMarkedTabVisibility(this.tabs, this.store);
    effect(() => {
      const run = this.durationRun();
      const previous = this.lastRunningKey;
      if (run.running && run.sessionKey !== null && run.anchor !== null) {
        this.lastRunningKey = { key: run.sessionKey, anchor: run.anchor };
        return;
      }
      this.lastRunningKey = null;
      // Settle once per run, only for the run that just ended in this selection.
      if (!previous || previous.key !== run.sessionKey || run.running) return;
      untracked(() => {
        if (
          this.settledDurations().get(previous.key)?.anchor === previous.anchor
        )
          return;
        const elapsedMs = Math.max(0, this.now() - previous.anchor);
        this.settledDurations.update((map) =>
          new Map(map).set(previous.key, {
            anchor: previous.anchor,
            elapsedMs,
          }),
        );
      });
    });
  }

  public openVoiceSettings(): void {
    this.appState?.setCurrentView('settings');
  }
  public open(): Promise<string | null> {
    return this.service.open();
  }
  public startVoice(): Promise<boolean> {
    return this.service.startVoice();
  }
  public stopWork(): Promise<boolean> {
    return this.service.stopWork();
  }
  /**
   * Ends the voice session on its own; chat history and running agents are
   * untouched. Exit clears the composer draft along with capture state, so an
   * unsent typed draft is restored once voice has fully stopped. Whether a
   * draft was actually sent comes from `voice.sendSettled()`, not mic state:
   * a finish sets `micState()` to "sending" well before it actually calls
   * `submitDraft`, so mic state alone cannot tell a send that never started
   * from one that already succeeded or failed. Awaiting `sendSettled()`
   * first means the snapshot below is read only once any in-flight
   * `submitDraft` call has already cleared the draft on success or kept it
   * on failure, so a send that is accepted is not re-offered and a send that
   * fails is not lost. The snapshot is restored only if the composer is
   * still empty once `service.endVoice()` resolves, so text typed during
   * teardown is never overwritten by the older snapshot.
   */
  public async endVoice(): Promise<void> {
    await this.voice.sendSettled();
    const text = this.store.draft().text;
    await this.service.endVoice();
    if (text && !this.store.draft().text) this.voice.editDraft(text);
  }
  public submitDraft(
    text: string,
    source: DraftSource,
  ): Promise<SubmitDraftResult> {
    return this.service.submitDraft(text, source);
  }
  public interruptSpeech(): void {
    return this.service.interruptSpeech();
  }
  public retrySpeech(): void {
    return this.service.retrySpeech();
  }
  public answerOrdinaryQuestion(id: string, answer: string): boolean {
    return this.service.answerOrdinaryQuestion(id, answer);
  }
  public answerPermission(id: string, answer: string): boolean {
    return this.service.answerPermission(id, answer);
  }
  public sendCommand(content: string): Promise<boolean> {
    return this.service.sendCommand(content);
  }
  public getLatencyMarks(): ReturnType<CommandVoiceLoop['getLatencyMarks']> {
    return this.service.getLatencyMarks();
  }
}

/** Same rule as work-projection `validStart`: finite, positive, not in the future beyond skew. */
const START_CLOCK_SKEW_MS = 30_000;
function validStart(value: number | undefined, now: number): number | null {
  return value !== undefined &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= now + START_CLOCK_SKEW_MS
    ? value
    : null;
}

/**
 * Start of the selected session's run on the renderer's wall-clock time base:
 * the root tab's own start (agent start, else its first replayed message when
 * history reaches the session start), else the earliest running owned-work
 * node's start. Null when no valid timestamp exists.
 */
export function liveDurationAnchor(
  root: {
    readonly agentOrigin?: { readonly startedAt: number };
    readonly olderHistoryCursor?: string | null;
    readonly messages?: readonly { readonly timestamp?: number }[];
  },
  nodes: readonly Pick<CommandWorkNode, 'kind' | 'state' | 'startedAt'>[],
  now: number,
): number | null {
  const rootStart =
    validStart(root.agentOrigin?.startedAt, now) ??
    (typeof root.olderHistoryCursor === 'string'
      ? null
      : validStart(root.messages?.[0]?.timestamp, now));
  if (rootStart !== null) return rootStart;
  const running = nodes.flatMap((node) => {
    if (node.kind === 'root' || node.state !== 'running') return [];
    const start = validStart(node.startedAt, now);
    return start === null ? [] : [start];
  });
  return running.length ? Math.min(...running) : null;
}
