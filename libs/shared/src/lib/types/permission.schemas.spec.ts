import { PermissionClosureRequestSchema } from './permission.schemas';

describe('PermissionClosureRequestSchema', () => {
  it.each(['expired', 'unroutable'])('accepts %s and strips answer and origin fields', (kind) => {
    expect(PermissionClosureRequestSchema.parse({
      id: 'request-1', kind, decision: 'deny', origin: 'host-disposal', reason: 'forged',
    })).toEqual({ id: 'request-1', kind });
  });

  it.each([
    { id: '', kind: 'expired' },
    { id: 'request-1', kind: 'host-teardown' },
    { id: 'request-1', decision: 'deny' },
  ])('rejects an invalid closure request %j', (request) => {
    expect(PermissionClosureRequestSchema.safeParse(request).success).toBe(false);
  });
});
