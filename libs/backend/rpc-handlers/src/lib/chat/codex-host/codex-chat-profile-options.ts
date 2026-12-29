// Future options stay rejected until their native semantics have been reviewed.
const supportedKeys = [
  'projectPath',
  'workspaceId',
  'model',
  'tabId',
  'prompt',
  'name',
  'sessionName',
  'sessionTitle',
  'runtime',
  'permissionLevel',
  'effort',
  'systemPrompt',
  'ptahUiFence',
  // The "Visual reports" switch, gated with the hint (codex-chat-host-ports.ts).
  'answerAudience',
  'visualReports',
  'enhancedPromptsContent',
  'outputStyleBody',
  'files',
  'images',
  // Ptah MCP and the user's MCP servers attach natively (D8 parity).
  'mcpServerRunning',
  'mcpServersOverride',
] as const;

const supported = new Set<string>(supportedKeys);
const stripped = new Set([
  'sessionRole',
  'workflowsDisabled',
  'includePartialMessages',
  'thinking',
  'outputStyleName',
]);

type SupportedOptions<T> = T extends object
  ? Pick<
      T,
      Extract<
        keyof T,
        (typeof supportedKeys)[number] | 'mcpToolProfile' | 'questionCards'
      >
    >
  : never;

export class CodexChatOptionError extends Error {
  readonly code = 'unsupported-option';

  constructor(readonly key: string) {
    super(`Codex chat does not support the "${key}" option.`);
    this.name = 'CodexChatOptionError';
  }
}

/** Return only reviewed inputs; diagnostics carry key names, never values. */
export function classifyCodexChatOptions<T extends object>(config: T) {
  const entries: [string, unknown][] = [];
  const strippedKeys: string[] = [];
  const rejected: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) continue;
    // `questionCards: 'page'` holds native Codex user-input cards on the session's
    // tab; `'cards'` overrides a stored `'page'`, so the adapter must see it.
    if (
      supported.has(key) ||
      (key === 'mcpToolProfile' && value === 'coding') ||
      (key === 'questionCards' && (value === 'page' || value === 'cards'))
    ) {
      entries.push([key, value]);
    } else if (stripped.has(key)) {
      strippedKeys.push(key);
    } else {
      rejected.push(key);
    }
  }
  return {
    supported: Object.fromEntries(entries) as SupportedOptions<T>,
    stripped: strippedKeys,
    rejected,
  };
}
