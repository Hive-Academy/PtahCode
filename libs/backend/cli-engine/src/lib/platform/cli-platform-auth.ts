import type { IPlatformAuthProvider } from '@ptah-extension/rpc-handlers';

export class CliPlatformAuth implements IPlatformAuthProvider {
  async getGitHubUsername(): Promise<string | undefined> {
    return undefined;
  }
}
