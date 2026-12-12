import {
  CLAUDE_CLI_PROVIDER_ID,
  isClaudeConnectionProviderId,
} from './claude-connection-ids';
import {
  isCustomProviderId,
  type AnthropicProviderId,
  type ProviderSessionProviderId,
} from './provider-registry';

export type BackgroundRole = 'setup' | 'memory-curator' | 'enhancement';

export type BackgroundRoleCell =
  | 'setup-tools'
  | 'setup-tools-off'
  | 'memory-curator'
  | 'enhancement';

export const BACKGROUND_ROLE_CELLS = {
  setup: ['setup-tools', 'setup-tools-off'],
  'memory-curator': ['memory-curator'],
  enhancement: ['enhancement'],
} as const satisfies Readonly<Record<BackgroundRole, readonly BackgroundRoleCell[]>>;

export const BACKGROUND_ROLES_SHIPPED = true;

export type BackgroundDisclosureKey =
  | 'checked-on-open'
  | 'tools-off-reads-workspace'
  | 'not-verified'
  | 'vendor-retains-history'
  | 'native-automatic-mode';

export interface MatrixCell {
  readonly status:
    | 'supported'
    | 'supported-with-difference'
    | 'supported-unverified'
    | 'deferred'
    | 'approved-exception';
  readonly evidence: readonly string[];
  readonly observation: 'observed' | 'inferred';
  readonly differenceRef?: string;
  readonly reasonKey?: string;
  readonly disclosures?: readonly BackgroundDisclosureKey[];
}

export type BackgroundRoleMatrix = Readonly<
  Record<BackgroundRoleCell, Readonly<Partial<Record<string, MatrixCell>>>>
>;

const SDK_CELL = {
  status: 'supported',
  evidence: ['existing SDK path'],
  observation: 'inferred',
} as const satisfies MatrixCell;

// `codex-api` is native too; its role cells come with C1b (no cell = not eligible).
type NativeProviderId = 'openai-codex' | 'codex-api' | ProviderSessionProviderId;
type SdkProviderId = Exclude<AnthropicProviderId, NativeProviderId>;

const SDK_CELLS = {
  openrouter: SDK_CELL,
  'z-ai': SDK_CELL,
  ollama: SDK_CELL,
  'ollama-cloud': SDK_CELL,
  'lm-studio': SDK_CELL,
  [CLAUDE_CLI_PROVIDER_ID]: SDK_CELL,
  sakana: SDK_CELL,
  requesty: SDK_CELL,
  'opencode-zen': SDK_CELL,
  'opencode-go': SDK_CELL,
} satisfies Record<SdkProviderId, MatrixCell>;

// Codex default permits workspace writes inside the background sandbox.
// Codex tools-off disables tools. Both policies use ephemeral threads.
const CODEX_DISCLOSURES = ['native-automatic-mode'] as const;

// ACP defaults run in automatic mode with workspace reads and writes.
// Tools-off uses a confirmed mode that asks before edits (Kimi default, others plan):
// built-in workspace reads may run, and every permission request is refused.
// Ptah MCP is detached.
const ACP_DISCLOSURES = ['native-automatic-mode', 'vendor-retains-history'] as const;
const ACP_TOOLS_OFF_DISCLOSURES = ['vendor-retains-history', 'tools-off-reads-workspace'] as const;

const COPILOT_CELL = {
  status: 'supported-unverified',
  evidence: ['Capability decision 5'],
  observation: 'inferred',
  disclosures: [...ACP_DISCLOSURES, 'not-verified'],
} as const satisfies MatrixCell;

const DEFERRED_CELL = {
  status: 'deferred',
  evidence: ['P4'],
  observation: 'inferred',
  reasonKey: 'deferred-provider',
} as const satisfies MatrixCell;

function geminiCells(cell: MatrixCell) {
  return { 'antigravity-cli': cell, 'gemini-api': cell } as const;
}

export const BACKGROUND_ROLE_MATRIX: BackgroundRoleMatrix = {
  'setup-tools': {
    ...SDK_CELLS,
    'openai-codex': {
      status: 'supported',
      evidence: ['P2'],
      observation: 'observed',
      disclosures: CODEX_DISCLOSURES,
    },
    'kimi-cli': {
      status: 'supported',
      evidence: ['P1', 'P2'],
      observation: 'observed',
      disclosures: ACP_DISCLOSURES,
    },
    ...geminiCells({
      status: 'supported',
      evidence: ['P1', 'P2'],
      observation: 'observed',
      disclosures: ACP_DISCLOSURES,
    }),
    'copilot-cli': COPILOT_CELL,
    // D-68: deferred (not eligible) until C1b sets the Codex API role cells.
    'codex-api': DEFERRED_CELL,
    'grok-cli': DEFERRED_CELL,
    'opencode-cli': DEFERRED_CELL,
  },
  'setup-tools-off': {
    ...SDK_CELLS,
    'openai-codex': {
      status: 'supported',
      // P3b observed no shell calls. Disabling user MCP by name is inferred.
      evidence: ['P3b', 'P4'],
      observation: 'inferred',
    },
    'kimi-cli': {
      status: 'supported-with-difference',
      // P3 observed built-in reads in plan mode.
      evidence: ['P3', 'P4', 'Capability decision 4'],
      observation: 'observed',
      differenceRef: 'tools-off-reads-workspace',
      disclosures: ACP_TOOLS_OFF_DISCLOSURES,
    },
    ...geminiCells({
      status: 'supported-with-difference',
      evidence: ['P3', 'Capability decision 4'],
      observation: 'observed',
      differenceRef: 'tools-off-reads-workspace',
      disclosures: ACP_TOOLS_OFF_DISCLOSURES,
    }),
    'copilot-cli': {
      ...COPILOT_CELL,
      differenceRef: 'tools-off-reads-workspace',
      disclosures: [...ACP_TOOLS_OFF_DISCLOSURES, 'not-verified'],
    },
    // D-68: deferred (not eligible) until C1b sets the Codex API role cells.
    'codex-api': DEFERRED_CELL,
    'grok-cli': DEFERRED_CELL,
    'opencode-cli': DEFERRED_CELL,
  },
  'memory-curator': {
    ...SDK_CELLS,
    'openai-codex': {
      status: 'supported',
      evidence: ['Q2', 'P2', 'P5a', 'P5b'],
      observation: 'observed',
      disclosures: CODEX_DISCLOSURES,
    },
    'kimi-cli': {
      status: 'supported',
      evidence: ['Q8', 'P1', 'P2', 'P5a', 'P5b'],
      observation: 'observed',
      disclosures: ACP_DISCLOSURES,
    },
    ...geminiCells({
      status: 'supported',
      evidence: ['Q8', 'P1', 'P2', 'P5a', 'P5b'],
      observation: 'observed',
      disclosures: ACP_DISCLOSURES,
    }),
    'copilot-cli': COPILOT_CELL,
    // D-68: deferred (not eligible) until C1b sets the Codex API role cells.
    'codex-api': DEFERRED_CELL,
    'grok-cli': DEFERRED_CELL,
    'opencode-cli': DEFERRED_CELL,
  },
  enhancement: {
    ...SDK_CELLS,
    'openai-codex': {
      status: 'supported',
      evidence: ['P3b', 'P4'],
      observation: 'inferred',
    },
    'kimi-cli': {
      status: 'supported-with-difference',
      evidence: ['P3', 'P4'],
      observation: 'observed',
      differenceRef: 'tools-off-reads-workspace',
      disclosures: ACP_TOOLS_OFF_DISCLOSURES,
    },
    ...geminiCells({
      status: 'supported-with-difference',
      evidence: ['P3', 'P4'],
      observation: 'observed',
      differenceRef: 'tools-off-reads-workspace',
      disclosures: ACP_TOOLS_OFF_DISCLOSURES,
    }),
    'copilot-cli': {
      ...COPILOT_CELL,
      differenceRef: 'tools-off-reads-workspace',
      disclosures: [...ACP_TOOLS_OFF_DISCLOSURES, 'not-verified'],
    },
    // D-68: deferred (not eligible) until C1b sets the Codex API role cells.
    'codex-api': DEFERRED_CELL,
    'grok-cli': DEFERRED_CELL,
    'opencode-cli': DEFERRED_CELL,
  },
};

/**
 * Both direct Claude connections share a matrix key. Older saved choices
 * can also contain auth method names.
 */
export function toBackgroundMatrixProviderId(providerId: string): string {
  return isClaudeConnectionProviderId(providerId) ||
    providerId === 'apiKey' ||
    providerId === 'claudeCli'
    ? CLAUDE_CLI_PROVIDER_ID
    : providerId;
}

/** Resolve built-in cells and the SDK class for a registered custom provider. */
export function getBackgroundRoleCell(
  role: BackgroundRoleCell,
  providerId: string,
): MatrixCell | undefined {
  const cells = BACKGROUND_ROLE_MATRIX[role];
  if (Object.prototype.hasOwnProperty.call(cells, providerId)) {
    return cells[providerId];
  }
  return isCustomProviderId(providerId) ? SDK_CELL : undefined;
}
