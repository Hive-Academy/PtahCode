import type { SavedSetupPair, SetupTargetResolution } from '@ptah-extension/agent-sdk';
import type { ModelPair, SetupPairState } from '@ptah-extension/shared';

interface SetupTargetProjection {
  setupPairState: SetupPairState;
  effective: ModelPair | null;
  saved: SavedSetupPair;
}

export function projectSetupResolution(resolution: SetupTargetResolution): SetupTargetProjection {
  const { provider, model, provenance } = resolution.saved;
  const saved: SavedSetupPair = { provider, model, provenance };

  if (resolution.kind === 'state') {
    return { setupPairState: copySetupPairState(resolution.state), effective: null, saved };
  }

  const resolved = resolution.kind === 'ready-sdk' ? resolution.snapshot : resolution.target;
  const effective: ModelPair = { provider: resolved.providerId, model: resolved.model };
  const setupPairState: SetupPairState = provenance === 'set'
    ? { kind: 'set', pair: effective }
    : { kind: 'unset', effective };
  return { setupPairState, effective, saved };
}

/** Copy only wire fields, even if the resolver attaches internal metadata. */
function copySetupPairState(state: SetupPairState): SetupPairState {
  switch (state.kind) {
    case 'set': {
      const { provider, model } = state.pair;
      return { kind: 'set', pair: { provider, model } };
    }
    case 'unset': {
      const { provider, model } = state.effective;
      return { kind: 'unset', effective: { provider, model } };
    }
    case 'invalid': {
      const { kind, source, provider, model, cause } = state;
      return { kind, source, provider, model, cause };
    }
    case 'unavailable': {
      const { kind, source, provider, model, cause } = state;
      switch (cause) {
        case 'cooling-down':
          return { kind, source, provider, model, cause, retryAfterMs: state.retryAfterMs };
        case 'provider-unavailable':
          return { kind, source, provider, model, cause };
        default:
          return { kind, source, provider, model, cause };
      }
    }
  }
}
