/**
 * MCP Server Directory Module
 *
 * Provides MCP server discovery (via Official MCP Registry) and
 * installation to multiple CLI/IDE targets.
 */
export { McpRegistryProvider } from './mcp-registry.provider';
export { McpRegistrySourceRegistry } from './mcp-registry-source.registry';
export type {
  IMcpRegistrySource,
  McpRegistrySourceId,
} from './mcp-registry-source.interface';
export {
  McpOAuthService,
  deriveMcpOAuthServerKey,
} from './oauth/mcp-oauth.service';
export {
  LoopbackOAuthCallbackListener,
  MCP_OAUTH_LOOPBACK_PORT,
} from './oauth/loopback-oauth-callback-listener';
export type {
  McpOAuthServiceDeps,
  McpOAuthLogger,
  ConnectOptions,
} from './oauth/mcp-oauth.service';
export {
  createMcpOAuthTokenStore,
  MCP_OAUTH_TOKEN_SECRET_PREFIX,
} from './oauth/mcp-oauth-token-store';
export type {
  McpOAuthTokenStore,
  McpOAuthTokenRecord,
} from './oauth/mcp-oauth-token-store';
export { McpOAuthInstalledManifestStore } from './oauth/mcp-oauth-installed-manifest';
export { McpOAuthOverrideResolver } from './oauth/mcp-oauth-override-resolver';
export type {
  McpOAuthOverrideLogger,
  McpOAuthOverrideResolverDeps,
} from './oauth/mcp-oauth-override-resolver';
export { generatePkceChallenge } from './oauth/pkce';
export type { PkceChallenge } from './oauth/pkce';
export {
  discoverAuthorizationServer,
  discoverAuthServerMetadata,
  registerClient,
  OAuthDiscoveryError,
  OAUTH_DISCOVERY_ERROR_NAME,
  OAuthTimeoutError,
  OAUTH_TIMEOUT_ERROR_NAME,
} from './oauth/mcp-oauth-metadata';
export type {
  FetchLike,
  AuthServerMetadata,
  ProtectedResourceDiscovery,
  RegisteredClient,
} from './oauth/mcp-oauth-metadata';
/**
 * The install surface. The per-target installers, their manifest tracker and
 * the JSON config helpers were deleted in TASK_2026_278 Batch 2 — writing MCP
 * config files is now the reconciler's MCP facet
 * (`@ptah-extension/harness-sync`), and `McpInstallService` records intent and
 * asks it to reconcile.
 */
export { McpInstallService } from './mcp-install.service';
export type {
  McpInstallServiceOptions,
  McpOAuthInstalledReader,
  McpUninstallOptions,
} from './mcp-install.service';
/**
 * The READ-ONLY `~/.claude.json` reader. Deliberately not a harness facet —
 * see the file header for why the reconciler must never write that file.
 */
export {
  claudeUserConfigPath,
  inspectClaudeUserMcpServers,
  readClaudeUserMcpServers,
} from './claude-user-mcp.reader';
export type {
  ClaudeUserMcpEntry,
  ClaudeUserMcpInspection,
  ClaudeUserMcpReaderOptions,
  ClaudeUserMcpScope,
} from './claude-user-mcp.reader';
/**
 * Import of MCP servers from other CLIs' own config files (issue #1503):
 * the read-only scanner, the intent/secret plumbing and the encrypted
 * envelope the gateway resolves. No native CLI config is ever written.
 */
export {
  CliMcpConfigScanner,
  blockersOf,
} from './import/cli-mcp-config.scanner';
export type {
  CliMcpScanResult,
  CliMcpScannerOptions,
  ScannedCliMcpServer,
} from './import/cli-mcp-config.scanner';
export {
  configsEqual,
  endpointIdentity,
  McpImportService,
  McpImportWorkspaceError,
} from './import/mcp-import.service';
export type {
  McpImportDeclaration,
  McpImportServiceOptions,
} from './import/mcp-import.service';
export {
  extractMcpSecrets,
  isEmptyEnvelope,
  MCP_IMPORT_SECRET_PREFIX,
  McpImportSecretStore,
  McpImportSecretUnavailableError,
  mcpImportSecretSlot,
  resolveMcpSecretReferences,
} from './mcp-import-secrets';
export type {
  McpImportSecretEnvelope,
  McpImportSecretSlots,
} from './mcp-import-secrets';
/**
 * The MCP gateway (TASK_2026_979): serves the user's MCP servers through
 * Ptah's `ptah` server. Hosts consume it through `PLATFORM_TOKENS.MCP_GATEWAY`
 * (`IMcpGateway`); the class is exported for composition and specs.
 */
export { McpGateway } from './gateway/mcp-gateway.service';
export type { McpGatewayDeps } from './gateway/mcp-gateway.service';
export { refreshBoundMcpGateway } from './gateway/refresh-bound-gateway';
/**
 * One-time cleanup of the retired Smithery integration's local data
 * (TASK_2026_2394). Hosts call the scheduler from their startup path.
 */
export { runLegacySmitheryCleanup } from './legacy-smithery-cleanup';
export type { LegacySmitheryCleanupRunOptions } from './legacy-smithery-cleanup';
