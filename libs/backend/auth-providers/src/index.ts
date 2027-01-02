export { AUTH_PROVIDERS_TOKENS } from './lib/di/tokens';
export type { AuthProvidersDIToken } from './lib/di/tokens';
export { ProviderAccountService } from './lib/accounts/provider-account.service';
export { UsageProfileRootsAdapter } from './lib/accounts/usage-profile-roots.adapter';
export { ClaudeAmbientLoginStatusReader } from './lib/accounts/claude-ambient-login-status';
export { ClaudeNamedAccountPersistence } from './lib/accounts/claude-named-account-persistence';
export type {
  ProviderAccountAdmissionPort,
  ProviderAccountActionPort,
} from '@ptah-extension/auth-providers-tokens';
export {
  registerAuthProvidersServices,
  registerCuratorAuthServices,
} from './lib/di/register';
export { ProviderAuthResolver } from './lib/auth/provider-auth-resolver';
export {
  DraftVerificationService,
  classifyDraftProbeFailure,
  type DraftProbeFailureInput,
} from './lib/auth/draft-verification.service';
export {
  CuratorProxyManager,
  type CuratorProxyHandle,
} from './lib/auth/curator-proxy-manager';
export { ProviderAuthError } from './lib/auth/provider-auth.error';
export { ProviderQuotaError } from './lib/auth/provider-quota.error';
export {
  ProviderQuotaStore,
  providerQuotaStore,
  PROVIDER_QUOTA_DEFAULT_COOLDOWN_MS,
  type ProviderQuotaState,
} from './lib/auth/provider-quota.store';
export {
  AuthManager,
  type AuthResult,
  type AuthConfig,
} from './lib/auth/auth-manager';
export {
  normalizeAuthMethod,
  type LegacyAuthMethod,
} from './lib/auth/auth-method.utils';
export { ModelResolver } from './lib/auth/model-resolver';
export {
  ActiveProviderResolver,
  type ActiveAuth,
} from './lib/auth/active-provider-resolver';
export type {
  ExecutionProfileRequest,
  ResolvedExecutionProfile,
} from './lib/auth/workspace-provider-profile-resolver';
export {
  WorkspaceProviderProfileResolver,
  resolveDirectApiKey,
} from './lib/auth/workspace-provider-profile-resolver';
export { CodexHomeAuthService } from './lib/providers/codex/codex-home-auth.service';
export { CodexAccountRefService } from './lib/providers/codex/codex-account-ref.service';
export { codexSessionsRootFor } from './lib/providers/codex/codex-sessions-root';
export type {
  CodexHomeIdentity,
  CodexUsageRoot,
} from './lib/providers/codex/codex-home-registry';
export { CodexUsageRefResolver } from './lib/providers/codex/codex-usage-ref.resolver';
export { WorkspaceLlmResolver } from './lib/auth/workspace-llm-resolver';
export { NativeApiKeyAccess } from './lib/auth/native-api-key-access';
export { BackgroundTargetResolver } from './lib/auth/background-target-resolver';
export {
  ProviderProxyPool,
  type AcquiredProxy,
} from './lib/auth/provider-proxy-pool';
export type {
  IAuthStrategy,
  AuthConfigureResult,
  AuthConfigureContext,
} from './lib/auth/auth-strategy.types';
export {
  resolveEffectiveAuthRoute,
  type EffectiveRouteProvider,
  type EffectiveRouteConfig,
  type EffectiveRouteResult,
} from './lib/auth/effective-route';
export {
  ApiKeyStrategy,
  OAuthProxyStrategy,
  LocalNativeStrategy,
  LocalProxyStrategy,
  CliStrategy,
} from './lib/auth/strategies';
export {
  ProviderModelsService,
  type DynamicModelFetcher,
  type ProviderModelList,
} from './lib/provider-models.service';
export {
  ModelListError,
  classifyModelListFailure,
} from './lib/model-list-error';
export {
  OpenAIResponseTranslator,
  TranslationProxyBase,
  translateAnthropicToOpenAI,
} from './lib/translation';
export type {
  ITranslationProxy,
  TranslationProxyConfig,
} from './lib/translation';
export {
  CodexAuthService,
  CodexHomeResolver,
  CodexAccountUsageService,
  CodexLoginService,
  CodexReadinessReader,
  isCodexHomeExplicitlyEmpty,
  CODEX_PROVIDER_ENTRY,
  CODEX_DEFAULT_TIERS,
  CODEX_PROXY_TOKEN_PLACEHOLDER,
} from './lib/providers/codex';
export type {
  ICodexAuthService,
  ICodexLoginService,
  ICodexReadinessReader,
  ICodexAccountUsageService,
  CodexAccountUsageResult,
  CodexAccountUsageStatus,
} from './lib/providers/codex';
export {
  OpenRouterAuthService,
  OpenRouterTranslationProxy,
  OpenRouterPricingService,
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  type IOpenRouterAuthService,
  type OpenRouterModel,
} from './lib/providers/openrouter';
export {
  SakanaAuthService,
  SakanaTranslationProxy,
  createSakanaProxyForKey,
  SAKANA_PROXY_TOKEN_PLACEHOLDER,
} from './lib/providers/sakana';
export type { ISakanaAuthService } from './lib/providers/sakana';
export {
  createOpenCodeProxyForKey,
  OPENCODE_PROXY_TOKEN_PLACEHOLDER,
} from './lib/providers/opencode';
export {
  CustomOpenAiTranslationProxy,
  createCustomOpenAiProxy,
  normalizeOpenAiApiRoot,
  CUSTOM_PROXY_TOKEN_PLACEHOLDER,
} from './lib/providers/custom';
export type { CustomOpenAiProxyConfig } from './lib/providers/custom';
export {
  LmStudioTranslationProxy,
  OllamaModelDiscoveryService,
  OLLAMA_PROVIDER_ENTRY,
  OLLAMA_CLOUD_PROVIDER_ENTRY,
  LM_STUDIO_PROVIDER_ENTRY,
  LOCAL_PROXY_TOKEN_PLACEHOLDER,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  isLocalProviderId,
  isOllamaProviderId,
} from './lib/providers/local';
export * from './lib/quota';

export * from './lib/auth/pi-model-source';
export { createStoredLoopbackCatalog } from './lib/auth/stored-loopback-catalog';
export {
  createLocalProviderHealthProbe,
  localHealthOrigin,
  type LocalProviderHealthInput,
} from './lib/auth/local-provider-health';
