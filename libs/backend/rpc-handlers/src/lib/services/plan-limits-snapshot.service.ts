/**
 * PlanLimitsSnapshotService — assembles the `PlanLimitsSnapshot` that both
 * `provider:getPlanLimits` and the `planLimits:changed` push carry
 * (TASK_2026_596, Component 12; Decision 7).
 *
 * ## Owners
 *
 * `PlanLimitOwnerDiscoveryService.discoverTargets` names the owners. Each
 * entry is either:
 * - `read` — read through `PlanUsageService.getOwnerSnapshot(target)`, every
 *   owner in parallel, each under its provider's `limitLookupDeadlineMs`
 *   (3 s, or 12 s for stored Claude accounts and Codex and Antigravity cold
 *   starts). A read that misses
 *   it is cancelled and the owner is still
 *   listed, as `service-unavailable` with the ledger's evidence;
 * - `known` — the snapshot is already complete and is passed through
 *   unchanged. It is never read.
 *
 * Discovery and all parallel owner reads share one 24-second ceiling. Slow
 * owners still appear with ledger evidence when that ceiling expires.
 *
 * The single-owner lookup behind `provider:getAccountUsage`
 * (`ownerSnapshotForProvider`) is the exception: it reads without that
 * deadline, so the reader's own time limit applies.
 *
 * ## The push uses the last request
 *
 * The push has no caller, so it repeats the scope of the most recent
 * `provider:getPlanLimits` call (provider, sessions, owner keys) without a
 * refresh. A push therefore lists the same owners the view last asked for and
 * can replace the view's snapshot as a whole.
 *
 * ## No secret crosses this boundary (F71)
 *
 * A read target names where its credential lives; the target itself is never
 * placed in the result. Only owner snapshots (hashed owner key, generic label)
 * and session owner keys are returned. A failed read is logged with its error
 * name only, never its message, which may quote a response body or a path.
 */
import { inject, injectable } from 'tsyringe';
import { createHash } from 'node:crypto';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  type ProviderOwnerResolver,
  type PlanLimitLedgerService,
  type PlanOwnerTarget,
  type PlanUsageService,
} from '@ptah-extension/auth-providers';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type DiscoveredPlanOwner,
  type PlanLimitOwnerDiscoveryService,
  type PlanOwnerDiscoveryRequest,
  type SelectedProviderDiscovery,
} from '@ptah-extension/cli-agent-runtime';
import {
  limitLookupDeadlineMs,
  SLOW_LIMIT_LOOKUP_DEADLINE_MS,
  type PlanLimitOwnerSnapshot,
  type PlanLimitSessionOwner,
  type PlanLimitsSnapshot,
  type ProviderSessionProfileId,
  type QuotaOwnerRef,
  type SessionRuntimeIdentity,
} from '@ptah-extension/shared';

/** The scope of one snapshot: what the view asked for. */
export interface PlanLimitsSnapshotRequest {
  readonly providerId?: string;
  readonly sessionIds?: readonly string[];
  readonly ownerKeys?: readonly string[];
  readonly refresh?: boolean;
}

export type PlanLimitsDiscovery = Pick<
  PlanLimitOwnerDiscoveryService,
  'discoverTargets' | 'discoverSelectedProvider'
>;
export type ProviderOwnerSnapshot =
  | { readonly kind: 'snapshot'; readonly snapshot: PlanLimitOwnerSnapshot }
  | { readonly kind: 'no-owner' }
  | { readonly kind: 'unavailable' };
export type PlanLimitsUsage = Pick<PlanUsageService, 'getOwnerSnapshot'>;
export type PlanLimitsLedgerReader = Pick<
  PlanLimitLedgerService,
  'snapshotFor' | 'sessionOwners'
>;
interface NativeSessionMetadata {
  get(sessionId: string): Promise<{
    codexExecution?: SessionRuntimeIdentity;
    providerSessionExecution?: SessionRuntimeIdentity;
  } | null>;
}
type CodexHomeOwnerResolver = Pick<
  ProviderOwnerResolver,
  'ownerForCodexHome' | 'ownerForCodexApiHome' | 'codexApiSpendOwnerKey'
>;
/**
 * Leaves six seconds for RPC transport and rendering (30 second client
 * timeout). Not lowered further (TASK startup-rpc-timeouts): discovery gets
 * `SNAPSHOT_BUDGET_MS - RESERVED_READ_MS` of this, and a cold-start
 * `CliDetectionService.detectAll()` on Windows already measures close to
 * `RESERVED_READ_MS` (12 s) on its own — shrinking the total budget further
 * would starve discovery first. `sessionOwners()` is what used to run
 * unbounded past this deadline; it is now capped by it below instead.
 */
export const SNAPSHOT_BUDGET_MS = 24_000;

/**
 * Providers whose plan read is a network call with no local CLI behind it.
 * A timeout of theirs must not claim `cli-timeout`, which `PlanLimitsStore`
 * treats as CLI backoff and retries by reloading the whole snapshot.
 */
const NETWORK_ONLY_PROVIDERS: ReadonlySet<string> = new Set(['ollama-cloud']);
const PLAN_LIMITS_SNAPSHOT_TTL_MS = 30_000;
const MAX_SNAPSHOT_KEYS = 32;
const RESERVED_READ_MS = SLOW_LIMIT_LOOKUP_DEADLINE_MS;
type AssembledSnapshot = {
  snapshot: PlanLimitsSnapshot;
  discoveryMs: number;
  readsMs: number;
  cacheable: boolean;
};

@injectable()
export class PlanLimitsSnapshotService {
  private readonly pendingSnapshots = new Map<
    string,
    Promise<AssembledSnapshot>
  >();
  private readonly cachedSnapshots = new Map<
    string,
    { result: AssembledSnapshot; expiresAt: number }
  >();
  private readonly latestCacheAssembly = new Map<string, symbol>();
  private pulls = 0;
  private joins = 0;
  private pushes = 0;
  /** Scope of the most recent RPC request; the push repeats it. */
  private lastRequest: PlanOwnerDiscoveryRequest = {};

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(CLI_AGENT_RUNTIME_TOKENS.PLAN_LIMIT_OWNER_DISCOVERY)
    private readonly discovery: PlanLimitsDiscovery,
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE)
    private readonly usage: PlanLimitsUsage,
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER)
    private readonly ledger: PlanLimitsLedgerReader,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadata?: NativeSessionMetadata,
    @inject(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER, { isOptional: true })
    private readonly ownerResolver?: CodexHomeOwnerResolver,
    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_ROUTING_DECISION_MODEL_CONFIG, {
      isOptional: true,
    })
    private readonly decisionModel?: {
      getSelection(): { readonly kind: string };
    },
  ) {}

  protected now(): number {
    return Date.now();
  }

  /**
   * The snapshot for an RPC request. Its scope (not `refresh`) becomes the
   * scope of later pushes. An owner read failure never rejects. A discovery
   * failure rejects and is not cached.
   *
   * A complete pull is cached for 30 s per scope. The cache has no
   * invalidation hook: a credential change or a session that opens inside the
   * TTL shows on the next push, on `refresh: true`, or after the TTL.
   */
  async snapshot(
    request: PlanLimitsSnapshotRequest,
  ): Promise<PlanLimitsSnapshot> {
    const started = this.now();
    this.pulls += 1;
    const scope = discoveryRequest(request);
    this.lastRequest = scope;
    const decisionKind = this.decisionModel?.getSelection().kind;
    const key = scopeKey(scope, request.refresh === true, decisionKind);
    const existing = this.pendingSnapshots.get(key);
    if (existing) {
      this.joins += 1;
      const result = await existing;
      this.logSnapshot(
        'pull',
        'joined',
        key,
        scope,
        request.refresh === true,
        started,
        result,
      );
      return result.snapshot;
    }
    const cacheKey = scopeKey(scope, false, decisionKind);
    if (request.refresh !== true) {
      const cached = this.cachedSnapshots.get(cacheKey);
      if (cached && this.now() < cached.expiresAt) {
        // Re-insert on a hit so that the 32-key bound evicts the least recent.
        this.cachedSnapshots.delete(cacheKey);
        this.cachedSnapshots.set(cacheKey, cached);
        this.logSnapshot(
          'pull',
          'ttl-cache',
          key,
          scope,
          false,
          started,
          cached.result,
        );
        return cached.result.snapshot;
      }
      if (cached) this.cachedSnapshots.delete(cacheKey);
    }
    const cacheAssembly = Symbol();
    this.latestCacheAssembly.set(cacheKey, cacheAssembly);
    const pending = this.assemble(scope, request.refresh === true);
    // Bound retained keys even when callers submit many distinct scopes.
    if (this.pendingSnapshots.size >= MAX_SNAPSHOT_KEYS) {
      const oldest = this.pendingSnapshots.keys().next().value;
      if (oldest !== undefined) this.pendingSnapshots.delete(oldest);
    }
    this.pendingSnapshots.set(key, pending);
    void pending.then(
      () => {
        if (this.pendingSnapshots.get(key) === pending)
          this.pendingSnapshots.delete(key);
      },
      () => {
        if (this.pendingSnapshots.get(key) === pending)
          this.pendingSnapshots.delete(key);
      },
    );
    try {
      const result = await pending;
      if (this.latestCacheAssembly.get(cacheKey) === cacheAssembly) {
        if (!result.cacheable) {
          this.cachedSnapshots.delete(cacheKey);
        } else {
          this.cachedSnapshots.delete(cacheKey);
          if (this.cachedSnapshots.size >= MAX_SNAPSHOT_KEYS) {
            const oldest = this.cachedSnapshots.keys().next().value;
            if (oldest !== undefined) this.cachedSnapshots.delete(oldest);
          }
          // A backed-off owner must not be served from cache past its retry
          // instant, or the renderer's retry would get the same stale answer.
          const retryAts = result.snapshot.owners
            .map((owner) => owner.retryAfter)
            .filter(
              (at): at is number =>
                typeof at === 'number' && Number.isFinite(at),
            );
          this.cachedSnapshots.set(cacheKey, {
            result,
            expiresAt: Math.min(
              this.now() + PLAN_LIMITS_SNAPSHOT_TTL_MS,
              ...retryAts,
            ),
          });
        }
      }
      this.logSnapshot(
        'pull',
        'assembled',
        key,
        scope,
        request.refresh === true,
        started,
        result,
      );
      return result.snapshot;
    } finally {
      if (this.latestCacheAssembly.get(cacheKey) === cacheAssembly) {
        this.latestCacheAssembly.delete(cacheKey);
      }
    }
  }

  /** The snapshot for a push: the last request's scope, cached reads. */
  async currentSnapshot(): Promise<PlanLimitsSnapshot> {
    const started = this.now();
    this.pushes += 1;
    const scope = this.lastRequest;
    const key = scopeKey(scope, false, this.decisionModel?.getSelection().kind);
    const result = await this.assemble(scope, false);
    this.logSnapshot('push', 'assembled', key, scope, false, started, result);
    return result.snapshot;
  }

  private logSnapshot(
    source: 'pull' | 'push',
    path: 'joined' | 'assembled' | 'ttl-cache',
    key: string,
    scope: PlanOwnerDiscoveryRequest,
    refresh: boolean,
    started: number,
    result: AssembledSnapshot,
  ): void {
    this.logger.debug('[PlanLimitsSnapshot] snapshot served', {
      source,
      path,
      scopeId: createHash('sha256').update(key).digest('hex').slice(0, 8),
      hasProvider: scope.selectedProviderId !== undefined,
      sessionCount: scope.sessionIds?.length ?? 0,
      ownerKeyCount: scope.ownerKeys?.length ?? 0,
      refresh,
      durationMs: this.now() - started,
      discoveryMs: result.discoveryMs,
      readsMs: result.readsMs,
      owners: result.snapshot.owners.length,
      discoveryIncomplete: result.snapshot.discoveryIncomplete,
      pulls: this.pulls,
      joins: this.joins,
      pushes: this.pushes,
    });
  }

  /**
   * The snapshot of the owner the given provider's route resolves to, or
   * `undefined` when the route names no owner. Does not change the push
   * scope. Never rejects.
   *
   * The read carries no {@link LIMIT_LOOKUP_DEADLINE_MS} deadline: this one
   * owner is what the caller asked for, so its reader's own time limit
   * applies (a Codex cold start may take up to 10 s, Req 2.10).
   */
  async ownerSnapshotForProvider(
    providerId: string,
    refresh: boolean,
  ): Promise<ProviderOwnerSnapshot> {
    const result: SelectedProviderDiscovery =
      await this.discovery.discoverSelectedProvider(providerId);
    if (result.kind === 'unavailable') return result;
    if (!result.entry) return { kind: 'no-owner' };
    if (!matchesConnection(providerId, result.entry))
      return { kind: 'no-owner' };
    return {
      kind: 'snapshot',
      snapshot: await this.ownerSnapshot(result.entry, refresh, false),
    };
  }

  // ---------------------------------------------------------------- helpers

  private async assemble(
    scope: PlanOwnerDiscoveryRequest,
    refresh: boolean,
  ): Promise<AssembledSnapshot> {
    const deadlineAt = this.now() + SNAPSHOT_BUDGET_MS;
    const discoveryStarted = this.now();
    const entries = await this.discovery.discoverTargets(
      scope,
      deadlineAt - RESERVED_READ_MS,
    );
    const discoveryMs = this.now() - discoveryStarted;
    const readsStarted = this.now();
    let cacheable = entries.discoveryIncomplete !== true;
    const known = this.ledger.sessionOwners();
    const refreshKeys = new Set(scope.ownerKeys);
    for (const id of scope.sessionIds ?? []) {
      const key = known[id]?.ownerKey;
      if (key) refreshKeys.add(key);
    }
    const owners = await Promise.all(
      entries.map((entry) =>
        this.ownerSnapshot(
          entry,
          refresh &&
            matchesConnection(scope.selectedProviderId, entry) &&
            matchesRefreshOwner(entry, refreshKeys),
          true,
          deadlineAt,
          () => {
            cacheable = false;
          },
        ),
      ),
    );
    const readsMs = this.now() - readsStarted;
    // Computed before the returned object is built: `cacheable` is read by
    // value as a shorthand property below, so a flip from inside this call
    // must land before that property is evaluated, not inside it.
    const sessionOwners = await this.sessionOwners(
      scope.sessionIds ?? [],
      known,
      owners,
      entries,
      deadlineAt,
      () => {
        cacheable = false;
      },
    );
    return {
      discoveryMs,
      readsMs,
      cacheable,
      snapshot: {
        generatedAt: this.now(),
        owners,
        discoveryIncomplete: entries.discoveryIncomplete === true,
        sessionOwners,
      },
    };
  }

  private async ownerSnapshot(
    entry: DiscoveredPlanOwner,
    refresh: boolean,
    withDeadline: boolean,
    deadlineAt?: number,
    onFallback?: () => void,
  ): Promise<PlanLimitOwnerSnapshot> {
    const ledgerOnly =
      entry.origin === 'owner-key' || entry.origin === 'active-evidence';
    if (entry.kind === 'known') {
      return ledgerOnly
        ? { ...entry.snapshot, configured: false }
        : entry.snapshot;
    }
    const snapshot = await this.readOwner(
      entry.target,
      refresh,
      withDeadline,
      deadlineAt,
      onFallback,
    );
    if (!ledgerOnly && !entry.unknownReason) return snapshot;
    // No discovery path produces a ledger-only `read`-kind entry today; this merge guards
    // against a future one without a matching test.
    return {
      ...snapshot,
      ...(ledgerOnly && { configured: false }),
      ...(entry.unknownReason && { unknownReason: entry.unknownReason }),
    };
  }

  /**
   * One owner's read, under its provider-specific deadline
   * when `withDeadline` is set (otherwise under the reader's own limits). A
   * read that times out or fails still lists the owner, from ledger evidence
   * alone.
   */
  private async readOwner(
    target: PlanOwnerTarget,
    refresh: boolean,
    withDeadline: boolean,
    deadlineAt?: number,
    onFallback?: () => void,
  ): Promise<PlanLimitOwnerSnapshot> {
    const controller = withDeadline ? new AbortController() : undefined;
    // A Claude account can start a nine-second idle usage probe, whether a
    // stored usage directory or an open session drives it. Three seconds
    // aborts that probe before it can answer or memoize, and every automatic
    // reload would repeat the same too-short deadline.
    const claudeProbe =
      target.providerId === 'anthropic' &&
      (target.claudeUsageDir !== undefined ||
        target.sessionHandle !== undefined);
    const allowanceMs = claudeProbe
      ? SLOW_LIMIT_LOOKUP_DEADLINE_MS
      : limitLookupDeadlineMs(target.providerId);
    const remainingMs = controller
      ? Math.min(allowanceMs, (deadlineAt ?? this.now()) - this.now())
      : 0;
    if (controller && remainingMs <= 0) {
      this.logger.debug(
        '[PlanLimitsSnapshot] owner read ended without a snapshot',
        {
          providerId: target.providerId,
          reason: 'timeout',
        },
      );
      onFallback?.();
      return this.unreadSnapshot(target.ownerRef, 'usage-budget-exhausted');
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const read = this.usage.getOwnerSnapshot(target, {
        refresh,
        ...(controller && { signal: controller.signal }),
      });
      if (!controller) return await read;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Plan limit owner read deadline'));
          controller.abort();
        }, remainingMs);
        timer.unref?.();
      });
      return await Promise.race([read, timeout]);
    } catch (error: unknown) {
      this.logger.debug(
        '[PlanLimitsSnapshot] owner read ended without a snapshot',
        {
          providerId: target.providerId,
          reason: controller?.signal.aborted
            ? 'timeout'
            : error instanceof Error
              ? error.name
              : typeof error,
        },
      );
      onFallback?.();
      // `cli-timeout` puts the renderer into CLI backoff, which reloads the
      // whole snapshot without a named retry instant. Only a CLI-backed read
      // retries that way; a network read keeps a plain unavailable state.
      return this.unreadSnapshot(
        target.ownerRef,
        controller?.signal.aborted &&
          !NETWORK_ONLY_PROVIDERS.has(target.providerId)
          ? 'cli-timeout'
          : undefined,
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** The owner as `service-unavailable`, with whatever the ledger holds. */
  private unreadSnapshot(
    owner: QuotaOwnerRef,
    statusReason?: 'cli-timeout' | 'usage-budget-exhausted',
  ): PlanLimitOwnerSnapshot {
    const evidence = this.ledger.snapshotFor(owner.key);
    return {
      owner,
      status: 'service-unavailable',
      ...(statusReason && { statusReason }),
      windowSetEstablished: false,
      windows: evidence?.windows ?? [],
      ownerEvidence: evidence?.ownerEvidence ?? [],
      ...(evidence?.cooldown && { cooldown: evidence.cooldown }),
    };
  }

  /**
   * Ledger owners plus native Codex and provider-session sessions bound to a
   * discovered owner.
   *
   * Runs every `metadata.get()` lookup in parallel (not one `await` per
   * session in a loop) and caps the whole batch by the remaining
   * `deadlineAt` budget: this used to run sequentially AFTER the snapshot's
   * budget had already elapsed, with no bound of its own, so a handful of
   * sessions could push a cold-start read well past the client's 30 s RPC
   * timeout (TASK startup-rpc-timeouts).
   */
  private async sessionOwners(
    sessionIds: readonly string[],
    known: Record<string, PlanLimitSessionOwner>,
    owners: readonly PlanLimitOwnerSnapshot[],
    entries: readonly DiscoveredPlanOwner[],
    deadlineAt: number,
    onFallback?: () => void,
  ): Promise<Record<string, PlanLimitSessionOwner>> {
    const result: Record<string, PlanLimitSessionOwner> = { ...known };
    const remainingMs = deadlineAt - this.now();
    const metadata = this.metadata;
    const ownerResolver = this.ownerResolver;
    // Deduplicated: a repeated sessionId would otherwise launch a redundant
    // concurrent `metadata.get()` call per repeat.
    const pending = [...new Set(sessionIds)].filter((sessionId) => {
      const key = known[sessionId]?.ownerKey;
      // A native ledger link can outlive a change of connection or home.
      return (
        !key || /^(antigravity|gemini-api|openai-codex|codex-api)#/.test(key)
      );
    });
    if (metadata && pending.length > 0) {
      for (const id of pending) {
        if (known[id]?.ownerKey)
          result[id] = { ownerKey: null, modelScope: null };
      }
      if (remainingMs <= 0) {
        // The deadline is already behind us: every pending lookup falls back
        // to `ownerKey: null` below, so the snapshot built from it must not
        // be cached as if it were complete.
        this.logger.debug(
          '[PlanLimitsSnapshot] native session owner lookups skipped',
          {
            reason: 'timeout',
            pending: pending.length,
          },
        );
        onFallback?.();
      } else {
        const timedOut = Symbol('session owner lookup deadline');
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => {
            this.logger.warn(
              '[PlanLimitsSnapshot] native session owner lookups timed out',
              {
                pending: pending.length,
              },
            );
            onFallback?.();
            resolve(timedOut);
          }, remainingMs);
          timer.unref?.();
        });
        try {
          await Promise.all(
            pending.map(async (sessionId) => {
              try {
                const sessionMetadata = await Promise.race([
                  metadata.get(sessionId),
                  deadline,
                ]);
                if (sessionMetadata === timedOut) return;
                const execution = sessionMetadata?.codexExecution;
                const providerSession =
                  sessionMetadata?.providerSessionExecution;
                if (!execution && !providerSession) {
                  if (known[sessionId]) result[sessionId] = known[sessionId];
                  return;
                }
                const bound = known[sessionId]?.ownerKey;
                result[sessionId] = { ownerKey: null, modelScope: null };
                if (execution && providerSession) return;
                if (
                  execution?.runtime === 'codex-app-server' &&
                  execution.sessionId === sessionId
                ) {
                  if (!ownerResolver) return;
                  const home = execution.codex.normalizedHome;
                  if (execution.providerId === 'codex-api') {
                    const ownerKey = codexApiSessionOwnerKey(
                      entries,
                      ownerResolver,
                      home,
                      bound,
                    );
                    if (ownerKey)
                      result[sessionId] = { ownerKey, modelScope: null };
                  } else if (execution.providerId === 'openai-codex') {
                    const { key } = ownerResolver.ownerForCodexHome(home);
                    if (bound && bound !== key) return;
                    if (
                      owners.some(
                        ({ owner, apiKeyUsage }) =>
                          owner.providerId === 'openai-codex' &&
                          !apiKeyUsage &&
                          owner.key === key,
                      )
                    )
                      result[sessionId] = { ownerKey: key, modelScope: null };
                  }
                } else if (
                  providerSession?.runtime === 'provider-session' &&
                  providerSession.sessionId === sessionId
                ) {
                  const {
                    providerId,
                    providerSession: { profile },
                  } = providerSession;
                  const ownerKey = providerSessionOwnerKey(
                    providerId,
                    profile,
                    owners,
                    bound,
                  );
                  if (ownerKey)
                    result[sessionId] = {
                      ownerKey,
                      modelScope: known[sessionId]?.modelScope ?? null,
                    };
                }
              } catch (error: unknown) {
                this.logger.warn(
                  '[PlanLimitsSnapshot] native session owner lookup failed',
                  {
                    errorName:
                      error instanceof Error ? error.name : typeof error,
                  },
                );
                onFallback?.();
              }
            }),
          );
        } finally {
          clearTimeout(timer);
        }
      }
    }
    for (const sessionId of sessionIds) {
      result[sessionId] ??= { ownerKey: null, modelScope: null };
    }
    return result;
  }
}

// A scope may include keys for other providers alongside the selected connection.
function matchesRefreshOwner(
  entry: DiscoveredPlanOwner,
  keys: ReadonlySet<string>,
): boolean {
  if (entry.kind === 'known') return false;
  const owner = entry.target.ownerRef;
  if (keys.has(owner.key)) return true;
  for (const key of keys) {
    if (key.startsWith(owner.providerId + '#')) return false;
  }
  return true;
}

function codexApiSessionOwnerKey(
  entries: readonly DiscoveredPlanOwner[],
  resolver: CodexHomeOwnerResolver,
  home: string,
  bound?: string | null,
): string | undefined {
  const { key } = resolver.ownerForCodexApiHome(home);
  const spendKey = resolver.codexApiSpendOwnerKey(home);
  if (bound && bound !== key && bound !== spendKey) return undefined;
  // The legacy spend address can also identify an unknown ChatGPT home.
  let spendMatch: string | undefined;
  for (const entry of entries) {
    if (
      entry.kind !== 'known' ||
      entry.snapshot.owner.providerId !== 'codex-api'
    )
      continue;
    if (entry.snapshot.owner.key === key) return key;
    if (entry.spendOwnerKey === spendKey) spendMatch = entry.snapshot.owner.key;
  }
  return spendMatch;
}

function matchesConnection(
  providerId: string | undefined,
  entry: DiscoveredPlanOwner,
): boolean {
  const snapshot = entry.kind === 'known' ? entry.snapshot : undefined;
  const owner =
    entry.kind === 'known' ? entry.snapshot.owner : entry.target.ownerRef;
  switch (providerId) {
    case 'gemini-api':
      return (
        !!snapshot &&
        owner.providerId === providerId &&
        owner.identityKind === 'credential'
      );
    case 'antigravity-cli':
      return (
        owner.providerId === 'antigravity' && owner.identityKind === 'cli-store'
      );
    case 'codex-api':
      return !!snapshot && owner.providerId === providerId;
    case 'openai-codex':
      return owner.providerId === providerId && !snapshot?.apiKeyUsage;
    default:
      return true;
  }
}

/** A shared profile identifies a runtime, never the credential used at launch. */
function providerSessionOwnerKey(
  connection: string,
  profile: ProviderSessionProfileId,
  owners: readonly PlanLimitOwnerSnapshot[],
  bound?: string | null,
): string | undefined {
  if (profile === 'pi' || connection === 'ptah-pi') {
    return profile === 'pi' && connection === 'ptah-pi' && bound
      ? owners.find(
          ({ owner }) =>
            owner.key === bound && owner.identityKind === 'credential',
        )?.owner.key
      : undefined;
  }
  if (connection === 'gemini-api') {
    if (profile !== 'antigravity' || !bound) return undefined;
    return owners.find(
      ({ owner }) =>
        owner.key === bound &&
        owner.providerId === connection &&
        owner.identityKind === 'credential',
    )?.owner.key;
  }
  if (profile === 'antigravity' && connection !== 'antigravity-cli')
    return undefined;
  const providerIds: readonly string[] =
    profile === 'opencode' ? ['opencode-go', 'opencode'] : [profile];
  for (const providerId of providerIds) {
    const matches = owners.filter(
      (entry) =>
        entry.owner.providerId === providerId &&
        (!bound || entry.owner.key === bound) &&
        (profile !== 'antigravity' ||
          entry.owner.identityKind === 'cli-store') &&
        entry.owner.identityKind !== 'unknown',
    );
    if (matches.length === 1) return matches[0].owner.key;
  }
  return undefined;
}

function discoveryRequest(
  request: PlanLimitsSnapshotRequest,
): PlanOwnerDiscoveryRequest {
  return {
    ...(request.providerId !== undefined && {
      selectedProviderId: request.providerId,
    }),
    ...(request.sessionIds !== undefined && {
      sessionIds: [...request.sessionIds],
    }),
    ...(request.ownerKeys !== undefined && {
      ownerKeys: [...request.ownerKeys],
    }),
  };
}

/** The dedupe key of one scope; its hash is the logged `scopeId`. */
function scopeKey(
  scope: PlanOwnerDiscoveryRequest,
  refresh: boolean,
  decisionKind: string | undefined,
): string {
  return JSON.stringify({
    providerId: scope.selectedProviderId,
    decisionKind,
    sessionIds: [...new Set(scope.sessionIds ?? [])].sort(),
    ownerKeys: [...new Set(scope.ownerKeys ?? [])].sort(),
    refresh,
  });
}
