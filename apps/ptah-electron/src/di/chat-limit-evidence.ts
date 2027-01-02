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

export interface CodexChatLimitEvidenceDeps {
  readonly container: DependencyContainer;
  readonly logger: Pick<Logger, 'error'>;
  /** The session's profile at the start of the turn. */
  readonly profile:
    Pick<CodexExecutionProfile, 'normalizedHome' | 'providerId'> | undefined;
}

/** Files a Codex limit error under the account home that ran the turn. */
export function withCodexChatLimitEvidence(
  callbacks: CodexChatEventCallbacks,
  deps: CodexChatLimitEvidenceDeps,
): CodexChatEventCallbacks {
  return {
    ...callbacks,
    result: (result) => {
      if (result.limitReached && deps.profile) {
        try {
          recordCodexLimit(deps.container, deps.profile, result.limitReached);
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
  container: DependencyContainer,
  profile: NonNullable<CodexChatLimitEvidenceDeps['profile']>,
  limit: CodexLimit,
): void {
  const owners = ownersOf(container);
  const owner =
    profile.providerId === 'codex-api'
      ? owners.ownerForCodexApiHome(profile.normalizedHome)
      : owners.ownerForCodexHome(profile.normalizedHome);
  const ledger = ledgerOf(container);
  const observedAt = Date.now();
  const known = limit.resetsAt !== undefined && limit.resetsAt > observedAt;
  // No chat success clears a mark without a reset, so the wait is estimated.
  // An estimate never replaces a mark that still holds.
  if (
    !known &&
    ledger
      .snapshotFor(owner.key)
      ?.ownerEvidence.some((mark) => (mark.resetsAt ?? 0) > observedAt)
  )
    return;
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
  if (mark.kind === 'owner' && mark.evidence.modelScope)
    ledger.recordOwnerEvidence(owner, mark.evidence);
}
