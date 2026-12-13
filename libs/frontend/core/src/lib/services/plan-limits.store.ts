/**
 * PlanLimitsStore — the one webview source of plan-limit snapshots and the
 * shared clock the limit surfaces render against (TASK_2026_596, Component 13).
 *
 * Two inputs feed one signal:
 * - `load()` pulls `provider:getPlanLimits` (initial read, session change,
 *   explicit refresh). A generation guard drops a response that a newer
 *   `load()` superseded. Each chat surface registers its own scope
 *   (`registerScope`), and every load asks for the union of all live scopes
 *   plus the latest provider, so grid panes never erase each other's sessions.
 * - `planLimits:changed` pushes a full snapshot after the host's ledger saw new
 *   evidence. A push replaces the snapshot outright; no re-read follows.
 *
 * One exception: when an owner's source read is backed off (`cli-backoff`,
 * `cli-timeout`), a single bounded timer reloads once the backoff ends.
 *
 * A snapshot older than the one already held (by its `generatedAt`) is
 * ignored, so a slow pull cannot overwrite a newer push.
 *
 * Failure behaviour: a failed or malformed RPC result sets `loadError()` and
 * keeps the last valid snapshot. Only when no snapshot is held does it
 * install an EMPTY one, so surfaces render "Usage / Unavailable" and never a
 * fabricated 0. That placeholder is stamped `generatedAt: 0`, never the browser
 * clock, so it cannot outrank host evidence. A failed pull therefore cannot
 * erase a newer pushed snapshot. A malformed push is logged and ignored, and
 * the last good snapshot stays.
 *
 * Runtime cost: ClockService drives `now()` for every limit surface at its
 * coarse 30 s cadence as a floor; other second holders can make it tick at
 * 1 s. The store acquires on first load and releases on destroy.
 */

import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  MESSAGE_TYPES,
  planOwnerProviderId,
  type PlanLimitOwnerSnapshot,
  type PlanLimitSessionOwner,
  type PlanLimitsSnapshot,
  type ProviderGetPlanLimitsParams,
} from '@ptah-extension/shared';

import { ClaudeRpcService } from './claude-rpc.service';
import { ClockService, CLOCK_COARSE_MS } from './clock.service';
import type { MessageHandler } from './message-router.types';
import { carryPlanLimitsSnapshot } from './plan-limits-snapshot-carry';

/** Period of the shared `now()` clock. */
export const PLAN_LIMITS_CLOCK_TICK_MS = CLOCK_COARSE_MS;

/** Wait before a backoff reload when the host names no retry instant. */
export const PLAN_LIMITS_BACKOFF_RELOAD_FALLBACK_MS = 30_000;
/** Bounds of one backoff reload delay, before jitter. */
export const PLAN_LIMITS_BACKOFF_RELOAD_MIN_MS = 5_000;
export const PLAN_LIMITS_BACKOFF_RELOAD_MAX_MS = 5 * 60_000;
/** Upper bound of the random delay added after the retry instant. */
export const PLAN_LIMITS_BACKOFF_RELOAD_JITTER_MS = 2_000;
/** Backoff reloads in a row per owner; a reading that leaves the backoff state resets it. */
export const PLAN_LIMITS_MAX_BACKOFF_RELOADS = 3;

/** Reasons the host's source retries by itself once its backoff ends. */
const BACKOFF_REASONS: ReadonlySet<string> = new Set(['cli-backoff', 'cli-timeout']);
/** Reasons that are retried only when the host names the retry instant. */
const TIMED_RETRY_REASONS: ReadonlySet<string> = new Set([
  'cli-unavailable', 'cli-exit-error', 'cli-not-signed-in',
]);

function inBackoff(owner: PlanLimitOwnerSnapshot): boolean {
  const reason = owner.statusReason;
  if (reason === undefined) return false;
  return BACKOFF_REASONS.has(reason) ||
    (TIMED_RETRY_REASONS.has(reason) && isFiniteNumber(owner.retryAfter));
}

// Match dashboard account grouping. A Codex home can report both ChatGPT
// windows and API spend under the same opaque key and openai-codex ref.
function connectionId(row: PlanLimitOwnerSnapshot): string {
  const id = row.owner.providerId;
  if (id === 'openai-codex' && row.apiKeyUsage) return 'codex-api';
  return id === 'antigravity' ? 'antigravity-cli' : id;
}

function accountId(row: PlanLimitOwnerSnapshot): string {
  return `${connectionId(row)}:${row.owner.key}`;
}

function current(row: PlanLimitOwnerSnapshot): boolean {
  return row.status === 'available' && row.staleSince === undefined &&
    row.unavailableReason === undefined;
}

function readingTime(row: PlanLimitOwnerSnapshot): number {
  const time = row.apiKeyUsage?.asOf ?? row.readAt ?? row.fetchedAt;
  return isFiniteNumber(time) ? time : -Infinity;
}

function preferred(row: PlanLimitOwnerSnapshot, previous: PlanLimitOwnerSnapshot): boolean {
  if (current(row) !== current(previous)) return current(row);
  return readingTime(row) > readingTime(previous);
}

function uniqueAccounts(snapshot: PlanLimitsSnapshot): PlanLimitsSnapshot {
  const accounts = new Map<string, PlanLimitOwnerSnapshot>();
  for (const row of snapshot.owners) {
    const id = accountId(row);
    const previous = accounts.get(id);
    if (!previous || preferred(row, previous)) accounts.set(id, row);
  }
  return accounts.size === snapshot.owners.length
    ? snapshot
    : { ...snapshot, owners: [...accounts.values()] };
}

// The carry helper indexes by bare key. Resolve sessions once, then give
// each plan only its own previous reading, even when two homes share a key.
function carryAccounts(previous: PlanLimitsSnapshot, next: PlanLimitsSnapshot): PlanLimitsSnapshot {
  const { sessionOwners } = carryPlanLimitsSnapshot(
    { ...previous, owners: [] },
    { ...next, owners: [] },
  );
  const byAccount = new Map(previous.owners.map((row) => [accountId(row), row]));
  const owners = next.owners.map((row) => {
    const id = connectionId(row);
    if (id === 'gemini-api' || id === 'codex-api') return row;
    const prior = byAccount.get(accountId(row));
    if (!prior?.windows.length) return row;
    return carryPlanLimitsSnapshot(
      { ...previous, owners: [prior], sessionOwners: {} },
      { ...next, owners: [row], sessionOwners: {} },
    ).owners[0];
  });
  if (sessionOwners === next.sessionOwners && owners.every((row, i) => row === next.owners[i])) {
    return next;
  }
  return { ...next, owners, sessionOwners };
}

/** The sessions and run owners one surface shows. */
export interface PlanLimitsSurfaceScope {
  readonly sessionIds: readonly string[];
  readonly ownerKeys: readonly string[];
}

/** One surface's registration in the shared request scope. */
export interface PlanLimitsScopeHandle {
  /** Stable for the surface's lifetime. */
  readonly id: number;
  /** Replaces this surface's scope and loads the union. No-op once released. */
  update(scope: PlanLimitsSurfaceScope): Promise<void>;
  /** Drops this surface's scope; also runs on its `DestroyRef`. */
  release(): void;
}

/** Load options; sessions and owners come only from registered scopes. */
export type PlanLimitsLoadParams = Pick<
  ProviderGetPlanLimitsParams,
  'providerId' | 'refresh'
>;

@Injectable({ providedIn: 'root' })
export class PlanLimitsStore implements MessageHandler {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly clock = inject(ClockService);
  private readonly destroyRef = inject(DestroyRef);

  readonly handledMessageTypes = [MESSAGE_TYPES.PLAN_LIMITS_CHANGED] as const;

  /**
   * `null` until the first snapshot arrives; empty when the first read failed;
   * otherwise the last valid snapshot (a later failed read keeps it).
   */
  private readonly _snapshot = signal<PlanLimitsSnapshot | null>(null);
  private readonly _loading = signal(false);
  private readonly _loadError = signal(false);

  readonly snapshot = this._snapshot.asReadonly();
  readonly loading = this._loading.asReadonly();
  /**
   * `true` when the newest pull failed or was malformed. Cleared by a valid
   * pull or push.
   */
  readonly loadError = this._loadError.asReadonly();
  /** Shared wall clock for "resets in …" text; at least every 30 s once loaded. */
  readonly now = this.clock.now;

  private readonly ownersByKey = computed(() => {
    const map = new Map<string, PlanLimitOwnerSnapshot[]>();
    for (const owner of this._snapshot()?.owners ?? []) {
      const rows = map.get(owner.owner.key);
      if (rows) rows.push(owner);
      else map.set(owner.owner.key, [owner]);
    }
    return map;
  });

  private loadGeneration = 0;
  private inFlightLoad: Promise<void> | null = null;
  private trailingLoad: Promise<void> | null = null;
  private trailingRefresh = false;
  private incompleteRetryCount = 0;
  private incompleteRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The one pending reload for owners whose source read is backed off. */
  private backoffReloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** Backoff reloads in a row, by connection and owner. */
  private readonly backoffReloads = new Map<string, number>();
  private clockRelease: (() => void) | null = null;
  /**
   * Session and run-owner scope of every live surface, by handle id. Every
   * load sends the UNION, because all surfaces read this one snapshot and the
   * host's push repeats only the last request's scope: with one shared field,
   * a second grid pane (or a pane with no session) erased the first's.
   */
  private readonly surfaceScopes = new Map<number, PlanLimitsSurfaceScope>();
  private nextScopeId = 0;
  /** Latest provider any caller named; kept by loads that omit it. */
  private providerId: string | undefined;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.stopClock();
      if (this.incompleteRetryTimer) clearTimeout(this.incompleteRetryTimer);
      this.clearBackoffReload();
    });
  }

  /** A shared home requires an explicit connection to disambiguate it. */
  ownerByKey(key: string, providerId?: string): PlanLimitOwnerSnapshot | null {
    const rows = this.ownersByKey().get(key);
    if (!rows) return null;
    if (!providerId) return rows.length === 1 ? rows[0] : null;
    return rows.find((row) => connectionId(row) === providerId) ?? null;
  }

  /** One selected reading, with every other account still addressable by id. */
  accountsFor(providerId: string | null) {
    const rows = this.snapshot()?.owners ?? [];
    const profile = providerId && planOwnerProviderId(providerId);
    const active = profile === 'antigravity' ? 'antigravity-cli' : profile;
    let selected: PlanLimitOwnerSnapshot | undefined;
    for (const row of rows) {
      const id = connectionId(row);
      if (id !== active) continue;
      // An unresolved Claude placeholder is never the selected account.
      if (id === 'anthropic' && row.owner.identityKind === 'unknown' &&
          row.account === undefined && row.source === undefined && row.readAt === undefined &&
          !row.windowSetEstablished && !row.windows.length) continue;
      if (!selected || preferred(row, selected)) selected = row;
    }
    return rows.map((owner) => ({
      providerId: connectionId(owner),
      owner,
      selected: owner === selected,
    }));
  }

  /** Owner and model scope of one chat session; `null` when not reported. */
  sessionOwner(sessionId: string): PlanLimitSessionOwner | null {
    const owners = this._snapshot()?.sessionOwners;
    if (!owners || !Object.prototype.hasOwnProperty.call(owners, sessionId)) {
      return null;
    }
    return owners[sessionId];
  }

  /**
   * Registers one surface's scope. The surface names its sessions and run
   * owners through `update()` (which loads); the scope leaves the union on
   * `release()` or when `destroyRef` is destroyed. Release does not reload:
   * the next load from any surface sends the smaller union.
   */
  registerScope(destroyRef: DestroyRef): PlanLimitsScopeHandle {
    const id = ++this.nextScopeId;
    this.surfaceScopes.set(id, { sessionIds: [], ownerKeys: [] });
    const release = () => {
      this.surfaceScopes.delete(id);
    };
    destroyRef.onDestroy(release);
    return {
      id,
      update: (scope) => {
        if (!this.surfaceScopes.has(id)) return Promise.resolve();
        this.surfaceScopes.set(id, {
          sessionIds: [...scope.sessionIds],
          ownerKeys: [...scope.ownerKeys],
        });
        return this.load();
      },
      release,
    };
  }

  /**
   * Reads a snapshot for the union of registered surface scopes. `providerId`
   * replaces the remembered provider; omitting it keeps the last one.
   */
  async load(params: PlanLimitsLoadParams = {}, incompleteRetry = false): Promise<void> {
    if (params.providerId !== undefined) this.providerId = params.providerId;
    if (this.inFlightLoad) {
      this.trailingRefresh ||= params.refresh === true;
      if (!this.trailingLoad) {
        this.trailingLoad = this.inFlightLoad.then(() => {
          const refresh = this.trailingRefresh;
          this.trailingRefresh = false;
          this.trailingLoad = null;
          return this.load({ refresh }, incompleteRetry);
        });
      }
      return this.trailingLoad;
    }
    const pending = this.loadOnce(params, incompleteRetry);
    this.inFlightLoad = pending;
    void pending.then(
      () => { if (this.inFlightLoad === pending) this.inFlightLoad = null; },
      () => { if (this.inFlightLoad === pending) this.inFlightLoad = null; },
    );
    return pending;
  }

  private async loadOnce(params: PlanLimitsLoadParams, incompleteRetry: boolean): Promise<void> {
    if (this.incompleteRetryTimer) clearTimeout(this.incompleteRetryTimer);
    this.incompleteRetryTimer = null;
    if (!incompleteRetry) this.incompleteRetryCount = 0;
    this.startClock();
    if (params.providerId !== undefined) this.providerId = params.providerId;
    const generation = ++this.loadGeneration;
    this._loading.set(true);
    try {
      const request = this.request(params.refresh === true);
      const response = await this.rpc.call('provider:getPlanLimits', request);
      if (generation !== this.loadGeneration) return;
      if (response.isSuccess() && isPlanLimitsSnapshot(response.data)) {
        this.apply(response.data);
        if (response.data.discoveryIncomplete && this.incompleteRetryCount < 3) {
          // A bounded follow-up recovers CLI owners omitted while cold
          // detection was still in progress.
          this.incompleteRetryCount++;
          this.incompleteRetryTimer = setTimeout(() => {
            this.incompleteRetryTimer = null;
            void this.load({}, true);
          }, 1_000);
        }
        return;
      }
      if (response.isSuccess()) {
        console.warn(
          '[PlanLimitsStore] provider:getPlanLimits returned a malformed snapshot; keeping the last snapshot',
        );
      }
      this.applyLoadFailure();
    } catch (error) {
      // degradation-audit: reported - logged with console.warn, and
      // applyLoadFailure() marks the load as failed; the last snapshot stays.
      if (generation !== this.loadGeneration) return;
      console.warn(
        '[PlanLimitsStore] provider:getPlanLimits failed; keeping the last snapshot',
        error instanceof TypeError ? 'TypeError' : error instanceof Error ? 'Error' : typeof error,
      );
      this.applyLoadFailure();
    } finally {
      if (generation === this.loadGeneration) this._loading.set(false);
    }
  }

  handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== MESSAGE_TYPES.PLAN_LIMITS_CHANGED) return;
    if (!isPlanLimitsSnapshot(message.payload)) {
      console.warn(
        '[PlanLimitsStore] ignored a malformed planLimits:changed payload',
      );
      return;
    }
    this.apply(message.payload);
  }

  /**
   * The request scope: the remembered provider plus the union of surface
   * scopes. With no surface registered, sessions and owners are omitted (the
   * dashboard alone names only its provider).
   */
  private request(refresh: boolean): ProviderGetPlanLimitsParams {
    const request: ProviderGetPlanLimitsParams = {};
    if (this.providerId !== undefined) request.providerId = this.providerId;
    if (this.surfaceScopes.size > 0) {
      const sessionIds = new Set<string>();
      const ownerKeys = new Set<string>();
      for (const scope of this.surfaceScopes.values()) {
        scope.sessionIds.forEach((id) => sessionIds.add(id));
        scope.ownerKeys.forEach((key) => ownerKeys.add(key));
      }
      request.sessionIds = [...sessionIds];
      request.ownerKeys = [...ownerKeys];
    }
    if (refresh) request.refresh = true;
    return request;
  }

  /**
   * A valid host snapshot (pull or push); older than the held one is ignored.
   * The shared clock may be up to one coarse tick old when a push arrives;
   * accept that brief classification lag until its next tick.
   */
  private apply(next: PlanLimitsSnapshot): void {
    const current = this._snapshot();
    // An ignored older snapshot must not hide a failed refresh.
    if (current && next.generatedAt < current.generatedAt) return;
    this._loadError.set(false);
    const unique = uniqueAccounts(next);
    const applied = current ? carryAccounts(current, unique) : unique;
    this._snapshot.set(applied);
    this.scheduleBackoffReload(applied);
  }

  /**
   * The host pushes only on ledger change, so an owner whose source read is
   * backed off (a cold CLI start that timed out) would keep its "paused"
   * state until something else loads. One timer reloads when the earliest
   * backoff ends, plus jitter. Each applied snapshot replaces the timer; an
   * owner gets at most {@link PLAN_LIMITS_MAX_BACKOFF_RELOADS} in a row, so a
   * CLI that keeps failing does not reload forever.
   */
  private scheduleBackoffReload(applied: PlanLimitsSnapshot): void {
    this.clearBackoffReload();
    const waiting = applied.owners.filter(inBackoff);
    const waitingKeys = new Set(waiting.map(accountId));
    for (const key of [...this.backoffReloads.keys()]) {
      if (!waitingKeys.has(key)) this.backoffReloads.delete(key);
    }
    const due = waiting.filter(
      (owner) => (this.backoffReloads.get(accountId(owner)) ?? 0) < PLAN_LIMITS_MAX_BACKOFF_RELOADS,
    );
    if (due.length === 0) return;
    const now = Date.now();
    const waitMs = Math.min(...due.map((owner) =>
      isFiniteNumber(owner.retryAfter) ? owner.retryAfter - now : PLAN_LIMITS_BACKOFF_RELOAD_FALLBACK_MS));
    const delay = Math.min(PLAN_LIMITS_BACKOFF_RELOAD_MAX_MS,
      Math.max(PLAN_LIMITS_BACKOFF_RELOAD_MIN_MS, waitMs)) +
      Math.floor(Math.random() * PLAN_LIMITS_BACKOFF_RELOAD_JITTER_MS);
    const targets = due.map((owner) => ({ key: accountId(owner), retryAfter: owner.retryAfter }));
    this.backoffReloadTimer = setTimeout(() => {
      this.backoffReloadTimer = null;
      // Only a reload at or after the owner's retry instant spends an attempt;
      // an early poll (delay clamped below a long backoff) is free.
      const at = Date.now();
      for (const { key, retryAfter } of targets) {
        if (isFiniteNumber(retryAfter) && retryAfter > at) continue;
        this.backoffReloads.set(key, (this.backoffReloads.get(key) ?? 0) + 1);
      }
      void this.load();
    }, delay);
  }

  private clearBackoffReload(): void {
    if (this.backoffReloadTimer) clearTimeout(this.backoffReloadTimer);
    this.backoffReloadTimer = null;
  }

  /**
   * A failed or malformed pull. Keeps any snapshot already held, including a
   * newer push. With none held, installs an empty placeholder, which is never
   * zero (surfaces render "Usage / Unavailable" from it). The placeholder's
   * `generatedAt` is 0, never the browser clock, so any host snapshot outranks it.
   */
  private applyLoadFailure(): void {
    this._loadError.set(true);
    if (this._snapshot() === null) {
      this._snapshot.set({ generatedAt: 0, owners: [], sessionOwners: {} });
    }
    // A failed reload must not end the backoff chain: retry from the held
    // snapshot. The per-owner counter already advanced, so the cap bounds it.
    const held = this._snapshot();
    if (held) this.scheduleBackoffReload(held);
  }

  private startClock(): void {
    if (this.clockRelease !== null) return;
    this.clockRelease = this.clock.acquire('coarse');
  }

  private stopClock(): void {
    this.clockRelease?.();
    this.clockRelease = null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isOwnerRef(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['key'] === 'string' &&
    typeof value['providerId'] === 'string' &&
    typeof value['identityKind'] === 'string' &&
    typeof value['label'] === 'string'
  );
}

function isWindow(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['key'] === 'string' &&
    typeof value['kind'] === 'string' &&
    typeof value['label'] === 'string' &&
    isFiniteNumber(value['observedAt'])
  );
}

function isOwnerSnapshot(value: unknown): boolean {
  return (
    isRecord(value) &&
    isOwnerRef(value['owner']) &&
    typeof value['status'] === 'string' &&
    typeof value['windowSetEstablished'] === 'boolean' &&
    Array.isArray(value['windows']) &&
    value['windows'].every(isWindow) &&
    Array.isArray(value['ownerEvidence']) &&
    value['ownerEvidence'].every(
      (evidence) => isRecord(evidence) && isFiniteNumber(evidence['observedAt']),
    )
  );
}

function isSessionOwner(value: unknown): boolean {
  return (
    isRecord(value) &&
    isStringOrNull(value['ownerKey']) &&
    isStringOrNull(value['modelScope'])
  );
}

/**
 * Structural check of a host snapshot (no zod in frontend libs). Checks every
 * field a surface reads to choose a state; optional fields are left to the
 * view model, which already treats an absent value as unknown.
 */
function isPlanLimitsSnapshot(
  value: unknown,
): value is PlanLimitsSnapshot {
  return (
    isRecord(value) &&
    isFiniteNumber(value['generatedAt']) &&
    Array.isArray(value['owners']) &&
    value['owners'].every(isOwnerSnapshot) &&
    isRecord(value['sessionOwners']) &&
    (value['discoveryIncomplete'] === undefined ||
      typeof value['discoveryIncomplete'] === 'boolean') &&
    Object.values(value['sessionOwners']).every(isSessionOwner)
  );
}
