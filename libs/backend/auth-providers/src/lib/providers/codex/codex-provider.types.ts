import type { CodexAccountUsageResult } from '@ptah-extension/codex-runtime';
import type {
  AuthGetCodexReadinessParams,
  AuthGetCodexReadinessResponse,
  CodexLoginMode,
  CodexLoginState,
  CodexSignInOutcome,
} from '@ptah-extension/shared';

/** Historical marker recognized when refusing a retired Codex proxy route. */
export const CODEX_PROXY_TOKEN_PLACEHOLDER = 'codex-proxy-managed';

/** Sentinel value identifying a Codex OAuth-based provider configuration */
export const CODEX_OAUTH_SENTINEL = 'codex-oauth';

export interface ICodexAuthService {
  /** Local-only eligibility check; never contacts an upstream provider. */
  getAccountUsageEligibility(): Promise<
    'supported' | 'unsupported-auth' | 'unsupported-config'
  >;
  isAuthenticated(): Promise<boolean>;
  clearCache(): void;
  /** Compatibility shape for auth RPC consumers. */
  getTokenStatus(): Promise<{
    authenticated: boolean;
    stale: boolean;
    unavailable?: true;
    /** Set only when `unavailable` is set because the Codex home does not exist yet (first run), not for a real read error. */
    homeMissing?: true;
  }>;
  getBillingMode(): Promise<'api-key' | 'subscription' | undefined>;
  getSignInOutcome(): Promise<Exclude<CodexSignInOutcome, 'timeout'>>;
}

export interface ICodexLoginService {
  start(
    options: { mode?: CodexLoginMode; restart?: boolean },
    onState: (state: CodexLoginState) => void,
  ): Promise<CodexLoginState>;
  cancel(): boolean;
  isActive(): boolean;
  dispose(): Promise<void>;
  /**
   * Sends an API key to one Codex home over JSON-RPC (`account/login/start`),
   * once, then clears the account probe cache. Never touches the app-server
   * spawn env allowlist: the key reaches Codex only through this request.
   */
  loginWithApiKey(
    home: string,
    apiKey: string,
  ): Promise<{ success: true } | { success: false; error: string }>;
  /** Clears the stored Codex credential for one home (`account/logout`). */
  logout(
    home: string,
  ): Promise<{ success: true } | { success: false; error: string }>;
}

export interface ICodexReadinessReader {
  read(
    options: AuthGetCodexReadinessParams,
  ): Promise<AuthGetCodexReadinessResponse>;
}

export type {
  CodexAccountUsageStatus,
  CodexAccountUsageResult,
} from '@ptah-extension/codex-runtime';

export interface ICodexAccountUsageService {
  /** Read one home; omitted home and its lexical aliases use the default home. */
  getAccountUsage(options?: {
    home?: string;
    refresh?: boolean;
    signal?: AbortSignal;
  }): Promise<CodexAccountUsageResult>;
  /** Invalidate only this home; omitted home means the default home. */
  clearCache(home?: string): void;
  /** Close legacy reads; the injected core client belongs to composition. */
  close(): Promise<void>;
  /**
   * Owner key of this home's account behind its last successful read
   * (`openai-codex#account:<fp>`), or `null` before the first read, after
   * `clearCache(home)`, and when that read found no ChatGPT account.
   * Omitted home means the default home, never the last focused account.
   */
  currentOwnerKey(home?: string): string | null;
}
