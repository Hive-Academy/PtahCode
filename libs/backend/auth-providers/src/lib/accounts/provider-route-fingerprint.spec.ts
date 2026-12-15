import { providerRouteFingerprint, type ProviderRouteIdentity } from '@ptah-extension/auth-providers-tokens';

describe('providerRouteFingerprint', () => {
  const identity: ProviderRouteIdentity = {
    volumeId: '2049',
    fileId: '131073',
    birthtimeNs: '1700000000123456789',
  };
  // Regression lock: persisted `route_fingerprint` values depend on this digest.
  const digest = '3e86c1e21566f7fffd1f1a8e84eb9424fbb8bda6863910a30d7d1c3c9162e8fc';

  it('keeps the persisted digest of a known identity', () => {
    expect(providerRouteFingerprint(identity)).toBe(digest);
  });

  it('is stable across calls', () => {
    expect(providerRouteFingerprint({ ...identity })).toBe(providerRouteFingerprint(identity));
  });

  it.each(['volumeId', 'fileId', 'birthtimeNs'] as const)('changes when %s changes', (field) => {
    expect(providerRouteFingerprint({ ...identity, [field]: `${identity[field]}1` })).not.toBe(digest);
  });

  it('returns 64 lower-case hex characters', () => {
    expect(providerRouteFingerprint(identity)).toMatch(/^[0-9a-f]{64}$/);
  });
});
