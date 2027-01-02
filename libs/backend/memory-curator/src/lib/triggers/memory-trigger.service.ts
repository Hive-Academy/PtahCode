import { inject, injectable } from 'tsyringe';
import { blankToUndefined, stripSpokenBlock } from '@ptah-extension/shared';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type {
  IFileSystemProvider,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import type { SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  type CaptureOwnerResolution,
  type IMemoryOwnerResolver,
  type ITranscriptReader,
  type TranscriptReadOptions,
} from '@ptah-extension/memory-contracts';
import {
  SDK_TOKENS,
  type SessionActivityPayload,
  type SessionActivityRegistry,
  type SessionEndPayload,
  type SessionEndCallbackRegistry,
  type JsonlReaderService,
  type PostToolUseCallbackRegistry,
  type PostToolUsePayload,
  type SessionIdResolvedCallbackRegistry,
  type SessionStartCallbackRegistry,
  type SessionStartPayload,
  type UserPromptSubmitCallbackRegistry,
  type UserPromptSubmitPayload,
  type StopCallbackRegistry,
  type StopPayload,
  type SessionEndHookCallbackRegistry,
  type SessionEndHookPayload,
  type ToolFailureCallbackRegistry,
  type ToolFailurePayload,
  type CuratorRateLimitService,
} from '@ptah-extension/agent-sdk';
import { MEMORY_TOKENS } from '../di/tokens';
import type { SessionBackgroundUsePort } from '../ports/session-background-use.port';
import {
  MemoryCuratorService,
  type CuratorRunStats,
} from '../memory-curator.service';
import {
  curatorRunMessage,
  type CuratorRunReason,
} from '../curator-llm/curator-activity-log';
import {
  OBSERVATION_DRAIN_BYTE_BUDGET,
  ObservationQueueStore,
  type ObservationDraftRow,
  type ObservationQueueInsert,
} from '../observation-queue.store';
import type { QueueScope } from '../memory-partition';
import { captureQueueScope } from '../memory-owner-resolver';
import { deriveWorkspaceFingerprint } from '../workspace-fingerprint';
import { BootScanRunner } from './boot-scan-runner';
import { BootScanFailureLedger } from './boot-scan-failure-ledger';
import { BootScanScheduler } from './boot-scan-scheduler';
import { EpisodeTracker, type EpisodeBuffer } from './episode-tracker';
import { PendingRekeyHold } from './pending-rekey-hold';
import { sameCaptureOwner } from '../curator-bot-access';
import { stripEmbeddedAttachments } from '../strip-attachment-content';
import {
  observationHoldsAttachment,
  withoutAttachmentTurns,
} from '../attachment-exclusion';
import { redactSecrets } from './redact-secrets';
import {
  MEMORY_TRIGGER_DEFAULTS,
  MEMORY_TRIGGER_KEYS,
  MEMORY_TRIGGER_SECTION,
} from './memory-trigger-config';

const COMMIT_PATTERN = /^\s*git\s+commit(?:\s|$)/;
const RATE_LIMIT_KEY = 'memory.curate';
/** An ordinary (non-bot) session's capture owner. */
const ORDINARY_OWNER: CaptureOwnerResolution = { kind: 'none' };
const MAX_CUE_PATTERN_LENGTH = 200;
const COALESCE_WINDOW_MS = 5000;
/** The curate rate limiter's window, as `CuratorRateLimitService` buckets it. */
const HOUR_MS = 60 * 60 * 1000;
const TOOL_FAILURE_SNIPPET = 140;
/** Raw failure text scanned for secrets before the snippet is cut (bounds regex work). */
const TOOL_FAILURE_REDACT_SCAN = 4096;
/**
 * Consecutive `'failed'` passes per session whose drained observations are
 * kept unprocessed for a retry (TASK_2026_621). The pass after the last retry
 * marks them processed with a warning: a transcript that fails the same way
 * every time must not be re-fed forever. Retries are paced by the triggers
 * themselves (next turn, idle, session end) and the hourly curate limiter.
 */
export const MAX_FAILED_PASS_RETRIES = 3;

/**
 * Backlog sessions curated per boot-scan run by {@link runBacklogRecovery}
 * (TASK_2026_2561, finding B). Small on purpose: the existing backlog this
 * fixed (132 sessions, ~28.7k unprocessed rows) would cost several hundred
 * model calls to drain in one pass, so it drains a few sessions per boot
 * instead, under the same hourly curate budget every trigger shares — see
 * the PR description for the estimate.
 */
export const BACKLOG_RECOVERY_BATCH = 5;

/** Candidates fetched per pass so a few live sessions among them do not starve the batch. */
const BACKLOG_RECOVERY_QUERY_LIMIT = BACKLOG_RECOVERY_BATCH * 4;

/**
 * Minimum time between backlog-recovery attempts on the same session, within
 * one running process (TASK_2026_2561 review). The boot-scan scheduler can
 * re-arm on its own idle back-off while the app stays open
 * ({@link MemoryTriggerService.createBootScanScheduler}), so without this a
 * transient failure would retry every idle cycle instead of waiting out the
 * outage. Resets on every restart by design — see
 * {@link MemoryTriggerService.runBacklogRecovery}'s doc comment.
 */
export const BACKLOG_RECOVERY_MIN_RETRY_DELAY_MS = 60 * 60 * 1000;

/**
 * How long a backlog candidate's own oldest unprocessed row may be before it
 * stops being read at all (TASK_2026_2561 review, second round). This never
 * marks or ends a row by itself; it only bounds how far back
 * {@link MemoryTriggerService.runBacklogRecovery}'s selection query looks.
 * Measured from the deferred rows' own oldest capture time, not from the
 * first attempt, so the limit is the same whether the app ran continuously
 * or was restarted many times in between.
 */
export const BACKLOG_RECOVERY_TRANSIENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * `boot_scan_state` pipeline key for the one-time backlog-recovery cutoff
 * (TASK_2026_2561 review, "old rows are not actually left alone"). Shares the
 * table {@link BootScanRunner}'s watermark already uses, under a pipeline
 * value that is not `'memory'` or `'skills'` so the two never collide.
 */
const BACKLOG_CUTOFF_PIPELINE = 'memory-backlog-cutoff';

type CurateSource =
  | 'idle'
  | 'turn'
  | 'turn-complete'
  | 'episode'
  | 'commit-detect'
  | 'session-end'
  | 'boot'
  | 'user-cue'
  | 'task-end';

/** Whether the pass read the session transcript; a failed read curates without it. */
type CurateTranscriptRead = 'read' | 'read-failed';

/**
 * How one curation pass ended: one member per exit of {@link
 * MemoryTriggerService.runCuratePass}. `threw` is the drain, compose or
 * `curate` exception the pass already logs; it carries no error text.
 */
type CuratePassExit =
  | {
      readonly exit: 'ran';
      readonly counts: TaskEndCurateCounts;
      readonly transcript: CurateTranscriptRead;
    }
  | {
      readonly exit: 'stalled';
      readonly reason: CuratorRunReason | null;
      readonly transcript: CurateTranscriptRead;
    }
  | {
      readonly exit: 'failed';
      readonly reason: CuratorRunReason | null;
      readonly observations: 'kept' | 'marked-uncurated';
      readonly transcript: CurateTranscriptRead;
    }
  /** The session is closed to background use; nothing was read. */
  | { readonly exit: 'gated' }
  | { readonly exit: 'threw' };

interface TaskEndCurateCounts {
  readonly extracted: number;
  readonly merged: number;
  readonly created: number;
}

/**
 * The closed result of {@link MemoryTriggerService.curateSessionForTaskEnd}.
 *
 * Same shape as the task-end hook's shared `TaskEndCurationResult`, with the
 * engine's own `CuratorRunReason`; the host adapter converts the reason. Codes
 * and counts only: no error text, path or provider output.
 */
export type TaskEndCurateOutcome =
  | {
      readonly kind: 'ran';
      readonly counts: TaskEndCurateCounts;
      readonly transcript: CurateTranscriptRead;
    }
  | {
      readonly kind: 'gated';
      readonly gate:
        | 'memory-disabled'
        | 'session-end-disabled'
        | 'in-flight'
        | 'hourly-limit';
    }
  | {
      readonly kind: 'stalled';
      readonly reason: CuratorRunReason | null;
      readonly transcript: CurateTranscriptRead | 'not-read';
    }
  | {
      readonly kind: 'failed';
      readonly reason: CuratorRunReason | null;
      readonly observations: 'kept' | 'marked-uncurated';
      readonly transcript: CurateTranscriptRead;
    }
  | { readonly kind: 'threw'; readonly stage: 'pass' | 'unexpected' };

type CurateEventKind =
  | 'idle-trigger'
  | 'turn-trigger'
  | 'turn-complete-trigger'
  | 'episode-trigger'
  | 'commit-detect'
  | 'session-end-trigger';

/** One live pass's in-flight claim; `sessionId` follows it through re-keys. */
interface CurateClaim {
  sessionId: string;
  /**
   * Set when a task-end step found this pass in flight. The curator knows no
   * pass yet while the transcript is read, so the raise is kept here and read
   * again right before `curator.curate`.
   */
  closeOut?: boolean;
}

interface SessionState {
  readonly workspaceRoot: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /**
   * Wall-clock instant `idleTimer` is due to fire, or `null` when no timer is
   * armed. Recorded so `rekeySession` can re-arm under the new key with the
   * REMAINING delay — a `setTimeout` closure captures the id it was armed
   * with, so the timer has to be recreated, and recreating it with the full
   * idle window would silently extend it.
   */
  idleDueAt: number | null;
  turnCount: number;
}

@injectable()
export class MemoryTriggerService {
  private started = false;
  private activityDisposer: (() => void) | null = null;
  private sessionEndDisposer: (() => void) | null = null;
  private userPromptSubmitDisposer: (() => void) | null = null;
  private postToolUseDisposer: (() => void) | null = null;
  private stopDisposer: (() => void) | null = null;
  private toolFailureDisposer: (() => void) | null = null;
  private sessionEndHookDisposer: (() => void) | null = null;
  private sessionStartDisposer: (() => void) | null = null;
  private sessionIdResolvedDisposer: (() => void) | null = null;
  private readonly sessions = new Map<string, SessionState>();
  private readonly episodes = new EpisodeTracker();
  /**
   * Live-pass claims by the session id each currently covers. A re-key moves
   * the claim object and updates its `sessionId`, so the owning pass releases
   * it under the id it holds now, and only while it still owns that entry.
   */
  private readonly inFlightCurates = new Map<string, CurateClaim>();
  private readonly lastCurateAt = new Map<string, number>();
  /** Final ids whose bot re-key failed operationally (review fix 4). */
  private readonly rekeyHold: PendingRekeyHold;
  /** Consecutive failed passes per session; cleared by a pass that ran. */
  private readonly failedPasses = new Map<string, number>();
  /**
   * Last `runBacklogRecovery` attempt per session, this process only. Paces
   * retries within one running process; see
   * {@link MemoryTriggerService.runBacklogRecovery}'s doc comment for why it
   * is not a substitute for the transient age limit.
   */
  private readonly lastBacklogAttemptAt = new Map<string, number>();
  /** End-pass identities follow a rekey until their detached pass settles. */
  private readonly endingSessions = new Map<string, { sessionId: string }>();
  private bootScanController: AbortController | null = null;
  /**
   * The arming gate in front of {@link runBootScan}. Created only on the path
   * that arms a scan; `stop()` cancels whatever it holds. See
   * {@link BootScanScheduler} for why the scan is armed rather than run.
   */
  private bootScanScheduler: BootScanScheduler | null = null;
  private bootScanOwed = false;
  private bootScanArmed = false;
  /** The last observed master-switch state; used to detect a real resume edge. */
  private memoryWasEnabled = true;
  /** Identifies the armed scan whose completion is allowed to release it. */
  private bootScanGeneration = 0;
  private activeBootScanGeneration: number | null = null;
  private configurationDisposer: { dispose(): void } | null = null;
  /**
   * When the last chat turn was observed, or `null` when none has been in this
   * process. `null` — not `0` — because the boot-scan deferral reads "more
   * recent than the backoff means someone is working"; a fresh process with no
   * activity must not look busy, or the scan would never run on a host the user
   * launched and walked away from. Same reasoning as
   * `ForegroundActivityTracker.msSinceLastActivity` returning `Infinity`.
   */
  private lastActivityAt: number | null = null;
  /**
   * Compiled cue regexes, keyed by the JOINED cue list rather than the array's
   * identity.
   *
   * Identity was wrong by construction: `readUserPromptSubmitCueList` goes
   * through `IWorkspaceProvider.getConfiguration`, which returns a freshly
   * parsed array on a miss, so the cache never hit and every prompt submit
   * recompiled the whole cue list. The separator cannot
   * occur in a settings-file string, so `['ab','c']` and `['a','bc']` cannot
   * collide on one key. (NUL is the separator.)
   */
  private cueCache: {
    key: string;
    compiled: RegExp[];
  } | null = null;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(MEMORY_TOKENS.MEMORY_CURATOR)
    private readonly curator: MemoryCuratorService,
    @inject(SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY)
    private readonly activity: SessionActivityRegistry,
    @inject(SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY)
    private readonly sessionEnd: SessionEndCallbackRegistry,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly sqlite: SqliteConnectionService,
    @inject(SDK_TOKENS.SDK_JSONL_READER)
    private readonly jsonl: JsonlReaderService,
    @inject(SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY)
    private readonly userPromptSubmitRegistry: UserPromptSubmitCallbackRegistry,
    @inject(SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY)
    private readonly postToolUseRegistry: PostToolUseCallbackRegistry,
    @inject(SDK_TOKENS.SDK_STOP_CALLBACK_REGISTRY)
    private readonly stopRegistry: StopCallbackRegistry,
    @inject(SDK_TOKENS.SDK_TOOL_FAILURE_CALLBACK_REGISTRY)
    private readonly toolFailureRegistry: ToolFailureCallbackRegistry,
    @inject(SDK_TOKENS.SDK_SESSION_END_HOOK_CALLBACK_REGISTRY)
    private readonly sessionEndHookRegistry: SessionEndHookCallbackRegistry,
    @inject(SDK_TOKENS.SDK_CURATOR_RATE_LIMIT)
    private readonly rateLimiter: CuratorRateLimitService,
    @inject(MEMORY_TOKENS.OBSERVATION_QUEUE_STORE)
    private readonly observationQueue: ObservationQueueStore,
    @inject(SDK_TOKENS.SDK_SESSION_START_CALLBACK_REGISTRY)
    private readonly sessionStartRegistry: SessionStartCallbackRegistry,
    @inject(MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER)
    private readonly transcriptReader: ITranscriptReader,
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY)
    private readonly sessionIdResolvedRegistry: SessionIdResolvedCallbackRegistry,
    /**
     * Who owns a session's capture (bots phase 2a). Optional: unbound means
     * every session is ordinary (today's behaviour); B8 binds it on every host.
     */
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, { isOptional: true })
    private readonly ownerResolver: IMemoryOwnerResolver | null = null,
    /** Unbound: no session is closed to background use. */
    @inject(MEMORY_TOKENS.SESSION_BACKGROUND_USE, { isOptional: true })
    private readonly backgroundUse: SessionBackgroundUsePort | null = null,
  ) {
    this.rekeyHold = new PendingRekeyHold(logger);
    // PreCompact curates through the curator's own listener, not this
    // trigger, so it shares the hold to defer a held id too (review fix 5).
    this.curator.setCaptureHoldCheck((id) => this.captureBlocked(id));
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    // `stop()` cancelled the retry timers; pending holds retry again.
    this.rekeyHold.resume();

    this.activityDisposer = this.activity.register((payload) => {
      this.onActivity(payload);
    });
    this.sessionEndDisposer = this.sessionEnd.register((payload) => {
      this.onSessionEnd(payload);
    });
    this.userPromptSubmitDisposer = this.userPromptSubmitRegistry.register(
      (payload) => {
        this.onUserPromptSubmit(payload);
      },
    );
    this.postToolUseDisposer = this.postToolUseRegistry.register((payload) => {
      this.onPostToolUse(payload);
    });
    this.stopDisposer = this.stopRegistry.register((payload) => {
      this.onStop(payload);
    });
    this.toolFailureDisposer = this.toolFailureRegistry.register((payload) => {
      this.onToolFailure(payload);
    });
    this.sessionEndHookDisposer = this.sessionEndHookRegistry.register(
      (payload) => {
        this.onSessionEndHook(payload);
      },
    );
    this.sessionStartDisposer = this.sessionStartRegistry.register(
      (payload) => {
        this.onSessionStart(payload);
      },
    );
    // Deliberately a synchronous arrow with no `await` anywhere beneath it —
    // see the ordering contract on `rekeySession`.
    this.sessionIdResolvedDisposer = this.sessionIdResolvedRegistry.register(
      (payload) => {
        if (payload.tabId === undefined) return;
        this.rekeySession(payload.tabId, payload.realSessionId);
      },
    );

    this.memoryWasEnabled = this.readMemoryEnabled();
    this.bootScanOwed = this.readBootScanFlag();
    this.configurationDisposer = this.workspace.onDidChangeConfiguration(
      (event) => {
        if (!event.affectsConfiguration('ptah.memory.enabled')) return;
        const memory = this.observeMemoryEnabled();
        if (memory.enabled) {
          if (memory.resumed) this.rearmIdleTimers();
          this.maybeRearmBootScan();
          return;
        }
        this.clearIdleTimers();
        this.cancelBootScan(true);
      },
    );
    this.maybeRearmBootScan();

    this.logger.info('[memory-curator] trigger service started');
  }

  stop(): void {
    if (!this.started) return;
    this.activityDisposer?.();
    this.sessionEndDisposer?.();
    this.userPromptSubmitDisposer?.();
    this.postToolUseDisposer?.();
    this.stopDisposer?.();
    this.toolFailureDisposer?.();
    this.sessionEndHookDisposer?.();
    this.sessionStartDisposer?.();
    this.sessionIdResolvedDisposer?.();
    this.configurationDisposer?.dispose();
    this.activityDisposer = null;
    this.sessionEndDisposer = null;
    this.userPromptSubmitDisposer = null;
    this.postToolUseDisposer = null;
    this.stopDisposer = null;
    this.toolFailureDisposer = null;
    this.sessionEndHookDisposer = null;
    this.sessionStartDisposer = null;
    this.sessionIdResolvedDisposer = null;
    this.configurationDisposer = null;
    for (const state of this.sessions.values()) {
      if (state.idleTimer) clearTimeout(state.idleTimer);
    }
    this.sessions.clear();
    this.episodes.clear();
    this.inFlightCurates.clear();
    this.lastCurateAt.clear();
    this.failedPasses.clear();
    this.rekeyHold.clear();
    this.clearIdleTimers();
    this.cancelBootScan(false);
    this.bootScanOwed = false;
    this.lastActivityAt = null;
    // Writes are batched now, so a stop with observations still pending would
    // lose them. The store is a shared singleton (`MemorySearchService` reads
    // it too), so flush it rather than dispose it.
    this.observationQueue.flush();
    this.started = false;
    this.logger.info('[memory-curator] trigger service stopped');
  }

  /**
   * Session activity drives the idle timer only. The authoritative
   * "turn complete" signal is the SDK `Stop` hook ({@link onStop}); the
   * legacy activity-based turn counter has been retired in favour of it.
   *
   * The empty-id check is the same one every other handler here makes, and it
   * matters MORE on this path than on the ones that only read: `sessions` is
   * keyed by session id and holds one idle timer per key, so two sessions both
   * reporting `''` share a single slot — the second `onActivity` clears the
   * first's timer, and only one of them is ever curated.
   */
  private onActivity(payload: SessionActivityPayload): void {
    const memory = this.observeMemoryEnabled();
    if (!memory.enabled) return;
    if (memory.resumed) this.rearmIdleTimers();
    this.maybeRearmBootScan();
    if (blankToUndefined(payload.sessionId) === undefined) return;

    // Stamped ABOVE the `idleMs` guard, because this is the only foreground
    // signal the boot-scan deferral has and it must not be silenced by an
    // unrelated setting. `idleMs <= 0` disables the per-session idle TIMER; it
    // does not mean the user stopped typing.
    this.lastActivityAt = Date.now();
    if (this.captureBlocked(payload.sessionId)) return;

    const idleMs = this.readIdleMs();
    if (idleMs <= 0) return;

    let state = this.sessions.get(payload.sessionId);
    if (!state) {
      state = {
        workspaceRoot: payload.workspaceRoot,
        idleTimer: null,
        idleDueAt: null,
        turnCount: 0,
      };
      this.sessions.set(payload.sessionId, state);
    }

    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleDueAt = Date.now() + idleMs;
    state.idleTimer = setTimeout(() => {
      this.fireIdle(payload.sessionId);
    }, idleMs);
  }

  /** Nothing is captured for a held id or for a marked session. */
  private captureBlocked(sessionId: string): boolean {
    return this.rekeyHold.isHeld(sessionId) || this.knownMarked(sessionId);
  }

  /** The mark as this process knows it, for the synchronous handlers. */
  private knownMarked(sessionId: string): boolean {
    if (!this.backgroundUse?.isKnownBackgroundUseOff(sessionId)) return false;
    this.logMarked(sessionId);
    return true;
  }

  /** The stored mark, read before any transcript or queue access. */
  private async storedMarked(sessionId: string): Promise<boolean> {
    if (!(await this.backgroundUse?.isBackgroundUseOff(sessionId)))
      return false;
    this.logMarked(sessionId);
    return true;
  }

  private logMarked(sessionId: string): void {
    this.logger.debug('[memory-curator] skipped; background use is off', {
      sessionId,
    });
  }

  /**
   * Migrate every piece of state keyed by `fromId` onto `toId`.
   *
   * Fired from the SDK's `SessionIdResolvedCallbackRegistry` when a session's
   * canonical UUID becomes known. Before that instant a residual hook path —
   * one whose payload genuinely lacks `session_id` and falls back to the
   * closure — reports the **tabId**, so state gets armed under the tabId while
   * `SessionEnd` always canonicalises to `realSessionId ?? tabId`
   * (`session-control.service.ts:126`) and arrives under the UUID. That split
   * is what strands an idle timer. TASK_2026_296 item 6, Part B.
   *
   * A tabId is itself a UUID v4, so nothing here inspects an id's SHAPE: both
   * ids are supplied by the adapter and are shape-indistinguishable.
   *
   * ## Three rules, all load-bearing
   *
   * 1. **Synchronous, start to finish.** There is no `await` anywhere in this
   *    method or in anything it calls, so nothing can interleave between
   *    reading the old key and writing the new one. The curate-suppression
   *    state (`inFlightCurates`, `lastCurateAt`, and the curator's own
   *    `inFlight` map) is migrated FIRST, before `sessions` — so at no instant
   *    is a curate un-suppressed under either key.
   * 2. **Refuse-overwrite.** Where `toId` already holds an entry, that entry is
   *    KEPT and the `fromId` entry is discarded, its timer cleared. Never
   *    clobber: a missed merge costs one un-curated episode and is recoverable,
   *    a wrong overwrite destroys a live session's state and is not. Mirrors
   *    `SessionRegistry.bindRealSessionId`'s set-once discipline.
   * 3. **Timers are re-armed, never carried.** A `setTimeout` closure captures
   *    the id it was armed with, so a carried-over timer would fire
   *    `fireIdle(tabId)` against a map that no longer has that key. The timer
   *    is cleared and recreated under `toId` with the REMAINING delay taken
   *    from `idleDueAt`.
   */
  rekeySession(fromId: string, toId: string): void {
    const from = blankToUndefined(fromId);
    const to = blankToUndefined(toId);
    if (from === undefined || to === undefined || from === to) return;
    try {
      this.applyRekey(from, to);
    } catch (error: unknown) {
      // An operational failure: nothing moved. A bot session's final id is
      // held and the re-key retried (review fix 4); the error still reaches
      // the caller, whose registry logs it.
      this.holdBotRekey(from, to);
      throw error;
    }
  }

  /**
   * The durable re-key, then the in-memory move. Returns false on a typed
   * refusal (handled here); throws on any other failure with nothing moved.
   */
  private applyRekey(from: string, to: string): boolean {
    // 0 — the durable half FIRST (TASK_2026_2391 review fix 1). Rows captured
    // under the tabId are un-drainable by the UUID-keyed drain until they are
    // re-pointed, and `to` has no bot identity until the association commits.
    // No capture state moves onto `to` before that.
    try {
      this.observationQueue.backfillSessionId(from, to);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn. Only a bot session can
      // be refused here. The store rolled back, left the rows under `from`
      // and stored a previously unknown `to` as refused, so `to` defers.
      // Any other failure propagates with nothing moved: the state stays
      // under `from`, where it was armed.
      if (!(error instanceof MemoryOwnershipError)) throw error;
      this.logger.warn('[memory-curator] queue re-key deferred', {
        from,
        to,
        code: error.code,
      });
      this.dropRefusedCapture(from);
      this.protectRefusedDestination(from, to);
      return false;
    }
    this.rekeyHold.release(to);
    this.moveSessionState(from, to);
    return true;
  }

  /**
   * After a typed re-key refusal: the refusal is durable only when `to` now
   * has a provenance row. The store's refusal marker can fail itself (the
   * same `MEMORY_UNAVAILABLE` gate, or an association that cannot store a
   * refusal), and a typed error then reads like a completed refusal. When `to`
   * has no row and `from` is a bot session, or either lookup fails, hold `to`
   * refused in memory for the life of the process (review fix 5).
   */
  private protectRefusedDestination(from: string, to: string): void {
    try {
      if (this.observationQueue.hasBotProvenance(to)) return;
      if (!this.observationQueue.hasBotProvenance(from)) return;
    } catch (error: unknown) {
      // degradation-audit: reported - logged; the destination is held.
      this.logger.warn(
        '[memory-curator] refused re-key lookup failed; final id held',
        {
          from,
          to,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
    this.logger.warn(
      '[memory-curator] refused re-key destination unprotected; final id held',
      { from, to },
    );
    this.rekeyHold.holdRefused(to);
  }

  /**
   * After an operational re-key failure: when `from` is a bot session, hold
   * `to` so capture under it defers, and retry the re-key on a backoff. An
   * ordinary session is left as before. A failed provenance lookup holds too
   * (fail closed); the exhausted path re-checks before refusing anything.
   */
  private holdBotRekey(from: string, to: string): void {
    let bot = true;
    try {
      bot = this.observationQueue.hasBotProvenance(from);
    } catch (error: unknown) {
      // degradation-audit: reported - logged; treated as a bot session.
      this.logger.warn(
        '[memory-curator] provenance lookup failed; re-key held',
        {
          from,
          to,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
    if (!bot) return;
    this.logger.warn('[memory-curator] bot re-key failed; final id held', {
      from,
      to,
    });
    this.rekeyHold.hold(to, {
      from,
      retry: () => (this.applyRekey(from, to) ? 'committed' : 'refused'),
      exhausted: () => this.refuseUnavailableRekey(from, to),
    });
  }

  /**
   * The re-key retries are spent: store `to` as refused and drop the
   * provisional capture. Returns whether `to` stays held; false only when
   * `from` turned out to be ordinary, whose state stays as it was.
   */
  private refuseUnavailableRekey(from: string, to: string): boolean {
    try {
      const refused = this.observationQueue.refuseDestinationOfBot(
        from,
        to,
        'rekey-unavailable',
      );
      if (!refused && !this.observationQueue.hasBotProvenance(from)) {
        return false;
      }
    } catch (error: unknown) {
      // degradation-audit: reported - logged; the in-memory hold stays, so
      // this process never captures `to` as ordinary.
      this.logger.error(
        '[memory-curator] could not store the held re-key destination as refused',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    this.dropRefusedCapture(from);
    return true;
  }

  /** Move every piece of in-memory state keyed by `from` onto `to`. */
  private moveSessionState(from: string, to: string): void {
    // 1 — curate suppression first (R-Q3). The claim follows the session to
    // `to`. A destination another pass already claimed keeps that claim; this
    // claim then owns no entry and its pass's release deletes nothing.
    const claim = this.inFlightCurates.get(from);
    if (claim) {
      this.inFlightCurates.delete(from);
      claim.sessionId = to;
      if (!this.inFlightCurates.has(to)) this.inFlightCurates.set(to, claim);
    }
    const lastCurate = this.lastCurateAt.get(from);
    this.lastCurateAt.delete(from);
    if (lastCurate !== undefined && !this.lastCurateAt.has(to)) {
      this.lastCurateAt.set(to, lastCurate);
    }
    const failed = this.failedPasses.get(from);
    this.failedPasses.delete(from);
    if (failed !== undefined && !this.failedPasses.has(to)) {
      this.failedPasses.set(to, failed);
    }
    const ending = this.endingSessions.get(from);
    if (ending) {
      this.endingSessions.delete(from);
      ending.sessionId = to;
      this.endingSessions.set(to, ending);
    }
    this.curator.rekeySession(from, to);

    // 2 — the episode buffer (refuse-overwrite lives in the tracker).
    this.episodes.rekey(from, to);

    // 3 — the idle timer.
    const state = this.sessions.get(from);
    if (state) {
      this.sessions.delete(from);
      if (state.idleTimer) clearTimeout(state.idleTimer);
      if (this.sessions.has(to)) {
        state.idleTimer = null;
        state.idleDueAt = null;
      } else {
        const remaining =
          state.idleDueAt === null ? null : state.idleDueAt - Date.now();
        state.idleTimer =
          remaining === null
            ? null
            : setTimeout(
                () => {
                  this.fireIdle(to);
                },
                Math.max(0, remaining),
              );
        this.sessions.set(to, state);
      }
    }
  }

  /**
   * A refused bot re-key: the provisional session's buffered episode and idle
   * timer are dropped, never curated and never moved onto the final id. The
   * curate-suppression state stays under `from`, so a pass already running
   * there keeps its claim and resolves its own (refused) owner.
   */
  private dropRefusedCapture(from: string): void {
    this.episodes.detach(from);
    const state = this.sessions.get(from);
    if (!state) return;
    if (state.idleTimer) clearTimeout(state.idleTimer);
    this.sessions.delete(from);
  }

  /**
   * In-process session-end signal from `SessionControl.endSession`. Fires
   * reliably even when the SDK `SessionEnd` hook cannot be delivered (the input
   * stream closes on abort before the CLI dispatches it).
   */
  private onSessionEnd(payload: SessionEndPayload): void {
    this.flushSessionEnd(payload.sessionId, payload.workspaceRoot);
  }

  /** Real SDK `Stop` hook — the authoritative "assistant turn complete" signal. */
  private onStop(payload: StopPayload): void {
    if (!this.readMemoryEnabled()) return;
    if (blankToUndefined(payload.sessionId) === undefined) return;
    if (this.captureBlocked(payload.sessionId)) return;
    const assistantMessage =
      payload.lastAssistantMessage == null
        ? null
        : stripSpokenBlock(payload.lastAssistantMessage);
    this.enqueueObservation({
      sessionId: payload.sessionId,
      workspaceRoot: payload.workspaceRoot,
      kind: 'assistant-turn',
      assistantMessage,
    });
    const turnCount = this.episodes.recordTurn(
      payload.sessionId,
      assistantMessage,
    );
    if (!this.readTurnCompleteEnabled()) return;
    if (payload.hasBackgroundWork) return;
    const threshold = this.readTurnThreshold();
    if (threshold > 0 && turnCount >= threshold) {
      this.dispatchEpisodeCurate(
        payload.sessionId,
        payload.workspaceRoot,
        'turn-complete',
        'turn-complete-trigger',
      );
    }
  }

  /** Real SDK `PostToolUseFailure` hook — buffer the failure for episode context. */
  private onToolFailure(payload: ToolFailurePayload): void {
    if (!this.readMemoryEnabled()) return;
    if (blankToUndefined(payload.sessionId) === undefined) return;
    if (this.captureBlocked(payload.sessionId)) return;
    if (payload.isInterrupt) return;
    this.enqueueObservation({
      sessionId: payload.sessionId,
      workspaceRoot: payload.workspaceRoot,
      kind: 'tool-failure',
      toolName: payload.toolName,
      toolResponseText: payload.error,
    });
    this.episodes.recordFailure(
      payload.sessionId,
      payload.toolName,
      payload.error,
    );
    // The raw failure text goes to the log only; the UI event carries a
    // redacted one-line snippet (tool output can hold tokens or URLs).
    this.logger.debug('[memory-trigger] tool failure', {
      sessionId: payload.sessionId,
      tool: payload.toolName,
      error: payload.error,
    });
    this.curator.pushEvent({
      kind: 'tool-failure',
      timestamp: payload.timestamp,
      sessionId: payload.sessionId,
      stats: {
        tool: payload.toolName,
        error: snippetOneLine(
          redactSecrets(
            (payload.error ?? '').slice(0, TOOL_FAILURE_REDACT_SCAN),
          ),
          TOOL_FAILURE_SNIPPET,
        ),
      },
    });
  }

  /** Real SDK `SessionEnd` hook — flush whatever the episode buffer holds. */
  private onSessionEndHook(payload: SessionEndHookPayload): void {
    this.flushSessionEnd(payload.sessionId, payload.workspaceRoot);
  }

  /**
   * Curate the buffered episode (when enabled), reset the buffer, and tear down
   * idle state. Reached from both the SDK `SessionEnd` hook and the in-process
   * registry; idempotent because `tryEpisodeCurate` coalesces and no-ops on an
   * already-flushed buffer, so a double-fire is harmless.
   */
  private flushSessionEnd(sessionId: string, workspaceRoot: string): void {
    if (blankToUndefined(sessionId) === undefined) return;
    // Deliberately NOT gated on `readMemoryEnabled()` as a whole: the teardown
    // below must still run for state armed while memory was enabled. Only the
    // curate is gated.
    if (this.readMemoryEnabled() && this.readSessionEndEnabled()) {
      const ending = { sessionId };
      const pass = this.tryEpisodeCurate(
        sessionId,
        workspaceRoot,
        'session-end',
        'session-end-trigger',
        ending,
      );
      if (pass) {
        void pass.then(
          () => this.clearEndedSessionFailures(sessionId, ending),
          () => this.clearEndedSessionFailures(sessionId, ending),
        );
      }
    }
    this.episodes.reset(sessionId);
    const state = this.sessions.get(sessionId);
    if (state?.idleTimer) clearTimeout(state.idleTimer);
    this.sessions.delete(sessionId);
    this.curator.forgetSession(sessionId);
  }

  /**
   * Curate one ended session for the task-end hook, through the same pass as
   * every trigger: the session's observation queue plus its transcript.
   *
   * Gates, in order, return without starting a pass: memory off, the
   * session-end trigger off, a pass already in flight for the session, the
   * network back-off (checked before the hourly slot, so none is spent), then
   * the hourly limit. Recency coalescing and the empty-episode gate do not
   * apply: this pass does not read the episode buffer, and it does not touch
   * episodes or session teardown (`flushSessionEnd` owns those).
   *
   * The promise never rejects. An unexpected exception returns
   * `threw/unexpected`; its message goes to the log only.
   */
  async curateSessionForTaskEnd(
    sessionId: string,
    workspaceRoot: string,
  ): Promise<TaskEndCurateOutcome> {
    let claim: CurateClaim | null = null;
    try {
      if (!this.readMemoryEnabled()) {
        return { kind: 'gated', gate: 'memory-disabled' };
      }
      if (!this.readSessionEndEnabled()) {
        return { kind: 'gated', gate: 'session-end-disabled' };
      }
      // For this session the session-end pass is off for good.
      if (this.backgroundUse && (await this.storedMarked(sessionId))) {
        return { kind: 'gated', gate: 'session-end-disabled' };
      }
      if (this.inFlightCurates.has(sessionId)) {
        // The claim can belong to a background pass that now lives for many
        // minutes in the curator queue. The close-out step waits on this gate
        // only as long as that pass runs, so raise the pass instead of leaving
        // it behind other background work.
        this.curator.raisePriority(sessionId, 'close-out');
        const live = this.inFlightCurates.get(sessionId);
        if (live) live.closeOut = true;
        return { kind: 'gated', gate: 'in-flight' };
      }
      if (this.heldByNetworkBackoff(sessionId, 'task-end')) {
        return {
          kind: 'stalled',
          reason: 'network-backoff',
          transcript: 'not-read',
        };
      }
      // A held final id defers before the hourly slot (review fix 5): the
      // same result the pass's own owner check returns, with no slot spent.
      if (this.rekeyHold.isHeld(sessionId)) {
        return {
          kind: 'failed',
          reason: null,
          observations: 'kept',
          transcript: 'read-failed',
        };
      }
      const decision = this.rateLimiter.tryAcquire(
        RATE_LIMIT_KEY,
        this.readMaxCuratesPerHour(),
      );
      if (!decision.allowed) {
        this.curator.pushEvent({
          kind: 'rate-limited',
          timestamp: Date.now(),
          sessionId,
          stats: {
            source: 'task-end',
            limit: decision.limit,
            resetAt: decision.resetAt,
            usedThisWindow: decision.usedThisWindow,
          },
        });
        return { kind: 'gated', gate: 'hourly-limit' };
      }
      claim = this.claimCurate(sessionId);
      const passExit = await this.runCuratePass(
        sessionId,
        workspaceRoot,
        'task-end',
        claim,
      );
      // The pass resolved, so its own `finally` already released the claim.
      claim = null;
      switch (passExit.exit) {
        case 'ran':
          return {
            kind: 'ran',
            counts: passExit.counts,
            transcript: passExit.transcript,
          };
        case 'stalled':
          return {
            kind: 'stalled',
            reason: passExit.reason,
            transcript: passExit.transcript,
          };
        case 'failed':
          return {
            kind: 'failed',
            reason: passExit.reason,
            observations: passExit.observations,
            transcript: passExit.transcript,
          };
        case 'gated':
          return { kind: 'gated', gate: 'session-end-disabled' };
        case 'threw':
          return { kind: 'threw', stage: 'pass' };
        default: {
          const unreachable: never = passExit;
          return unreachable;
        }
      }
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the closed `threw`
      // result tells the hook, which records a failed step without the text.
      this.logger.warn('[memory-curator] task-end curate failed unexpectedly', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { kind: 'threw', stage: 'unexpected' };
    } finally {
      // A pass that rejected before its own `try` (the settings read) never
      // released the claim; release it so the session is not left in flight.
      this.releaseCurate(claim);
    }
  }

  private onUserPromptSubmit(payload: UserPromptSubmitPayload): void {
    if (!this.readMemoryEnabled()) return;
    if (this.captureBlocked(payload.sessionId)) return;
    if (blankToUndefined(payload.sessionId) !== undefined) {
      this.enqueueObservation({
        sessionId: payload.sessionId,
        workspaceRoot: payload.workspaceRoot,
        kind: 'user-prompt',
        userPrompt: payload.prompt,
      });
    }
    if (!this.readUserPromptSubmitEnabled()) return;
    if (blankToUndefined(payload.sessionId) === undefined) {
      this.logger.warn(
        '[memory-curator] empty sessionId in onUserPromptSubmit, skipping',
        { workspaceRoot: payload.workspaceRoot },
      );
      return;
    }
    const minLength = this.readUserPromptSubmitMinPromptLength();
    if (payload.prompt.length < minLength) return;

    const source = this.readUserPromptSubmitCueList();
    const compiled = this.getCompiledCues(source);
    let matchedCue: string | null = null;
    for (let i = 0; i < compiled.length; i++) {
      if (compiled[i].test(payload.prompt)) {
        matchedCue = source[i] ?? null;
        break;
      }
    }
    if (!matchedCue) return;
    if (this.heldByNetworkBackoff(payload.sessionId, 'user-cue')) return;

    const decision = this.rateLimiter.tryAcquire(
      RATE_LIMIT_KEY,
      this.readMaxCuratesPerHour(),
    );
    if (!decision.allowed) {
      this.curator.pushEvent({
        kind: 'rate-limited',
        timestamp: payload.timestamp,
        sessionId: payload.sessionId,
        stats: {
          source: 'user-cue',
          limit: decision.limit,
          resetAt: decision.resetAt,
          usedThisWindow: decision.usedThisWindow,
        },
      });
      return;
    }

    this.curator.pushEvent({
      kind: 'user-cue-trigger',
      timestamp: payload.timestamp,
      sessionId: payload.sessionId,
      stats: { cue: matchedCue },
    });
    void this.invokeCurate(
      payload.sessionId,
      payload.workspaceRoot,
      'user-cue',
      null,
    );
  }

  private onPostToolUse(payload: PostToolUsePayload): void {
    // First, before the two `safeStringify` calls below — this is the hottest
    // of the six capture sites (once per tool call per session), and with
    // memory off the serialisation is pure waste.
    if (!this.readMemoryEnabled()) return;
    if (blankToUndefined(payload.sessionId) === undefined) return;
    if (this.captureBlocked(payload.sessionId)) return;
    // Serialised exactly once here; the store owns the byte caps
    // (`OBSERVATION_TOOL_INPUT_MAX_BYTES` / `_TOOL_RESPONSE_MAX_BYTES`) so no
    // second pass over the text happens on the way to SQLite.
    this.enqueueObservation({
      sessionId: payload.sessionId,
      workspaceRoot: payload.workspaceRoot,
      kind: 'tool-use',
      toolName: payload.toolName,
      toolInputJson: safeStringify(payload.toolInput),
      toolResponseText:
        typeof payload.toolOutput === 'string'
          ? payload.toolOutput
          : safeStringify(payload.toolOutput),
    });

    if (payload.toolName === 'Read') {
      this.enqueueObservation({
        sessionId: payload.sessionId,
        workspaceRoot: payload.workspaceRoot,
        kind: 'file-read',
        filePath: extractFilePath(payload.toolInput),
      });
    }

    if (payload.success) {
      const recovered = this.episodes.recordToolSuccess(
        payload.sessionId,
        payload.toolName,
      );
      if (recovered && this.readEpisodeEnabled()) {
        const snap = this.episodes.snapshot(payload.sessionId);
        if (snap.hasCriticalLearning && snap.turnCount > 0) {
          this.dispatchEpisodeCurate(
            payload.sessionId,
            payload.workspaceRoot,
            'episode',
            'episode-trigger',
          );
        }
        return;
      }
    }

    // Commit detection — a committed work unit closes an episode.
    if (payload.toolName !== 'Bash') return;
    if (!payload.success || payload.exitCode !== 0) return;
    const command = this.extractBashCommand(payload.toolInput);
    if (!command || !COMMIT_PATTERN.test(command)) return;
    if (!this.readPostToolUseEnabled()) return;

    this.enqueueObservation({
      sessionId: payload.sessionId,
      workspaceRoot: payload.workspaceRoot,
      kind: 'commit',
    });
    this.episodes.recordCommit(payload.sessionId);
    this.dispatchEpisodeCurate(
      payload.sessionId,
      payload.workspaceRoot,
      'commit-detect',
      'commit-detect',
    );
  }

  private onSessionStart(_payload: SessionStartPayload): void {
    const memory = this.observeMemoryEnabled();
    if (!memory.enabled) return;
    if (memory.resumed) this.rearmIdleTimers();
    this.maybeRearmBootScan();
  }

  private extractBashCommand(toolInput: unknown): string | null {
    if (
      typeof toolInput === 'object' &&
      toolInput !== null &&
      'command' in toolInput
    ) {
      const c = (toolInput as { command?: unknown }).command;
      return typeof c === 'string' ? c : null;
    }
    return null;
  }

  private getCompiledCues(source: readonly string[]): RegExp[] {
    const key = source.join('\u0000');
    if (this.cueCache && this.cueCache.key === key) {
      return this.cueCache.compiled;
    }
    const compiled: RegExp[] = [];
    for (const pattern of source) {
      if (pattern.length > MAX_CUE_PATTERN_LENGTH) {
        this.logger.warn('[memory-curator] cue pattern too long, skipping', {
          len: pattern.length,
        });
        compiled.push(/(?!x)x/);
        continue;
      }
      try {
        compiled.push(new RegExp(pattern, 'i'));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn('[memory-curator] invalid cue regex, skipping', {
          pattern,
          error: message,
        });
        compiled.push(/(?!x)x/);
      }
    }
    this.cueCache = { key, compiled };
    return compiled;
  }

  private fireIdle(sessionId: string): void {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.idleTimer = null;
    state.idleDueAt = null;
    if (!this.observeMemoryEnabled().enabled) return;
    this.dispatchEpisodeCurate(
      sessionId,
      state.workspaceRoot,
      'idle',
      'idle-trigger',
    );
  }

  /**
   * Close the current episode for a session: rate-limit, assemble the buffered
   * transcript, curate with a salience boost, and reset the buffer. When the
   * episode is empty there is nothing to curate. When rate-limited the buffer
   * is preserved so the next boundary can retry.
   */
  private tryEpisodeCurate(
    sessionId: string,
    workspaceRoot: string,
    source: CurateSource,
    eventKind: CurateEventKind,
    ending?: { sessionId: string },
  ): Promise<void> | null {
    if (!this.readMemoryEnabled()) return null;
    if (this.knownMarked(sessionId)) return null;
    if (this.shouldCoalesce(sessionId)) {
      this.logger.debug(
        '[memory-curator] curate trigger coalesced (in-flight or recent)',
        { sessionId, source },
      );
      return null;
    }

    const snap = this.episodes.snapshot(sessionId);
    if (snap.isEmpty) {
      this.episodes.reset(sessionId);
      return null;
    }
    // Before the slot is spent and before the buffer is detached: the episode
    // stays where it is and the next boundary tries again.
    if (this.heldByNetworkBackoff(sessionId, source)) return null;
    if (this.rekeyHold.isHeld(sessionId)) return null;

    const decision = this.rateLimiter.tryAcquire(
      RATE_LIMIT_KEY,
      this.readMaxCuratesPerHour(),
    );
    if (!decision.allowed) {
      this.curator.pushEvent({
        kind: 'rate-limited',
        timestamp: Date.now(),
        sessionId,
        stats: {
          source,
          limit: decision.limit,
          resetAt: decision.resetAt,
          usedThisWindow: decision.usedThisWindow,
        },
      });
      return null;
    }

    const salienceBoost = this.episodes.salienceBoost(sessionId);
    this.curator.pushEvent({
      kind: eventKind,
      timestamp: Date.now(),
      sessionId,
      stats: {
        turns: snap.turnCount,
        failures: snap.failures.length,
        recovered: snap.recoveredTools.length,
        commits: snap.commits,
        critical: snap.hasCriticalLearning,
      },
    });
    const episodeSnap: EpisodeSummaryInput = {
      turnCount: snap.turnCount,
      failures: snap.failures.length,
      recovered: snap.recoveredTools.length,
      commits: snap.commits,
      hasCriticalLearning: snap.hasCriticalLearning,
    };
    // `detach`, not `reset`. Same effect when the pass runs — the buffer is
    // cleared here and the returned handle dropped — but a pass the provider
    // quota gate stalls never consumed this episode, and `invokeCurate` puts it
    // back. The clear still happens BEFORE the curate, so turns arriving during
    // the pass keep landing in a fresh buffer (TASK_2026_306 Batch 10, F1).
    const detached = this.episodes.detach(sessionId);
    const claim = this.claimCurate(sessionId);
    this.lastCurateAt.set(sessionId, Date.now());
    if (ending) this.endingSessions.set(sessionId, ending);
    return this.invokeCurate(
      sessionId,
      workspaceRoot,
      source,
      claim,
      salienceBoost,
      episodeSnap,
      detached,
    );
  }

  /**
   * Start a background pass from an event callback without letting an
   * unexpected rejection become an unhandled promise rejection. The trigger
   * must remain synchronous: awaiting here would delay the SDK event path.
   */
  private dispatchEpisodeCurate(
    sessionId: string,
    workspaceRoot: string,
    source: CurateSource,
    eventKind: CurateEventKind,
  ): void {
    const pass = this.tryEpisodeCurate(
      sessionId,
      workspaceRoot,
      source,
      eventKind,
    );
    if (!pass) return;
    void pass.catch((error: unknown): void => {
      this.logger.error('[memory-curator] asynchronous curate trigger failed', {
        sessionId,
        source,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private clearEndedSessionFailures(
    sessionId: string,
    ending: { sessionId: string },
  ): void {
    this.failedPasses.delete(sessionId);
    this.failedPasses.delete(ending.sessionId);
    if (this.endingSessions.get(ending.sessionId) === ending) {
      this.endingSessions.delete(ending.sessionId);
    }
  }

  /**
   * Whether the curator's network back-off would defer a background pass right
   * now. Checked BEFORE `tryAcquire` on every trigger path (TASK_2026_437 C14
   * f): a deferred pass makes no upstream call, so spending one of
   * `maxCuratesPerHour` on it would starve real curation for the rest of the
   * hour once the provider is back. A window that opens between this check
   * and dispatch (a pass queued behind the one that failed) is covered by the
   * refund on a `network-backoff` deferral instead.
   */
  private heldByNetworkBackoff(sessionId: string, source: string): boolean {
    const remainingMs = this.curator.networkDeferralMs();
    if (remainingMs <= 0) return false;
    this.logger.debug(
      '[memory-curator] curate trigger held by the network back-off; no hourly slot spent',
      { sessionId, source, remainingMs },
    );
    return true;
  }

  /**
   * Curate slots left in the current hourly window; `Infinity` when the limit
   * is off (`maxCuratesPerHour <= 0`, which `tryAcquire` treats as allow-all).
   */
  private curateSlotsLeft(): number {
    const limit = this.readMaxCuratesPerHour();
    if (!Number.isFinite(limit) || limit <= 0) return Number.POSITIVE_INFINITY;
    const snap = this.rateLimiter.snapshot(RATE_LIMIT_KEY);
    const windowStart = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    const used = snap?.windowStartMs === windowStart ? snap.count : 0;
    return Math.max(0, limit - used);
  }

  /**
   * Give back the hourly slot of a pass that sent no query: the network
   * back-off deferred it at dispatch, the configured curator provider can
   * never run it (`provider-unsupported`), or the curator queue refused it
   * because its waiting room was full (`refundSlot`, TASK_2026_2584).
   * Charging those passes would leave no slots for real curation, and a full
   * queue would otherwise burn the hourly limit that close-out depends on. A
   * pass that waited and timed out in the queue still charges its slot.
   */
  private refundUndispatched(stats: CuratorRunStats): void {
    if (
      stats.deferral === 'network-backoff' ||
      stats.reason === 'provider-unsupported' ||
      stats.refundSlot === true
    ) {
      this.rateLimiter.refund(RATE_LIMIT_KEY);
    }
  }

  /**
   * Resolve who owns a session's capture, before any transcript read or queue
   * access (bots phase 2a). `null` means defer: a refusal, a lookup error or
   * an incomplete gate. Never throws, and an error never falls back to `none`,
   * so a bot session is never captured as ordinary.
   */
  private resolveCaptureOwner(
    sessionId: string,
    cwd: string | null,
    stage: string,
  ): CaptureOwnerResolution | null {
    // Enqueue runs once per hook event; a refused session would flood warn.
    const log = (code: string): void =>
      stage === 'enqueue'
        ? this.logger.debug('[memory-curator] capture deferred', {
            sessionId,
            stage,
            code,
          })
        : this.logger.warn('[memory-curator] capture deferred', {
            sessionId,
            stage,
            code,
          });
    // A held final id never resolves, not even as ordinary (review fix 4).
    if (this.rekeyHold.isHeld(sessionId)) {
      log('REKEY_HELD');
      return null;
    }
    // No resolver bound: every session is ordinary, today's behaviour
    // (coordinator decision; B8 binds the resolver on every host).
    if (!this.ownerResolver) return ORDINARY_OWNER;
    try {
      return this.ownerResolver.resolveForSession(sessionId, cwd);
    } catch (error: unknown) {
      // degradation-audit: reported - logged; the capture defers (nothing
      // drained, marked or written) and the next pass resolves again.
      if (error instanceof MemoryOwnershipError) {
        log(error.code);
      } else {
        this.logger.error(
          '[memory-curator] owner resolver threw an untyped error; capture deferred',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
      return null;
    }
  }

  /**
   * Re-resolve a pass's owner after its transcript read. False (defer) when
   * the id is now held, the resolver defers, or the owner differs from the
   * one resolved before the read (review fix 5).
   */
  private ownerStillCurrent(
    sessionId: string,
    cwd: string,
    stage: string,
    before: CaptureOwnerResolution,
  ): boolean {
    const after = this.resolveCaptureOwner(sessionId, cwd, stage);
    if (after === null) return false;
    if (sameCaptureOwner(before, after)) return true;
    this.logger.warn('[memory-curator] capture deferred', {
      sessionId,
      stage,
      code: 'OWNER_CHANGED',
    });
    return false;
  }

  /** Enqueue one observation under its owner's queue scope; a deferral drops it. */
  private enqueueObservation(row: ObservationQueueInsert): void {
    const owner = this.resolveCaptureOwner(
      row.sessionId,
      row.workspaceRoot,
      'enqueue',
    );
    if (owner === null) return;
    // Bot observation fails closed on attached files by exclusion
    // (TASK_2026_2696 A6): a row whose raw text holds `<file path="` in any
    // state is never queued, so the 16 KiB capture cut never sees it. The
    // strip below is defense in depth only, on rows that hold no opening.
    if (owner.kind === 'bot' && observationHoldsAttachment(row)) {
      this.logger.debug(
        '[memory-curator] bot observation excluded; it holds an attached file',
        { sessionId: row.sessionId, kind: row.kind },
      );
      return;
    }
    this.observationQueue.enqueue(
      owner.kind === 'bot' ? withoutAttachmentContent(row) : row,
      ...queueScopeArgs(owner),
    );
  }

  /**
   * A deferred live pass: nothing drained, marked or curated. Shaped as a
   * failed pass that kept its observations, without counting toward
   * {@link MAX_FAILED_PASS_RETRIES}, so nothing is ever consumed uncurated.
   */
  private deferPass(
    sessionId: string,
    source: CurateSource,
    detachedEpisode: EpisodeBuffer | null | undefined,
    transcript: CurateTranscriptRead,
  ): CuratePassExit {
    if (detachedEpisode && source !== 'session-end') {
      this.episodes.reattach(sessionId, detachedEpisode);
    }
    return { exit: 'failed', reason: null, observations: 'kept', transcript };
  }

  private shouldCoalesce(sessionId: string): boolean {
    if (this.inFlightCurates.has(sessionId)) return true;
    const last = this.lastCurateAt.get(sessionId);
    if (last === undefined) return false;
    return Date.now() - last < COALESCE_WINDOW_MS;
  }

  /**
   * Compose the transcript, run the curator, and advance the state the pass
   * consumed — but only if it consumed anything.
   *
   * ## The three pieces of state, enumerated (TASK_2026_306 Batch 10, F1)
   *
   * F1 happened because only the first of these was ever considered.
   *
   *  1. **`observation_queue.processed_at`.** `drainForSession` is a pure
   *     SELECT filtered on `processed_at IS NULL`, so *not* calling
   *     `markProcessed` is the entire mechanism by which the rows survive: they
   *     are still NULL and the next drain returns them.
   *  2. **The episode buffer.** Cleared by `tryEpisodeCurate` before this
   *     method is even entered, so it can only be restored, not deferred —
   *     `detached` is that restore, and it merges rather than overwrites.
   *  3. **The boot-scan watermark.** Not reachable from here; the boot scan
   *     calls `curator.curate` directly. Handled in `runBootScan`, which maps
   *     the same outcome onto `BootScanItemOutcome` so `BootScanRunner` leaves
   *     the watermark where it is.
   *
   * A pass that RAN and found nothing keeps its old behaviour exactly: rows
   * marked, buffer gone. Turning "found nothing" into a retry would be F1
   * inverted — an episode that can never be curated, re-fed forever.
   *
   * A pass that FAILED curated nothing, so its rows and episode are kept like a
   * stall's — but only for {@link MAX_FAILED_PASS_RETRIES} consecutive failures
   * of the session; the next one marks them processed with a warning, for the
   * same never-re-fed-forever reason (TASK_2026_621).
   */
  private async invokeCurate(
    sessionId: string,
    workspaceRoot: string,
    source: CurateSource,
    claim: CurateClaim | null,
    salienceBoost?: number,
    episodeSnap?: EpisodeSummaryInput,
    detachedEpisode?: EpisodeBuffer | null,
  ): Promise<void> {
    await this.runCuratePass(
      sessionId,
      workspaceRoot,
      source,
      claim,
      salienceBoost,
      episodeSnap,
      detachedEpisode,
    );
  }

  /**
   * The body of {@link invokeCurate}, reporting how it ended. Every exit of
   * the original body maps to exactly one {@link CuratePassExit}; the state
   * each exit advances (rows, episode, failure counter, hourly refund) is
   * unchanged.
   */
  private async runCuratePass(
    sessionId: string,
    workspaceRoot: string,
    source: CurateSource,
    claim: CurateClaim | null,
    salienceBoost?: number,
    episodeSnap?: EpisodeSummaryInput,
    detachedEpisode?: EpisodeBuffer | null,
  ): Promise<CuratePassExit> {
    const limit = this.readMaxObservationsPerCurate();
    const owner = this.resolveCaptureOwner(sessionId, workspaceRoot, source);
    if (owner === null) {
      // Same release the `finally` below performs; this exit precedes it.
      // Every caller spent a slot; nothing is dispatched, so return it.
      this.releaseCurate(claim);
      this.rateLimiter.refund(RATE_LIMIT_KEY);
      return this.deferPass(sessionId, source, detachedEpisode, 'read-failed');
    }
    // Skipped while unbound, so a pass then starts with no extra async step.
    if (this.backgroundUse && (await this.storedMarked(sessionId))) {
      this.releaseCurate(claim);
      this.rateLimiter.refund(RATE_LIMIT_KEY);
      // The detached episode is dropped, not put back: it is never curated.
      return { exit: 'gated' };
    }
    let jsonlText: string;
    let transcriptRead: CurateTranscriptRead = 'read';
    try {
      jsonlText = await this.transcriptReader.read(
        sessionId,
        workspaceRoot,
        transcriptReadOptions(owner),
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn('[memory-curator] transcript read failed', {
        sessionId,
        source,
        error: message,
      });
      jsonlText = '';
      transcriptRead = 'read-failed';
    }
    try {
      // The owner can change during the read: a failed bot re-key holds the
      // id, or a retry commits it to a bot. Nothing drained or curated; the
      // `finally` releases the claim and the undispatched slot is returned.
      if (!this.ownerStillCurrent(sessionId, workspaceRoot, source, owner)) {
        this.rateLimiter.refund(RATE_LIMIT_KEY);
        return this.deferPass(
          sessionId,
          source,
          detachedEpisode,
          transcriptRead,
        );
      }
      // A bot pass with no transcript defers instead of consuming its rows
      // (plan 3.1 "Deferral, not consumption"); ordinary passes are unchanged.
      if (owner.kind === 'bot' && transcriptRead === 'read-failed') {
        return this.deferPass(
          sessionId,
          source,
          detachedEpisode,
          transcriptRead,
        );
      }
      const drainedRows =
        owner.kind === 'bot'
          ? this.observationQueue.drainForSession(
              sessionId,
              limit,
              OBSERVATION_DRAIN_BYTE_BUDGET,
              captureQueueScope(owner),
            )
          : this.observationQueue.drainForSession(sessionId, limit);
      // A bot pass fails closed on attached files by exclusion
      // (TASK_2026_2696 A6), before any row preview or excerpt tail cut: a
      // drained row that holds `<file path="` is dropped (a row queued before
      // the enqueue check, possibly cut at 16 KiB), and the excerpt loses the
      // turn that holds it and every turn after it. The strip on what remains
      // is defense in depth only. Excluded rows are still consumed below.
      const curatedRows =
        owner.kind === 'bot'
          ? drainedRows.filter((row) => !observationHoldsAttachment(row))
          : drainedRows;
      const transcript =
        owner.kind === 'bot'
          ? composeTranscript(
              stripEmbeddedAttachments(withoutAttachmentTurns(jsonlText)),
              curatedRows.map(withoutAttachmentContent),
              episodeSnap,
            )
          : composeTranscript(jsonlText, drainedRows, episodeSnap);
      if (owner.kind === 'bot' && transcript.trim() === '') {
        // Excluded rows can never be curated: consume them, or every pass
        // would drain and defer them again.
        const excludedIds = drainedRows
          .filter((row) => observationHoldsAttachment(row))
          .map((row) => row.id);
        if (excludedIds.length > 0) {
          this.observationQueue.markProcessed(
            excludedIds,
            ...queueScopeArgs(owner),
          );
        }
        // Nothing is dispatched, so the slot is returned, as the boot scan
        // does for a bot transcript left empty by the exclusion.
        this.rateLimiter.refund(RATE_LIMIT_KEY);
        // Input the exclusion emptied is a pass that ran with nothing to
        // curate, as the boot scan reports it: a deferral would re-feed the
        // same input forever, and a task close-out would keep retrying it.
        // Only a session that had no input at all still defers.
        if (jsonlText.trim() !== '' || excludedIds.length > 0) {
          this.failedPasses.delete(sessionId);
          return {
            exit: 'ran',
            counts: { extracted: 0, merged: 0, created: 0 },
            transcript: transcriptRead,
          };
        }
        return this.deferPass(
          sessionId,
          source,
          detachedEpisode,
          transcriptRead,
        );
      }
      // A bot pass writes only to its partition root, which `access` carries;
      // the caller's root can differ from it in spelling (trailing separator,
      // case) and would fail the curator's strict root check.
      const stats = await this.curator.curate({
        sessionId,
        ...(owner.kind === 'bot' ? {} : { workspaceRoot }),
        transcript,
        salienceBoost,
        // Finding A (TASK_2026_2561): the drained row ids are the only
        // record of which observations this transcript came from. Forward
        // them so every memory this pass inserts carries real provenance
        // instead of an empty `source_message_ids`.
        // An excluded bot row informed nothing, so it is no provenance.
        sourceMessageIds: curatedRows.map((r) => String(r.id)),
        ...(owner.kind === 'bot' ? { access: owner.access } : {}),
        // The memory step of a finishing task must not wait behind the
        // background passes (TASK_2026_2584). The key is absent for the other
        // sources, which stay in the background class.
        // `claim.closeOut` keeps a raise that arrived while the transcript was
        // read, before the curator held a pass to raise.
        ...(source === 'task-end' || claim?.closeOut === true
          ? { priority: 'close-out' as const }
          : {}),
      });
      if (stats.outcome === 'stalled') {
        this.refundUndispatched(stats);
        if (detachedEpisode && source !== 'session-end') {
          this.episodes.reattach(sessionId, detachedEpisode);
        }
        this.logger.info(
          '[memory-curator] curation pass stalled; observations kept for the next pass',
          { sessionId, source, observations: drainedRows.length },
        );
        return {
          exit: 'stalled',
          reason: stats.reason ?? null,
          transcript: transcriptRead,
        };
      }
      if (stats.outcome === 'failed') {
        // A backlog-recovery pass never routes through this per-session
        // counter (TASK_2026_2561 review, third round): `lastBacklogAttemptAt`
        // already paces it an hour apart while the app stays open, so
        // without this, four such attempts (about four hours) would reach
        // `MAX_FAILED_PASS_RETRIES` and fall through to `markProcessed`
        // below — marking a transient failure's rows processed uncurated by
        // attempt count alone, which is exactly what the SQL-level age bound
        // above exists to prevent. A live pass keeps its own counter
        // unchanged; only `source === 'boot'` is exempt here.
        if (source === 'boot') {
          if (detachedEpisode) {
            this.episodes.reattach(sessionId, detachedEpisode);
          }
          this.logger.warn(
            '[memory-curator] curation pass failed; observations kept for a retry',
            { sessionId, source, observations: drainedRows.length },
          );
          return {
            exit: 'failed',
            reason: stats.reason ?? null,
            observations: 'kept',
            transcript: transcriptRead,
          };
        }
        const failures = (this.failedPasses.get(sessionId) ?? 0) + 1;
        if (failures <= MAX_FAILED_PASS_RETRIES) {
          this.failedPasses.set(sessionId, failures);
          if (detachedEpisode && source !== 'session-end') {
            this.episodes.reattach(sessionId, detachedEpisode);
          }
          this.logger.warn(
            '[memory-curator] curation pass failed; observations kept for a retry',
            {
              sessionId,
              source,
              observations: drainedRows.length,
              failures,
              maxRetries: MAX_FAILED_PASS_RETRIES,
            },
          );
          return {
            exit: 'failed',
            reason: stats.reason ?? null,
            observations: 'kept',
            transcript: transcriptRead,
          };
        }
        this.logger.warn(
          '[memory-curator] curation pass failed after every retry; observations marked processed uncurated',
          {
            sessionId,
            source,
            observations: drainedRows.length,
            failures,
          },
        );
      }
      this.failedPasses.delete(sessionId);
      const ids = drainedRows.map((r) => r.id);
      if (ids.length > 0) {
        this.observationQueue.markProcessed(ids, ...queueScopeArgs(owner));
      }
      if (stats.outcome === 'failed') {
        return {
          exit: 'failed',
          reason: stats.reason ?? null,
          observations: 'marked-uncurated',
          transcript: transcriptRead,
        };
      }
      return {
        exit: 'ran',
        counts: {
          extracted: stats.extracted,
          merged: stats.merged,
          created: stats.created,
        },
        transcript: transcriptRead,
      };
    } catch (err: unknown) {
      // degradation-audit: reported - logged at warn. A bot refusal from
      // `curate` or the scoped mark is a deferral: no row is marked.
      if (err instanceof MemoryOwnershipError) {
        this.logger.warn('[memory-curator] capture deferred', {
          sessionId,
          stage: source,
          code: err.code,
        });
        return this.deferPass(
          sessionId,
          source,
          detachedEpisode,
          transcriptRead,
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      // Fixed sentence on the event; the raw message, which can carry
      // provider text, stays in the log line below (TASK_2026_878).
      this.curator.pushEvent({
        kind: 'error',
        timestamp: Date.now(),
        sessionId,
        error: curatorRunMessage('curator-error'),
      });
      this.logger.warn('[memory-curator] trigger curate failed', {
        source,
        sessionId,
        error: message,
      });
      return { exit: 'threw' };
    } finally {
      this.releaseCurate(claim);
    }
  }

  private claimCurate(sessionId: string): CurateClaim {
    const claim: CurateClaim = { sessionId };
    this.inFlightCurates.set(sessionId, claim);
    return claim;
  }

  /**
   * Release `claim` under the id it covers now (a re-key may have moved it),
   * and only while it still owns that entry: a destination another pass
   * claimed first is left alone.
   */
  private releaseCurate(claim: CurateClaim | null): void {
    if (claim && this.inFlightCurates.get(claim.sessionId) === claim) {
      this.inFlightCurates.delete(claim.sessionId);
    }
  }

  /**
   * Wire this pipeline's settings keys and log channel onto the shared
   * {@link BootScanScheduler}.
   *
   * The scan is armed rather than run from `start()` because its callback calls
   * `curator.curate` INLINE — one LLM round trip per eligible session, bounded
   * only by a 200 ms throttle and the hourly limiter. Firing that from `start()`
   * put every one of those calls in the first seconds after launch, competing
   * with window creation, the SDK boot and the skill-synthesis drains that ran
   * 122 s and 156 s on the same boot (`tmp/logs/log.log:676,678,1095,1453`).
   * The delay/backoff reasoning lives on the scheduler.
   */
  private createBootScanScheduler(generation: number): BootScanScheduler {
    return new BootScanScheduler({
      logPrefix: '[memory-curator]',
      logger: this.logger,
      workspace: this.workspace,
      section: MEMORY_TRIGGER_SECTION,
      delayMsKey: MEMORY_TRIGGER_KEYS.bootScanDelayMs,
      delayMsDefault: MEMORY_TRIGGER_DEFAULTS.bootScanDelayMs,
      idleBackoffMsKey: MEMORY_TRIGGER_KEYS.bootScanIdleBackoffMs,
      idleBackoffMsDefault: MEMORY_TRIGGER_DEFAULTS.bootScanIdleBackoffMs,
      lastActivityAt: () => this.lastActivityAt,
      run: (signal) => {
        void this.runBootScan(signal, generation);
      },
    });
  }

  private async runBootScan(
    signal: AbortSignal,
    generation: number,
  ): Promise<void> {
    try {
      const root = this.workspace.getWorkspaceRoot();
      if (!root) {
        this.bootScanOwed = true;
        return;
      }
      const { fp } = await deriveWorkspaceFingerprint(root, this.fs);
      const sessionsDir = await this.jsonl.findSessionsDirectory(root);
      const runner = new BootScanRunner();
      const result = await runner.run({
        pipeline: 'memory',
        workspaceRoot: root,
        workspaceFingerprint: fp,
        sessionsDirectory: sessionsDir,
        sqlite: this.sqlite,
        logger: this.logger,
        signal,
        failures: new BootScanFailureLedger(this.sqlite, this.logger),
        // A ledger retry may spend a slot only if one is still left for the
        // normal scan afterwards (TASK_2026_621).
        retryAllowed: () => this.curateSlotsLeft() >= 2,
        // The runner resolves the owner before this callback, so a refused
        // bot spends no slot and defers as `'owner-deferred'` there (plan 3.1,
        // review fix 6c). A held id or an owner change after the read also
        // returns `'owner-deferred'`, which spends no boot retry. It calls
        // with three arguments for an ordinary session.
        ownerResolver: this.ownerResolver ?? undefined,
        run: async (
          scanSessionId: string,
          scanWorkspaceRoot: string,
          runSignal?: AbortSignal,
          owner: CaptureOwnerResolution = ORDINARY_OWNER,
        ) => {
          if (!this.readMemoryEnabled()) {
            this.bootScanOwed = true;
            return 'stalled';
          }
          // Done, not deferred: a marked session is never read, so the
          // watermark moves past it. No slot is spent.
          if (this.backgroundUse && (await this.storedMarked(scanSessionId))) {
            return 'ran';
          }
          // The boot scan draws from the SAME hourly budget as the cue path
          // (`onUserPromptSubmit`) and the episode path (`tryEpisodeCurate`).
          // It did not until TASK_2026_319: this callback calls
          // `curator.curate` directly, and `curate` holds no limiter of its own
          // — its only internal gate is the provider QUOTA gate — so
          // `maxCuratesPerHour` simply did not apply here. A cold boot could
          // issue one LLM call per session with nothing but a 200 ms throttle
          // in the way.
          //
          // Refusal returns `'stalled'`, never `'ran'`, and that is the whole
          // point: `BootScanRunner` stops the scan, leaves the watermark below
          // this session, and the next boot retries it. `'ran'` would record a
          // session that was never read and lose it at the next
          // `mtime > watermark` filter.
          //
          // The SKILLS boot scan deliberately does not do this. Its callback
          // enqueues a local SQLite row and spends nothing upstream, so
          // charging it to the curate budget would starve real curation to pay
          // for free work — see `skill-trigger.service.ts`'s `runBootScan`.
          // The network back-off would defer this pass: stop the scan with
          // the watermark in place and spend no slot (C14 f).
          if (this.heldByNetworkBackoff(scanSessionId, 'boot')) {
            return 'stalled';
          }
          // A final id held after a failed bot re-key is never curated as
          // the ordinary owner the runner may have resolved (review fix 4).
          if (this.rekeyHold.isHeld(scanSessionId)) return 'owner-deferred';
          const decision = this.rateLimiter.tryAcquire(
            RATE_LIMIT_KEY,
            this.readMaxCuratesPerHour(),
          );
          if (!decision.allowed) {
            this.curator.pushEvent({
              kind: 'rate-limited',
              timestamp: Date.now(),
              sessionId: scanSessionId,
              stats: {
                source: 'boot',
                limit: decision.limit,
                resetAt: decision.resetAt,
                usedThisWindow: decision.usedThisWindow,
              },
            });
            return 'stalled';
          }

          let transcript = '';
          let transcriptFailed = false;
          try {
            // `tailBytes` is not optional here, whatever the parameter's
            // optionality suggests. Omitting it read and formatted the WHOLE
            // session file, and this callback also skips `composeTranscript` —
            // the only other clamp on this path — so a 268-turn session became
            // the 170 655-character prompt at `tmp/logs/log.log:1017`. The
            // window matches the live trigger path (`invokeCurate`) exactly;
            // `MemoryCuratorService` clamps the FORMATTED result to
            // `CURATOR_TRANSCRIPT_MAX_CHARS` after this returns, so the two
            // bounds compose the same way they do there.
            transcript = await this.transcriptReader.read(
              scanSessionId,
              scanWorkspaceRoot,
              transcriptReadOptions(owner),
            );
          } catch (err: unknown) {
            transcriptFailed = true;
            this.logger.warn(
              '[memory-curator] boot-scan transcript read failed',
              {
                sessionId: scanSessionId,
                error: err instanceof Error ? err.message : String(err),
              },
            );
          }
          // Re-check the hold and the owner after the read (review fix 5):
          // a re-key can fail or commit while the read is pending.
          if (
            !this.ownerStillCurrent(
              scanSessionId,
              scanWorkspaceRoot,
              'boot',
              owner,
            )
          ) {
            this.rateLimiter.refund(RATE_LIMIT_KEY);
            return 'owner-deferred';
          }
          if (
            owner.kind === 'bot' &&
            (transcriptFailed || transcript.trim() === '')
          ) {
            // No placeholder for a bot: defer, and return the unspent slot.
            this.rateLimiter.refund(RATE_LIMIT_KEY);
            return 'failed';
          }
          if (owner.kind === 'bot') {
            // Fail closed on attached files by exclusion (TASK_2026_2696 A6):
            // the turn that holds `<file path="` and every turn after it are
            // dropped before curate. Nothing left means nothing to curate in
            // this file: the item is done, and the unspent slot is returned.
            transcript = withoutAttachmentTurns(transcript);
            if (transcript.trim() === '') {
              this.rateLimiter.refund(RATE_LIMIT_KEY);
              return 'ran';
            }
          }
          let stats: CuratorRunStats;
          try {
            stats = await this.curator.curate({
              sessionId: scanSessionId,
              // A bot pass writes only to the partition root in `access`.
              ...(owner.kind === 'bot'
                ? {}
                : { workspaceRoot: scanWorkspaceRoot }),
              transcript,
              signal: runSignal,
              ...(owner.kind === 'bot' ? { access: owner.access } : {}),
            });
          } catch (err: unknown) {
            // degradation-audit: reported - logged at warn; a bot refusal
            // mid-pass defers to the failure ledger's retry.
            if (!(err instanceof MemoryOwnershipError)) throw err;
            this.logger.warn('[memory-curator] capture deferred', {
              sessionId: scanSessionId,
              stage: 'boot',
              code: err.code,
            });
            return 'failed';
          }
          // The watermark's only input. A stalled pass read this session and
          // curated nothing from it, so recording it as scanned would lose it
          // the moment the next boot filters on `mtime > watermark`.
          if (stats.outcome === 'stalled') {
            this.refundUndispatched(stats);
            return 'stalled';
          }
          // A failed pass curated nothing either; the runner records it in
          // the failure ledger and retries it on later boots (TASK_2026_621).
          return stats.outcome;
        },
      });
      this.curator.pushEvent({
        kind: 'boot-scan',
        timestamp: Date.now(),
        stats: {
          scanned: result.scanned,
          succeeded: result.succeeded,
          skipped: result.skipped,
          stalled: result.stalled,
          failed: result.failed,
          retried: result.retried,
          recovered: result.recovered,
          givenUp: result.givenUp,
          retriesDeferred: result.retriesDeferred,
        },
      });
      await this.runBacklogRecovery(root, fp, signal);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      // Fixed sentence on the event; the raw message stays in the log.
      this.curator.pushEvent({
        kind: 'error',
        timestamp: Date.now(),
        error: curatorRunMessage('curator-error'),
      });
      this.logger.warn('[memory-curator] boot-scan failed', { error: message });
    } finally {
      // A cancelled older scan can settle after a resumed scan has armed. Its
      // completion must not release the newer scan's ownership gate.
      if (this.activeBootScanGeneration === generation) {
        this.bootScanArmed = false;
        this.activeBootScanGeneration = null;
        this.bootScanScheduler = null;
        this.bootScanController = null;
      }
    }
  }

  /**
   * The one-time backlog-recovery cutoff for one workspace: every candidate
   * older than this (by its own oldest capture time) is left exactly alone,
   * forever (TASK_2026_2561 review).
   *
   * Reuses {@link BootScanRunner}'s `boot_scan_state` table under the
   * {@link BACKLOG_CUTOFF_PIPELINE} key instead of `'memory'`/`'skills'`, so
   * the three never collide. The write is `ON CONFLICT ... DO NOTHING`, not
   * `DO UPDATE`: this process and any other sharing the same SQLite
   * connection can race to write the first-ever cutoff, and whichever write
   * lands first must stick — re-reading afterwards always returns that same
   * stuck value (condition 4). `better-sqlite3` runs synchronously on one
   * thread per connection, so there is no interleaving between the INSERT
   * and the following SELECT within one call to this method either.
   *
   * Returns `null` on any read or write failure so the caller fails closed
   * (condition 1): never falls back to treating every row as new.
   */
  private resolveBacklogCutoff(fingerprint: string): number | null {
    try {
      const existing = this.sqlite.db
        .prepare(
          `SELECT last_scanned_session_mtime FROM boot_scan_state WHERE pipeline = ? AND workspace_fingerprint = ?`,
        )
        .get(BACKLOG_CUTOFF_PIPELINE, fingerprint) as
        { last_scanned_session_mtime: number } | undefined;
      if (existing && typeof existing.last_scanned_session_mtime === 'number') {
        return existing.last_scanned_session_mtime;
      }
      const now = Date.now();
      this.sqlite.db
        .prepare(
          `INSERT INTO boot_scan_state (pipeline, workspace_fingerprint, last_scanned_session_mtime, last_run_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(pipeline, workspace_fingerprint) DO NOTHING`,
        )
        .run(BACKLOG_CUTOFF_PIPELINE, fingerprint, now, now);
      const written = this.sqlite.db
        .prepare(
          `SELECT last_scanned_session_mtime FROM boot_scan_state WHERE pipeline = ? AND workspace_fingerprint = ?`,
        )
        .get(BACKLOG_CUTOFF_PIPELINE, fingerprint) as
        { last_scanned_session_mtime: number } | undefined;
      return typeof written?.last_scanned_session_mtime === 'number'
        ? written.last_scanned_session_mtime
        : null;
    } catch (err: unknown) {
      // degradation-audit: reported - logged at warn here; null makes
      // runBacklogRecovery fail closed and dispatch nothing this start, with
      // every row left exactly as it is.
      this.logger.warn(
        '[memory-curator] backlog-recovery cutoff unavailable; skipping this start',
        { error: err instanceof Error ? err.message : String(err) },
      );
      return null;
    }
  }

  /**
   * Curate the sessions whose observations a stalled or failed pass left
   * unprocessed after the session ended (TASK_2026_2561, finding B).
   *
   * No trigger reaches an ended session again — `this.sessions` no longer
   * has it — and the boot scan's own `run` callback above never drains
   * `observation_queue`; it curates straight from the transcript file (see
   * {@link invokeCurate}'s doc comment on "the boot-scan watermark"). So
   * without this, a session whose last live pass stalled or failed never
   * drains again, however many boots follow.
   *
   * This calls {@link runCuratePass} directly, not {@link invokeCurate}, and
   * {@link runCuratePass} exempts `source === 'boot'` from the live path's
   * own {@link MAX_FAILED_PASS_RETRIES} counter (`failedPasses`) entirely
   * (TASK_2026_2561 review, third round): `lastBacklogAttemptAt` paces
   * retries an hour apart WITHIN one running process, so without this
   * exemption, four paced attempts would reach the ceiling and fall through
   * to `markProcessed` by attempt count alone — the exact outcome the
   * SQL-level age bound below exists to prevent. Every non-`'ran'` exit
   * (network, timeout, provider limit, no capture owner, no transcript, or
   * any other error the pass cannot name) leaves the row exactly as it was —
   * no mark, no row-age-based give-up, no retry-count-based mark either
   * (TASK_2026_2561 review, second and third rounds): a row's own age or
   * attempt count never by itself ends it or marks it processed. Instead,
   * a candidate whose oldest row is older than
   * `max(cutoff, now - `{@link BACKLOG_RECOVERY_TRANSIENT_MAX_AGE_MS}`)` is
   * never read in the first place (see the SQL-level lower bound below), so
   * a session that keeps failing stops being retried without ever being
   * marked — its observations stay safe, waiting for a later fix that adds
   * a persisted per-session first-attempt time and can recover them
   * (TASK_2026_2570 follow-up).
   *
   * Nothing the pass itself reports distinguishes a permanent cause from a
   * transient one, including "no transcript" and "no capture owner":
   * {@link ITranscriptReader.read}'s failure is a bare `Error`, with nothing
   * in {@link CuratePassExit} that tells a session
   * whose transcript file is genuinely gone apart from one whose transcript
   * is merely not written yet (a very new session, or a slow host flush) or
   * a transient read error (`EACCES`, a network-mounted filesystem). The
   * same is true of `resolveCaptureOwner` returning `null`: every path that
   * produces it — a rekey hold, a thrown {@link MemoryOwnershipError}, or an
   * untyped throw from the bound resolver — is a condition that can clear on
   * a later attempt. `lastBacklogAttemptAt` only paces retries WITHIN one
   * running process (the boot-scan scheduler can re-arm on its own idle
   * back-off while the app stays open); it resets on every restart by
   * design, and is not what keeps a permanently failing session bounded —
   * the SQL-level lower bound is. This pass is bounded to
   * {@link BACKLOG_RECOVERY_BATCH} sessions per call and draws from the same
   * hourly rate limiter every trigger shares, so it does not add an
   * unbounded cost on top of the live triggers — it only spends from that
   * one shared budget, the same as any of them.
   *
   * Claims the same {@link inFlightCurates} slot every live trigger already
   * checks before starting its own pass, and skips a candidate that already
   * holds it (CodeRabbit review): `this.sessions` can lose a session's id in
   * `flushSessionEnd` before that session's own session-end pass has settled,
   * so without this a session reaching this loop could still have a live
   * pass in flight for it. `MemoryCuratorService.curate` coalesces a second
   * call for the same session onto that pass's existing promise, ignoring
   * this call's own transcript and drained row ids; marking those ids
   * processed on the coalesced result would lose them — they were drained
   * here but never read by the pass whose result this call actually got.
   * Claiming the slot here also protects the other direction: a live pass
   * that starts for this session while THIS call is still running sees the
   * slot taken and coalesces or defers instead of joining it.
   *
   * Takes the boot scan's own `signal` and re-checks it, and
   * `readMemoryEnabled()`, before every dispatch, not only once above
   * (CodeRabbit review): `BootScanRunner.run` can return normally instead of
   * throwing when cancelled, and the master switch can turn off partway
   * through a batch of up to {@link BACKLOG_RECOVERY_BATCH}.
   */
  private async runBacklogRecovery(
    root: string,
    fingerprint: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.readMemoryEnabled()) return;
    // Checked once, before touching any candidate (TASK_2026_2561 review):
    // the back-off is global, so every candidate would be deferred alike —
    // same reasoning as `heldByNetworkBackoff`'s other call sites, just
    // hoisted above the loop since one outage otherwise blocks up to
    // BACKLOG_RECOVERY_BATCH candidates one at a time, each after its own
    // owner resolution and transcript read.
    if (this.heldByNetworkBackoff('(backlog-recovery)', 'boot')) return;
    // Resolved before any candidate is read (condition 4 of the review that
    // ordered this cutoff): a row already older than the cutoff at install
    // time must never be dispatched, not even once, so the boundary itself
    // cannot depend on which candidate happens to be read first.
    const cutoff = this.resolveBacklogCutoff(fingerprint);
    if (cutoff === null) {
      // Fail closed (condition 1): a cutoff that cannot be read or written
      // leaves this start unable to tell an old row from a new one, so it
      // does nothing rather than risk treating the untouched backlog as
      // all-new. `resolveBacklogCutoff` already logged why.
      return;
    }
    const now = Date.now();
    // The lower bound a candidate's OWN oldest row must clear to be read at
    // all (TASK_2026_2561 review, second round): never older than the
    // one-time cutoff, AND never older than the ordinary transient-failure
    // budget measured from now. Applied in the SQL itself, before `LIMIT`,
    // so an old session can never occupy one of the `BACKLOG_RECOVERY_QUERY_LIMIT`
    // rows fetched — not merely one of the smaller `BACKLOG_RECOVERY_BATCH`
    // dispatched below — which is what kept a session that fails on every
    // attempt from ever losing its place to a newer one forever (condition 2).
    //
    // This also means a row's own age, by itself, no longer ends it: nothing
    // below marks a row processed because of how old it is. Once a candidate
    // is old enough to cross this bound it simply stops being read, and its
    // rows stay exactly as they were — safe, not lost, until a later fix adds
    // a persisted per-session first-attempt time and can recover them
    // (TASK_2026_2570 follow-up). The fixed, per-row `MAX_FAILED_PASS_RETRIES`
    // ceiling inside the live curate pass is unrelated and unchanged: that one
    // depends on attempt count within a single pass, never on row age.
    const minOldestCapturedAt = Math.max(
      cutoff,
      now - BACKLOG_RECOVERY_TRANSIENT_MAX_AGE_MS,
    );
    // `deferredSessionsSql` excludes, whole, any session whose unprocessed
    // rows do not all share one non-null workspace root (TASK_2026_2561
    // review, second round): `drainForSession` below has no root filter of
    // its own, so a candidate that mixed roots would have its other root's
    // rows drained and curated under this one's, leaking one workspace's
    // observations into another's memory. `workspaceRoot` on every
    // candidate returned here is therefore always the session's one true
    // root (or `null` when every row has no root), never an arbitrary pick.
    const candidates = this.observationQueue.listDeferredSessions(
      BACKLOG_RECOVERY_QUERY_LIMIT,
      minOldestCapturedAt,
    );
    let dispatched = 0;
    let skippedLive = 0;
    let skippedInFlight = 0;
    let skippedCoolingDown = 0;
    let budgetExhausted = false;
    let cancelled = false;
    for (const candidate of candidates) {
      if (dispatched >= BACKLOG_RECOVERY_BATCH) break;
      // First, so nothing awaits between the checks below and the claim.
      if (
        this.backgroundUse &&
        (await this.storedMarked(candidate.sessionId))
      ) {
        continue;
      }
      // Re-checked before every dispatch, not only once above (CodeRabbit
      // review): a boot scan cancelled after `runner.run()` already returned,
      // or the master switch turned off mid-batch, must stop this batch from
      // spending any further provider call, not merely the ones still to
      // come after the NEXT check of `readMemoryEnabled()` at the top of some
      // later call.
      if (signal.aborted || !this.readMemoryEnabled()) {
        cancelled = true;
        break;
      }
      if (this.sessions.has(candidate.sessionId)) {
        // Live: its own trigger (idle, episode, session-end) still owns it.
        skippedLive++;
        continue;
      }
      if (this.inFlightCurates.has(candidate.sessionId)) {
        // A pass for this session is already running — most plausibly the
        // live `session-end` pass this very candidate's teardown started,
        // still in flight when `this.sessions` lost the id (CodeRabbit
        // review): `MemoryCuratorService.curate` would coalesce a second
        // call for the same session onto that pass's existing promise, and
        // this call's own freshly-drained rows would be marked processed on
        // ITS result without ever being read by it. Left for a later start
        // instead, exactly like any other skip in this loop.
        skippedInFlight++;
        continue;
      }
      const lastAttempt = this.lastBacklogAttemptAt.get(candidate.sessionId);
      if (
        lastAttempt !== undefined &&
        now - lastAttempt < BACKLOG_RECOVERY_MIN_RETRY_DELAY_MS
      ) {
        // Paces retries within this one process; see the method doc.
        skippedCoolingDown++;
        continue;
      }
      const decision = this.rateLimiter.tryAcquire(
        RATE_LIMIT_KEY,
        this.readMaxCuratesPerHour(),
      );
      if (!decision.allowed) {
        budgetExhausted = true;
        break;
      }
      dispatched++;
      this.lastBacklogAttemptAt.set(candidate.sessionId, now);
      // Claimed here, not passed as `null` (CodeRabbit review): this is the
      // same `inFlightCurates` slot every live trigger already checks before
      // starting its own pass (`shouldCoalesce`, `curateSessionForTaskEnd`),
      // so a live pass that starts for this session WHILE this call is still
      // running sees the slot taken and coalesces or defers instead of
      // joining this pass and marking rows it never read. `runCuratePass`'s
      // own `finally` releases it the moment this call settles.
      const claim = this.claimCurate(candidate.sessionId);
      const exit = await this.runCuratePass(
        candidate.sessionId,
        candidate.workspaceRoot ?? root,
        'boot',
        claim,
      );
      if (exit.exit === 'ran') {
        // A clean run: nothing left to decide.
        this.lastBacklogAttemptAt.delete(candidate.sessionId);
      }
      // Any other exit (network, timeout, provider limit, no capture owner,
      // no transcript, curator-failed, unnamed error) leaves the row exactly
      // as it was: no mark, no row-age-based give-up, and no retry-count
      // mark either — `runCuratePass` never reaches `markProcessed` for a
      // `'boot'` pass that failed (see its own doc comment). See the lower
      // bound above for how a session that keeps failing eventually stops
      // being read instead.
    }
    if (
      dispatched > 0 ||
      skippedLive > 0 ||
      skippedInFlight > 0 ||
      skippedCoolingDown > 0 ||
      budgetExhausted ||
      cancelled
    ) {
      this.curator.pushEvent({
        kind: 'backlog-recovery',
        timestamp: Date.now(),
        stats: {
          candidates: candidates.length,
          dispatched,
          skippedLive,
          skippedInFlight,
          skippedCoolingDown,
          budgetExhausted,
          cancelled,
        },
      });
    }
  }

  /**
   * The master switch. `ptah.memory.enabled`, default true.
   *
   * Checked FIRST in every hook handler, before any serialisation or SQLite
   * work. Before TASK_2026_323 nothing gated the capture path at all: the six
   * enqueue sites fired on every tool call, every assistant turn and every
   * prompt submit of every session whether or not the user wanted memory, and
   * the per-trigger `*.enabled` flags were all consulted AFTER the write.
   */
  private readMemoryEnabled(): boolean {
    const v = this.workspace.getConfiguration<boolean>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.enabled,
      MEMORY_TRIGGER_DEFAULTS.enabled,
    );
    return typeof v === 'boolean' ? v : MEMORY_TRIGGER_DEFAULTS.enabled;
  }

  /** Read the live master switch and record whether this call observed a resume. */
  private observeMemoryEnabled(): { enabled: boolean; resumed: boolean } {
    const enabled = this.readMemoryEnabled();
    const resumed = enabled && !this.memoryWasEnabled;
    this.memoryWasEnabled = enabled;
    return { enabled, resumed };
  }

  private clearIdleTimers(): void {
    for (const state of this.sessions.values()) {
      if (state.idleTimer) clearTimeout(state.idleTimer);
      state.idleTimer = null;
      state.idleDueAt = null;
    }
  }

  /** Recreate idle boundaries whose buffered episode survived a master pause. */
  private rearmIdleTimers(): void {
    const idleMs = this.readIdleMs();
    if (idleMs <= 0 || !this.idleRetryAdmissionOpen()) return;
    for (const [sessionId, state] of this.sessions) {
      if (state.idleTimer || this.episodes.snapshot(sessionId).isEmpty)
        continue;
      state.idleDueAt = Date.now() + idleMs;
      state.idleTimer = setTimeout(() => {
        this.fireIdle(sessionId);
      }, idleMs);
    }
  }

  /**
   * Resume must not turn a quiet paused episode into an unsolicited retry when
   * the shared curate budget or provider back-off had already deferred it.
   */
  private idleRetryAdmissionOpen(): boolean {
    if (this.curator.networkDeferralMs() > 0) return false;
    const limit = this.readMaxCuratesPerHour();
    if (!Number.isFinite(limit) || limit <= 0) return true;
    const bucket = this.rateLimiter.snapshot(RATE_LIMIT_KEY);
    if (!bucket) return true;
    const windowStart = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    return bucket.windowStartMs !== windowStart || bucket.count < limit;
  }

  private cancelBootScan(owed: boolean): void {
    ++this.bootScanGeneration;
    this.bootScanScheduler?.cancel();
    this.bootScanScheduler = null;
    this.bootScanController?.abort();
    this.bootScanController = null;
    this.bootScanArmed = false;
    this.activeBootScanGeneration = null;
    this.bootScanOwed ||= owed;
  }

  private maybeRearmBootScan(): void {
    if (
      !this.started ||
      !this.bootScanOwed ||
      this.bootScanArmed ||
      !this.readMemoryEnabled() ||
      !this.readBootScanFlag()
    )
      return;
    const generation = ++this.bootScanGeneration;
    this.bootScanArmed = true;
    this.activeBootScanGeneration = generation;
    this.bootScanOwed = false;
    this.bootScanController = new AbortController();
    this.bootScanScheduler = this.createBootScanScheduler(generation);
    this.bootScanScheduler.schedule(this.bootScanController.signal);
  }

  private readIdleMs(): number {
    const v = this.workspace.getConfiguration<number>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.idleMs,
      MEMORY_TRIGGER_DEFAULTS.idleMs,
    );
    return typeof v === 'number' ? v : MEMORY_TRIGGER_DEFAULTS.idleMs;
  }

  private readTurnThreshold(): number {
    const v = this.workspace.getConfiguration<number>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.turnThreshold,
      MEMORY_TRIGGER_DEFAULTS.turnThreshold,
    );
    return typeof v === 'number' ? v : MEMORY_TRIGGER_DEFAULTS.turnThreshold;
  }

  private readBootScanFlag(): boolean {
    const v = this.workspace.getConfiguration<boolean>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.bootScan,
      MEMORY_TRIGGER_DEFAULTS.bootScan,
    );
    return typeof v === 'boolean' ? v : MEMORY_TRIGGER_DEFAULTS.bootScan;
  }

  private readUserPromptSubmitEnabled(): boolean {
    const v = this.workspace.getConfiguration<boolean>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.userPromptSubmit.enabled,
      MEMORY_TRIGGER_DEFAULTS.userPromptSubmit.enabled,
    );
    return typeof v === 'boolean'
      ? v
      : MEMORY_TRIGGER_DEFAULTS.userPromptSubmit.enabled;
  }

  private readUserPromptSubmitCueList(): readonly string[] {
    const v = this.workspace.getConfiguration<readonly string[]>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.userPromptSubmit.cueList,
      MEMORY_TRIGGER_DEFAULTS.userPromptSubmit.cueList,
    );
    return Array.isArray(v)
      ? v
      : MEMORY_TRIGGER_DEFAULTS.userPromptSubmit.cueList;
  }

  private readUserPromptSubmitMinPromptLength(): number {
    const v = this.workspace.getConfiguration<number>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.userPromptSubmit.minPromptLength,
      MEMORY_TRIGGER_DEFAULTS.userPromptSubmit.minPromptLength,
    );
    return typeof v === 'number'
      ? v
      : MEMORY_TRIGGER_DEFAULTS.userPromptSubmit.minPromptLength;
  }

  private readPostToolUseEnabled(): boolean {
    const v = this.workspace.getConfiguration<boolean>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.postToolUse.enabled,
      MEMORY_TRIGGER_DEFAULTS.postToolUse.enabled,
    );
    return typeof v === 'boolean'
      ? v
      : MEMORY_TRIGGER_DEFAULTS.postToolUse.enabled;
  }

  private readTurnCompleteEnabled(): boolean {
    const v = this.workspace.getConfiguration<boolean>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.turnComplete.enabled,
      MEMORY_TRIGGER_DEFAULTS.turnComplete.enabled,
    );
    return typeof v === 'boolean'
      ? v
      : MEMORY_TRIGGER_DEFAULTS.turnComplete.enabled;
  }

  private readEpisodeEnabled(): boolean {
    const v = this.workspace.getConfiguration<boolean>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.episode.enabled,
      MEMORY_TRIGGER_DEFAULTS.episode.enabled,
    );
    return typeof v === 'boolean' ? v : MEMORY_TRIGGER_DEFAULTS.episode.enabled;
  }

  private readSessionEndEnabled(): boolean {
    const v = this.workspace.getConfiguration<boolean>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.sessionEnd.enabled,
      MEMORY_TRIGGER_DEFAULTS.sessionEnd.enabled,
    );
    return typeof v === 'boolean'
      ? v
      : MEMORY_TRIGGER_DEFAULTS.sessionEnd.enabled;
  }

  private readMaxCuratesPerHour(): number {
    const v = this.workspace.getConfiguration<number>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.maxCuratesPerHour,
      MEMORY_TRIGGER_DEFAULTS.maxCuratesPerHour,
    );
    return typeof v === 'number'
      ? v
      : MEMORY_TRIGGER_DEFAULTS.maxCuratesPerHour;
  }

  private readMaxObservationsPerCurate(): number {
    const v = this.workspace.getConfiguration<number>(
      MEMORY_TRIGGER_SECTION,
      MEMORY_TRIGGER_KEYS.maxObservationsPerCurate,
      MEMORY_TRIGGER_DEFAULTS.maxObservationsPerCurate,
    );
    return typeof v === 'number' && Number.isFinite(v) && v > 0
      ? Math.floor(v)
      : MEMORY_TRIGGER_DEFAULTS.maxObservationsPerCurate;
  }
}

const MAX_JSONL_BYTES = 32 * 1024;

/**
 * Raw JSONL window read from the END of the transcript. Bounds RAW bytes
 * (uuids, timestamps, usage); `MAX_JSONL_BYTES` bounds the FORMATTED excerpt
 * `composeTranscript` keeps. 16x leaves margin for that ratio.
 */
const TRANSCRIPT_TAIL_BYTES = MAX_JSONL_BYTES * 16; // 512 KB
const TOOL_INPUT_PREVIEW = 1000;
const TOOL_RESPONSE_PREVIEW = 2500;
const ASSISTANT_PREVIEW = 2000;
const USER_PROMPT_PREVIEW = 1000;

function truncate(text: string | null | undefined, max: number): string {
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function snippetOneLine(text: string | null | undefined, max: number): string {
  if (!text) return '';
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max)}…` : collapsed;
}

function safeStringify(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  try {
    return JSON.stringify(value);
  } catch {
    // degradation-audit: optional-capability - pure helper on a hot hook
    // path; a value JSON cannot encode (cycle, BigInt) is stored as a null
    // tool input/output column, the same as an absent one.
    return null;
  }
}

function extractFilePath(toolInput: unknown): string | null {
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  const input = toolInput as { file_path?: unknown; path?: unknown };
  if (typeof input.file_path === 'string' && input.file_path.length > 0) {
    return input.file_path;
  }
  if (typeof input.path === 'string' && input.path.length > 0) {
    return input.path;
  }
  return null;
}

/**
 * The transcript read of a curation pass. Bot memory never curates
 * compaction summaries (TASK_2026_2696 A6): a summary can quote an attached
 * file without its tag, after the attachment turn is gone. Ordinary reads
 * keep today's exact options.
 */
function transcriptReadOptions(
  owner: CaptureOwnerResolution,
): TranscriptReadOptions {
  return owner.kind === 'bot'
    ? { tailBytes: TRANSCRIPT_TAIL_BYTES, excludeCompactSummaries: true }
    : { tailBytes: TRANSCRIPT_TAIL_BYTES };
}

/**
 * The trailing queue-scope argument: the bot scope for a bot session, nothing
 * for an ordinary one, so ordinary queue calls keep today's exact arguments.
 */
function queueScopeArgs(owner: CaptureOwnerResolution): [] | [QueueScope] {
  return owner.kind === 'bot' ? [captureQueueScope(owner)] : [];
}

/**
 * A bot-owned observation without the content of files attached to its user
 * prompt (TASK_2026_2696 A6). Rows without a prompt are returned as they are.
 */
function withoutAttachmentContent<
  T extends { readonly userPrompt?: string | null },
>(row: T): T {
  if (typeof row.userPrompt !== 'string') return row;
  const userPrompt = stripEmbeddedAttachments(row.userPrompt);
  return userPrompt === row.userPrompt ? row : { ...row, userPrompt };
}

function formatObservationRow(row: ObservationDraftRow): string {
  switch (row.kind) {
    case 'tool-use':
      return `- [tool] ${row.toolName ?? '?'} input=${truncate(
        row.toolInputJson,
        TOOL_INPUT_PREVIEW,
      )} response=${truncate(row.toolResponseText, TOOL_RESPONSE_PREVIEW)}`;
    case 'tool-failure':
      return `- [failure] ${row.toolName ?? '?'}: ${truncate(
        row.toolResponseText,
        TOOL_RESPONSE_PREVIEW,
      )}`;
    case 'assistant-turn':
      return `- [assistant] ${truncate(row.assistantMessage, ASSISTANT_PREVIEW)}`;
    case 'user-prompt':
      return `- [user] ${truncate(row.userPrompt, USER_PROMPT_PREVIEW)}`;
    case 'file-read':
      return `- [read] ${row.filePath ?? '?'}`;
    case 'commit':
      return '- [commit]';
    default:
      return `- [${row.kind as string}]`;
  }
}

interface EpisodeSummaryInput {
  readonly turnCount: number;
  readonly failures: number;
  readonly recovered: number;
  readonly commits: number;
  readonly hasCriticalLearning: boolean;
}

function composeTranscript(
  jsonlText: string,
  rows: readonly ObservationDraftRow[],
  snap: EpisodeSummaryInput | undefined,
): string {
  const sections: string[] = [];
  if (jsonlText && jsonlText.length > 0) {
    const trimmed =
      jsonlText.length > MAX_JSONL_BYTES
        ? jsonlText.slice(jsonlText.length - MAX_JSONL_BYTES)
        : jsonlText;
    sections.push(`# Session JSONL excerpt\n\n${trimmed}`);
  }
  if (rows.length > 0) {
    const bullets = rows.map(formatObservationRow).join('\n');
    sections.push(`# Structured observations from hooks\n\n${bullets}`);
  }
  if (snap && (snap.turnCount > 0 || snap.commits > 0 || snap.failures > 0)) {
    sections.push(
      `# Episode summary\n\nturns=${snap.turnCount} failures=${snap.failures} recovered=${snap.recovered} commits=${snap.commits} critical=${snap.hasCriticalLearning}`,
    );
  }
  return sections.join('\n\n');
}
