import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse, type TomlTable } from 'smol-toml';
import type {
  CodexAccountProbe,
  CodexAccountProbeResult,
  CodexHomeAuthReader,
  CodexUsageEligibility,
} from '@ptah-extension/codex-runtime';
import type { ICodexAuthService } from './codex-provider.types';

export { resolveCodexHome } from '@ptah-extension/codex-runtime';

/** Whether the host explicitly supplied an empty Codex home. */
export function isCodexHomeExplicitlyEmpty(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    environment['CODEX_HOME'] === '' ||
    (environment['CODEX_HOME'] === undefined &&
      environment['HOME'] === '' &&
      !environment['USERPROFILE'])
  );
}

function accountHome(home: string): string {
  const path = resolve(home);
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: optional-capability - a home can be absent before sign-in.
    return path;
  }
}

export class CodexHomeAuthService implements CodexHomeAuthReader {
  constructor(private readonly accountProbe: () => Pick<CodexAccountProbe, 'probe' | 'clearCache' | 'watch'>) {}

  forHome(home: string): ICodexAuthService {
    return new HomeAuthState(accountHome(home), this.accountProbe);
  }

  isAuthenticated(home: string): Promise<boolean> {
    return this.forHome(home).isAuthenticated();
  }

  getUsageEligibility(home: string): Promise<CodexUsageEligibility> {
    return this.forHome(home).getAccountUsageEligibility();
  }

  watch(home: string, listener: Parameters<CodexHomeAuthReader['watch']>[1]) {
    return this.accountProbe().watch(accountHome(home), listener);
  }
}

class HomeAuthState implements ICodexAuthService {
  constructor(
    private readonly home: string,
    private readonly accountProbe: () => Pick<CodexAccountProbe, 'probe' | 'clearCache'>,
  ) {}

  async getAccountUsageEligibility(): Promise<CodexUsageEligibility> {
    let config: TomlTable;
    try {
      config = parse(await readFile(join(this.home, 'config.toml'), 'utf-8'));
    } catch {
      // degradation-audit: optional-capability - let App Server decide when
      // the local config is absent, unreadable or cannot be parsed.
      return 'supported';
    }
    // App Server resolves the effective configuration, including profiles.
    const { model_provider, openai_base_url, chatgpt_base_url } = config;
    if (
      typeof model_provider === 'string' &&
      model_provider &&
      model_provider !== 'openai'
    )
      return 'unsupported-config';
    if (
      typeof openai_base_url === 'string' &&
      openai_base_url &&
      openai_base_url.replace(/\/$/, '') !== 'https://api.openai.com/v1'
    )
      return 'unsupported-config';
    if (typeof chatgpt_base_url === 'string' && chatgpt_base_url)
      return 'unsupported-config';
    return 'supported';
  }

  async isAuthenticated(): Promise<boolean> {
    return (await this.readAccount()).status === 'signed-in';
  }

  async getTokenStatus() {
    const result = await this.readAccount();
    if (result.status === 'unavailable' || result.status === 'timeout')
      return { authenticated: false, stale: false, unavailable: true as const };
    return { authenticated: result.status === 'signed-in', stale: false };
  }

  async getBillingMode(): Promise<'api-key' | 'subscription' | undefined> {
    const result = await this.readAccount();
    if (result.status !== 'signed-in') return undefined;
    if (result.account?.type === 'apiKey') return 'api-key';
    if (result.account?.type === 'chatgpt') return 'subscription';
    return undefined;
  }

  async getSignInOutcome(): Promise<'signed-in' | 'signed-out' | 'unreadable'> {
    const result = await this.readAccount(true);
    return result.status === 'unavailable' || result.status === 'timeout'
      ? 'unreadable'
      : result.status;
  }

  clearCache(): void {
    this.accountProbe().clearCache(this.home);
  }

  private readAccount(refresh = false): Promise<CodexAccountProbeResult> {
    return this.accountProbe().probe(this.home, { refresh });
  }
}
