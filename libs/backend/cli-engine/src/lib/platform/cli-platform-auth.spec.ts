import { CliPlatformAuth } from './cli-platform-auth';

describe('CliPlatformAuth', () => {
  it('leaves the GitHub username unknown', async () => {
    await expect(new CliPlatformAuth().getGitHubUsername()).resolves.toBeUndefined();
  });
});
