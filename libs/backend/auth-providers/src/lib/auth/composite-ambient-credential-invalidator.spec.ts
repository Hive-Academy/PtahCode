import type { AmbientCredentialInvalidatorPort } from '@ptah-extension/auth-providers-tokens';
import type { ProviderAuthEnvVar } from '@ptah-extension/shared';
import { CompositeAmbientCredentialInvalidator } from './composite-ambient-credential-invalidator';

function recorder(): AmbientCredentialInvalidatorPort & {
  seen: ProviderAuthEnvVar[][];
} {
  const seen: ProviderAuthEnvVar[][] = [];
  return {
    seen,
    forgetAmbientCredential: (names) => {
      seen.push([...names]);
    },
  };
}

describe('CompositeAmbientCredentialInvalidator', () => {
  it('forwards one removal to every target', () => {
    const first = recorder();
    const second = recorder();
    new CompositeAmbientCredentialInvalidator(
      first,
      second,
    ).forgetAmbientCredential(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
    expect(first.seen).toEqual([
      ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    ]);
    expect(second.seen).toEqual([
      ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    ]);
  });

  it('reaches later targets even when an earlier one throws', () => {
    // A half-applied removal is the leak this class exists to prevent: the
    // target that was skipped would keep serving the deleted credential.
    const boom = new Error('capture unavailable');
    const failing: AmbientCredentialInvalidatorPort = {
      forgetAmbientCredential: () => {
        throw boom;
      },
    };
    const last = recorder();
    const composite = new CompositeAmbientCredentialInvalidator(failing, last);
    expect(() =>
      composite.forgetAmbientCredential(['ANTHROPIC_API_KEY']),
    ).toThrow(boom);
    expect(last.seen).toEqual([['ANTHROPIC_API_KEY']]);
  });

  it('re-throws the first failure, not the last', () => {
    const first = new Error('first');
    const composite = new CompositeAmbientCredentialInvalidator(
      {
        forgetAmbientCredential: () => {
          throw first;
        },
      },
      {
        forgetAmbientCredential: () => {
          throw new Error('second');
        },
      },
    );
    expect(() =>
      composite.forgetAmbientCredential(['ANTHROPIC_API_KEY']),
    ).toThrow(first);
  });

  it('is a no-op with no targets', () => {
    expect(() =>
      new CompositeAmbientCredentialInvalidator().forgetAmbientCredential([
        'ANTHROPIC_API_KEY',
      ]),
    ).not.toThrow();
  });
});
