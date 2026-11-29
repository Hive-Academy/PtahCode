/**
 * Plan-usage reader contracts (TASK_2026_596, Component 6).
 *
 * A reader turns one owner's provider source into windows. The plan-usage
 * service picks the reader by provider id (a plain record of functions, not a
 * plugin registry), hands it the target, and merges the reading with ledger
 * evidence.
 *
 * Backend only: none of these types crosses RPC. A target never carries a
 * secret — `credentialRef` says where one lives, and the service resolves it
 * through `PlanCredentialSource` just before the single reader call.
 */
import type {
  PlanLimitOwnerSnapshot,
  OwnerLimitEvidence,
  PlanLimitStatusReason,
  QuotaOwnerRef,
  UsageSourceLabel,
} from '@ptah-extension/shared';
import type { ClaudeAccountRoute } from '@ptah-extension/auth-providers-tokens';
import type { PlanSecret } from '../plan-credential.source';

/**
 * Where a reader's secret lives. Targets that need none (Claude subscription,
 * Codex account home, local CLI stores) carry no reference.
 */
export type PlanCredentialRef =
  | { readonly kind: 'provider-key'; readonly providerId: string }
  | { readonly kind: 'ptah-cli-key'; readonly ptahCliId: string }
  /**
   * An Ollama Cloud Ptah CLI agent: its own key when it holds a real one;
   * the shared `ollama-cloud` provider key when its slot is empty or holds the
   * ollama.com sign-in placeholder (`usesOllamaSignInFallback`) — the same
   * rule `ProviderOwnerResolver.ownerForPtahCli` resolves the owner by.
   */
  | { readonly kind: 'ollama-cloud-agent-key'; readonly ptahCliId: string };

/**
 * Selects which live session's query a probe-backed reader calls. A handle,
 * never a credential lookup.
 */
export interface PlanSessionHandle {
  readonly kind: 'session';
  readonly sessionId: string;
}

/** Stored Claude profile directory for OAuth usage reads. */
export interface ClaudeUsageDirectory {
  readonly kind: 'stored-profile-usage';
  readonly profileId: string;
  readonly canonicalConfigDir: string;
}

/** One owner whose limits are to be read. */
export interface PlanOwnerTarget {
  readonly providerId: string;
  readonly ownerRef: QuotaOwnerRef;
  readonly credentialRef?: PlanCredentialRef;
  readonly sessionHandle?: PlanSessionHandle;
  /** Backend-only certified source; never copied to the public snapshot. */
  readonly claudeRoute?: ClaudeAccountRoute;
  readonly claudeUsageDir?: ClaudeUsageDirectory;
  /** A CLI session created by Ptah; readers must never discover sessions. */
  readonly cliSessionId?: string;
}

/** Everything one reader call gets. */
export interface PlanUsageReadRequest {
  readonly target: PlanOwnerTarget;
  /** Resolved from `target.credentialRef` for this call only; never kept. */
  readonly credential?: PlanSecret;
  readonly refresh: boolean;
  readonly allowCliFallback?: boolean;
  /** Called when the source discards its pre-refresh account readings. */
  readonly onRefreshInvalidated?: () => void;
  /**
   * Local CLI accounting range expressed as OpenCode's `--days` value.
   * `0` means today. Omitted leaves the CLI's default aggregation intact.
   */
  readonly localUsageDays?: number;
  readonly signal?: AbortSignal;
}

/**
 * What a reader reports for its owner. The service adds the owner, ledger
 * evidence (`ownerEvidence`, `cooldown`) and the stale rule (`staleSince`).
 * Window instants keep the time they were observed at the source, never the
 * time they were re-served.
 */
export type PlanUsageReading = Omit<
  PlanLimitOwnerSnapshot,
  'owner' | 'ownerEvidence' | 'cooldown' | 'staleSince'
> & {
  /** Failed source proof must not read or update the owner's cached windows. */
  readonly sourceInvalid?: boolean;
  /** Provider gate evidence with no named rate window. */
  readonly providerOwnerEvidence?: OwnerLimitEvidence;
  /** A fresh provider API reading clears older provider owner evidence. */
  readonly providerOwnerClear?: true;
  /** Private source cooldown hint in milliseconds; never copied to a snapshot. */
  readonly retryAfterMs?: number;
  /** Start of the provider request; evidence observed later must survive its response. */
  readonly requestedAt?: number;
};

/** Reads one provider's plan usage. A throw maps to `service-unavailable`. */
export type PlanUsageReader = (
  request: PlanUsageReadRequest,
) => Promise<PlanUsageReading>;

export type { UsageSourceLabel } from '@ptah-extension/shared';
export type UsageFailureReason = PlanLimitStatusReason | 'source-not-applicable';

export interface UsageSource {
  readonly id: string;
  readonly label: UsageSourceLabel;
  read(request: PlanUsageReadRequest): Promise<UsageSourceResult>;
}

export type UsageSourceResult =
  | { readonly ok: true; readonly source: UsageSourceLabel; readonly readAt: number; readonly reading: PlanUsageReading }
  | { readonly ok: false; readonly source: UsageSourceLabel; readonly reason: UsageFailureReason; readonly retryAfter?: number };

export type UsageSourceChain = Readonly<Record<string, readonly UsageSource[]>>;
