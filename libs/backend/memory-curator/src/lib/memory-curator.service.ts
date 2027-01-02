/**
 * MemoryCuratorService — orchestrates the PreCompact → extract → resolve →
 * score → store pipeline.
 *
 * Lifecycle:
 *   - `start()`: subscribes to the agent-sdk `CompactionCallbackRegistry`.
 *     The handler is fire-and-forget: PreCompact returns instantly, the
 *     curator runs asynchronously after.
 *   - `stop()`: unsubscribes; safe to call multiple times.
 *
 * The curator never throws into the SDK callback path — failures are
 * logged and swallowed.
 */
import { inject, injectable } from 'tsyringe';
import {
  TOKENS,
  NoopTracer,
  type BackgroundWorkAdmission,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  type AdmittedBotAccess,
  type ICompactionCallbackRegistry,
  type IMemoryOwnerResolver,
  type ITranscriptReader,
} from '@ptah-extension/memory-contracts';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
  type ITracer,
} from '@ptah-extension/platform-core';
import { blankToUndefined } from '@ptah-extension/shared';
import { MEMORY_TOKENS } from './di/tokens';
import type { SessionBackgroundUsePort } from './ports/session-background-use.port';
import {
  MEMORY_TRIGGER_DEFAULTS,
  MEMORY_TRIGGER_KEYS,
  MEMORY_TRIGGER_SECTION,
} from './triggers/memory-trigger-config';
import { MemoryStore } from './memory.store';
import { redactSecrets } from './triggers/redact-secrets';
import { maskHomeDirectory, sanitizeMemoryFiles } from './redact-memory-paths';
import { baseSalience } from './salience-ranking';
import type {
  ICuratorLLM,
  CuratorCallOptions,
  ExtractedMemoryDraft,
  ResolvedMemoryDraft,
} from './curator-llm/curator-llm.interface';
import { CuratorWindowRunner } from './curator-llm/curator-window-runner';
import { MergeCandidateCollector } from './curator-llm/merge-candidate-collector';
import type { MemorySearchService } from './memory-search.service';
import {
  CuratorActivityLog,
  curatorRunMessage,
  type CuratorRunOutcome,
  type CuratorRunStats,
  type MemoryCuratorEventListener,
} from './curator-llm/curator-activity-log';
import { CuratorPassAdmission } from './curator-llm/curator-pass-admission';
import { parkForGovernor } from './curator-llm/curator-governor-park';
import {
  CuratorJobQueue,
  CuratorPassAbortedError,
  CuratorQueueClosedError,
  CuratorQueueFullError,
  CuratorQueueWaitTimeoutError,
  type CuratorPriority,
  type CuratorTurn,
} from './curator-llm/curator-job-queue';
import {
  isQueueSlotTimeout,
  QueueSlotRetryBudget,
} from './curator-llm/queue-slot-timeout';
import type { CuratorWindow } from './curator-llm/transcript-windows';
import type { MemoryTier } from './memory.types';
import {
  bindToPartition,
  curateCoalesceKey,
  eligibleMergeTarget,
  resolveCaptureOwner,
  sameCaptureOwner,
} from './curator-bot-access';
import { PreCompactThrottle } from './precompact-throttle';
import { stripEmbeddedAttachments } from './strip-attachment-content';
import { withoutAttachmentTurns } from './attachment-exclusion';
import type { MemoryCuratorEvent } from './diagnostics.types';
import type { CorpusStore } from './knowledge-agents/corpus.store';
import type { KnowledgeAgentService } from './knowledge-agents/knowledge-agent.service';

const AUTO_REBUILD_SECTION = 'ptah';
const AUTO_REBUILD_KEY = 'memory.corpus.autoRebuildOnExtraction';
const AUTO_REBUILD_THROTTLE_MS = 30_000;

const TRANSCRIPT_PLACEHOLDER =
  '[Compaction transcript window unavailable; curator running on session metadata only.]';

/**
 * Windows planned for a curation triggered by a MANUAL PreCompact.
 *
 * A manual `/compact` is the user asking for something to happen NOW. The
 * curator answers it with a background extract per window, spent strictly
 * sequentially (`CuratorWindowRunner.extractAcrossWindows`, and the
 * `memory-curator` internal-query lane has a per-lane concurrency of 1), on the
 * same provider account and quota as the compaction the user is waiting for. A
 * 372-event / 333 538-token session measured eight windows at 24-37 s each —
 * about four minutes of `claude.EXE` behind a command the user expected to be
 * cheap (TASK_2026_374).
 *
 * One window caps that pass at 2 LLM calls (1 extract + 1 resolve), the same as
 * an ordinary short session. The transcript is head-and-tail clamped instead of
 * chunked, which is a real loss of coverage — accepted deliberately here and
 * ONLY here. Automatic threshold compaction keeps the full
 * {@link CURATOR_MAX_WINDOWS} budget, because nobody is waiting on it.
 */
const MANUAL_COMPACTION_MAX_WINDOWS = 1;

/**
 * The synthetic session id `SdkQueryRunner` gives an internal one-shot query.
 *
 * A one-shot query has no Ptah session, so the runner mints
 * `internal-query-${Date.now()}` and passes it down so the subagents that query
 * spawns are registered against something (TASK_2026_295). The id names no
 * session, and there is no transcript on disk under it.
 *
 * It reaches this service through the PreCompact fan-out. That was unreachable
 * while `maxTurns` was 1 — a single round trip cannot cross a 100 000-token
 * compaction threshold — and TASK_2026_376 F8 raised the curator's own budget
 * to 6, which puts the curator's query on exactly that path. A PreCompact
 * inside a curator run would hand this service the synthetic id, the transcript
 * read would fail on it, and the fallback would `curate()` a placeholder: a
 * curation job queued behind the real pass, a false curation event in the log,
 * and the curator triggering itself. The producer side is guarded too; this is
 * the consumer-side guard, and both are wanted (TASK_2026_376 R1).
 */
const INTERNAL_QUERY_SESSION_PREFIX = 'internal-query-';

export { CURATOR_PRECOMPACT_MIN_INTERVAL_MS } from './precompact-throttle';

export type {
  CuratorRunOutcome,
  CuratorRunStats,
  MemoryCuratorEventListener,
} from './curator-llm/curator-activity-log';

/** Everything one curation pass is asked to do. */
type CurateInput = CuratorCallOptions & {
  sessionId: string;
  workspaceRoot?: string | null;
  transcript?: string;
  tier?: MemoryTier;
  salienceBoost?: number;
  signal?: AbortSignal;
  /**
   * Narrow this pass's window budget. Clamped into
   * `[1, CURATOR_MAX_WINDOWS]` downstream, so it can only LOWER the ceiling.
   * Omit it — every caller but the manual PreCompact path does — to keep the
   * full budget.
   */
  maxWindows?: number;
  /**
   * The admitted bot access of a bot-owned session (the capture resolver's
   * `{ kind: 'bot', access }`), passed through unchanged so a workspace-memory
   * bot keeps its own `principalBotId` as the liveness principal. Every merge
   * lookup, append and insert of the pass runs in `access.partition`, and the
   * store rechecks the principal's liveness inside each write transaction.
   * `workspaceRoot`, when given, must equal the partition root. Omitted: the
   * ordinary (unowned) pass, unchanged.
   */
  access?: AdmittedBotAccess;
  /**
   * PreCompact only: whether the capture owner this pass was queued under
   * still holds (no re-key hold, same owner). Re-checked when the pass leaves
   * the governor wait and its queue position, before any provider call; a
   * `false` defers the pass as `stalled`.
   */
  captureOwnerHolds?: () => boolean;
  /**
   * The `observation_queue` row ids this pass's transcript was drained from
   * (TASK_2026_2561, finding A). Forwarded verbatim to every memory this
   * pass inserts, as `MemoryInsert.sourceMessageIds`. Omitted when the
   * transcript was not drained from the queue (e.g. the boot scan's
   * jsonl-only path), leaving provenance on those rows unknown, not absent.
   */
  sourceMessageIds?: readonly string[];
  /**
   * The queue class of this pass when no user waits on it: `close-out` for the
   * memory step of a finishing task (TASK_2026_2584). Omitted means
   * `background`. The user class is not named here: it is derived from
   * `userInitiated`. Not part of the coalesce key, so a close-out call that
   * joins a queued pass raises that pass instead of adding one.
   */
  priority?: Exclude<CuratorPriority, 'user' | 'background'>;
};

/**
 * What every holder of one pass shares: the coalescing callers, the queue
 * wrapper and the pass itself. `userInitiated` can turn true while the pass
 * waits, yields or runs (a user call joined it), and the call options of its
 * next window and of the resolve call read it live.
 */
interface PassState {
  userInitiated: boolean;
  /**
   * The queue class when no user waits on the pass. It lives here, not only on
   * the input, because a close-out call can join a pass that has not been
   * queued yet (it still waits for governor clearance): the later submit must
   * read the raised class.
   */
  priority: 'close-out' | 'background';
  /**
   * For {@link MemoryCuratorService.raisePriority}, which finds passes by
   * session. A session re-key moves it with the map entry.
   */
  sessionId: string;
  /**
   * The key the pass was queued under. A session re-key moves the map entry
   * but the queue and the governor wait keep this one.
   */
  readonly queueKey: string | null;
  /**
   * The governor wait the pass owns while it is parked between model calls
   * (`parkForGovernor`); `null` otherwise. {@link MemoryCuratorService.promotePass}
   * aborts it so a user join ends the park at once.
   */
  governorWait: AbortController | null;
  /**
   * True when the pre-queue governor wait ended on the governor's ceiling (it
   * was still busy), until the first checkpoint has passed: that checkpoint
   * does not wait for a second ceiling.
   */
  governorWaited: boolean;
}

/**
 * A governed pass that left the slot at a checkpoint found its PreCompact
 * capture owner changed. Thrown by the checkpoint and mapped to a `stalled`
 * run by {@link MemoryCuratorService.doCurate}; never leaves the service.
 */
class CuratorPassWithdrawnError extends Error {
  constructor() {
    super('The capture owner of a curation pass no longer holds.');
    this.name = 'CuratorPassWithdrawnError';
  }
}

/** The deferral detail of a pass stopped before its first window. */
const NOT_DISPATCHED = {
  stage: 'extract',
  completedWindows: 0,
  windows: 0,
  retriesSpent: 0,
} as const;

/** A pass that ran and stored nothing. */
const EMPTY_RUN: CuratorRunStats = {
  outcome: 'ran',
  extracted: 0,
  merged: 0,
  created: 0,
  skipped: 0,
};

@injectable()
export class MemoryCuratorService {
  private disposer: (() => void) | null = null;
  private running: Promise<unknown> | null = null;
  private readonly inFlight = new Map<string, Promise<CuratorRunStats>>();
  /** The shared state of each coalesced pass; deleted with its `inFlight` entry. */
  private readonly passes = new Map<string, PassState>();
  private readonly autoRebuildState = new Map<
    string,
    { lastRebuildAt: number }
  >();
  /** Per-session PreCompact reservation and watermark (TASK_2026_597 A7). */
  private readonly preCompact: PreCompactThrottle;
  /** The window-and-extract collaborator. See its own file for why it is not injected. */
  private readonly windowRunner: CuratorWindowRunner;
  /**
   * One curation pass at a time (TASK_2026_376 F4), handed out by class and in
   * slices (TASK_2026_2584). Constructed here rather than injected for the
   * same reason as {@link windowRunner}: no lifecycle, no alternative
   * implementation, no other consumer. Its being a field of this SINGLETON
   * service is what makes "one running pass at a time" a host-wide property.
   */
  private readonly jobQueue = new CuratorJobQueue();
  /** The event ring buffer, the last-run cache and the pass-outcome recorders. */
  private readonly activity: CuratorActivityLog;
  /** Governor clearance before the queue, and the network back-off (C14 f). */
  private readonly admission: CuratorPassAdmission;
  /** Tier-1 plus tier-2 resolve candidates; constructed like {@link windowRunner}. */
  private readonly mergeCandidates: MergeCandidateCollector;
  /** Whether a session id is under a pending re-key hold. Default: none is. */
  private captureHeld: (sessionId: string) => boolean = () => false;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(MEMORY_CONTRACT_TOKENS.COMPACTION_CALLBACK_REGISTRY)
    private readonly registry: ICompactionCallbackRegistry,
    @inject(MEMORY_TOKENS.MEMORY_STORE) private readonly store: MemoryStore,
    @inject(MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER)
    private readonly transcriptReader: ITranscriptReader,
    @inject(MEMORY_TOKENS.CURATOR_LLM) private readonly llm: ICuratorLLM,
    @inject(MEMORY_TOKENS.CORPUS_STORE, { isOptional: true })
    private readonly corpusStore: CorpusStore | null = null,
    @inject(MEMORY_TOKENS.KNOWLEDGE_AGENT_SERVICE, { isOptional: true })
    private readonly knowledgeAgent: KnowledgeAgentService | null = null,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace: IWorkspaceProvider | null = null,
    @inject(PLATFORM_TOKENS.TRACER)
    private readonly tracer: ITracer = new NoopTracer(),
    /**
     * Optional and after every required parameter: specs construct this
     * service positionally, and a host without a governor admits every pass
     * at once.
     */
    @inject(TOKENS.BACKGROUND_WORK_GOVERNOR, { isOptional: true })
    governor: BackgroundWorkAdmission | null = null,
    /**
     * Optional and after `governor` for the same reason: positional spec
     * construction stays valid, and without search the resolve candidates are
     * tier 1 only.
     */
    @inject(MEMORY_TOKENS.MEMORY_SEARCH, { isOptional: true })
    search: MemorySearchService | null = null,
    /**
     * Optional and last for the same reason. Absent (a host without bot
     * memory): every PreCompact session is ordinary, as before.
     */
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, { isOptional: true })
    private readonly ownerResolver: IMemoryOwnerResolver | null = null,
    /** Optional and last for the same reason. Absent: no session is marked. */
    @inject(MEMORY_TOKENS.SESSION_BACKGROUND_USE, { isOptional: true })
    private readonly backgroundUse: Pick<
      SessionBackgroundUsePort,
      'isBackgroundUseOff'
    > | null = null,
  ) {
    this.preCompact = new PreCompactThrottle(this.logger);
    this.windowRunner = new CuratorWindowRunner(this.logger, this.llm);
    this.activity = new CuratorActivityLog(this.logger);
    this.admission = new CuratorPassAdmission(this.logger, governor);
    this.mergeCandidates = new MergeCandidateCollector(
      this.logger,
      this.store,
      search,
    );
  }

  /** Begin listening for PreCompact events. Idempotent. */
  start(): void {
    if (this.disposer) return;
    this.disposer = this.registry.register((data) => {
      if (
        this.workspace?.getConfiguration<boolean>(
          MEMORY_TRIGGER_SECTION,
          MEMORY_TRIGGER_KEYS.enabled,
          MEMORY_TRIGGER_DEFAULTS.enabled,
        ) === false
      )
        return;
      if (data.sessionId.startsWith(INTERNAL_QUERY_SESSION_PREFIX)) {
        this.logger.debug(
          '[memory-curator] ignoring a PreCompact fan-out for an internal one-shot query; it names no session',
          { sessionId: data.sessionId, trigger: data.trigger },
        );
        return;
      }
      if (this.preCompact.shouldSkip(data.sessionId, data.trigger)) return;
      const reservation = this.preCompact.reserve(data.sessionId, data.trigger);
      this.running = (async () => {
        const cwd =
          typeof data.cwd === 'string' && data.cwd.length > 0 ? data.cwd : null;
        // Check the re-key hold, then resolve the owner, before the transcript
        // read. Either refusal defers the pass: `stalled` releases the
        // reservation without a watermark.
        const resolveOwner = () =>
          this.captureHeld(data.sessionId)
            ? null
            : resolveCaptureOwner(
                this.ownerResolver,
                data.sessionId,
                cwd,
                this.logger,
                'precompact',
              );
        const owner = resolveOwner();
        if (owner === null)
          return { ...EMPTY_RUN, outcome: 'stalled' as const };
        // The hold check above knows only the marks this process has read.
        // Skipped while unbound, so a pass then has no extra async step.
        if (
          this.backgroundUse &&
          (await this.closedToBackgroundUse(data.sessionId))
        )
          return { ...EMPTY_RUN, outcome: 'stalled' as const };
        let transcript = '';
        if (cwd) {
          try {
            // Bot memory never curates compaction summaries (TASK_2026_2696
            // A6): a summary can quote an attached file without its tag.
            transcript =
              owner.kind === 'bot'
                ? await this.transcriptReader.read(data.sessionId, cwd, {
                    excludeCompactSummaries: true,
                  })
                : await this.transcriptReader.read(data.sessionId, cwd);
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.warn('[memory-curator] transcript read failed', {
              sessionId: data.sessionId,
              error: message,
            });
          }
        }
        // A re-key hold or an ownership change can land during the read:
        // re-check both before any pass is queued.
        if (!sameCaptureOwner(owner, resolveOwner())) {
          this.logger.warn(
            '[memory-curator] PreCompact capture deferred; session held or owner changed during the read',
            { sessionId: data.sessionId },
          );
          return { ...EMPTY_RUN, outcome: 'stalled' as const };
        }
        if (transcript.trim() === '' && owner.kind === 'bot') {
          // A bot partition never gets a placeholder memory: defer instead.
          this.logger.warn(
            '[memory-curator] bot PreCompact transcript unavailable; capture deferred',
            { sessionId: data.sessionId, hasCwd: !!cwd },
          );
          return { ...EMPTY_RUN, outcome: 'stalled' as const };
        }
        if (!transcript) {
          this.logger.warn(
            '[memory-curator] PreCompact transcript unavailable — falling back to placeholder',
            { sessionId: data.sessionId, hasCwd: !!cwd },
          );
          return this.curate({ sessionId: data.sessionId });
        }
        return this.curate({
          sessionId: data.sessionId,
          // A bot pass names no root: the partition root is bound in curate.
          // The resolver already matched the canonical cwd to it.
          ...(owner.kind === 'bot'
            ? { access: owner.access }
            : { workspaceRoot: cwd }),
          transcript,
          // The pass may wait for the governor and a queue position; a re-key
          // that commits meanwhile must not reach extraction (doCurate).
          captureOwnerHolds: () => sameCaptureOwner(owner, resolveOwner()),
          // The ONLY narrowing call site. `trigger` is carried on the
          // PreCompact fan-out payload precisely so a subscriber can tell "the
          // user asked for this" from "a threshold tripped".
          maxWindows:
            data.trigger === 'manual'
              ? MANUAL_COMPACTION_MAX_WINDOWS
              : undefined,
        });
      })()
        .then(
          // Stamp an auto pass that dispatched. A thrown or stalled/deferred
          // pass releases its reservation and leaves the watermark alone so
          // the next PreCompact can retry. A `'failed'` pass stamps, as it did
          // while it was reported as `'ran'`: TASK_2026_621 bounds failed-pass
          // retries in the trigger's observation queue, not here.
          (stats) =>
            this.preCompact.settle(reservation, stats.outcome !== 'stalled'),
          (err: unknown) => {
            this.preCompact.settle(reservation, false);
            throw err;
          },
        )
        .catch((err: unknown) => {
          if (err instanceof MemoryOwnershipError) {
            // The bot's ownership ended mid-pass (e.g. OWNER_NOT_LIVE): a
            // deferral, not a curator failure.
            this.logger.warn(
              '[memory-curator] PreCompact capture deferred; session owner refused mid-pass',
              { sessionId: data.sessionId, code: err.code },
            );
            return;
          }
          // The event gets the fixed sentence; the raw error, which can hold
          // provider text, goes to the log line below only (TASK_2026_878).
          this.pushEvent({
            kind: 'error',
            timestamp: Date.now(),
            error: curatorRunMessage('curator-error'),
          });
          this.logger.error(
            '[memory-curator] curate() failed',
            err instanceof Error ? err : new Error(String(err)),
          );
        });
    });
    this.logger.info('[memory-curator] started — subscribed to PreCompact');
  }

  /**
   * Install the pending re-key hold check. `MemoryTriggerService` passes its
   * hold's `isHeld`, so a PreCompact under a held id defers like an owner
   * refusal: no transcript read, no pass, no watermark.
   */
  setCaptureHoldCheck(check: (sessionId: string) => boolean): void {
    this.captureHeld = check;
  }

  /**
   * Drop the PreCompact watermark and any pending reservation of a session
   * that has ended. Called by `MemoryTriggerService` on session end, so the
   * maps hold live sessions only and an outstanding pass cannot restore one.
   */
  forgetSession(sessionId: string): void {
    this.preCompact.forget(sessionId);
  }

  pushEvent(ev: MemoryCuratorEvent): void {
    this.activity.push(ev);
  }

  onEvent(listener: MemoryCuratorEventListener): { dispose: () => void } {
    return this.activity.onEvent(listener);
  }

  recentEvents(limit = 10): readonly MemoryCuratorEvent[] {
    return this.activity.recent(limit);
  }

  lastRunInfo(): {
    readonly at: number | null;
    readonly stats: CuratorRunStats | null;
  } {
    return this.activity.lastRunInfo();
  }

  /**
   * Milliseconds the network back-off still holds a BACKGROUND pass; `0` when
   * one may dispatch. Read by `MemoryTriggerService` before it spends an hourly
   * curate slot, so a pass that would only be deferred costs no budget
   * (TASK_2026_437 C14 f).
   */
  networkDeferralMs(): number {
    return this.admission.networkDeferralMs(false);
  }

  /** Stop listening. Safe to call multiple times. */
  stop(): void {
    // Also runs when memory is switched off; `start()` follows later and the
    // queue accepts new passes again. Waiting passes settle as `host-shutdown`
    // and the running one ends at its next checkpoint, with its input
    // untouched. The one exception is a pass already past its last checkpoint
    // (merge candidates, resolve call, store writes): it is paid for, so it
    // finishes and stores once.
    this.jobQueue.cancelAll();
    // Passes still waiting for the governor are not in the queue: end their
    // waits now. Then forget every coalescing entry, waiting or running: a
    // request after `start()` for the same session must start a fresh pass,
    // not join one that is already finishing as `host-shutdown`. The cleanup
    // of a finished pass removes only its own entries, so it cannot delete the
    // entry of the fresh pass.
    this.admission.cancelPending();
    this.inFlight.clear();
    this.passes.clear();
    if (this.disposer) {
      this.disposer();
      this.disposer = null;
      this.logger.info('[memory-curator] stopped');
    }
  }

  /**
   * Run the curator pipeline against an arbitrary transcript. Exposed
   * publicly for the `memory:rebuildIndex` flow and for direct callers
   * that want to feed a transcript without waiting for compaction.
   */
  async curate(input: CurateInput): Promise<CuratorRunStats> {
    input = bindToPartition(input);
    // A bot pass (every capture path names the bot's `access`) fails closed
    // on attached files by exclusion (TASK_2026_2696 A6): the turn that holds
    // the opening `<file path="` and every turn after it are dropped before
    // any windowing or clamp; the strip on what remains is defense in depth
    // only. A transcript left empty runs as a no-data pass. Ordinary passes
    // keep the transcript as it is.
    if (input.access !== undefined && input.transcript) {
      input = {
        ...input,
        transcript: stripEmbeddedAttachments(
          withoutAttachmentTurns(input.transcript),
        ),
      };
    }
    const key = curateCoalesceKey(input);
    const existing = key === null ? undefined : this.inFlight.get(key);
    if (existing && key !== null) {
      // A join never adds a queue entry: it raises the entry that exists. A
      // user call moves it to the user class, a close-out call to close-out;
      // neither ever lowers it.
      if (input.userInitiated === true) this.promotePass(key, input.sessionId);
      else if (input.priority === 'close-out') {
        this.raisePass(key, 'close-out');
      }
      return existing;
    }
    const state: PassState = {
      userInitiated: input.userInitiated === true,
      priority: input.priority ?? 'background',
      sessionId: input.sessionId,
      queueKey: key,
      governorWait: null,
      governorWaited: false,
    };
    if (key !== null) this.passes.set(key, state);
    // A BACKGROUND pass waits for the governor before it claims a queue
    // position, so a pass held behind a generating turn never blocks
    // `memory:runNow` (FU-16b-a, see `CuratorPassAdmission`). `null` means no
    // wait, and keeps the submission synchronous.
    // A pass waiting for clearance is not in the queue yet, so `cancelAll()`
    // cannot reach it: it compares the queue generation when the clearance
    // resolves and ends instead of enqueuing in the next epoch.
    const generation = this.jobQueue.generation;
    const clearance = this.admission.clearance(
      key,
      state.userInitiated,
      input.signal,
    );
    const admitted =
      clearance === null
        ? this.enqueue(input, state, key)
        : clearance.then((outcome) => {
            // `stop()` ran while the pass waited: the pipeline is switched off,
            // so the pass must not enqueue in the queue's next epoch.
            if (
              outcome === 'cancelled' ||
              this.jobQueue.generation !== generation
            ) {
              return this.activity.recordDeferral(input.sessionId, {
                reason: 'host-shutdown',
                ...NOT_DISPATCHED,
              });
            }
            // The caller withdrew while the pass waited for the governor: it
            // would only take a place in the queue (and one of the 16 waiting
            // background places) to report `caller-aborted` at its first turn.
            if (input.signal?.aborted) {
              return this.activity.recordDeferral(input.sessionId, {
                reason: 'caller-aborted',
                ...NOT_DISPATCHED,
              });
            }
            if (outcome === 'promoted') state.userInitiated = true;
            // The wait ended on the governor's own ceiling: the first
            // checkpoint must not wait for a second one. A governor that
            // answered clear is asked again there, as the pass can sit in the
            // queue for minutes before its first call.
            state.governorWaited = outcome === 'ceiling';
            return this.enqueue(input, state, key);
          });
    const work: Promise<CuratorRunStats> = admitted.finally(() => {
      // Identity-checked: after `stop()` and `start()` the key can belong to a
      // newer pass, and this stale continuation must not remove its entry.
      if (key === null) return;
      if (this.inFlight.get(key) === work) this.inFlight.delete(key);
      if (this.passes.get(key) === state) this.passes.delete(key);
    });
    if (key !== null) this.inFlight.set(key, work);
    return work;
  }

  /**
   * Raise the live pass of a session to the close-out class. For a caller that
   * does not start a pass of its own but must not wait behind background work:
   * the task-end step that finds the session's background pass holding the
   * in-flight claim (`MemoryTriggerService.curateSessionForTaskEnd`). A
   * session without a live pass is a no-op; a pass already at or above the
   * class is never lowered (the queue keeps the higher class).
   */
  raisePriority(sessionId: string, priority: 'close-out'): void {
    for (const [key, state] of this.passes) {
      if (state.sessionId === sessionId) this.raisePass(key, priority);
    }
  }

  /**
   * The shared state is set first so a pass still waiting for governor
   * clearance (not queued yet) is submitted in the raised class; the queue
   * promote covers a pass that is queued, yielded or parked.
   */
  private raisePass(key: string, priority: 'close-out'): void {
    const state = this.passes.get(key);
    if (state) state.priority = priority;
    this.jobQueue.promote(state?.queueKey ?? key, priority);
  }

  /**
   * A user-initiated call coalesced onto a pass for the same session. The
   * pass moves to the user class wherever it is: waiting for clearance (the
   * wait ends), waiting for its first turn, yielded or parked between
   * windows, or running. The call options of the windows it has not started
   * and of its resolve call read the shared state, so they use the user lane
   * too; only a window already dispatched keeps the lane it started on.
   */
  private promotePass(key: string, sessionId: string): void {
    const state = this.passes.get(key);
    const queueKey = state?.queueKey ?? key;
    const endedWait = this.admission.promote(queueKey);
    if (state) {
      state.userInitiated = true;
      // After the flag: a parked pass reads it when its wait ends.
      state.governorWait?.abort();
    }
    this.jobQueue.promote(queueKey, 'user');
    if (endedWait) {
      this.logger.info(
        '[memory-curator] user-initiated curate promoted a pass waiting for background-work clearance; it runs on the user-action lane',
        { sessionId },
      );
      return;
    }
    this.logger.info(
      '[memory-curator] user-initiated curate joined an in-flight pass; it was promoted to the user lane',
      { sessionId },
    );
  }

  /**
   * Queued, not spawned. Coalescing is checked FIRST in {@link curate}, so a
   * second trigger for a session already in the queue joins that entry instead
   * of adding one — the queue holds distinct passes only. See `CuratorJobQueue`
   * for why serialising here is free: the `memory-curator` internal-query lane
   * admits one query at a time already, and this is where that wait becomes
   * ordered by class, with a ceiling per class, instead of a 60 s ceiling each
   * of a pass's windows must win separately.
   *
   * A pass the queue drops (ceiling, full waiting room, shutdown) is a
   * deferral: nothing was sent and the input stays where it was.
   */
  private enqueue(
    input: CurateInput,
    state: PassState,
    key: string | null,
  ): Promise<CuratorRunStats> {
    const submittedAt = Date.now();
    return this.jobQueue
      .run(
        (turn) =>
          this.tracer.startSpan(
            'memory.curate',
            { op: 'ai.curate', trigger: input.tier ?? 'recall' },
            () => this.doCurate(input, state, turn),
          ),
        { priority: this.passClass(state), key, signal: input.signal },
      )
      .catch((error: unknown) => {
        // A pass that never got its turn is a deferral, not a failure: no
        // prompt was sent and the input is exactly where it was. Reporting it
        // as a rejection would surface a stack trace on the `memory:runNow`
        // RPC and, worse, let the trigger service's error path decide what to
        // do with observations that were never read (TASK_2026_376 R1).
        //
        // The full-queue error extends the timeout error, so it is tested
        // first. It also returns the hourly slot: the pass waited for nothing.
        if (error instanceof CuratorQueueFullError) {
          this.logDropped(state, 'queue-full', submittedAt);
          return this.activity.recordDeferral(input.sessionId, {
            reason: 'curator-queue-wait-timeout',
            ...NOT_DISPATCHED,
            refundSlot: true,
          });
        }
        if (error instanceof CuratorQueueWaitTimeoutError) {
          this.logDropped(state, 'wait-timeout', submittedAt);
          return this.activity.recordDeferral(input.sessionId, {
            reason: 'curator-queue-wait-timeout',
            ...NOT_DISPATCHED,
          });
        }
        if (error instanceof CuratorPassAbortedError) {
          // Only a pass that never started leaves through here: a started
          // pass handles the abort at its own checkpoint.
          this.logDropped(state, 'aborted', submittedAt);
          return this.activity.recordDeferral(input.sessionId, {
            reason: 'caller-aborted',
            ...NOT_DISPATCHED,
          });
        }
        if (error instanceof CuratorQueueClosedError) {
          this.logDropped(state, 'closed', submittedAt);
          return this.activity.recordDeferral(input.sessionId, {
            reason: 'host-shutdown',
            ...NOT_DISPATCHED,
          });
        }
        throw error;
      });
  }

  /** The queue class of a pass right now. */
  private passClass(state: PassState): CuratorPriority {
    return state.userInitiated ? 'user' : state.priority;
  }

  /** One line per pass the queue dropped. Numbers and fixed words only. */
  private logDropped(
    state: PassState,
    cause: 'wait-timeout' | 'queue-full' | 'closed' | 'aborted',
    submittedAt: number,
  ): void {
    this.logger.info('[memory-curator] curator pass left the queue unrun', {
      class: this.passClass(state),
      cause,
      waitedMs: Date.now() - submittedAt,
      depth: this.jobQueue.pending,
    });
  }

  /**
   * Re-point the in-flight coalescing keys of `fromId` onto `toId`.
   *
   * Called synchronously from `MemoryTriggerService.rekeySession` when the SDK
   * resolves a session's canonical UUID (TASK_2026_296 item 6, Part B). Without
   * it a curate started under the tabId keeps the suppression guard on the old
   * key, so a second curate triggered under the UUID would run concurrently —
   * a double-curate, which is exactly what {@link curate}'s coalescing exists
   * to prevent.
   *
   * ## The key is `${workspaceRoot ?? ''}::${sessionId}`, so this is a suffix
   * migration, not a lookup
   *
   * One session can hold entries under several workspace roots, so every key
   * whose trailing segment equals `fromId` moves. The split is on the LAST
   * `::` because a session id never contains one (a tabId and an SDK session
   * id are both UUID v4) while a Windows workspace root plausibly could.
   *
   * ## Refuse-overwrite
   *
   * Mirrors `SessionRegistry.bindRealSessionId`: when the destination key
   * already holds a promise, that promise WINS and the `fromId` entry is left
   * exactly where it is — it still owns a real run whose own `.finally` will
   * clear it. Never clobber; a missed merge is recoverable, a lost in-flight
   * handle is not.
   *
   * ## Why the cleanup is re-armed
   *
   * {@link curate} attaches `.finally(() => this.inFlight.delete(key))` with
   * the ORIGINAL key captured in the closure. After a move that delete is a
   * no-op, so the migrated entry would otherwise sit under `toId` forever and
   * every later curate for that session would be handed a long-settled
   * promise. The re-armed cleanup below is what keeps the map self-draining; it
   * is guarded on identity so it cannot delete a newer entry that replaced it.
   */
  rekeySession(fromId: string, toId: string): void {
    const from = blankToUndefined(fromId);
    const to = blankToUndefined(toId);
    if (from === undefined || to === undefined || from === to) return;

    this.preCompact.rekey(from, to);

    for (const [key, work] of [...this.inFlight]) {
      const split = key.lastIndexOf('::');
      if (split < 0 || key.slice(split + 2) !== from) continue;
      const nextKey = key.slice(0, split).concat('::', to);
      if (this.inFlight.has(nextKey)) continue;

      this.inFlight.delete(key);
      this.inFlight.set(nextKey, work);
      const pass = this.passes.get(key);
      if (pass) {
        pass.sessionId = to;
        this.passes.delete(key);
        this.passes.set(nextKey, pass);
      }
      const clear = (): void => {
        if (this.inFlight.get(nextKey) === work) {
          this.inFlight.delete(nextKey);
          this.passes.delete(nextKey);
        }
      };
      void work.then(clear, clear);
    }
  }

  /**
   * The one place a transcript is bounded before it reaches the model.
   *
   * Deliberately here and not at any call site. The fault this closes
   * (TASK_2026_352) was a call site that forgot: the memory boot scan read a
   * whole session with no `tailBytes` and skipped `composeTranscript`, the only
   * clamp on the live path, producing a 170 655-character prompt
   * (`tmp/logs/log.log:1017`). Every entry — the PreCompact handler, the boot
   * scan, `memory:rebuildIndex`, `curateNow` — funnels through `doCurate`, so a
   * cap here cannot be bypassed by a caller that forgets a parameter.
   *
   * What changed in TASK_2026_367 is the SHAPE of the bound, not its place: a
   * transcript now becomes a bounded SET of windows rather than one clamped
   * string, so the middle of a long session reaches the model instead of being
   * elided. The cost stays bounded because the set is — see
   * {@link CURATOR_MAX_WINDOWS}.
   *
   * TASK_2026_374 lets a caller NARROW that set, and nothing else. `maxWindows`
   * is clamped into `[1, CURATOR_MAX_WINDOWS]` by `clampWindowBudget` inside
   * `CuratorWindowRunner.planWindows`, so a call site can spend less than the
   * ceiling but can never widen it — which is what keeps the sentence at the
   * top of this comment true. The clamp lives one level down because
   * `planWindows` is the single seam between this service and the pure
   * windowing module; putting it here would leave the runner's own contract
   * open.
   */
  private windowForModel(
    transcript: string,
    sessionId: string,
    maxWindows?: number,
  ): readonly CuratorWindow[] {
    return this.windowRunner.planWindows(transcript, sessionId, maxWindows);
  }

  /**
   * Internal worker, called with the slot held. Public callers must use
   * {@link curate}, which dedupes. Writes the one compact line per finished
   * pass (class, outcome, wait, run time, slices, depth, windows): numbers and
   * fixed words only, never a session id or any text.
   */
  private async doCurate(
    input: CurateInput,
    state: PassState,
    turn: CuratorTurn,
  ): Promise<CuratorRunStats> {
    const progress = { windows: 0 };
    let outcome: CuratorRunOutcome | 'error' = 'error';
    try {
      const stats = await this.runPass(input, state, turn, progress);
      outcome = stats.outcome;
      return stats;
    } finally {
      const used = turn.stats();
      this.logger.info('[memory-curator] curator pass finished', {
        class: used.priority,
        outcome,
        waitedMs: used.waitedMs,
        runMs: used.runMs,
        slices: used.slices,
        depth: used.depthAtSubmit,
        windows: progress.windows,
      });
    }
  }

  private async closedToBackgroundUse(sessionId: string): Promise<boolean> {
    if (!(await this.backgroundUse?.isBackgroundUseOff(sessionId)))
      return false;
    this.logger.debug(
      '[memory-curator] curation skipped; background use is off',
      { sessionId },
    );
    return true;
  }

  private async runPass(
    input: CurateInput,
    state: PassState,
    turn: CuratorTurn,
    progress: { windows: number },
  ): Promise<CuratorRunStats> {
    const callOptions: CuratorCallOptions = {
      // Read at every use: a user call that joins the pass later turns it on
      // for the windows not yet started and for the resolve call.
      get userInitiated() {
        return state.userInitiated ? true : undefined;
      },
      // The adapter resolves provider, model and cwd for the session's own
      // workspace, not the active one (the pass may run much later).
      workspaceRoot: input.workspaceRoot ?? null,
      // Every model call of the pass follows a checkpoint that asked the
      // governor outside the slot, so the internal-query gate must not hold
      // the call a second time inside it (it could keep the single queue slot
      // for the governor's ceiling, up to nine calls per pass). Known limit: a
      // retry after a slot timeout is not asked again.
      governorAdmitted: true,
    };
    // A pass can sit in the job queue for minutes, and the caller that queued it
    // may have withdrawn in that time. Running the pipeline for it would spend a
    // provider call and a lane slot on a result nobody reads, and would consume
    // the session's observations to produce it (TASK_2026_376 R1). The abort is
    // checked again between windows by `CuratorWindowRunner`; this is the one
    // check that happens before any work at all.
    if (input.signal?.aborted) {
      return this.activity.recordDeferral(input.sessionId, {
        reason: 'caller-aborted',
        ...NOT_DISPATCHED,
      });
    }
    // A PreCompact pass resolved its owner before the governor wait and the
    // queue: re-check it here, before extraction, so content read under one
    // owner is never curated under another. `stalled` releases the
    // reservation without a watermark.
    if (input.captureOwnerHolds && !input.captureOwnerHolds()) {
      this.logger.warn(
        '[memory-curator] curation pass deferred; session held or owner changed while queued',
        { sessionId: input.sessionId },
      );
      return { ...EMPTY_RUN, outcome: 'stalled' };
    }
    const transcript =
      (input.transcript ?? '').trim() || TRANSCRIPT_PLACEHOLDER;
    const tier: MemoryTier = input.tier ?? 'recall';

    if (transcript === TRANSCRIPT_PLACEHOLDER) {
      return this.activity.recordRun(
        input.sessionId,
        input.workspaceRoot ?? null,
        { ...EMPTY_RUN },
        true,
      );
    }
    // Read when the pass runs, not when it was queued, so the newest mark
    // decides and coalescing in `curate` stays synchronous.
    if (
      this.backgroundUse &&
      (await this.closedToBackgroundUse(input.sessionId))
    ) {
      return { ...EMPTY_RUN, outcome: 'stalled' };
    }
    // The provider was unreachable moments ago: a background pass waits out
    // the back-off window with its input untouched. Checked here, at dispatch,
    // so a pass queued behind the one that failed is held too (C14 f).
    if (this.admission.networkDeferralMs(state.userInitiated) > 0) {
      return this.activity.recordDeferral(input.sessionId, {
        reason: 'network-backoff',
        ...NOT_DISPATCHED,
      });
    }

    const windows = this.windowForModel(
      transcript,
      input.sessionId,
      input.maxWindows,
    );
    progress.windows = windows.length;
    // ONE allowance for the whole pass — every extract window and the resolve
    // call spend the same budget. See `QueueSlotRetryBudget`.
    const retryBudget = new QueueSlotRetryBudget();
    // Before each model call: give the slot to a waiting pass when the slice
    // is spent, then, when the governor is busy, wait for it outside the slot.
    // The governor comes last so the model call follows its check with no wait
    // between. Nothing is recomputed on resume: the extraction loop continues,
    // so no window runs twice and no draft is lost.
    const checkpoint = async (): Promise<void> => {
      turn.ensureOpen();
      let gaveSlotBack = await turn.yieldIfDue();
      const waitedBeforeQueue = state.governorWaited;
      state.governorWaited = false;
      if (
        !state.userInitiated &&
        !input.signal?.aborted &&
        !waitedBeforeQueue &&
        !this.admission.isClear()
      ) {
        await parkForGovernor({
          turn,
          admission: this.admission,
          state,
          signal: input.signal,
        });
        gaveSlotBack = true;
      }
      // The one check after any wait: a stop() during it ends the pass here.
      turn.ensureOpen();
      // Time passed outside the slot: the capture owner may have changed.
      if (
        gaveSlotBack &&
        input.captureOwnerHolds &&
        !input.captureOwnerHolds()
      ) {
        throw new CuratorPassWithdrawnError();
      }
    };
    const withdrawn = (): CuratorRunStats => {
      this.logger.warn(
        '[memory-curator] curation pass deferred; session held or owner changed while it waited for the slot',
        { sessionId: input.sessionId },
      );
      return { ...EMPTY_RUN, outcome: 'stalled' };
    };
    let extraction: Awaited<
      ReturnType<CuratorWindowRunner['extractAcrossWindows']>
    >;
    try {
      extraction = await this.windowRunner.extractAcrossWindows(
        windows,
        input.signal,
        retryBudget,
        callOptions,
        checkpoint,
        () => turn.ensureOpen(),
      );
    } catch (error: unknown) {
      if (!(error instanceof CuratorPassWithdrawnError)) throw error;
      return withdrawn();
    }
    this.admission.recordExtraction(extraction);
    if (extraction.status === 'deferred') {
      return this.activity.recordDeferral(input.sessionId, {
        reason: 'concurrency-slot-timeout',
        stage: 'extract',
        completedWindows: extraction.completedWindows,
        windows: windows.length,
        retriesSpent: extraction.retriesSpent,
      });
    }
    if (extraction.status === 'failed') {
      return this.activity.recordError(
        input.sessionId,
        extraction.error,
        'extract',
      );
    }
    if (extraction.status === 'aborted') {
      return this.activity.recordError(
        input.sessionId,
        new Error(
          `aborted after ${extraction.completedWindows} of ${windows.length} windows`,
        ),
        'extract',
      );
    }
    if (extraction.status === 'stalled') {
      return this.activity.recordStall(input.sessionId, extraction);
    }
    if (extraction.status === 'no-output') {
      return this.activity.recordNoOutput(input.sessionId, extraction);
    }
    // The last model call has no checkpoint after it, so a stop() during it
    // would otherwise end an empty pass as `ran` and mark its observations
    // processed. A closed queue leaves through the enqueue catch as the
    // `host-shutdown` deferral instead.
    turn.ensureOpen();
    const drafts = extraction.drafts;
    if (drafts.length === 0) {
      return this.activity.recordRun(
        input.sessionId,
        input.workspaceRoot ?? null,
        { ...EMPTY_RUN },
      );
    }
    // The tail of the pass (merge candidates, resolve, store writes) is the
    // longest stretch without a window boundary, so a shutdown or a lost
    // capture owner is honoured once more before it starts. A queue shutdown
    // rejects here and leaves through the enqueue catch as `host-shutdown`.
    // A stop() after this checkpoint is deliberately not checked again: the
    // resolve call is paid for, so the pass finishes and stores its work.
    let leftTheLine = false;
    try {
      await checkpoint();
    } catch (error: unknown) {
      // The queue took the pass out of the line when the caller withdrew.
      if (error instanceof CuratorPassAbortedError) leftTheLine = true;
      else if (error instanceof CuratorPassWithdrawnError) return withdrawn();
      else throw error;
    }
    // The caller may have cancelled while the checkpoint was parked or waiting
    // for its slice; nothing below this line may start for a cancelled pass.
    if (leftTheLine || input.signal?.aborted) {
      return this.activity.recordDeferral(input.sessionId, {
        reason: 'caller-aborted',
        stage: 'resolve',
        completedWindows: windows.length,
        windows: windows.length,
        retriesSpent: retryBudget.spent,
      });
    }
    // A bot pass reads and writes only its own partition. The trailing access
    // argument is absent on the ordinary path, so those calls keep their arity.
    const accessArg = input.access === undefined ? [] : [input.access];
    const { candidates: related, ...candidateDiagnostics } =
      await this.mergeCandidates.collect(
        drafts,
        input.workspaceRoot,
        input.signal,
        ...accessArg,
      );
    this.logger.debug('[memory-curator] resolve merge candidates collected', {
      sessionId: input.sessionId,
      ...candidateDiagnostics,
    });

    let resolved: readonly ResolvedMemoryDraft[];
    try {
      resolved = await this.resolveWithinBudget(
        drafts,
        related,
        retryBudget,
        input.signal,
        callOptions,
      );
    } catch (error: unknown) {
      // The resolve call queues for a slot exactly as the extract windows do,
      // so the same congestion can strike it — after the extracts have already
      // run. Deferring discards those drafts and re-curates the transcript next
      // pass, which costs the extracts again but loses nothing. Recording a run
      // here would mark the observation rows processed and lose the session.
      if (isQueueSlotTimeout(error) && !input.signal?.aborted) {
        return this.activity.recordDeferral(input.sessionId, {
          reason: 'concurrency-slot-timeout',
          stage: 'resolve',
          completedWindows: windows.length,
          windows: windows.length,
          retriesSpent: retryBudget.spent,
        });
      }
      return this.activity.recordError(
        input.sessionId,
        error,
        'resolve',
        drafts.length,
      );
    }

    // A merge target must be one the resolver was actually shown, and still be
    // an active row in this pass's exact workspace. Anything else is inserted
    // as new rather than appended to a row the pass had no business touching.
    const candidateIds = new Set(related.map((c) => c.id));
    // The same guard as `content`: these are model-authored free text too,
    // stored in their own columns and retrievable by a future, unrelated
    // session (TASK_2026_2561, finding D field coverage).
    const redactField = (value: string | null | undefined): string | null =>
      value ? maskHomeDirectory(redactSecrets(value)) : null;
    let merged = 0;
    let created = 0;
    let skipped = 0;
    for (const r of resolved) {
      try {
        // Finding D (TASK_2026_2561): this is the curator's own committed
        // output — the one place free-text content and file paths an LLM
        // drafted from the transcript become a stored memory. Guarded here,
        // not in `MemoryStore.buildInsertRow`, so the seed-write path's
        // hash-fingerprint prefix (a 64-char hex run) is never mistaken for
        // a credential and mangled.
        const content = maskHomeDirectory(redactSecrets(r.content));
        const files = sanitizeMemoryFiles(
          r.files ?? [],
          input.workspaceRoot ?? null,
        );
        const request = redactField(r.request);
        const investigated = redactField(r.investigated);
        const learned = redactField(r.learned);
        const completed = redactField(r.completed);
        const nextSteps = redactField(r.nextSteps);
        if (r.mergeTargetId) {
          const target = eligibleMergeTarget(
            this.store,
            this.logger,
            r.mergeTargetId,
            candidateIds,
            input.workspaceRoot ?? null,
            input.access,
          );
          if (target) {
            // The store re-checks eligibility inside its write transaction:
            // the row can be quarantined or moved while the chunk is embedded.
            const appended = await this.store.appendChunks(
              target,
              [
                {
                  ord: 0,
                  text: content,
                  tokenCount: this.estimateTokens(content),
                },
              ],
              {
                workspaceRoot: input.workspaceRoot ?? null,
                sessionId: input.sessionId,
                sourceMessageIds: input.sourceMessageIds,
              },
              ...accessArg,
            );
            if (appended === 'appended') {
              merged++;
              continue;
            }
            this.logger.info(
              '[memory-curator] resolver merge target refused; inserting the draft as new',
              {
                mergeTargetId: r.mergeTargetId,
                reason: 'ineligible-at-commit',
              },
            );
          }
        }
        const memorySalience = baseSalience(
          r.salienceHint,
          input.salienceBoost,
        );
        await this.store.insertMemoryWithChunks(
          {
            sessionId: input.sessionId,
            workspaceRoot: input.workspaceRoot ?? null,
            tier,
            kind: r.kind,
            subject: r.subject,
            content,
            salience: memorySalience,
            request,
            investigated,
            learned,
            completed,
            nextSteps,
            type: r.type,
            concepts: r.concepts,
            files,
            sourceMessageIds: input.sourceMessageIds,
          },
          [
            {
              ord: 0,
              text: content,
              tokenCount: this.estimateTokens(content),
            },
          ],
          ...accessArg,
        );
        created++;
      } catch (err) {
        // A BOT write's ownership refusal (owner no longer live, root rule)
        // is not a per-draft failure: it stops the pass and propagates, so
        // the caller defers instead of marking the session processed. Rows
        // committed before it stay; nothing commits after it — writing
        // further drafts under a provably dead actor would be unsafe.
        //
        // An ORDINARY write's only such refusal (`OWNER_CONTEXT_MISSING`: the
        // session gained bot provenance mid-pass) is not a liveness problem,
        // so re-throwing it here used to be the one path through this loop
        // that discarded the WHOLE pass — including an already-committed
        // draft's own insert — as a deferral. The caller then kept every
        // drained row for a retry, re-extracting and re-inserting that same
        // already-written draft on every attempt for as long as the retry
        // continued (TASK_2026_2561 review, duplicate-memory finding — up to
        // 7 days under the backlog-recovery age limit). Treated like any
        // other per-draft failure instead: the cost is that this one draft
        // is lost, not retried; every other draft in the pass still writes.
        // Narrowed to that one code, not every `MemoryOwnershipError` on an
        // ordinary write: a future refusal code this reasoning does not
        // cover must still propagate, not be swallowed silently. And even
        // that one code still propagates when nothing in this pass has
        // committed yet (`created === 0 && merged === 0`, CodeRabbit review):
        // with no sibling draft to protect, swallowing it here would mark
        // the whole drained batch processed with nothing written.
        if (
          err instanceof MemoryOwnershipError &&
          (input.access !== undefined ||
            err.code !== 'OWNER_CONTEXT_MISSING' ||
            (created === 0 && merged === 0))
        ) {
          throw err;
        }
        skipped++;
        this.logger.warn('[memory-curator] failed to persist resolved draft', {
          subject: r.subject,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const stats = this.activity.recordRun(
      input.sessionId,
      input.workspaceRoot ?? null,
      { outcome: 'ran', extracted: drafts.length, merged, created, skipped },
    );
    // Corpora hold unowned rows only, so a private bot pass adds nothing a
    // corpus rebuild could pick up.
    if (input.access?.partition.kind !== 'owned') {
      this.triggerCorpusAutoRebuild(stats.created, input.workspaceRoot ?? null);
    }
    return stats;
  }

  /**
   * Re-submit the resolve call while the pass can still afford it.
   *
   * The twin of `CuratorWindowRunner.extractOneWindow`, and deliberately not a
   * shared generic helper: two call sites do not make a pattern, and the two
   * differ in what they do when the budget runs out — the runner reports a
   * `deferred` arm to its caller, this one throws to the caller's own catch.
   */
  private async resolveWithinBudget(
    drafts: readonly ExtractedMemoryDraft[],
    related: readonly { id: string; subject: string | null; content: string }[],
    budget: QueueSlotRetryBudget,
    signal: AbortSignal | undefined,
    options: CuratorCallOptions,
  ): Promise<readonly ResolvedMemoryDraft[]> {
    for (;;) {
      try {
        return await this.llm.resolve(drafts, related, signal, options);
      } catch (error: unknown) {
        if (!isQueueSlotTimeout(error)) throw error;
        if (signal?.aborted) throw error;
        if (!budget.tryConsume()) throw error;
        this.logger.info(
          '[memory-curator] resolve lost its concurrency slot; re-queuing it',
          { retriesSpent: budget.spent },
        );
      }
    }
  }

  /**
   * Fire-and-forget post-curate hook: rebuilds every workspace-scoped corpus
   * so they re-include the freshly-created memories.
   *
   * Must NOT block `running` — failures are logged and swallowed.
   */
  private triggerCorpusAutoRebuild(
    created: number,
    workspaceRoot: string | null,
  ): void {
    if (created <= 0) return;
    if (!workspaceRoot) return;
    if (!this.knowledgeAgent || !this.corpusStore) return;
    const enabled =
      this.workspace?.getConfiguration<boolean>(
        AUTO_REBUILD_SECTION,
        AUTO_REBUILD_KEY,
        true,
      ) ?? true;
    if (!enabled) return;
    let corpora: readonly { readonly name: string }[];
    try {
      corpora = this.corpusStore.list({ workspaceRoot });
    } catch (err: unknown) {
      // degradation-audit: reported - logged at warn here; no corpus is
      // auto-rebuilt on this pass, and the next trigger tries again.
      this.logger.warn('[memory-curator] auto-rebuild corpus listing failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    const now = Date.now();
    for (const c of corpora) {
      const key = `${workspaceRoot}::${c.name}`;
      const state = this.autoRebuildState.get(key);
      if (state && now - state.lastRebuildAt < AUTO_REBUILD_THROTTLE_MS) {
        continue;
      }
      this.autoRebuildState.set(key, { lastRebuildAt: now });
      this.knowledgeAgent.rebuildCorpus(c.name).catch((err: unknown) => {
        this.logger.warn('[memory-curator] auto-rebuild failed for corpus', {
          name: c.name,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  /**
   * Wait for the most recent in-flight curate() invocation to settle.
   * Used by tests and graceful-shutdown flows.
   *
   * Does NOT re-throw: the fire-and-forget path in `start()` already catches
   * and logs errors via `.catch()`, so `this.running` always resolves.
   */
  async drain(): Promise<void> {
    if (this.running) await this.running;
  }

  /** Coarse token estimate ~ 4 chars per token. */
  private estimateTokens(text: string): number {
    return Math.max(1, Math.ceil(text.length / 4));
  }
}
