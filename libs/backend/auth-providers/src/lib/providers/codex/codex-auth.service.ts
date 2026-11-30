/** Default-home compatibility facade. Credential ownership lives in CodexHomeAuthService. */
import { inject, injectable } from 'tsyringe';
import type { ICodexAuthService } from './codex-provider.types';
import { CodexHomeResolver } from './codex-home-resolver';
import { AUTH_PROVIDERS_TOKENS } from '../../di/tokens';
import {
  CodexHomeAuthService,
  resolveCodexHome,
} from './codex-home-auth.service';

@injectable()
export class CodexAuthService implements ICodexAuthService {
  private readonly owner: CodexHomeAuthService;
  private readonly home: string;
  private readonly delegate: ICodexAuthService;

  constructor(
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH)
    owner: CodexHomeAuthService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER)
    codexHome: CodexHomeResolver = new CodexHomeResolver(),
  ) {
    // Preserve explicit injected homes; canonicalize the existing default resolver
    // without changing its registration (owned by batch 5c).
    this.home =
      codexHome.path === new CodexHomeResolver().path
        ? resolveCodexHome()
        : codexHome.path;
    this.owner = owner;
    this.delegate = this.owner.forHome(this.home);
  }
  getAccountUsageEligibility() {
    return this.owner.getUsageEligibility(this.home);
  }
  isAuthenticated() {
    return this.owner.isAuthenticated(this.home);
  }
  getTokenStatus() {
    return this.delegate.getTokenStatus();
  }
  getSignInOutcome() {
    return this.delegate.getSignInOutcome();
  }
  clearCache(): void {
    this.delegate.clearCache();
  }
  getBillingMode() {
    return this.delegate.getBillingMode();
  }
}
