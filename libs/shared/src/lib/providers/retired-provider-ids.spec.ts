import { getAnthropicProvider } from './provider-registry';
import {
  retiredProviderSuccessor,
  unknownSetupProviderDetail,
} from './retired-provider-ids';

describe('retired provider ids', () => {
  it('maps the retired kimi-code id to the Kimi Code CLI entry, which the registry does know', () => {
    expect(retiredProviderSuccessor('kimi-code')?.id).toBe('kimi-cli');
    expect(getAnthropicProvider('kimi-code')).toBeUndefined();
  });

  it('answers null for live, unknown, empty and prototype ids', () => {
    for (const id of ['kimi-cli', 'retired-vendor', '', null, undefined, 'toString', '__proto__']) {
      expect(retiredProviderSuccessor(id)).toBeNull();
    }
  });

  it('names the replacement for a retired id and keeps the generic wording otherwise', () => {
    expect(unknownSetupProviderDetail('kimi-code', 'kimi-code')).toBe(
      'uses kimi-code, a retired provider id. Its replacement, Kimi Code, runs only as a chat provider, ' +
        'which Setup cannot use. Choose another provider',
    );
    expect(unknownSetupProviderDetail('retired-vendor', 'retired-vendor')).toBe(
      'uses retired-vendor, a provider that is no longer offered',
    );
  });
});
