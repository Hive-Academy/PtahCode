import type { BackgroundRunTarget, SavedSetupPair, SetupTargetResolution } from '@ptah-extension/agent-sdk';
import { projectSetupResolution } from './setup-target-projection';

const nativePair = { provider: 'kimi-cli', model: 'kimi-model' };
const nativeTarget: BackgroundRunTarget = {
  runtime: 'provider-session',
  providerId: nativePair.provider,
  model: nativePair.model,
  modelSource: 'pinned',
  authSource: 'pinned',
  scope: 'mainAgent',
};
const nativeSaved: SavedSetupPair = { ...nativePair, provenance: 'set' };

const sdkPair = { provider: 'anthropic', model: 'sonnet' };
const fakeAuth = { env: { ANTHROPIC_AUTH_TOKEN: 'synthetic-test-value' } };
const sdkResolution: Extract<SetupTargetResolution, { kind: 'ready-sdk' }> = {
  kind: 'ready-sdk',
  snapshot: { providerId: sdkPair.provider, model: sdkPair.model, auth: fakeAuth },
  target: {
    runtime: 'claude-sdk',
    providerId: sdkPair.provider,
    model: sdkPair.model,
    modelSource: 'pinned',
    authSource: 'pinned',
    scope: 'mainAgent',
    auth: fakeAuth,
  },
  saved: { ...sdkPair, provenance: 'set' },
};

describe('projectSetupResolution', () => {
  it('projects a native pin from the target', () => {
    expect(projectSetupResolution({
      kind: 'ready-native',
      target: nativeTarget,
      saved: nativeSaved,
    })).toStrictEqual({
      setupPairState: { kind: 'set', pair: nativePair },
      effective: nativePair,
      saved: nativeSaved,
    });
  });

  it('projects an SDK pin from the snapshot', () => {
    expect(projectSetupResolution(sdkResolution)).toStrictEqual({
      setupPairState: { kind: 'set', pair: sdkPair },
      effective: sdkPair,
      saved: { ...sdkPair, provenance: 'set' },
    });
  });

  it('projects an inherited pair with unset provenance and saved nulls', () => {
    const saved: SavedSetupPair = { provider: null, model: null, provenance: 'unset' };
    expect(projectSetupResolution({
      kind: 'ready-native',
      target: { ...nativeTarget, modelSource: 'workspace', authSource: 'inherited-workspace' },
      saved,
    })).toStrictEqual({
      setupPairState: { kind: 'unset', effective: nativePair },
      effective: nativePair,
      saved,
    });
  });

  it('projects a model-only preference as set and preserves the saved null provider', () => {
    const saved: SavedSetupPair = { provider: null, model: nativePair.model, provenance: 'set' };
    expect(projectSetupResolution({
      kind: 'ready-native',
      target: { ...nativeTarget, authSource: 'inherited-workspace' },
      saved,
    })).toStrictEqual({
      setupPairState: { kind: 'set', pair: nativePair },
      effective: nativePair,
      saved,
    });
  });

  it('preserves an invalid pin and its saved null model', () => {
    const state = {
      kind: 'invalid', cause: 'model-missing', source: 'setup', provider: nativePair.provider, model: null,
    } as const;
    const saved: SavedSetupPair = { provider: nativePair.provider, model: null, provenance: 'set' };
    expect(projectSetupResolution({ kind: 'state', state, saved })).toStrictEqual({
      setupPairState: state,
      effective: null,
      saved,
    });
  });

  it.each(['deferred-provider', 'role-exception', 'not-installed', 'runtime-unavailable'] as const)(
    'preserves the %s cause and the nullable attempted model',
    (cause) => {
      const state = { kind: 'unavailable', cause, source: 'setup', provider: nativePair.provider, model: null } as const;
      const saved: SavedSetupPair = { provider: nativePair.provider, model: null, provenance: 'set' };
      expect(projectSetupResolution({ kind: 'state', state, saved })).toStrictEqual({
        setupPairState: state,
        effective: null,
        saved,
      });
    },
  );

  it('preserves cooldown retry timing and unset provenance', () => {
    const state = {
      kind: 'unavailable', cause: 'cooling-down', source: 'workspace',
      provider: nativePair.provider, model: null, retryAfterMs: 4_200,
    } as const;
    const saved: SavedSetupPair = { provider: null, model: null, provenance: 'unset' };
    expect(projectSetupResolution({ kind: 'state', state, saved })).toStrictEqual({
      setupPairState: state,
      effective: null,
      saved,
    });
  });

  it('excludes auth and snapshots from the entire wire payload', () => {
    const saved = { ...sdkResolution.saved, auth: fakeAuth };
    const ready = projectSetupResolution({ ...sdkResolution, saved });
    expect(ready).toStrictEqual({
      setupPairState: { kind: 'set', pair: sdkPair },
      effective: sdkPair,
      saved: sdkResolution.saved,
    });

    const state = { kind: 'unavailable', cause: 'provider-unavailable', source: 'setup', ...sdkPair } as const;
    const stateWithInternals = { ...state, auth: fakeAuth, snapshot: sdkResolution.snapshot };
    expect(projectSetupResolution({ kind: 'state', state: stateWithInternals, saved })).toStrictEqual({
      setupPairState: state,
      effective: null,
      saved: sdkResolution.saved,
    });
  });
});
