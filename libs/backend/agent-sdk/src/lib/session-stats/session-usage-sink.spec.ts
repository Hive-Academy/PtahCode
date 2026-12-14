import { parseSessionUsageContribution } from './session-usage-sink';

const contribution = {
  sessionId: 'session-1', producer: 'sdk-owner', runId: 'run-1', turnId: '1',
  eventKey: 'run-1#1', parentSessionId: null, subagentId: null, providerId: null,
  occurredAtMs: 1, revision: 1, models: [], totalCostMicroUsd: null,
  totalCostAuthority: 'unpriced', pricingVersion: null,
} as const;

describe('session usage contribution dimensions', () => {
  it('preserves valid optional dimensions and accepts a dimensionless event', () => {
    expect(parseSessionUsageContribution({ ...contribution, phaseKind: 'implement',
      executorType: 'sdk-subagent' })).toMatchObject({
      phaseKind: 'implement', executorType: 'sdk-subagent',
    });
    const legacy = parseSessionUsageContribution(contribution);
    expect(legacy).not.toBeNull();
    expect(legacy?.phaseKind).toBeUndefined();
    expect(legacy?.executorType).toBeUndefined();
  });

  it('preserves owner attribution and refuses an unknown billing mode', () => {
    expect(parseSessionUsageContribution({ ...contribution, ownerKey: 'owner',
      billingMode: 'api-key' })).toMatchObject({ ownerKey: 'owner', billingMode: 'api-key' });
    expect(parseSessionUsageContribution({ ...contribution, billingMode: 'free' })).toBeNull();
  });

  it('refuses unknown phase and executor values', () => {
    expect(parseSessionUsageContribution({ ...contribution, phaseKind: 'invalid' })).toBeNull();
    expect(parseSessionUsageContribution({ ...contribution, executorType: 'invalid' })).toBeNull();
  });
});

describe('session usage contribution account references', () => {
  it.each([
    ['named', 'profile-a'],
    ['scoped ambient', 'ambient:' + 'a'.repeat(64)],
  ])('preserves a %s reference', (_kind, accountRef) => {
    expect(parseSessionUsageContribution({ ...contribution, accountRef })).toStrictEqual({
      ...contribution,
      accountRef,
    });
  });

  it.each([1, 128])('accepts a reference of length %i', (length) => {
    const accountRef = 'a'.repeat(length);
    expect(parseSessionUsageContribution({ ...contribution, accountRef })?.accountRef).toBe(accountRef);
  });

  it.each([0, 129])('refuses a reference of length %i', (length) => {
    expect(parseSessionUsageContribution({
      ...contribution,
      accountRef: 'a'.repeat(length),
    })).toBeNull();
  });

  it('preserves a contribution without an account reference', () => {
    expect(parseSessionUsageContribution(contribution)).toStrictEqual(contribution);
  });

  it('still refuses unknown fields', () => {
    expect(parseSessionUsageContribution({ ...contribution, unexpected: true })).toBeNull();
  });
});
