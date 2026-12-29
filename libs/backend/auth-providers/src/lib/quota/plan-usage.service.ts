/**
 * PlanUsageService — one `PlanLimitOwnerSnapshot` per quota owner, from the
 * best source for that owner, merged with the ledger's evidence
 * (TASK_2026_596, Component 6; Req 2.2-2.10).
 *
 * ## Dispatch
 *
 * A plain record of reader functions keyed by normalised provider id.
 * Account quota and optional local accounting are read independently.
 *
 * ## Credentials
 *
 * A target names where its secret lives (`credentialRef`), never the secret.
 * It is read through `PlanCredentialSource.resolve` just before the one reader
 * call and handed over as a `PlanSecret`; only the reader's request reveals
 * it. An unavailable credential maps straight to its status. Nothing here
 * stores, logs or returns it (F71). No-source providers never read one.
 *
 * ## Cache, single flight, cancellation
 *
 * - 30 s per owner, keyed by owner key. A changed account or key is a new
 *   owner key, so an old owner's data is never served for a new one (Req 4.3).
 *   The cache keeps at most 64 owners, evicting the least recently read entry
 *   after a write while preserving owners with an in-flight read.
 * - One read per owner at a time; concurrent callers join it. Each caller's
 *   `AbortSignal` ends only that caller's wait. The read itself is cancelled
 *   once every caller that could cancel it has, and no caller without a
 *   signal is waiting.
 * - A `background` caller (lane routing) waits only briefly. An `available`
 *   reading up to `FRESHNESS_MS` old answers it at once while one read
 *   refreshes the entry, and a read it started finishes after it leaves. A
 *   provider command slower than the caller's wait therefore still fills the
 *   cache, instead of being killed and started again on every route.
 *
 * ## Stale rule (Req 2.9)
 *
 * Only a transient failure (a thrown reader, an unparseable response, an
 * unreadable secret store, a source's own stale answer) for the same owner
 * key re-serves that owner's last `available` reading, as `stale` with
 * `staleSince` = the first failure. Its windows keep their original
 * observation time and are given to the ledger with `{stale:true}`, which
 * never lets them clear live evidence. Eligibility and configuration
 * statuses replace the cached reading; they carry only ledger windows with
 * exhaustion evidence, or none for an owner that cannot be on a plan. With no open
 * Claude session the stream-event evidence is returned as is (Req 2.2).
 *
 * One owner's failure never touches another owner's cache or snapshot.
 */
import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  FRESHNESS_MS,
  isClaudeConnectionProviderId,
  normalizeModelPoolWindow,
  type PlanLimitOwnerSnapshot,
  type ProviderAccountUsageStatus,
  type QuotaOwnerRef,
  type UsageSourceLabel,
} from '@ptah-extension/shared';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { PlanLimitLedgerService } from './plan-limit-ledger.service';
import type {
  PlanCredentialSource,
  PlanSecret,
} from './plan-credential.source';
import { antigravityAccountEvidence } from './antigravity-home';
import {
  antigravityCliStoreOwnerKey,
  credentialOwnerKey,
  normaliseOwnerProviderId,
} from './provider-owner.resolver';
import { snapshotWindowsForStatus } from './plan-snapshot-windows';
import {
  createClaudePlanUsageReader,
  type ClaudePlanUsageProbe,
} from './readers/claude-plan-usage.reader';
import {
  createCodexPlanUsageReader,
  type CodexPlanUsageSource,
} from './readers/codex-plan-usage.reader';
import { disposeFallbackRuns } from './readers/fallback-usage.runner';
import {
  createAntigravityCliUsageReader,
  retireAntigravityCliUsage,
} from './readers/antigravity-cli-usage.source';
import { createKimiCliUsageReader } from './readers/kimi-cli-usage.source';
import { createOllamaCloudPlanUsageReader } from './readers/ollama-cloud-plan-usage.reader';
import { createOpenCodeLocalUsageReader } from './readers/opencode-local-usage.reader';
import { createOpenCodeGoPlanUsageReader } from './readers/opencode-go-plan-usage.reader';
import { createGrokSessionUsageReader } from './readers/grok-session-usage.reader';
import {
  createGrokPlanUsageReader,
  disposeGrokPlanUsageRuns,
} from './readers/grok-plan-usage.reader';
import type {
  PlanOwnerTarget,
  PlanUsageReader,
  PlanUsageReading,
} from './readers/plan-usage-reader.types';

/** Per-owner reading cache lifetime; the same as the Codex account cache. */
export const PLAN_USAGE_CACHE_TTL_MS = 30_000;
/** Maximum number of owner readings retained in the bounded cache. */
export const PLAN_USAGE_MAX_OWNERS = 64;

/**
 * Providers whose local reading describes one CLI session, not the account.
 * Such a reading belongs to the session that produced it, so both the settled
 * cache and the in-flight reads of these providers are kept per session.
 */
const SESSION_SCOPED_LOCAL_USAGE: ReadonlySet<string> = new Set(['grok']);

/**
 * The identity of one read: the quota owner, and for a session-scoped
 * provider the CLI session as well. The cache and the flight map both use it,
 * so a reading taken for one session never answers a read of another session
 * or an account-only read, and no such read can join another session's flight.
 *
 * The account-wide scope is `null`, not a word: a CLI session may carry any
 * id, and a word would collide with the session that happens to use it.
 */
function usageScopeKey(target: PlanOwnerTarget): string {
  const ownerKey = target.ownerRef.key;
  if (
    !SESSION_SCOPED_LOCAL_USAGE.has(normaliseOwnerProviderId(target.providerId))
  ) {
    return ownerKey;
  }
  return JSON.stringify([ownerKey, target.cliSessionId ?? null]);
}

/**
 * Drops a local reading that the current target cannot claim. The scope key
 * already keeps each session's reading apart; this is the last gate, so an
 * account-wide read never carries session totals even if a reader supplies
 * them.
 */
function sessionScopedReading<T extends { localUsage?: unknown }>(
  target: PlanOwnerTarget,
  reading: T,
): T {
  if (
    !SESSION_SCOPED_LOCAL_USAGE.has(normaliseOwnerProviderId(target.providerId))
  ) {
    return reading;
  }
  if (reading.localUsage === undefined || target.cliSessionId !== undefined)
    return reading;
  const { localUsage: _unclaimed, ...rest } = reading;
  return rest as T;
}

/** Legacy reader origins; multi-source readers will report their own winner. */
const READER_SOURCE_LABELS: Readonly<Record<string, UsageSourceLabel>> = {
  anthropic: 'session-sdk',
  'openai-codex': 'provider-api',
  'ollama-cloud': 'provider-api',
  grok: 'cli-command',
  antigravity: 'cli-command',
  kimi: 'provider-cli',
  opencode: 'local-state',
  'opencode-go': 'provider-api',
  'opencode-zen': 'local-state',
};

/**
 * The owner cannot be read at all; such a snapshot never has an established
 * window set. Its windows follow `snapshotWindowsForStatus`.
 */
const ELIGIBILITY_STATUSES: ReadonlySet<ProviderAccountUsageStatus> = new Set([
  'unsupported-auth',
  'unsupported-config',
  'provider-unsupported',
  'cli-unavailable',
  'cli-version-unsupported',
  'no-usage-source',
]);

/** The ledger surface the service reads and feeds. */
export type PlanUsageLedger = Pick<
  PlanLimitLedgerService,
  | 'snapshotFor'
  | 'recordWindowEvidence'
  | 'recordOwnerEvidence'
  | 'clearProviderOwnerEvidence'
  | 'clearOwnerEvidenceByPattern'
  | 'removeProviderWindowEvidence'
  | 'removeAntigravityCliWindowEvidence'
>;
/** The credential surface the service reads secrets through. */
export type PlanUsageCredentials = Pick<PlanCredentialSource, 'resolve'>;

export interface PlanUsageRequestOptions {
  /** Skip the 30 s cache (an in-flight read is still joined). */
  readonly refresh?: boolean;
  readonly allowCliFallback?: boolean;
  /** Ends this caller's wait with an `AbortError`. */
  readonly signal?: AbortSignal;
  /**
   * Accept an `available` reading up to `FRESHNESS_MS` old while a read
   * refreshes it, and let the read outlive this caller's wait. Ignored with
   * `refresh`.
   */
  readonly background?: boolean;
}

interface CachedReading {
  readonly reading: PlanUsageReading;
  readonly readAt: number;
  readonly sequence: number;
  /** The latest read that completed without replacing this entry: it may be out of date. */
  supersededBy?: number;
}

interface Flight {
  readonly key: string;
  readonly ownerKey: string;
  /** The cache identity this read settles into; see `usageScopeKey`. */
  readonly scopeKey: string;
  readonly sequence: number;
  readonly promise: Promise<PlanLimitOwnerSnapshot>;
  readonly controller: AbortController;
  /** Callers with a signal still waiting. */
  cancellable: number;
  /** A caller without a signal, or a `background` one, joined: never cancelled. */
  pinned: boolean;
  replacement?: Flight;
  /** The latest read of this scope that failed while this older one still ran. */
  supersededBy?: number;
  readonly redirect: (replacement: Flight) => void;
}

@injectable()
export class PlanUsageService {
  private disposed = false;
  private readonly readers: Readonly<Record<string, PlanUsageReader>>;
  private readonly localReaders: Readonly<Record<string, PlanUsageReader>>;
  private readonly cache = new Map<string, CachedReading>();
  private nextReadSequence = 0;
  private readonly failingSince = new Map<string, number>();
  private readonly flights = new Map<string, Flight>();
  private cacheHits = 0;
  private flightJoins = 0;
  private flightStarts = 0;
  private readonly claudeProbeCache = new Map<
    string,
    {
      reading: PlanUsageReading;
      until: number;
      consecutiveFailures: number;
      seq: number;
    }
  >();
  private nextClaudeProbeSequence = 0;

  /** A stale, slower probe never clobbers a newer one's entry for the same key. */
  private rememberClaudeProbe(
    key: string,
    reading: PlanUsageReading,
    consecutiveFailures: number,
    seq: number,
  ): PlanUsageReading {
    const current = this.claudeProbeCache.get(key);
    const { retryAfter: _retryAfter, ...probe } = reading;
    if (current && current.seq > seq) return probe;
    const ttl =
      consecutiveFailures === 0
        ? PLAN_USAGE_CACHE_TTL_MS
        : Math.min(
            300_000,
            PLAN_USAGE_CACHE_TTL_MS * 2 ** (consecutiveFailures - 1),
          );
    const until = this.now() + ttl;
    const result =
      consecutiveFailures > 0 &&
      isTransientFailure(probe) &&
      !probe.sourceInvalid &&
      CLAUDE_RETRY_REASONS.has(probe.statusReason ?? '')
        ? { ...probe, retryAfter: until }
        : probe;
    this.claudeProbeCache.delete(key);
    this.claudeProbeCache.set(key, {
      reading: result,
      until,
      consecutiveFailures,
      seq,
    });
    if (this.claudeProbeCache.size > PLAN_USAGE_MAX_OWNERS) {
      const oldest = this.claudeProbeCache.keys().next().value;
      if (oldest !== undefined) this.claudeProbeCache.delete(oldest);
    }
    return result;
  }

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER)
    private readonly ledger: PlanUsageLedger,
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_CREDENTIAL_SOURCE)
    private readonly credentials: PlanUsageCredentials,
    @inject(SDK_TOKENS.SDK_SESSION_QUOTA_PROBE)
    probe: ClaudePlanUsageProbe,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE)
    codexUsage: CodexPlanUsageSource,
    /** Test seam; the DI factory leaves the default. */
    private readonly now: () => number = Date.now,
    claudeCliReader?: PlanUsageReader,
  ) {
    const claudeLiveReader = createClaudePlanUsageReader(probe, logger, now);
    this.readers = {
      anthropic: async (request) => {
        const live = await claudeLiveReader(request);
        if (
          !claudeCliReader ||
          live.unavailableReason !== 'no-open-session' ||
          request.target.ownerRef.identityKind !== 'account' ||
          request.signal?.aborted
        ) {
          return live;
        }

        const { target } = request;
        const key = claudeProbeSourceKey(target);
        const memo = this.claudeProbeCache.get(key);
        if (memo && this.now() < memo.until) {
          if (memo.consecutiveFailures > 0) {
            return target.claudeUsageDir
              ? memo.reading
              : withProbeRetry(live, memo.reading);
          }
          if (!request.refresh) return memo.reading;
        }

        const probeSeq = ++this.nextClaudeProbeSequence;
        let reading: PlanUsageReading;
        try {
          reading = await claudeCliReader(request);
        } catch (error: unknown) {
          if (request.signal?.aborted) return live;
          logger.warn('[PlanUsage] Claude usage probe failed', {
            reason: errorKind(error),
          });
          reading = {
            ...statusOnly('service-unavailable'),
            statusReason: 'cli-unavailable',
            source: 'provider-cli',
          };
        }
        if (request.signal?.aborted) return live;
        if (reading.status === 'available' && reading.windows.length > 0) {
          return this.rememberClaudeProbe(key, reading, 0, probeSeq);
        }

        // Re-read the current entry: a concurrent, newer probe may have written
        // since `memo` was captured, and its failure count is the right baseline.
        const latest = this.claudeProbeCache.get(key);
        reading = this.rememberClaudeProbe(
          key,
          reading,
          (latest?.consecutiveFailures ?? 0) + 1,
          probeSeq,
        );
        if (
          reading.sourceInvalid &&
          this.cache.get(target.ownerRef.key)?.reading.source === 'provider-cli'
        ) {
          this.cache.delete(target.ownerRef.key);
          this.failingSince.delete(target.ownerRef.key);
        }
        return reading.sourceInvalid || target.claudeUsageDir
          ? reading
          : withProbeRetry(live, reading);
      },
      'openai-codex': createCodexPlanUsageReader(
        codexUsage,
        now,
        undefined,
        logger,
      ),
      'ollama-cloud': createOllamaCloudPlanUsageReader(logger, now),
      antigravity: createAntigravityCliUsageReader(logger, now),
      grok: createGrokPlanUsageReader(logger, now),
      kimi: createKimiCliUsageReader(logger, now),
      opencode: createOpenCodeLocalUsageReader(logger, now),
      'opencode-go': createOpenCodeGoPlanUsageReader(now),
      'opencode-zen': createOpenCodeLocalUsageReader(logger, now),
    };
    this.localReaders = {
      'opencode-go': createOpenCodeLocalUsageReader(logger, now),
      grok: createGrokSessionUsageReader(logger, now),
    };
  }

  /**
   * The owner's snapshot. Never rejects, except with an `AbortError` when
   * the caller's signal fires first.
   */
  getOwnerSnapshot(
    target: PlanOwnerTarget,
    options: PlanUsageRequestOptions = {},
  ): Promise<PlanLimitOwnerSnapshot> {
    const { signal } = options;
    if (signal?.aborted || this.disposed) return Promise.reject(abortError());
    // Check both identities before joining a flight or returning cached plan data.
    const providerId = normaliseOwnerProviderId(target.providerId);
    const owner = target.ownerRef;
    if (
      providerId === 'codex-api' ||
      owner.providerId === 'codex-api' ||
      (providerId === 'openai-codex' &&
        (owner.providerId !== providerId || owner.identityKind !== 'account'))
    ) {
      return Promise.resolve({
        owner,
        status: 'unsupported-auth',
        windows: [],
        ownerEvidence: [],
        windowSetEstablished: false,
      });
    }
    // Snapshot the internal carrier before awaiting provider work.
    target = {
      ...target,
      ...(target.sessionHandle && {
        sessionHandle: { ...target.sessionHandle },
      }),
      ...(target.claudeRoute && { claudeRoute: { ...target.claudeRoute } }),
      ...(target.claudeUsageDir && {
        claudeUsageDir: { ...target.claudeUsageDir },
      }),
    };
    const antigravity =
      normaliseOwnerProviderId(target.providerId) === 'antigravity';
    if (
      antigravity &&
      (owner.providerId !== 'antigravity' ||
        owner.identityKind !== 'cli-store' ||
        owner.key !== antigravityCliStoreOwnerKey())
    )
      return Promise.resolve({
        owner,
        status: 'service-unavailable',
        statusReason: 'account-unverified',
        windows: [],
        ownerEvidence: [],
        windowSetEstablished: false,
      });
    const key = usageScopeKey(target);
    const antigravityEvidenceMissing =
      antigravity && antigravityAccountEvidence() !== 'present';
    if (antigravityEvidenceMissing) {
      retireAntigravityCliUsage(owner.key);
      this.cache.delete(key);
      this.failingSince.delete(key);
      this.ledger.removeAntigravityCliWindowEvidence(owner);
      const flight = this.startFlight(
        target,
        true,
        false,
        flightKey(target) + ':signed-out',
        true,
      );
      this.invalidateAntigravityReading(owner, flight.sequence);
      return this.join(flight, signal);
    }
    const cached = this.cache.get(key);
    if (
      target.claudeRoute?.kind !== 'named' &&
      // A stored directory proves its own source first; another source's reading never answers for it.
      !target.claudeUsageDir &&
      !options.refresh &&
      cached &&
      !antigravityEvidenceMissing &&
      !(
        isClaudeConnectionProviderId(target.providerId) &&
        cached.reading.source === 'provider-cli'
      ) &&
      !(options.allowCliFallback && cached.reading.status !== 'available') &&
      this.servesCached(cached, options)
    ) {
      if (
        options.background &&
        this.now() - cached.readAt >= PLAN_USAGE_CACHE_TTL_MS
      )
        this.refreshInBackground(target, options);
      this.cacheHits += 1;
      this.logger.debug('[PlanUsage] owner snapshot request', {
        outcome: 'cache-hit',
        providerId: target.providerId,
        // A cache hit is never a refresh: the condition above excludes it.
        refresh: false,
        hits: this.cacheHits,
        joins: this.flightJoins,
        starts: this.flightStarts,
      });
      return Promise.resolve(
        this.assemble(
          target.ownerRef,
          sessionScopedReading(target, cached.reading),
        ),
      );
    }
    const bypass =
      target.claudeRoute?.kind === 'named'
        ? 'named-route'
        : target.claudeUsageDir
          ? 'usage-dir'
          : options.refresh
            ? 'refresh'
            : !cached
              ? 'empty'
              : antigravityEvidenceMissing
                ? 'evidence-absent'
                : options.allowCliFallback &&
                    cached.reading.status !== 'available'
                  ? 'cli-fallback'
                  : 'expired';
    const keyForFlight =
      flightKey(target) + (options.allowCliFallback ? ':cli' : '');
    const refreshKey = keyForFlight + ':refresh';
    const active =
      (antigravity ? this.flights.get(refreshKey) : undefined) ??
      (!(antigravity && options.refresh)
        ? this.flights.get(keyForFlight)
        : undefined);
    const joining = active !== undefined;
    if (joining) this.flightJoins += 1;
    else this.flightStarts += 1;
    this.logger.debug('[PlanUsage] owner snapshot request', {
      outcome: joining ? 'flight-join' : 'flight-start',
      bypass,
      providerId: target.providerId,
      refresh: options.refresh === true,
      hits: this.cacheHits,
      joins: this.flightJoins,
      starts: this.flightStarts,
    });
    const flight =
      active ??
      this.startFlight(
        target,
        options.refresh === true,
        options.allowCliFallback === true,
        antigravity && options.refresh ? refreshKey : keyForFlight,
      );
    if (options.background && !options.refresh) flight.pinned = true;
    const snapshot = this.join(flight, signal);
    return options.background
      ? snapshot.then((value) => this.withDoubt(flight, value))
      : snapshot;
  }

  /** Routing must not read confirmed room from a read that a newer failure put in doubt. */
  private withDoubt(
    flight: Flight,
    snapshot: PlanLimitOwnerSnapshot,
  ): PlanLimitOwnerSnapshot {
    let last = flight;
    while (last.replacement) last = last.replacement;
    return last.supersededBy !== undefined && snapshot.status === 'available'
      ? { ...snapshot, status: 'stale' }
      : snapshot;
  }

  /** Routing (`background`) trusts only a reading no later read has put in doubt. */
  private servesCached(
    cached: CachedReading,
    options: PlanUsageRequestOptions,
  ): boolean {
    if (!options.background || cached.reading.status !== 'available')
      return this.now() - cached.readAt < PLAN_USAGE_CACHE_TTL_MS;
    if (cached.supersededBy !== undefined) return false;
    // The provider's read time: a reader may return a reading it saved earlier.
    const readAt =
      cached.reading.readAt ?? cached.reading.fetchedAt ?? cached.readAt;
    return this.now() - readAt <= FRESHNESS_MS;
  }

  /** One pinned read for the entry a `background` caller was just served. */
  private refreshInBackground(
    target: PlanOwnerTarget,
    options: PlanUsageRequestOptions,
  ): void {
    const key = flightKey(target) + (options.allowCliFallback ? ':cli' : '');
    const flight =
      this.flights.get(key) ??
      this.startFlight(target, false, options.allowCliFallback === true, key);
    flight.pinned = true;
    void flight.promise.catch((error: unknown) => {
      this.logger.debug('[PlanUsage] background read failed', {
        providerId: target.providerId,
        reason: errorKind(error),
      });
    });
  }

  /** Cancel pending reads and release all retained owner data. */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const flight of this.flights.values()) flight.controller.abort();
    this.flights.clear();
    this.cache.clear();
    this.failingSince.clear();
    this.claudeProbeCache.clear();
    try {
      await disposeFallbackRuns();
    } catch (_error: unknown) {
      // degradation-audit: optional-capability - shutdown continues after a failed process kill.
    }
    try {
      await disposeGrokPlanUsageRuns();
    } catch (_error: unknown) {
      // degradation-audit: optional-capability - shutdown continues after a failed process kill.
    }
  }

  // ------------------------------------------------------- single flight

  private startFlight(
    target: PlanOwnerTarget,
    refresh: boolean,
    allowCliFallback: boolean,
    key: string,
    signedOut = false,
  ): Flight {
    const controller = new AbortController();
    const sequence = ++this.nextReadSequence;
    // Publish the refresh flight before invalidation can notify ledger listeners.
    const startRead = () =>
      signedOut ||
      (normaliseOwnerProviderId(target.providerId) === 'antigravity' &&
        antigravityAccountEvidence() !== 'present')
        ? Promise.resolve(
            this.settle(
              target,
              {
                status: 'no-usage-source',
                statusReason: 'cli-not-signed-in',
                windows: [],
                windowSetEstablished: false,
              },
              sequence,
            ),
          )
        : this.read(
            target,
            refresh,
            controller.signal,
            allowCliFallback,
            sequence,
          );
    const read =
      refresh && normaliseOwnerProviderId(target.providerId) === 'antigravity'
        ? Promise.resolve().then(startRead)
        : startRead();
    let redirect: Flight['redirect'] = () => undefined;
    const replaced = new Promise<Flight>((resolve) => {
      redirect = resolve;
    });
    const flight: Flight = {
      key,
      ownerKey: target.ownerRef.key,
      scopeKey: usageScopeKey(target),
      sequence,
      controller,
      cancellable: 0,
      pinned: false,
      redirect,
      promise: Promise.race([read, replaced])
        .then((result) => ('promise' in result ? result.promise : result))
        .finally(() => this.release(flight)),
    };
    this.flights.set(flight.key, flight);
    return flight;
  }

  /** Forget a settled or cancelled flight; a newer one for the owner stays. */
  private release(flight: Flight): void {
    if (this.flights.get(flight.key) === flight)
      this.flights.delete(flight.key);
    this.evictCache();
  }

  private join(
    flight: Flight,
    signal: AbortSignal | undefined,
  ): Promise<PlanLimitOwnerSnapshot> {
    if (!signal) {
      flight.pinned = true;
      return flight.promise;
    }
    flight.cancellable += 1;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (settle: () => void) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        settle();
      };
      const onAbort = () =>
        finish(() => {
          let active = flight;
          while (active.replacement) active = active.replacement;
          active.cancellable -= 1;
          if (active.cancellable === 0 && !active.pinned) {
            // A caller arriving now starts a fresh read, not this doomed one.
            this.release(active);
            active.controller.abort();
          }
          reject(abortError());
        });
      signal.addEventListener('abort', onAbort, { once: true });
      flight.promise.then(
        (snapshot) => finish(() => resolve(snapshot)),
        (error: unknown) => finish(() => reject(error)),
      );
    });
  }

  // ---------------------------------------------------------------- reads

  private async read(
    target: PlanOwnerTarget,
    refresh: boolean,
    signal: AbortSignal,
    allowCliFallback: boolean,
    sequence: number,
  ): Promise<PlanLimitOwnerSnapshot> {
    const owner = target.ownerRef;
    const providerId = normaliseOwnerProviderId(target.providerId);
    const reader = this.readers[providerId];
    if (!reader) {
      return this.settle(target, statusOnly('provider-unsupported'), sequence);
    }

    let credential: PlanSecret | undefined;
    if (
      target.credentialRef &&
      providerId !== 'grok' &&
      providerId !== 'antigravity'
    ) {
      const resolution = await this.credentials.resolve(target.credentialRef);
      if (resolution.kind === 'unavailable') {
        return this.settle(target, statusOnly(resolution.status), sequence);
      }
      credential = resolution.secret;
      // An Ollama Cloud owner is the fingerprint of the key that gets billed,
      // and the owner and the key are read from the slot at different times:
      // the slot may switch between its own key and the shared sign-in key, or
      // an empty slot may gain a key after discovery named a keyless owner.
      // Either way this key answers for another owner, so the read stops and
      // the next discovery pass names the owner the key belongs to. Only the
      // fingerprint is compared; the key is not kept.
      if (
        providerId === 'ollama-cloud' &&
        credentialOwnerKey(providerId, credential.reveal()) !== owner.key
      ) {
        return this.settle(target, statusOnly('service-unavailable'), sequence);
      }
    }

    let reading: PlanUsageReading;
    try {
      const request = {
        target,
        refresh,
        signal,
        allowCliFallback,
        ...(providerId === 'antigravity' && {
          onRefreshInvalidated: () =>
            this.invalidateAntigravityReading(owner, sequence),
        }),
        ...(credential && { credential }),
      };
      const localReader = this.localReaders[providerId];
      if (localReader) {
        const [account, local] = await Promise.allSettled([
          providerId === 'grok' && owner.identityKind === 'credential'
            ? Promise.resolve({
                ...statusOnly('no-usage-source'),
                statusReason: 'api-key-no-subscription-quota' as const,
              })
            : (reader?.(request) ??
              Promise.resolve(statusOnly('no-usage-source'))),
          providerId === 'grok' && !target.cliSessionId
            ? Promise.resolve(statusOnly('no-usage-source'))
            : localReader(request),
        ]);
        reading = mergeLocalUsage(
          account.status === 'fulfilled'
            ? account.value
            : statusOnly('service-unavailable'),
          local.status === 'fulfilled'
            ? local.value
            : statusOnly('service-unavailable'),
          providerId === 'grok' && owner.identityKind === 'credential',
        );
        if (
          providerId === 'grok' &&
          !target.cliSessionId &&
          reading.status === 'no-usage-source'
        ) {
          reading = { ...reading, unavailableReason: 'no-open-session' };
        }
      } else {
        reading = (await reader?.(request)) ?? statusOnly('no-usage-source');
      }
      if (providerId === 'opencode' || providerId === 'opencode-zen') {
        reading = {
          ...reading,
          status: 'no-usage-source',
          windowSetEstablished: false,
          windows: [],
        };
      }
    } catch (error: unknown) {
      if (signal.aborted) throw abortError();
      // The error text may quote a response body; only its kind is kept.
      this.logger.debug('[PlanUsage] reader failed', {
        providerId,
        reason: errorKind(error),
      });
      return this.settle(target, statusOnly('service-unavailable'), sequence);
    }
    // A failure caused by the cancellation itself is not the owner's state.
    if (signal.aborted) throw abortError();
    if (
      (reading.status === 'stale' ||
        (reading.status === 'available' &&
          reading.windowSetEstablished &&
          (reading.windows.length > 0 || providerId === 'grok'))) &&
      !reading.sourceInvalid
    ) {
      reading = {
        ...reading,
        source: reading.source ?? READER_SOURCE_LABELS[providerId],
        readAt: reading.readAt ?? reading.fetchedAt ?? this.now(),
      };
    }
    return this.settle(target, reading, sequence);
  }

  private invalidateAntigravityReading(
    owner: QuotaOwnerRef,
    sequence: number,
  ): void {
    const replacement = [...this.flights.values()].find(
      (flight) => flight.sequence === sequence,
    );
    if (!replacement) return;
    this.cache.delete(owner.key);
    this.failingSince.delete(owner.key);
    for (const flight of this.flights.values()) {
      if (flight.ownerKey === owner.key && flight.sequence < sequence) {
        this.flights.delete(flight.key);
        flight.replacement = replacement;
        flight.redirect(replacement);
        replacement.cancellable += flight.cancellable;
        replacement.pinned ||= flight.pinned;
        flight.controller.abort();
      }
    }
    this.ledger.removeAntigravityCliWindowEvidence(owner);
  }

  /**
   * Apply the cache and stale rules to one reading. The entry is kept under
   * the target's own scope key, so a session-scoped reading never settles
   * where another session or an account-only read would find it.
   */
  private settle(
    target: PlanOwnerTarget,
    reading: PlanUsageReading,
    sequence: number,
  ): PlanLimitOwnerSnapshot {
    if (this.disposed) throw abortError();
    const owner = target.ownerRef;
    const key = usageScopeKey(target);
    if (
      normaliseOwnerProviderId(target.providerId) === 'antigravity' &&
      antigravityAccountEvidence() !== 'present'
    ) {
      retireAntigravityCliUsage(owner.key);
      this.cache.delete(key);
      this.failingSince.delete(key);
      this.ledger.removeAntigravityCliWindowEvidence(owner);
      reading = {
        status: 'no-usage-source',
        statusReason: 'cli-not-signed-in',
        windows: [],
        windowSetEstablished: false,
      };
    }
    const cached = this.cache.get(key);
    // A successful read replaces the entry below; every other outcome leaves it marked.
    if (cached && cached.sequence < sequence) cached.supersededBy = sequence;
    // An older read may still succeed later, also when nothing is saved yet. With
    // a newer entry saved, those reads answer with that entry instead.
    const outdated = cached !== undefined && cached.sequence > sequence;
    let supersededBy: number | undefined;
    for (const flight of this.flights.values()) {
      if (flight.scopeKey !== key) continue;
      if (flight.sequence < sequence && !outdated)
        flight.supersededBy = Math.max(flight.supersededBy ?? 0, sequence);
      else if (flight.sequence === sequence) supersededBy = flight.supersededBy;
    }
    if (reading.sourceInvalid) return this.assemble(owner, reading);
    if (cached && cached.sequence > sequence)
      return this.assemble(owner, cached.reading);
    if (isTransientFailure(reading)) {
      const since = this.failingSince.get(key) ?? this.now();
      const staleFrom =
        reading.status === 'stale'
          ? reading
          : cached?.reading.status === 'available'
            ? cached.reading
            : undefined;
      if (!staleFrom) return this.assemble(owner, reading);
      if (this.cache.has(key)) this.failingSince.set(key, since);
      for (const window of staleFrom.windows) {
        this.ledger.recordWindowEvidence(
          owner,
          normalizeModelPoolWindow(owner.providerId, window),
          { stale: true },
        );
      }
      return this.assemble(
        owner,
        {
          ...staleFrom,
          status: 'stale',
          ...(reading.statusReason && { statusReason: reading.statusReason }),
          ...(reading.retryAfter !== undefined && {
            retryAfter: reading.retryAfter,
          }),
          ...(reading.localUsage && { localUsage: reading.localUsage }),
        },
        since,
      );
    }
    this.failingSince.delete(key);
    if (
      normaliseOwnerProviderId(target.providerId) === 'antigravity' &&
      reading.status === 'no-usage-source'
    ) {
      this.ledger.removeAntigravityCliWindowEvidence(owner);
    }
    // Missing sessions and sign-ins may return before the cache TTL expires.
    if (
      reading.unavailableReason !== 'no-open-session' &&
      !(
        normaliseOwnerProviderId(target.providerId) === 'antigravity' &&
        reading.statusReason === 'cli-not-signed-in'
      )
    ) {
      this.cache.set(key, {
        reading,
        readAt: this.now(),
        sequence,
        ...(supersededBy !== undefined && { supersededBy }),
      });
      // Older reads now answer with this entry, so its success puts none in doubt.
      for (const flight of this.flights.values()) {
        if (flight.scopeKey === key && flight.supersededBy === sequence)
          flight.supersededBy = undefined;
      }
      this.evictCache();
    }
    if (reading.status === 'available') {
      if (
        owner.providerId === 'grok' &&
        reading.source === 'provider-api' &&
        reading.credits?.hasCredits === true &&
        reading.requestedAt !== undefined
      ) {
        this.ledger.clearOwnerEvidenceByPattern(
          owner,
          'grok-balance-exhausted',
          reading.requestedAt,
        );
      }
      if (reading.providerOwnerClear && reading.source === 'provider-api') {
        this.ledger.clearProviderOwnerEvidence(
          owner,
          reading.fetchedAt ?? this.now(),
        );
      }
      if (reading.providerOwnerEvidence) {
        this.ledger.recordOwnerEvidence(owner, reading.providerOwnerEvidence);
      }
      if (
        owner.providerId === 'grok' &&
        reading.windows.length === 0 &&
        reading.fetchedAt !== undefined &&
        (reading.credits?.hasCredits ||
          reading.statusReason === 'prepaid-balance-unavailable')
      ) {
        this.ledger.removeProviderWindowEvidence(
          owner,
          'other:subscription',
          reading.fetchedAt,
        );
      }
      // A complete Kimi table can collapse its code quota into the monthly row.
      if (
        owner.providerId === 'kimi' &&
        reading.source === 'provider-cli' &&
        reading.windowSetEstablished &&
        reading.fetchedAt !== undefined &&
        reading.windows.some((window) => window.key === 'monthly') &&
        !reading.windows.some((window) => window.key === 'other:monthCode')
      ) {
        this.ledger.removeProviderWindowEvidence(
          owner,
          'other:monthCode',
          reading.fetchedAt,
        );
      }
      for (const window of reading.windows) {
        this.ledger.recordWindowEvidence(
          owner,
          normalizeModelPoolWindow(owner.providerId, window),
        );
      }
    }
    return this.assemble(owner, reading);
  }

  /** Evict least-recently-read settled owners; active reads retain their data. */
  private evictCache(): void {
    while (this.cache.size > PLAN_USAGE_MAX_OWNERS) {
      const eviction = [...this.cache.entries()]
        .filter(
          ([key]) =>
            ![...this.flights.values()].some(
              (flight) => flight.scopeKey === key,
            ),
        )
        .sort(([, left], [, right]) => left.readAt - right.readAt)[0];
      if (!eviction) return;
      const [key] = eviction;
      this.cache.delete(key);
      this.failingSince.delete(key);
    }
  }

  /**
   * The snapshot: the reading's status and metadata, and the ledger's merged
   * windows (the reading's own, recorded above, plus stream, error and proxy
   * evidence), owner evidence and cooldown.
   */
  private assemble(
    owner: QuotaOwnerRef,
    reading: PlanUsageReading,
    staleSince?: number,
  ): PlanLimitOwnerSnapshot {
    const evidence = this.ledger.snapshotFor(owner.key);
    const ineligible = ELIGIBILITY_STATUSES.has(reading.status);
    return {
      owner,
      status: reading.status,
      ...(reading.fetchedAt !== undefined && { fetchedAt: reading.fetchedAt }),
      ...(reading.source && { source: reading.source }),
      ...(reading.readAt !== undefined && { readAt: reading.readAt }),
      ...(staleSince !== undefined && { staleSince }),
      windowSetEstablished: !ineligible && reading.windowSetEstablished,
      windows: snapshotWindowsForStatus(
        reading.status,
        evidence?.windows ?? [],
      ).map((window) => normalizeModelPoolWindow(owner.providerId, window)),
      ownerEvidence: evidence?.ownerEvidence ?? [],
      ...(evidence?.cooldown && { cooldown: evidence.cooldown }),
      ...(reading.account && { account: reading.account }),
      ...(reading.activity && { activity: reading.activity }),
      ...(reading.localUsage && { localUsage: reading.localUsage }),
      ...(reading.credits && { credits: reading.credits }),
      ...(reading.allowances && { allowances: reading.allowances }),
      ...(reading.individualAllowance && {
        individualAllowance: reading.individualAllowance,
      }),
      ...(reading.resetCreditsAvailable !== undefined && {
        resetCreditsAvailable: reading.resetCreditsAvailable,
      }),
      ...(reading.upsellAvailable !== undefined && {
        upsellAvailable: reading.upsellAvailable,
      }),
      ...(reading.unavailableReason && {
        unavailableReason: reading.unavailableReason,
      }),
      ...(reading.statusReason && { statusReason: reading.statusReason }),
      ...(reading.retryAfter !== undefined && {
        retryAfter: reading.retryAfter,
      }),
    };
  }
}

// Only advertise retryAfter together with a reason PlanLimitsStore.inBackoff
// schedules. Other Claude failures keep their cooldown local to the probe cache.
const CLAUDE_RETRY_REASONS: ReadonlySet<string> = new Set([
  'cli-backoff',
  'cli-timeout',
  'cli-unavailable',
  'cli-exit-error',
  'cli-not-signed-in',
]);

function withProbeRetry(
  live: PlanUsageReading,
  probe: PlanUsageReading,
): PlanUsageReading {
  return probe.retryAfter === undefined
    ? live
    : {
        ...live,
        statusReason: probe.statusReason,
        retryAfter: probe.retryAfter,
      };
}

/**
 * A read that failed for a reason that may pass on its own: a source's own
 * stale answer, or `service-unavailable` other than "no open session".
 */
function isTransientFailure(reading: PlanUsageReading): boolean {
  if (reading.status === 'stale') return true;
  return (
    reading.status === 'service-unavailable' &&
    reading.unavailableReason !== 'no-open-session'
  );
}

/** Keep account windows and local accounting independent. */
function mergeLocalUsage(
  account: PlanUsageReading,
  local: PlanUsageReading,
  localOnly: boolean,
): PlanUsageReading {
  if (!local.localUsage) return account;
  return {
    ...account,
    status: localOnly ? 'available' : account.status,
    fetchedAt: account.fetchedAt ?? local.fetchedAt,
    localUsage: local.localUsage,
  };
}

function statusOnly(status: ProviderAccountUsageStatus): PlanUsageReading {
  return { status, windowSetEstablished: false, windows: [] };
}

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Scope an idle probe to the login directory and current named route revision. */
function claudeProbeSourceKey(target: PlanOwnerTarget): string {
  const route = target.claudeRoute;
  const dir = target.claudeUsageDir;
  if (route?.kind === 'named') {
    return JSON.stringify([
      target.ownerRef.key,
      route.profileId,
      route.canonicalConfigDir,
      route.routeFingerprint,
      route.routeRevision,
      route.authEpoch,
      dir?.profileId,
      dir?.canonicalConfigDir,
    ]);
  }
  return dir
    ? JSON.stringify([
        target.ownerRef.key,
        dir.profileId,
        dir.canonicalConfigDir,
      ])
    : JSON.stringify([target.ownerRef.key, process.env['CLAUDE_CONFIG_DIR']]);
}

function flightKey(target: PlanOwnerTarget): string {
  const route = target.claudeRoute;
  return route?.kind === 'named'
    ? JSON.stringify([
        target.ownerRef.key,
        route.routeFingerprint,
        route.routeRevision,
        route.authEpoch,
        route.runId,
        target.sessionHandle?.sessionId,
      ])
    : target.claudeUsageDir
      ? JSON.stringify(['usage-dir', claudeProbeSourceKey(target)])
      : usageScopeKey(target);
}
