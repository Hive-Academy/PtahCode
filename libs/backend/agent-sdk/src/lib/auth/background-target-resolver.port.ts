import type { BackgroundRole, ProviderTierScope, SetupPairState } from '@ptah-extension/shared';
import type { BackgroundRunTarget } from '../background-run/background-run.types';
import type { ResolvedSetupSnapshot, WorkspaceLlmSnapshot } from './workspace-llm-resolver.port';

export interface BackgroundTargetRequest {
  readonly role: BackgroundRole;
  readonly providerId: string;
  readonly model: string;
  readonly scope: ProviderTierScope;
  readonly workspaceRoot: string;
  readonly authSource?: BackgroundRunTarget['authSource'];
}

/** The stored preferences, including nulls, before resolving an effective pair. */
export interface SavedSetupPair {
  readonly provider: string | null;
  readonly model: string | null;
  readonly provenance: 'set' | 'unset';
}

export type SetupPin = Pick<SavedSetupPair, 'provider' | 'model'>;

export type SetupTargetResolution =
  | {
      readonly kind: 'ready-sdk';
      readonly snapshot: ResolvedSetupSnapshot;
      readonly target: BackgroundRunTarget;
      readonly saved: SavedSetupPair;
    }
  | {
      readonly kind: 'ready-native';
      readonly target: BackgroundRunTarget;
      readonly saved: SavedSetupPair;
    }
  | { readonly kind: 'state'; readonly state: SetupPairState; readonly saved: SavedSetupPair };

export type WorkspaceTargetResolution =
  | { readonly kind: 'ready-sdk'; readonly snapshot: WorkspaceLlmSnapshot; readonly target: BackgroundRunTarget }
  | { readonly kind: 'ready-native'; readonly target: BackgroundRunTarget };

export type SetupLaunch =
  | { readonly kind: 'sdk'; readonly snapshot: ResolvedSetupSnapshot; readonly target: BackgroundRunTarget }
  | { readonly kind: 'native'; readonly target: BackgroundRunTarget };

/**
 * Opt-in resolution for background work. Previews and reads can resolve without
 * an owner. Actual launches pass the signal from the router's job owner.
 */
export interface IBackgroundTargetResolver {
  /** Resolve the provider, model and auth once into a frozen target. */
  resolveTarget(request: BackgroundTargetRequest, signal?: AbortSignal): Promise<BackgroundRunTarget>;

  /** Resolve a pinned, model-only or unset Setup pair, retaining the saved values. */
  resolveSetupTarget(
    workspaceRoot: string | undefined,
    setupPin: SetupPin,
    signal?: AbortSignal,
  ): Promise<SetupTargetResolution>;

  /** Resolve the eligible, authenticated active pair with fallback provenance. */
  resolveFallbackTarget(
    role: BackgroundRole,
    workspaceRoot: string,
    signal?: AbortSignal,
  ): Promise<BackgroundRunTarget>;

  /** Return the effective workspace pair and the SDK snapshot whose auth the target captures. */
  resolveWorkspaceTarget(
    role: BackgroundRole,
    workspaceRoot: string | undefined,
    signal?: AbortSignal,
  ): Promise<WorkspaceTargetResolution>;

  /** Recheck quota for this exact target without resolving the pair or auth again. */
  assertTargetDispatchable(target: BackgroundRunTarget): Promise<void>;
}
