import type { DependencyContainer } from 'tsyringe';
import {
  readAcpErrorDetail,
  type AcpPromptError,
  type AcpProviderSessionRuntimeDeps,
} from '@ptah-extension/acp-runtime';
import type { CodexChatEventCallbacks } from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  type PlanLimitLedgerService,
  type ProviderOwnerResolver,
} from '@ptah-extension/auth-providers';
import {
  classifyLaneLimit,
  laneLimitEvidence,
} from '@ptah-extension/cli-agent-runtime';
import type { CodexExecutionProfile } from '@ptah-extension/codex-runtime';
import { resolveCodexBillingOwner } from '@ptah-extension/rpc-handlers';
import { RECENT_FAILURE_RETRY_MS } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';

type CodexLimit = NonNullable<
  Parameters<CodexChatEventCallbacks['result']>[0]['limitReached']
>;
type PromptErrorSession = Parameters<
  NonNullable<AcpProviderSessionRuntimeDeps['onPromptError']>
>[0];

const ledgerOf = (container: DependencyContainer) =>
  container.resolve<PlanLimitLedgerService>(
    AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER,
  );
const ownersOf = (container: DependencyContainer) =>
  container.resolve<ProviderOwnerResolver>(
    AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER,
  );

/** When the owner's mark for the same models ends, while it still holds. */
function heldUntil(
  ledger: PlanLimitLedgerService,
  ownerKey: string,
  modelScope: string | undefined,
  now: number,
): number | undefined {
  return ledger
    .snapshotFor(ownerKey)
    ?.ownerEvidence.find(
      (mark) => mark.modelScope === modelScope && (mark.resetsAt ?? 0) > now,
    )?.resetsAt;
}

export interface CodexChatLimitEvidenceDeps {
  readonly container: DependencyContainer;
  readonly logger: Pick<Logger, 'error' | 'warn'>;
  /** The session's profile at the start of the turn. */
  readonly profile:
    Pick<CodexExecutionProfile, 'normalizedHome' | 'providerId'> | undefined;
  /** The payer the turn was dispatched under; absent outside a turn. */
  readonly billingMode:
    Parameters<typeof resolveCodexBillingOwner>[2] | undefined;
}

/**
 * Files a Codex limit error under the account that paid for the turn. Without
 * a known payer, nothing is marked.
 */
export function withCodexChatLimitEvidence(
  callbacks: CodexChatEventCallbacks,
  deps: CodexChatLimitEvidenceDeps,
): CodexChatEventCallbacks {
  return {
    ...callbacks,
    result: (result) => {
      if (result.limitReached) {
        try {
          recordCodexLimit(deps, result.limitReached);
        } catch (error: unknown) {
          // degradation-audit: reported - the turn still settles; only the limit mark is lost.
          deps.logger.error(
            'Failed to record a Codex chat limit',
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
      return callbacks.result(result);
    },
  };
}

function recordCodexLimit(
  { container, logger, profile, billingMode }: CodexChatLimitEvidenceDeps,
  limit: CodexLimit,
): void {
  if (!profile || !billingMode) return;
  const { owner } = resolveCodexBillingOwner(
    profile.normalizedHome,
    profile.providerId,
    billingMode,
    ownersOf(container),
    logger,
  );
  if (!owner) return;
  const ledger = ledgerOf(container);
  const observedAt = Date.now();
  const known = limit.resetsAt !== undefined && limit.resetsAt > observedAt;
  // No chat success clears a mark without a reset, so the wait is estimated.
  // An estimate never replaces a mark that still holds.
  if (!known && heldUntil(ledger, owner.key, undefined, observedAt)) return;
  ledger.recordOwnerEvidence(owner, {
    observedAt,
    source: 'error-derived',
    resetsAt: known ? limit.resetsAt : observedAt + RECENT_FAILURE_RETRY_MS,
    resetSource: known ? 'error-derived' : 'estimated',
  });
}

/**
 * Files an Antigravity quota error under the CLI store that the session was
 * launched with, for the model pool in use. A Gemini API chat runs the same
 * profile on its own key, so it never marks the subscription.
 */
export function recordAntigravityPromptLimit(
  container: DependencyContainer,
  session: Omit<PromptErrorSession, 'profile'>,
  error: AcpPromptError,
): void {
  if (session.credentialKind === 'api-key') return;
  const observedAt = Date.now();
  const limit = classifyLaneLimit({
    cliOrProvider: 'antigravity',
    texts: [
      [error.message, readAcpErrorDetail(error.data)].filter(Boolean).join(' '),
    ],
    observedAt,
  });
  if (!limit) return;
  const owner = ownersOf(container).ownerForAntigravityAcpLaunch(
    session.baseEnv,
    undefined,
    undefined,
    session.runId,
  );
  const ledger = ledgerOf(container);
  const mark = laneLimitEvidence(
    limit,
    observedAt,
    owner.providerId,
    session.model,
    ledger.snapshotFor(owner.key)?.windows,
  );
  // Without a known pool the mark would block every model of the account.
  if (mark.kind !== 'owner' || !mark.evidence.modelScope) return;
  // An error without its own reset never replaces a held mark with an estimate
  // or an earlier end.
  const { modelScope, resetsAt = 0, resetSource } = mark.evidence;
  const held =
    limit.resetsAt === undefined
      ? heldUntil(ledger, owner.key, modelScope, observedAt)
      : undefined;
  if (held && (resetSource === 'estimated' || held >= resetsAt)) return;
  ledger.recordOwnerEvidence(owner, mark.evidence);
}
