/** Virtual provider id of the direct Anthropic API with a stored API key.
 * The Claude CLI login is `claude-cli` (CLAUDE_CLI_PROVIDER_ID).
 */
export const ANTHROPIC_DIRECT_PROVIDER_ID = 'anthropic';
export const CLAUDE_CLI_PROVIDER_ID = 'claude-cli' as const;

/**
 * Connections sharing model catalogues and tier settings. A shared catalogue
 * does not imply a shared session, credential or quota owner.
 */
export const CATALOGUE_PROVIDER_IDS: Readonly<Record<string, string>> = {
  [CLAUDE_CLI_PROVIDER_ID]: ANTHROPIC_DIRECT_PROVIDER_ID,
  'gemini-api': 'antigravity-cli',
  'codex-api': 'openai-codex',
};

export function toCatalogueProviderId(id: string): string {
  return Object.hasOwn(CATALOGUE_PROVIDER_IDS, id)
    ? CATALOGUE_PROVIDER_IDS[id]
    : id;
}

export function isClaudeConnectionProviderId(id: string): boolean {
  return id === ANTHROPIC_DIRECT_PROVIDER_ID || id === CLAUDE_CLI_PROVIDER_ID;
}

export function claudeConnectionProviderId(
  authMethod: 'apiKey' | 'claudeCli',
): string {
  return authMethod === 'apiKey' ? ANTHROPIC_DIRECT_PROVIDER_ID : CLAUDE_CLI_PROVIDER_ID;
}

/**
 * Compare persisted and active providers for Claude SDK resume, session
 * identity and tab carry-over. Either direct Claude id can resume the other.
 * Live connection selection still requires an exact match.
 */
export function sameStoredProvider(stored: string, active: string): boolean {
  return stored === active ||
    (isClaudeConnectionProviderId(stored) && isClaudeConnectionProviderId(active));
}

/** Apply to the persisted side before comparing runtime identities strictly. */
export function reconcileStoredProviderId(stored: string, active: string): string {
  return sameStoredProvider(stored, active) ? active : stored;
}
