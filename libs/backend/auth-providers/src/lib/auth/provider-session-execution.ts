/**
 * The provider-session branch of `WorkspaceProviderProfileResolver`: which
 * provider session a chat resolves to, and its credential-free seed. Pure
 * apart from the registry reads, so the resolver only delegates.
 */
import { AuthRequiredError } from '@ptah-extension/agent-sdk';
import { normalizeCodexWorkspaceKey } from '@ptah-extension/codex-runtime';
import {
  getAnthropicProvider,
  getProviderSessionProfile,
  nativeSessionCredentialKind,
  sessionRuntimeIdentityMismatch,
  type ProviderSessionProfileId,
} from '@ptah-extension/shared';
import {
  isClaudeModel,
  isStoredModelOffered,
  type CachedModelIdsReader,
} from './stored-model-offer';
import type {
  ExecutionProfileRequest,
  ResolvedExecutionProfile,
} from './workspace-provider-profile-resolver';

/** The provider-session provider and profile a chat resolves to. */
export interface ProviderSessionTarget {
  readonly providerId: string;
  readonly profile: ProviderSessionProfileId;
}

/**
 * The caller projects the stored binding with its original evidence before
 * target selection. Never reconstruct that evidence from current settings.
 * Use the projected binding, or a new session whose workspace's
 * active provider is a provider-session entry. Any other stored identity
 * keeps its own runtime. `activeProviderId` is read only for a new session.
 */
export function providerSessionTargetOf(
  input: ExecutionProfileRequest,
  activeProviderId: () => string,
): ProviderSessionTarget | undefined {
  const { existingIdentity } = input;
  if (existingIdentity?.runtime === 'provider-session') {
    return {
      providerId: existingIdentity.providerId,
      profile: existingIdentity.providerSession.profile,
    };
  }
  if (existingIdentity) return undefined;
  const providerId = activeProviderId();
  const profile = getProviderSessionProfile(providerId);
  return profile ? { providerId, profile } : undefined;
}

/**
 * Credential-free seed for a provider-session chat. Only the main chat may
 * run one (A9: gateway and lanes are refused), only on a host that lists
 * the profile, and a resume must match the stored binding.
 */
export function resolveProviderSessionExecution(
  input: ExecutionProfileRequest,
  target: ProviderSessionTarget,
  cachedModelIds: CachedModelIdsReader,
  activeProviderId: () => string,
): Extract<ResolvedExecutionProfile, { runtime: 'provider-session' }> {
  const { workspacePath, requestedModel, existingIdentity } = input;
  const { providerId, profile } = target;
  const name = getAnthropicProvider(providerId)?.name ?? providerId;
  if (getProviderSessionProfile(providerId) !== profile) {
    const action = existingIdentity ? 'resume' : 'start';
    throw new AuthRequiredError(
      `Cannot ${action} ${name} session: profile changed.`,
    );
  }
  if (input.consumer !== 'chat') {
    const recoveryHint =
      'Choose another provider for this workspace in Settings and retry.';
    throw new AuthRequiredError(
      `${name} runs only in Ptah's main chat; messaging-gateway and lane turns cannot use it. ${recoveryHint}`,
      { providerId, recoveryHint },
    );
  }
  if (!input.hostCapabilities.providerSessions?.includes(profile)) {
    throw new AuthRequiredError(
      // Pi is built in. The desktop app lists it when a saved model is usable.
      profile === 'pi'
        ? 'Pi is not ready. In the Ptah desktop app, check that a model is selected for Pi.'
        : `This session requires a host with ${name} support.`,
      {
        providerId,
        recoveryHint:
          profile === 'pi'
            ? 'Open the Pi settings in the Ptah desktop app and check its model.'
            : `Use the Ptah desktop app with ${name} installed, or choose another provider in Settings.`,
      },
    );
  }
  if (existingIdentity && existingIdentity.runtime !== 'provider-session') {
    throw new AuthRequiredError(
      `Cannot resume ${name} session: runtime changed.`,
    );
  }
  const resume = existingIdentity;
  let workspaceId: string;
  let storedWorkspaceId: string | undefined;
  try {
    // The Codex workspace key is the lexical identity key for every native
    // runtime: case-folded on win32, roots kept, drive-less rooted paths
    // refused, idempotent.
    workspaceId = normalizeCodexWorkspaceKey(workspacePath, process.platform);
    if (resume) {
      storedWorkspaceId = normalizeCodexWorkspaceKey(
        resume.workspaceId,
        process.platform,
      );
    }
  } catch {
    // Not a sign-in problem: no providerId, like the Codex equivalent.
    throw new AuthRequiredError(
      `Cannot use ${name} session: workspaceId is invalid.`,
    );
  }
  if (resume) {
    const mismatch = sessionRuntimeIdentityMismatch(
      { ...resume, workspaceId: storedWorkspaceId ?? workspaceId },
      { ...resume, providerId, workspaceId, providerSession: { profile } },
    );
    if (mismatch) {
      throw new AuthRequiredError(
        `Cannot resume ${name} session: ${mismatch} changed.`,
      );
    }
  }
  const credentialKind = nativeSessionCredentialKind(providerId);
  const model =
    profile === 'pi'
      ? !resume && input.requestedModelIsStored
        ? undefined
        : requestedModel.trim() || undefined
      : providerSessionModel(
          providerId,
          cachedModelIds,
          requestedModel,
          input.requestedModelIsStored === true,
          activeProviderId,
        );
  return {
    runtime: 'provider-session',
    seed: {
      providerId,
      profile,
      consumer: 'chat',
      workspacePath,
      workspaceId,
      ...(model !== undefined ? { model } : {}),
      ...(resume ? { existingIdentity: resume } : {}),
      ...(!resume && credentialKind ? { credentialKind } : {}),
      ...(credentialKind === 'api-key' ? { billingBasis: 'api-key' } : {}),
    },
  };
}

/**
 * The model a provider session starts on; `undefined` is the provider's own
 * default. Blank and Claude aliases never pass. With a cached catalog only an
 * offered id passes (a Claude id too: agy offers `claude-opus-5-5`). Without
 * one, an explicit choice passes (the provider is the authority on it), and a
 * stored setting passes only when it was read from this provider's own slot
 * (the workspace's active provider is the session's provider) and no other
 * provider is known to offer it. Before that rule a resume right after an app
 * restart (no catalog warmed yet) dropped the saved model and the session ran
 * on the provider default (live test: `gemini-4-neon` for a session saved on
 * `gemini-4-hydrogen-low`).
 */
function providerSessionModel(
  providerId: string,
  cachedModelIds: CachedModelIdsReader,
  requestedModel: string,
  isStored: boolean,
  activeProviderId: () => string,
): string | undefined {
  const requested = requestedModel.trim();
  if (!requested) return undefined;
  const catalog = cachedModelIds(providerId);
  if (catalog) return catalog.includes(requested) ? requested : undefined;
  if (isClaudeModel(requested)) return undefined;
  if (!isStored) return requested;
  return activeProviderId() === providerId &&
    isStoredModelOffered(requested, providerId, cachedModelIds)
    ? requested
    : undefined;
}
