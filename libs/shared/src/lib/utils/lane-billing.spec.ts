import { laneBillingMode } from './lane-billing';
import type { PlanLimitOwnerSnapshot } from '../types/plan-limit.types';

type Snap = Pick<
  PlanLimitOwnerSnapshot,
  'statusReason' | 'apiKeyUsage' | 'windows'
> & { owner?: { identityKind?: string } };
const win = {} as PlanLimitOwnerSnapshot['windows'][number];

describe('laneBillingMode', () => {
  it('is unknown for a missing snapshot', () => {
    expect(laneBillingMode(null)).toBe('unknown');
    expect(laneBillingMode(undefined)).toBe('unknown');
  });
  it('is api-key for the no-subscription-quota status', () => {
    const s = {
      statusReason: 'api-key-no-subscription-quota',
      windows: [win],
    } as Snap;
    expect(laneBillingMode(s)).toBe('api-key');
  });
  it('is api-key when apiKeyUsage is present', () => {
    const s = {
      apiKeyUsage: {} as NonNullable<Snap['apiKeyUsage']>,
      windows: [],
    } as unknown as Snap;
    expect(laneBillingMode(s)).toBe('api-key');
  });
  it('is subscription with any window', () => {
    expect(laneBillingMode({ windows: [win] } as Snap)).toBe('subscription');
  });
  it('is unknown without windows', () => {
    expect(laneBillingMode({ windows: [] } as Snap)).toBe('unknown');
  });
  it('is api-key for a credential owner with no spend ledger (review finding 7)', () => {
    const s = { owner: { identityKind: 'credential' }, windows: [] } as Snap;
    expect(laneBillingMode(s)).toBe('api-key');
  });
});
