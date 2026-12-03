/**
 * `buildTierCapabilityEnv` — the tier `_SUPPORTED_CAPABILITIES` env from the
 * capabilities a provider declares for its live models
 * (`liveModelCapabilities`).
 *
 * The runtime gates effort per model id and does not recognise non-Claude ids,
 * so without these keys effort is silently dropped for such providers. The
 * value is an allowlist, so a tier is written only when its model declares a
 * list — never a partial or guessed one.
 *
 * No built-in provider declares live capabilities today, so the registry
 * lookup is stubbed for a fake provider id; every other id reads the real
 * registry.
 */

import 'reflect-metadata';

import type { ModelCapability } from '@ptah-extension/shared';

const FAKE_PROVIDER_ID = 'fake-capable-provider';
const FAKE_CAPABILITIES: readonly ModelCapability[] = [
  'thinking',
  'interleaved_thinking',
  'effort',
  'xhigh_effort',
  'max_effort',
];

jest.mock('@ptah-extension/shared', () => {
  const actual = jest.requireActual('@ptah-extension/shared');
  // Literals repeated here: a jest.mock factory may not close over
  // module-scope variables (it is hoisted above them).
  return {
    ...actual,
    getProviderLiveModelCapabilities: (providerId: string) =>
      providerId === 'fake-capable-provider'
        ? [
            'thinking',
            'interleaved_thinking',
            'effort',
            'xhigh_effort',
            'max_effort',
          ]
        : actual.getProviderLiveModelCapabilities(providerId),
  };
});

import { getProviderLiveModelCapabilities } from '@ptah-extension/shared';
import {
  buildTierCapabilityEnv,
  buildTierEnvDefaults,
} from './sdk-model-service';

const CAPABILITIES = FAKE_CAPABILITIES.join(',');

const TIERS = {
  opus: 'fake-opus',
  sonnet: 'fake-sonnet',
  haiku: 'fake-haiku',
};

describe('buildTierCapabilityEnv', () => {
  it('writes the declared live capabilities for every tier with a model id', () => {
    expect(buildTierCapabilityEnv(FAKE_PROVIDER_ID, TIERS)).toEqual({
      ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: CAPABILITIES,
      ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES: CAPABILITIES,
      ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES: CAPABILITIES,
    });
  });

  it('applies to a live id that no repository list knows', () => {
    expect(
      buildTierCapabilityEnv(FAKE_PROVIDER_ID, { opus: 'catalogue-new' }),
    ).toEqual({
      ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: CAPABILITIES,
    });
  });

  it('skips tiers with no model id', () => {
    expect(
      buildTierCapabilityEnv(FAKE_PROVIDER_ID, { opus: 'x', sonnet: '' }),
    ).toEqual({
      ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: CAPABILITIES,
    });
  });

  it('leaves the key unset for a provider that declares no capabilities', () => {
    expect(getProviderLiveModelCapabilities('z-ai')).toBeUndefined();
    expect(
      buildTierCapabilityEnv('z-ai', { opus: 'glm-x', sonnet: 'glm-y' }),
    ).toEqual({});
  });

  it('returns an empty env for an unknown provider', () => {
    expect(buildTierCapabilityEnv('no-such-provider', TIERS)).toEqual({});
  });

  it('is forwarded to the subprocess env by buildTierEnvDefaults', () => {
    const defaults = buildTierEnvDefaults({
      ANTHROPIC_BASE_URL: 'https://models.example.test/anthropic',
      ANTHROPIC_DEFAULT_OPUS_MODEL: TIERS.opus,
      ...buildTierCapabilityEnv(FAKE_PROVIDER_ID, { opus: TIERS.opus }),
    });
    expect(
      defaults['ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES'],
    ).toBe(CAPABILITIES);
  });
});
