/**
 * Lane limit lookup (TASK_2026_596, Component 10; Req 5.4, 5.7).
 *
 * The agent tools ask it for the limit state of each lane they list or spawn
 * on. For every row it names the lane's quota owner, reads that owner's
 * snapshot through `PlanUsageService`, narrows it to the lane's model scope
 * and classifies the lane with the shared engine.
 *
 * ## Deadline
 *
 * Each lane races its own deadline (3 s normally, 12 s for Codex and
 * Antigravity, see `limitLookupDeadlineMs`), so a slow reader is classified
 * only on its own lane: it becomes `lookup: 'timeout'` ("limit lookup
 * timed out") and every other lane is still returned. The whole lookup still
 * waits for the slowest lane, so a cold Codex or Antigravity read can hold the
 * response for up to 12 s; later reads come from the reader caches. A lane whose owner or
 * snapshot read throws becomes `lookup: 'failed'`. Both are `unknown` and
 * borrow nothing. When the deadline passes or the caller's signal fires, the
 * reads still waiting are cancelled.
 *
 * `lookup` never rejects, so a tool never fails because of it.
 */
import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  AUTH_PROVIDERS_TOKENS,
  type PlanLimitLedgerService,
  type PlanUsageService,
} from '@ptah-extension/auth-providers';
import {
  FRESHNESS_MS,
  limitLookupDeadlineMs,
  NEAR_LIMIT_PERCENT,
  applicableLimits,
  classifyLaneState,
  modelPoolKeyForModel,
  modelPoolKeyForScope,
  normalizeModelPoolWindow,
  type CliType,
  type CodexConnectionId,
  type GeminiConnectionId,
  type LaneLookupFailure,
  type LaneStateResult,
  type PlanLimitOwnerSnapshot,
  type QuotaOwnerRef,
  type ProviderAccountSelection,
} from '@ptah-extension/shared';
import type {
  ClaudeAccountSelectionReader,
  ClaudeAccountNamedRoute,
} from '@ptah-extension/auth-providers-tokens';
import { CLI_AGENT_RUNTIME_TOKENS } from '../../di/tokens';
import { AgentSpawnEnvironment } from '../agent-spawn-environment.service';
import { worktreeMainRoot } from '../git-main-checkout-root';
import { laneAccountFields } from '../lane-resume-gate';
import {
  copilotLaneOwner,
  type LaneOwnerResolver,
} from './lane-owner.resolver';
import {
  NO_USAGE_SOURCE,
  planOwnerRead,
  snapshotWithoutRead,
} from './plan-owner-read';

/**
 * The route fingerprint a lane's owner is remembered under: `undefined` for
 * the ambient login (key unchanged), the binding's fingerprint for a lane run
 * on a named Claude account, `null` when a binding is present but unreadable
 * (fail closed: such a lane is never keyed as ambient).
 */
export function laneRouteFingerprint(value: object): string | null | undefined {
  const { accountBinding } = laneAccountFields(value);
  if (accountBinding === undefined) return undefined;
  if (
    typeof accountBinding !== 'object' ||
    accountBinding === null ||
    !('routeFingerprint' in accountBinding) ||
    typeof accountBinding.routeFingerprint !== 'string'
  ) {
    return null;
  }
  return accountBinding.routeFingerprint;
}

/** One lane to look up. `CliDetectionResult` rows fit as they are. */
export interface LaneLimitLookupRow {
  readonly nativeConnectionId?: GeminiConnectionId | CodexConnectionId;
  readonly cli: CliType;
  /** Ptah CLI agent id; set for `cli: 'ptah-cli'`. */
  readonly ptahCliId?: string;
  /** The Ptah CLI agent's provider id; set for `cli: 'ptah-cli'`. */
  readonly providerId?: string;
  /** CLI session id returned by a Ptah-started lane, never discovered locally. */
  readonly cliSessionId?: string;
  /**
   * The owner a spawned run recorded. It wins over the lane's owner rule, so
   * a run keeps the account it ran on after the current account changes.
   */
  readonly quotaOwner?: QuotaOwnerRef;
  /**
   * The lane's resolved model scope (`opus`, `sonnet`, ...) whenever it is
   * known. Without it a lane whose owner has model-scoped limits can never
   * confirm room.
   */
  readonly modelScope?: string | null;
  /** The model a spawn asks for; picks the OpenCode owner. */
  readonly model?: string;
  /**
   * The certified named Claude route the lane runs on. It keys the lane's
   * remembered owner to that route and lets a Claude read ask only the query
   * bound to it. Without it, a persisted `accountBinding` on the row still
   * keys the remembered owner; with neither, the lane is ambient.
   */
  readonly claudeRoute?: ClaudeAccountNamedRoute;
  readonly accountSelection?: ProviderAccountSelection;
  /**
   * Set when gating a resume (`resume_session_id`): `'known'` when the host
   * holds a record for the session, `'unknown'` when it does not. A resume
   * never reads the workspace's stored selection; an unknown resume yields
   * no owner.
   */
  readonly resumeState?: 'known' | 'unknown';
}

export interface LaneLimitLookupOptions {
  /** Per-lookup deadline; {@link LIMIT_LOOKUP_DEADLINE_MS} by default. */
  readonly deadlineMs?: number;
  readonly allowCliFallback?: boolean;
  /**
   * Skip the plan-usage reader caches for every read in this lookup. Only
   * forwarded when set; readers keep their own pacing and breakers.
   */
  readonly refresh?: boolean;
  /**
   * The caller waits only briefly: accept a recent saved reading, and let a
   * slow read finish after the deadline (`PlanUsageRequestOptions.background`).
   */
  readonly background?: boolean;
  /** Ends the lookup early; lanes still waiting become `failed`. */
  readonly signal?: AbortSignal;
}

/** What `readLane` forwards to the snapshot read, besides the signal. */
interface LaneReadOptions {
  readonly allowCliFallback: boolean;
  readonly refresh?: boolean;
  readonly background?: boolean;
}

/**
 * - `ok` — the owner's snapshot was read (or is known without a read).
 * - `no-owner` — the lane has no owner rule, so there is nothing to read.
 * - `timeout` — the lane missed the deadline.
 * - `failed` — the owner or snapshot read threw, or the caller cancelled.
 */
export type LaneLimitLookupStatus = 'ok' | 'no-owner' | 'timeout' | 'failed';

export interface LaneLimitResult<R extends LaneLimitLookupRow> {
  readonly row: R;
  readonly lookup: LaneLimitLookupStatus;
  readonly owner?: QuotaOwnerRef;
  /**
   * Set on a Claude row that runs on a named account, chosen by the caller or
   * stored for the workspace. Such a row has no owner here, so this tells
   * "a named account" from "cannot tell".
   */
  readonly namedAccount?: true;
  readonly snapshot?: PlanLimitOwnerSnapshot;
  readonly state: LaneStateResult;
}

/** The lane owner rules the lookup uses. */
export type LaneLimitOwnerRules = Pick<
  LaneOwnerResolver,
  'resolveOwnerForLane' | 'ownerForPtahCliKey' | 'lastLaneOwner'
>;
/** The snapshot read the lookup uses. */
export type LaneLimitSnapshots = Pick<PlanUsageService, 'getOwnerSnapshot'>;
/** The ledger read for owners that are not read from their provider. */
export type LaneLimitLedger = Pick<PlanLimitLedgerService, 'snapshotFor'>;

interface LaneRead {
  readonly owner?: QuotaOwnerRef;
  readonly namedAccount?: true;
  readonly snapshot?: PlanLimitOwnerSnapshot;
}

type LaneOutcome =
  | { readonly kind: 'read'; readonly read: LaneRead }
  | { readonly kind: 'missed'; readonly failure: LaneLookupFailure };

const NO_USAGE_SOURCE_CLIS: ReadonlySet<CliType> = new Set([
  'copilot',
  'cursor',
  'pi',
]);

const TIMED_OUT: LaneOutcome = { kind: 'missed', failure: 'timed-out' };
const CANCELLED: LaneOutcome = { kind: 'missed', failure: 'failed' };

@injectable()
export class LaneLimitLookupService {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_OWNER_RESOLVER)
    private readonly owners: LaneLimitOwnerRules,
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE)
    private readonly snapshots: LaneLimitSnapshots,
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER)
    private readonly ledger: LaneLimitLedger,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_SELECTION_READER, {
      isOptional: true,
    })
    private readonly accountSelections?: ClaudeAccountSelectionReader,
    @inject(AgentSpawnEnvironment, { isOptional: true })
    private readonly spawnEnvironment?: Pick<
      AgentSpawnEnvironment,
      'workspaceRoot'
    >,
  ) {}

  /** One result per row, in row order. Never rejects. */
  async lookup<R extends LaneLimitLookupRow>(
    rows: readonly R[],
    options: LaneLimitLookupOptions = {},
  ): Promise<Array<LaneLimitResult<R>>> {
    if (rows.length === 0) return [];
    const outcomes = await Promise.all(
      rows.map((row) => this.lookupRow(row, options)),
    );
    const now = Date.now();
    return rows.map((row, index) => this.toResult(row, outcomes[index], now));
  }

  /** Each lane owns its timer and cancellation, so one lane's timeout never fails a peer. */
  private async lookupRow(
    row: LaneLimitLookupRow,
    options: LaneLimitLookupOptions,
  ): Promise<LaneOutcome> {
    const controller = new AbortController();
    const { signal } = options;
    const onCallerAbort = (): void => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onCallerAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<LaneOutcome>((resolve) => {
      timer = setTimeout(
        () => resolve(TIMED_OUT),
        options.deadlineMs ??
          limitLookupDeadlineMs(
            row.cli,
            row.providerId,
            row.quotaOwner?.providerId,
          ),
      );
      timer.unref?.();
    });
    const cancelled = new Promise<LaneOutcome>((resolve) => {
      if (controller.signal.aborted) resolve(CANCELLED);
      else
        controller.signal.addEventListener('abort', () => resolve(CANCELLED), {
          once: true,
        });
    });
    try {
      return await Promise.race([
        this.readLane(row, controller.signal, {
          allowCliFallback: options.allowCliFallback === true,
          ...(options.refresh !== undefined && { refresh: options.refresh }),
          ...(options.background !== undefined && {
            background: options.background,
          }),
        }),
        deadline,
        cancelled,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
      controller.abort();
    }
  }

  /** The lane's owner and snapshot. Settles as a `failed` outcome on a throw. */
  private async readLane(
    row: LaneLimitLookupRow,
    signal: AbortSignal,
    readOptions: LaneReadOptions,
  ): Promise<LaneOutcome> {
    try {
      const noUsageSource = NO_USAGE_SOURCE_CLIS.has(row.cli);
      if (row.cli === 'codex' || row.cli === 'codex-api') {
        const connection =
          row.nativeConnectionId ??
          row.providerId ??
          row.quotaOwner?.providerId;
        if (
          row.cli === 'codex-api' ||
          row.providerId === 'codex-api' ||
          connection === 'codex-api'
        ) {
          // Preserve a recorded home even when the current host uses another home.
          const owner =
            row.quotaOwner?.providerId === 'codex-api'
              ? row.quotaOwner
              : await this.owners.resolveOwnerForLane(
                  row.cli,
                  row.model,
                  'codex-api',
                );
          return { kind: 'read', read: { owner } };
        }
        if (row.quotaOwner?.providerId === 'codex-api')
          return { kind: 'read', read: {} };
      }
      if (row.nativeConnectionId === 'gemini-api') {
        const owner = await this.owners.resolveOwnerForLane(
          row.cli,
          row.model,
          row.nativeConnectionId,
          row.quotaOwner,
        );
        return { kind: 'read', read: { owner } };
      }
      const claude =
        row.cli === 'claude' && !row.quotaOwner
          ? await this.claudeOwnerOf(row)
          : undefined;
      const owner =
        row.quotaOwner ?? (claude ? claude.owner : await this.ownerOf(row));
      const namedAccount = claude?.namedAccount;
      // The ambient Copilot placeholder represents no verified account.
      const sharedCopilotOwner =
        row.cli === 'copilot' && owner?.key === copilotLaneOwner().key;
      if (
        sharedCopilotOwner ||
        (!owner && (noUsageSource || row.cli === 'grok'))
      ) {
        const synthetic: QuotaOwnerRef = {
          key: `${row.cli}#unknown:no-usage-source`,
          providerId: row.cli,
          identityKind: 'unknown',
          label: `${row.cli} account`,
        };
        // Nothing to read, but the ledger may still hold evidence recorded
        // under this synthetic key (U9).
        return {
          kind: 'read',
          read: {
            owner: synthetic,
            snapshot: snapshotWithoutRead(
              synthetic,
              NO_USAGE_SOURCE,
              this.ledger,
            ),
          },
        };
      }
      if (!owner) {
        return {
          kind: 'read',
          read: namedAccount ? { namedAccount } : {},
        };
      }
      const plan = noUsageSource
        ? NO_USAGE_SOURCE
        : planOwnerRead(owner, {
            ptahCliId: row.ptahCliId,
            cliSessionId: row.cliSessionId,
            ...(row.claudeRoute && { claudeRoute: row.claudeRoute }),
          });
      if (!plan) return { kind: 'read', read: { owner } };
      const snapshot =
        plan.kind === 'read'
          ? await this.snapshots.getOwnerSnapshot(plan.target, {
              signal,
              ...readOptions,
            })
          : snapshotWithoutRead(owner, plan, this.ledger);
      return { kind: 'read', read: { owner, snapshot } };
    } catch (error: unknown) {
      // A read cancelled at the deadline already counts as `timeout`; only a
      // real failure is logged, and only its kind: an owner or reader error
      // may quote a secret store or a response body.
      if (!signal.aborted) {
        this.logger.debug('[LaneLimitLookup] lane lookup failed', {
          cli: row.cli,
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
      return { kind: 'missed', failure: 'failed' };
    }
  }

  /**
   * A Claude row's owner. A row on a named account has none, and says so in
   * `namedAccount`.
   */
  private async claudeOwnerOf(
    row: LaneLimitLookupRow,
  ): Promise<{ owner?: QuotaOwnerRef; namedAccount?: true }> {
    const fingerprint =
      row.claudeRoute?.routeFingerprint ?? laneRouteFingerprint(row);
    if (fingerprint === null) return {};
    if (fingerprint !== undefined) {
      return {
        owner: this.owners.lastLaneOwner({
          cli: row.cli,
          accountRouteFingerprint: fingerprint,
        }),
      };
    }
    if (row.resumeState === 'unknown') return {};
    const explicit = row.accountSelection;
    if (explicit?.kind === 'named') return { namedAccount: true };
    if (
      row.resumeState !== 'known' &&
      (!explicit || explicit.kind === 'omitted') &&
      this.accountSelections
    ) {
      // Missing context or unreadable storage cannot prove an ambient route.
      if (!this.spawnEnvironment) return {};
      try {
        const root = this.spawnEnvironment.workspaceRoot();
        let stored = await this.accountSelections.readStoredSelection(
          root,
          'lane',
        );
        if (stored.revision === -1) {
          const mainRoot = worktreeMainRoot(root);
          if (mainRoot !== null && mainRoot !== root) {
            stored = await this.accountSelections.readStoredSelection(
              mainRoot,
              'lane',
            );
          }
        }
        if (stored.profileId !== null) return { namedAccount: true };
      } catch {
        // degradation-audit: optional-capability - an unreadable selection store leaves the owner unknown, so no limit is shown for that lane.
        return {};
      }
    }
    return { owner: await this.owners.resolveOwnerForLane(row.cli, row.model) };
  }

  /**
   * The lane's owner by its rule: the CLI's own store or account home, or a
   * Ptah CLI agent's stored Ollama Cloud key. Any other Ptah CLI lane (Claude
   * and the rest) learns its owner only from a run: its own `accountInfo()`
   * (`row.quotaOwner`), else the last known owner a run of that lane carried.
   * No-meter and CLI-store lanes can also fall back to a remembered owner.
   */
  private async ownerOf(
    row: LaneLimitLookupRow,
  ): Promise<QuotaOwnerRef | undefined> {
    let resolved: QuotaOwnerRef | undefined;
    if (row.cli !== 'ptah-cli') {
      resolved = await this.owners.resolveOwnerForLane(row.cli, row.model);
      if (
        !NO_USAGE_SOURCE_CLIS.has(row.cli) &&
        row.cli !== 'grok' &&
        row.cli !== 'kimi'
      ) {
        return resolved;
      }
      if (resolved && resolved.identityKind !== 'unknown') return resolved;
    } else if (row.providerId === 'ollama-cloud' && row.ptahCliId) {
      return this.owners.ownerForPtahCliKey(row.ptahCliId, row.providerId);
    }
    // An account-bound lane reads only the owner remembered under its own
    // route; an unreadable binding reads none rather than the ambient one.
    const fingerprint =
      row.claudeRoute?.routeFingerprint ?? laneRouteFingerprint(row);
    if (fingerprint === null) return resolved;
    return (
      this.owners.lastLaneOwner({
        cli: row.cli,
        ...(row.cli === 'ptah-cli' && { ptahCliId: row.ptahCliId }),
        ...(fingerprint !== undefined && {
          accountRouteFingerprint: fingerprint,
        }),
      }) ?? resolved
    );
  }

  private toResult<R extends LaneLimitLookupRow>(
    row: R,
    outcome: LaneOutcome,
    now: number,
  ): LaneLimitResult<R> {
    const ctx = {
      now,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
    };
    if (outcome.kind === 'missed') {
      return {
        row,
        lookup: outcome.failure === 'timed-out' ? 'timeout' : 'failed',
        ...(row.quotaOwner && { owner: row.quotaOwner }),
        state: classifyLaneState(undefined, {
          ...ctx,
          lookupFailure: outcome.failure,
        }),
      };
    }
    const { owner, snapshot, namedAccount } = outcome.read;
    const providerId = snapshot?.owner.providerId;
    const modelScope =
      providerId !== undefined &&
      (modelPoolKeyForScope(providerId, row.model) ??
        modelPoolKeyForModel(providerId, row.model))
        ? row.model
        : row.modelScope;
    const scopedSnapshot =
      snapshot && row.cli === 'antigravity'
        ? {
            ...snapshot,
            windows: snapshot.windows.filter(
              (window) =>
                !window.group ||
                normalizeModelPoolWindow(snapshot.owner.providerId, window)
                  .modelScope !== undefined,
            ),
          }
        : snapshot;
    return {
      row,
      lookup: owner ? 'ok' : 'no-owner',
      ...(owner && { owner }),
      ...(namedAccount && { namedAccount }),
      ...(snapshot && { snapshot }),
      state: classifyLaneState(
        scopedSnapshot
          ? applicableLimits(scopedSnapshot, modelScope)
          : undefined,
        ctx,
      ),
    };
  }
}
