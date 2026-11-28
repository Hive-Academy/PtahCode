import { AntigravityCliAdapter } from './antigravity-cli.adapter';

describe('AntigravityCliAdapter.ensureTokensFresh', () => {
  it('defers sign-in readiness to ACP', async () => {
    await expect(new AntigravityCliAdapter().ensureTokensFresh()).resolves.toBe(true);
  });
});
