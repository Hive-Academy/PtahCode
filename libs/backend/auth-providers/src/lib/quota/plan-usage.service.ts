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
import type {
  PlanLimitOwnerSnapshot,
  ProviderAccountUsageStatus,
  QuotaOwnerRef,
  UsageSourceLabel,
} from '@ptah-extension/shared';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { PlanLimitLedgerService } from './plan-limit-ledger.service';
import type {
  PlanCredentialSource,
  PlanSecret,
} from './plan-credential.source';
import {
  credentialOwnerKey,
  normaliseOwnerProviderId,
} from './provider-owner.resolver';
import { snapshotWindowsForStatus } from './plan-snapshot-windows';
import {
  createClaudePlanUsageReader,
  type ClaudePlanUsageProbe,
} from './readers/claude-plan-usage.reader';
import { createClaudeOauthPlanUsageReader } from './readers/claude-oauth-plan-usage.reader';
import {
  createCodexPlanUsageReader,
  type CodexPlanUsageSource,
} from './readers/codex-plan-usage.reader';
import { disposeFallbackRuns } from './readers/fallback-usage.runner';
import { createAntigravityCliUsageReader } from './readers/antigravity-cli-usage.source';
import { createOllamaCloudPlanUsageReader } from './readers/ollama-cloud-plan-usage.reader';
import { createOpenCodeLocalUsageReader } from './readers/opencode-local-usage.reader';
import { createOpenCodeGoPlanUsageReader } from './readers/opencode-go-plan-usage.reader';
import { createGrokSessionUsageReader } from './readers/grok-session-usage.reader';
import { createKimiCodePlanUsageReader } from './readers/kimi-code-plan-usage.reader';
import type { IKimiCodeAuthService } from '../providers/kimi-code/kimi-code-provider.types';
import type {
  PlanOwnerTarget,
  PlanUsageReader,
  PlanUsageReading,
} from './readers/plan-usage-reader.types';

/** Per-owner reading cache lifetime; the same as the Codex account cache. */
export const PLAN_USAGE_CACHE_TTL_MS = 30_000;
/** Maximum number of owner readings retained in the bounded cache. */
export const PLAN_USAGE_MAX_OWNERS = 64;

/** Providers that have an owner but no source reporting its limits. */
const NO_USAGE_SOURCE_PROVIDERS: ReadonlySet<string> = new Set(['grok']);

/** Legacy reader origins; multi-source readers will report their own winner. */
const READER_SOURCE_LABELS: Readonly<Record<string, UsageSourceLabel>> = {
  anthropic: 'session-sdk',
  'openai-codex': 'provider-api',
  'ollama-cloud': 'provider-api',
  antigravity: 'cli-command',
  opencode: 'local-state',
  'opencode-go': 'provider-api',
  'opencode-zen': 'local-state',
  'kimi-code': 'provider-api',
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
}

interface CachedReading {
  readonly reading: PlanUsageReading;
  readonly readAt: number;
  readonly sequence: number;
}

interface Flight {
  readonly key: string;
  readonly ownerKey: string;
  readonly sequence: number;
  readonly promise: Promise<PlanLimitOwnerSnapshot>;
  readonly controller: AbortController;
  /** Callers with a signal still waiting. */
  cancellable: number;
  /** A caller without a signal joined, so the read is never cancelled. */
  pinned: boolean;
  replacement?: Flight;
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
  private readonly claudeOauthFailures = new Map<string, { until: number; rateLimited: boolean; reading?: PlanUsageReading }>();
  /** Proven stored-directory readings, by source: the owner cache never answers for a directory. */
  private readonly claudeUsageDirReadings = new Map<string, { reading: PlanUsageReading; readAt: number }>();

  private recordClaudeUsageDirReading(sourceKey: string, reading: PlanUsageReading): void {
    this.claudeUsageDirReadings.delete(sourceKey);
    this.claudeUsageDirReadings.set(sourceKey, { reading, readAt: this.now() });
    if (this.claudeUsageDirReadings.size > PLAN_USAGE_MAX_OWNERS) {
      const oldest = this.claudeUsageDirReadings.keys().next().value;
      if (oldest !== undefined) this.claudeUsageDirReadings.delete(oldest);
    }
  }

  private recordClaudeOauthFailure(ownerKey: string, retryAfterMs?: number, reading?: PlanUsageReading): void {
    this.claudeOauthFailures.delete(ownerKey);
    this.claudeOauthFailures.set(ownerKey, {
      until: this.now() + (retryAfterMs ?? 60_000),
      rateLimited: retryAfterMs !== undefined,
      ...(reading && { reading }),
    });
    if (this.claudeOauthFailures.size > PLAN_USAGE_MAX_OWNERS) {
      const oldest = this.claudeOauthFailures.keys().next().value;
      if (oldest !== undefined) this.claudeOauthFailures.delete(oldest);
    }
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
    @inject(AUTH_PROVIDERS_TOKENS.SDK_KIMI_CODE_AUTH, { isOptional: true })
    kimiAuth?: Pick<IKimiCodeAuthService, 'resolveRequestCredential' | 'forceRefresh'>,
    /** Test seam; defaults to the local Claude OAuth source. */
    claudeOauthReader: PlanUsageReader = createClaudeOauthPlanUsageReader(logger, now),
  ) {
    const claudeLiveReader = createClaudePlanUsageReader(probe, logger, now);
    this.readers = {
      anthropic: async (request) => {
        const live = await claudeLiveReader(request);
        // A named route falls back too: the OAuth reader reads only that route's own directory.
        if (live.unavailableReason !== 'no-open-session' || request.target.ownerRef.identityKind !== 'account')
          return live;
        const ownerKey = request.target.ownerRef.key;
        // A stored-directory target never has a session: its OAuth answer is the reading, not "no open session".
        const usageDir = request.target.claudeUsageDir;
        const sessionless = !!usageDir;
        // Failures belong to one source: another directory of the same account keeps its own cooldown.
        const failureKey = claudeOauthSourceKey(request.target);
        const proven = sessionless ? this.claudeUsageDirReadings.get(failureKey) : undefined;
        if (proven && !request.refresh && this.now() - proven.readAt < PLAN_USAGE_CACHE_TTL_MS) return proven.reading;
        const failure = this.claudeOauthFailures.get(failureKey);
        if (failure && this.now() < failure.until && (failure.rateLimited || !request.refresh))
          return sessionless && failure.reading ? failure.reading : live;
        try {
          const oauth = await claudeOauthReader(request);
          if (request.signal?.aborted) return live;
          if (oauth.sourceInvalid) {
            // An unverified owner is not cached, and an earlier reading for it is dropped.
            // The cooldown stops a re-read on each snapshot.
            this.cache.delete(ownerKey);
            this.failingSince.delete(ownerKey);
            this.claudeUsageDirReadings.delete(failureKey);
            this.recordClaudeOauthFailure(failureKey, oauth.retryAfterMs, oauth);
            return oauth;
          }
          if (oauth.status === 'available' && oauth.windows.length > 0) {
            this.claudeOauthFailures.delete(failureKey);
            if (sessionless) this.recordClaudeUsageDirReading(failureKey, oauth);
            return oauth;
          }
          // A failed read replaces the source's proven reading: a later snapshot does not hide it.
          this.claudeUsageDirReadings.delete(failureKey);
          this.recordClaudeOauthFailure(failureKey, oauth.retryAfterMs, oauth);
          return sessionless ? oauth : live;
        } catch (error: unknown) {
          if (request.signal?.aborted) return live;
          const failed: PlanUsageReading = { status: 'service-unavailable', statusReason: 'cli-unavailable', windowSetEstablished: false, windows: [] };
          this.claudeUsageDirReadings.delete(failureKey);
          this.recordClaudeOauthFailure(failureKey, undefined, failed);
          logger.warn('[PlanUsage] Claude OAuth source failed', { reason: error instanceof Error ? error.name : 'invalid' });
          return sessionless ? failed : live;
        }
      },
      'openai-codex': createCodexPlanUsageReader(codexUsage, now, undefined, undefined, logger),
      'ollama-cloud': createOllamaCloudPlanUsageReader(logger, now),
      antigravity: createAntigravityCliUsageReader(logger, now),
      opencode: createOpenCodeLocalUsageReader(logger, now),
      'opencode-go': createOpenCodeGoPlanUsageReader(now),
      'opencode-zen': createOpenCodeLocalUsageReader(logger, now),
      ...(kimiAuth && { 'kimi-code': createKimiCodePlanUsageReader(kimiAuth, credentials, now) }),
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
    // Snapshot the internal carrier before awaiting provider work.
    target = {
      ...target,
      ...(target.sessionHandle && {
        sessionHandle: { ...target.sessionHandle },
      }),
      ...(target.claudeRoute && { claudeRoute: { ...target.claudeRoute } }),
      ...(target.claudeUsageDir && { claudeUsageDir: { ...target.claudeUsageDir } }),
    };
    const key = target.ownerRef.key;
    const cached = this.cache.get(key);
    if (
      target.claudeRoute?.kind !== 'named' &&
      // A stored directory proves its own source first; another source's reading never answers for it.
      !target.claudeUsageDir &&
      !options.refresh &&
      cached &&
      !(options.allowCliFallback && cached.reading.status !== 'available') &&
      this.now() - cached.readAt < PLAN_USAGE_CACHE_TTL_MS
    ) {
      this.cacheHits += 1;
      this.logger.debug('[PlanUsage] owner snapshot request', {
        outcome: 'cache-hit', providerId: target.providerId,
        // A cache hit is never a refresh: the condition above excludes it.
        refresh: false,
        hits: this.cacheHits, joins: this.flightJoins, starts: this.flightStarts,
      });
      return Promise.resolve(this.assemble(target.ownerRef, cached.reading));
    }
    const bypass = target.claudeRoute?.kind === 'named' ? 'named-route'
      : target.claudeUsageDir ? 'usage-dir'
      : options.refresh ? 'refresh'
      : !cached ? 'empty'
      : options.allowCliFallback && cached.reading.status !== 'available' ? 'cli-fallback'
      : 'expired';
    const keyForFlight = flightKey(target) + (options.allowCliFallback ? ':cli' : '');
    const antigravity = normaliseOwnerProviderId(target.providerId) === 'antigravity';
    const refreshKey = keyForFlight + ':refresh';
    const active = (antigravity ? this.flights.get(refreshKey) : undefined) ??
      (!(antigravity && options.refresh) ? this.flights.get(keyForFlight) : undefined);
    const joining = active !== undefined;
    if (joining) this.flightJoins += 1;
    else this.flightStarts += 1;
    this.logger.debug('[PlanUsage] owner snapshot request', {
      outcome: joining ? 'flight-join' : 'flight-start', bypass,
      providerId: target.providerId, refresh: options.refresh === true,
      hits: this.cacheHits, joins: this.flightJoins, starts: this.flightStarts,
    });
    const flight =
      active ?? this.startFlight(target, options.refresh === true, options.allowCliFallback === true,
        antigravity && options.refresh ? refreshKey : keyForFlight);
    return this.join(flight, signal);
  }

  /** Cancel pending reads and release all retained owner data. */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const flight of this.flights.values()) flight.controller.abort();
    this.flights.clear();
    this.cache.clear();
    this.failingSince.clear();
    this.claudeUsageDirReadings.clear();
    try {
      await disposeFallbackRuns();
    } catch (_error: unknown) {
      // degradation-audit: optional-capability - shutdown continues after a failed process kill.
    }
  }

  // ------------------------------------------------------- single flight

  private startFlight(target: PlanOwnerTarget, refresh: boolean, allowCliFallback: boolean, key: string): Flight {
    const controller = new AbortController();
    const sequence = ++this.nextReadSequence;
    // Publish the refresh flight before invalidation can notify ledger listeners.
    const startRead = () => this.read(target, refresh, controller.signal, allowCliFallback, sequence);
    const read = refresh && normaliseOwnerProviderId(target.providerId) === 'antigravity'
      ? Promise.resolve().then(startRead)
      : startRead();
    let redirect: Flight['redirect'] = () => undefined;
    const replaced = new Promise<Flight>((resolve) => { redirect = resolve; });
    const flight: Flight = {
      key,
      ownerKey: target.ownerRef.key,
      sequence,
      controller,
      cancellable: 0,
      pinned: false,
      redirect,
      promise: Promise.race([read, replaced])
        .then((result) => 'promise' in result ? result.promise : result)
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
    const noAccountSource = NO_USAGE_SOURCE_PROVIDERS.has(providerId);
    if (!reader && !noAccountSource) {
      return this.settle(owner, statusOnly('provider-unsupported'), sequence);
    }

    let credential: PlanSecret | undefined;
    if (target.credentialRef && providerId !== 'grok' && providerId !== 'kimi-code' && providerId !== 'antigravity') {
      const resolution = await this.credentials.resolve(target.credentialRef);
      if (resolution.kind === 'unavailable') {
        return this.settle(owner, statusOnly(resolution.status), sequence);
      }
      credential = resolution.secret;
      // An Ollama Cloud agent's owner and key are read from its slot at
      // different times (the slot may switch between its own key and the
      // shared sign-in key); if it changed in between, this key bills another
      // account. Only its fingerprint is compared; the key is not kept.
      if (
        providerId === 'ollama-cloud' &&
        owner.identityKind === 'credential' &&
        credentialOwnerKey(providerId, credential.reveal()) !== owner.key
      ) {
        return this.settle(owner, statusOnly('service-unavailable'), sequence);
      }
    }

    let reading: PlanUsageReading;
    try {
      const request = {
        target,
        refresh,
        signal,
        allowCliFallback,
        ...(providerId === 'antigravity' && refresh && {
          onRefreshInvalidated: () => this.invalidateAntigravityReading(owner, sequence),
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
            : reader?.(request) ?? Promise.resolve(statusOnly('no-usage-source')),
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
        reading = await reader?.(request) ?? statusOnly('no-usage-source');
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
      return this.settle(owner, statusOnly('service-unavailable'), sequence);
    }
    // A failure caused by the cancellation itself is not the owner's state.
    if (signal.aborted) throw abortError();
    if (
      (reading.status === 'stale' || (reading.status === 'available' &&
        reading.windowSetEstablished && (reading.windows.length > 0 || providerId === 'grok'))) &&
      !reading.sourceInvalid
    ) {
      reading = {
        ...reading,
        source: reading.source ?? READER_SOURCE_LABELS[providerId],
        readAt: reading.readAt ?? reading.fetchedAt ?? this.now(),
      };
    }
    return this.settle(owner, reading, sequence);
  }

  private invalidateAntigravityReading(owner: QuotaOwnerRef, sequence: number): void {
    const replacement = [...this.flights.values()].find((flight) => flight.sequence === sequence);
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

  /** Apply the cache and stale rules to one reading. */
  private settle(
    owner: QuotaOwnerRef,
    reading: PlanUsageReading,
    sequence: number,
  ): PlanLimitOwnerSnapshot {
    if (this.disposed) throw abortError();
    if (reading.sourceInvalid) return this.assemble(owner, reading);
    const key = owner.key;
    const cached = this.cache.get(key);
    if (cached && cached.sequence > sequence) return this.assemble(owner, cached.reading);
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
        this.ledger.recordWindowEvidence(owner, window, { stale: true });
      }
      return this.assemble(
        owner,
        {
          ...staleFrom,
          status: 'stale',
          ...(reading.statusReason && { statusReason: reading.statusReason }),
          ...(reading.localUsage && { localUsage: reading.localUsage }),
        },
        since,
      );
    }
    this.failingSince.delete(key);
    // No open session says nothing about the owner; the next read retries.
    if (reading.unavailableReason !== 'no-open-session') {
      this.cache.set(key, { reading, readAt: this.now(), sequence });
      this.evictCache();
    }
    if (reading.status === 'available') {
      if (owner.providerId === 'grok' && reading.source === 'provider-api' &&
        reading.credits?.hasCredits === true && reading.requestedAt !== undefined) {
        this.ledger.clearOwnerEvidenceByPattern(owner, 'grok-balance-exhausted', reading.requestedAt);
      }
      if (reading.providerOwnerClear && reading.source === 'provider-api') {
        this.ledger.clearProviderOwnerEvidence(owner, reading.fetchedAt ?? this.now());
      }
      if (reading.providerOwnerEvidence) {
        this.ledger.recordOwnerEvidence(owner, reading.providerOwnerEvidence);
      }
      if (
        owner.providerId === 'grok' && reading.windows.length === 0 &&
        reading.fetchedAt !== undefined &&
        (reading.credits?.hasCredits || reading.statusReason === 'prepaid-balance-unavailable')
      ) {
        this.ledger.removeProviderWindowEvidence(owner, 'other:subscription', reading.fetchedAt);
      }
      for (const window of reading.windows) {
        this.ledger.recordWindowEvidence(owner, window);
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
              (flight) => flight.ownerKey === key,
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
      ),
      ownerEvidence: evidence?.ownerEvidence ?? [],
      ...(evidence?.cooldown && { cooldown: evidence.cooldown }),
      ...(reading.account && { account: reading.account }),
      ...(reading.activity && { activity: reading.activity }),
      ...(reading.localUsage && { localUsage: reading.localUsage }),
      ...(reading.credits && { credits: reading.credits }),
      ...(reading.allowances && { allowances: reading.allowances }),
      ...(reading.individualAllowance && { individualAllowance: reading.individualAllowance }),
      ...(reading.resetCreditsAvailable !== undefined && { resetCreditsAvailable: reading.resetCreditsAvailable }),
      ...(reading.upsellAvailable !== undefined && { upsellAvailable: reading.upsellAvailable }),
      ...(reading.unavailableReason && {
        unavailableReason: reading.unavailableReason,
      }),
      ...(reading.statusReason && { statusReason: reading.statusReason }),
    };
  }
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

/** Share settled windows by owner, but never join a different named source. */
/**
 * The Claude OAuth source of one read. A named route and a stored directory are keyed by their
 * profile, so one directory's cooldown never blocks another directory of the same owner.
 * An ambient read keeps the owner-only key.
 */
function claudeOauthSourceKey(target: PlanOwnerTarget): string {
  const profileId = target.claudeRoute?.kind === 'named' ? target.claudeRoute.profileId : target.claudeUsageDir?.profileId;
  return profileId === undefined ? target.ownerRef.key : JSON.stringify(['claude-dir', target.ownerRef.key, profileId]);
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
      ? JSON.stringify(['usage-dir', target.ownerRef.key, target.claudeUsageDir.profileId])
      : target.ownerRef.key;
}
