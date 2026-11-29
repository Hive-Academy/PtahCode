import { AntigravityCliAdapter } from './antigravity-cli.adapter';

describe('AntigravityCliAdapter.ensureTokensFresh', () => {
  it('leaves sign-in to ACP on open', async () => {
    await expect(new AntigravityCliAdapter().ensureTokensFresh()).resolves.toBe(false);
  });
});
