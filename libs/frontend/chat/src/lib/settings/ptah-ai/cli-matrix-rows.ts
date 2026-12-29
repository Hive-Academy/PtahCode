import { credentialLabels } from '@ptah-extension/core';
import type {
  ProvidersCliModels,
  ProvidersCliTest,
  ProvidersOrchestration,
} from '@ptah-extension/core';
import {
  CLI_SETUP_PROVIDER_IDS,
  cliSetupEntry,
  type CliSetupProviderId,
  CONNECTION_DISPLAY_NAMES,
  connectionDisplayName,
  SYSTEM_CLI_TYPES,
  type GeminiConnectionId,
  cliVersionLabel,
  isCliProcessDump,
  type PtahCliReasoningEffort,
  type PtahCliSummary,
  type SystemCliType,
  type CliAdapterManifest,
} from '@ptah-extension/shared';
import {
  cliPermissionNote,
  type CliPermissionNote,
} from './cli-permission-notes';

/**
 * Orchestration fields a system CLI's Model and Effort cells read and write (`agent:setConfig`).
 * `claudeModel` / `claudeReasoningEffort` belong to the system Claude lane row, which is built once
 * detection reports `claude`. They are distinct from Ptah CLI instance tiers and from the Claude
 * account: the lane's account is the stored `lane` selection, chosen in Providers → Accounts
 * ("Next Claude lane"), not a matrix cell. Nothing in the lane spawn reads that selection yet
 * (`agent-process-manager.service.ts` `runSdk` passes no `accountAdmission`), so the matrix carries
 * no account field until that wiring lands.
 */
export type CliModelSettingKey =
  | 'claudeModel'
  | 'codexModel'
  | 'copilotModel'
  | 'cursorModel'
  | 'antigravityModel'
  | 'opencodeModel'
  | 'piModel'
  | 'grokModel';
export type CliEffortSettingKey =
  | 'claudeReasoningEffort'
  | 'codexReasoningEffort'
  | 'copilotReasoningEffort'
  | 'grokReasoningEffort'
  | 'antigravityReasoningEffort'
  | 'piReasoningEffort';

/**
 * Status column. System rows show only what detection reports (D11: no quota state, no system-CLI test):
 * Ready / Disabled / Not installed, and Needs key for key-based lanes. Instance rows map `PtahCliSummary.status`
 * (#43), with Disabled when the instance is switched off.
 */
export type CliMatrixStatusKind =
  | 'ready'
  | 'disabled'
  | 'not-installed'
  | 'update-codex'
  | 'needs-key'
  | 'error'
  | 'initializing';
export interface CliMatrixStatus {
  readonly kind: CliMatrixStatusKind;
  readonly label: string;
  /** Dot colour; the label stays `text-base-content` (deviation 6). */
  readonly tone: 'success' | 'neutral' | 'warning' | 'error' | 'info';
}

interface CliMatrixRowBase {
  /** The `preferredAgentOrder` id: the CLI name for system rows, the instance id for Ptah instances. */
  readonly id: string;
  readonly name: string;
  readonly status: CliMatrixStatus;
  /** On/off: not in `disabledClis` (system) or `enabled` (instance). */
  readonly enabled: boolean;
  /** Model/effort cells open a popover only when true; otherwise they render plain text. */
  readonly interactive: boolean;
  readonly permission: CliPermissionNote;
}

export interface SystemCliMatrixRow extends CliMatrixRowBase {
  readonly kind: 'system';
  readonly manifest?: CliAdapterManifest;
  readonly cli: SystemCliType;
  readonly installed: boolean;
  /** Detected version line as the CLI printed it; null when unknown, and for Cursor, whose bundled SDK reports `sdk`. */
  readonly version: string | null;
  /** `version` for display (`cliVersionLabel`): "v0.155.1", never the CLI name again (Batch 52.1). */
  readonly versionLabel: string | null;
  /** Safe executable selection summary from Codex detection. */
  readonly codexStatusLine: string | null;
  /**
   * The account the CLI uses. Each system CLI signs in on its own; opencode and Pi take the provider
   * from the `provider/model` id, so theirs is null until a model is saved. Null for uninstalled rows.
   */
  readonly provider: string | null;
  /** Saved delegated model (`''` = CLI default). `key` is null for a CLI without a model setting (Kimi). */
  readonly model: {
    readonly key: CliModelSettingKey | null;
    readonly value: string;
  };
  /** Saved reasoning effort; null for CLIs without an effort setting (Cursor, opencode). */
  readonly effort: {
    readonly key: CliEffortSettingKey;
    readonly value: string;
  } | null;
  /** Offer the lane’s credentials editor in the expanded row. */
  readonly credentialAction: boolean;
}

/** The model and effort cells' popover field. */
export type CliMatrixCellField = 'model' | 'effort';

/** One tier badge (#54), in the order Sonnet, Opus, Haiku. */
export interface CliTierBadge {
  readonly tier: 'sonnet' | 'opus' | 'haiku';
  readonly label: 'Sonnet' | 'Opus' | 'Haiku';
  readonly model: string;
}

/** Key status subline (#44). `keyless`: runs without a stored key (local, or Ollama Cloud sign-in). */
export interface CliKeyStatus {
  readonly kind: 'key-set' | 'keyless' | 'missing';
  readonly label: string;
}

export interface InstanceCliMatrixRow extends CliMatrixRowBase {
  readonly kind: 'instance';
  readonly runtimeStatus: 'Error' | 'Initializing' | null;
  readonly manifest?: CliAdapterManifest;
  readonly providerId: string;
  readonly provider: string;
  readonly keyStatus: CliKeyStatus;
  /** Null while `cliModels` is not loaded or has no entry for this instance; `[]` = no tier mapped. */
  readonly tiers: readonly CliTierBadge[] | null;
  /** Saved direct model; `''` = the tier mappings decide. Null while `cliModels` has no entry. */
  readonly selectedModel: string | null;
  /** Saved Claude Agent SDK effort; empty means provider default. */
  readonly effort: '' | PtahCliReasoningEffort;
  /** The last connection test of this instance (#52), or null when the last test was another one. */
  readonly lastTest: Pick<
    ProvidersCliTest,
    'success' | 'latencyMs' | 'reason'
  > | null;
}

/** The popovers an instance card opens; the matrix owns which one is open (one at a time across the card). */
export type PtahCliInstanceCell = CliMatrixCellField | 'more';
export interface PtahCliInstanceOpenCell {
  readonly rowId: string;
  readonly kind: string;
}
export interface PtahCliInstanceToggle {
  readonly row: InstanceCliMatrixRow;
  readonly event: Event;
}

/** M1: the failed-Test sentence is fixed; only the state's own fixed reason may follow it. */
export const CLI_TEST_FAILED = 'The connection test failed.';
/** M1: a Test that could not run. */
export const CLI_TEST_NOT_RUN = 'The test could not run. Try again.';
/** A created instance the refreshed list does not show yet: its Test did not start. */
export const CLI_TEST_NOT_STARTED =
  'Its connection test did not start. Use Test on its row once it shows.';

/** The failed-Test sentence, followed by the state's own fixed reason when it has one. */
export function cliTestFailedText(reason: string | null): string {
  return reason ? `${CLI_TEST_FAILED} ${reason}` : CLI_TEST_FAILED;
}

export type CliMatrixRow = SystemCliMatrixRow | InstanceCliMatrixRow;

export interface CliMatrixRows {
  readonly missing: readonly string[];
  /** Installed system CLIs and every Ptah instance, in `preferredAgentOrder` rank order. */
  readonly installed: readonly CliMatrixRow[];
  /** System CLIs detection reports as not installed, in detection order (#71). */
  readonly uninstalled: readonly SystemCliMatrixRow[];
}

/**
 * The reads the matrix merges. A section that has not loaded is `null` and contributes no rows; the
 * component shows that section's loading or error state.
 */
/** Model/effort keys the orchestration read already carries. */
type LoadedCliSettingKey = Extract<
  CliModelSettingKey | CliEffortSettingKey,
  keyof ProvidersOrchestration
>;
/** Forward keys the read does not carry yet; optional, so absent reads as the CLI default. Becomes `never` once added. */
type ForwardCliSettingKey = Exclude<
  CliModelSettingKey | CliEffortSettingKey,
  keyof ProvidersOrchestration
>;

export interface CliMatrixSources {
  readonly orchestration:
    | (Pick<
        ProvidersOrchestration,
        | 'detectedClis'
        | 'disabledClis'
        | 'preferredAgentOrder'
        | LoadedCliSettingKey
      > &
        Partial<Record<ForwardCliSettingKey, string>> & {
          readonly missingFields?: readonly string[];
        })
    | null;
  readonly cliAgents:
    | (readonly PtahCliSummary[] & {
        readonly missingFields?: readonly string[];
      })
    | null;
  readonly cliModels: ProvidersCliModels | null;
  readonly cliTest: ProvidersCliTest | null;
}

interface SystemCliSpec {
  readonly name: string;
  readonly provider: string | null;
  /** Null for a CLI whose model Ptah does not set (Kimi runs on its own `kimi login` default). */
  readonly modelKey: CliModelSettingKey | null;
  readonly effortKey: CliEffortSettingKey | null;
}

/**
 * Row definitions, exhaustive over `SystemCliType` plus the forward `claude` key. A row is built
 * only for a CLI that detection reports, so the Claude definition shows nothing (and claims no
 * installation) until the tuple member and its adapter are activated together.
 */
type SystemCliSpecKey = SystemCliType | 'claude';

/** One detected executable. Only an explicit spawn can opt into key billing. */
function agyChoice(nativeConnectionId: GeminiConnectionId) {
  return {
    label:
      credentialLabels(nativeConnectionId)?.pickerOption ?? 'Payer unavailable',
    args: { cli: 'antigravity', nativeConnectionId },
  } as const;
}

export const AGY_SPAWN_CHOICES = [
  agyChoice('antigravity-cli'),
  agyChoice('gemini-api'),
] as const;

const SYSTEM_CLIS: Readonly<Record<SystemCliSpecKey, SystemCliSpec>> = {
  claude: {
    name: 'Claude',
    // The sign-in family. The account each lane uses is a separate selection, never the model.
    provider: CONNECTION_DISPLAY_NAMES['claude-cli'],
    modelKey: 'claudeModel',
    effortKey: 'claudeReasoningEffort',
  },
  codex: {
    name: 'Codex',
    provider: CONNECTION_DISPLAY_NAMES['openai-codex'],
    modelKey: 'codexModel',
    effortKey: 'codexReasoningEffort',
  },
  'codex-api': {
    name: 'Codex (API)',
    provider: CONNECTION_DISPLAY_NAMES['codex-api'],
    modelKey: 'codexModel',
    effortKey: 'codexReasoningEffort',
  },
  copilot: {
    name: 'Copilot',
    provider: 'GitHub Copilot',
    modelKey: 'copilotModel',
    effortKey: 'copilotReasoningEffort',
  },
  cursor: {
    name: 'Cursor',
    provider: 'Cursor',
    modelKey: 'cursorModel',
    effortKey: null,
  },
  antigravity: {
    name: 'Antigravity',
    provider: AGY_SPAWN_CHOICES[0].label,
    modelKey: 'antigravityModel',
    effortKey: 'antigravityReasoningEffort',
  },
  opencode: {
    name: 'OpenCode',
    provider: null,
    modelKey: 'opencodeModel',
    effortKey: null,
  },
  pi: {
    name: 'Pi',
    provider: null,
    modelKey: 'piModel',
    effortKey: 'piReasoningEffort',
  },
  grok: {
    name: 'Grok',
    provider: 'xAI',
    modelKey: 'grokModel',
    effortKey: 'grokReasoningEffort',
  },
  kimi: {
    name: 'Kimi',
    provider: 'Kimi Code',
    modelKey: null,
    effortKey: null,
  },
};

/** Claude uses the bundled SDK. Both Codex lanes use the same executable. */
export function laneInstaller(
  cli: SystemCliType,
): CliSetupProviderId | undefined {
  if (cli === 'claude') return undefined;
  return CLI_SETUP_PROVIDER_IDS.find((id) => cliSetupEntry(id).cliType === cli);
}

function needsCodexUpdate(version: string | undefined | null): boolean {
  const match = cliVersionLabel(version ?? '').match(/^v(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major === 0 && (minor < 177 || (minor === 177 && patch < 3));
}

/** Labels shared by routing displays without changing persisted executor IDs. */
export function systemCliDisplayName(id: string): string | null {
  return Object.prototype.hasOwnProperty.call(SYSTEM_CLIS, id)
    ? SYSTEM_CLIS[id as SystemCliSpecKey].name
    : null;
}

const READY: CliMatrixStatus = {
  kind: 'ready',
  label: 'Installed',
  tone: 'success',
};
const DISABLED: CliMatrixStatus = {
  kind: 'disabled',
  label: 'Disabled',
  tone: 'neutral',
};
const NOT_INSTALLED: CliMatrixStatus = {
  kind: 'not-installed',
  label: 'Not installed',
  tone: 'neutral',
};
const NEEDS_KEY: CliMatrixStatus = {
  kind: 'needs-key',
  label: 'Needs key',
  tone: 'warning',
};

/** Ollama Cloud runs on `ollama signin` when no key is stored (`PtahCliSummary.hasApiKey`). */
const SIGN_IN_PROVIDER_ID = 'ollama-cloud';
const TIERS: readonly Pick<CliTierBadge, 'tier' | 'label'>[] = [
  { tier: 'sonnet', label: 'Sonnet' },
  { tier: 'opus', label: 'Opus' },
  { tier: 'haiku', label: 'Haiku' },
];

// The version/process-dump normalizers live in `@ptah-extension/shared`; re-exported so Settings importers are unchanged.
export { cliVersionLabel, isCliProcessDump };

/**
 * Batch 52.2: a model value saved from the earlier `agy models` parse is "id<TAB>display name"
 * ("claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)"). The cell shows the id alone, with the name in its title.
 */
export function cliModelDisplay(value: string): {
  readonly label: string;
  readonly title: string;
} {
  if (isCliProcessDump(value)) {
    return { label: 'Model unavailable', title: 'Model unavailable' };
  }
  const tab = value.indexOf('\t');
  if (tab < 0) return { label: value, title: value };
  const id = value.slice(0, tab).trim(),
    name = value.slice(tab + 1).trim();
  return { label: id, title: name ? `${id} (${name})` : id };
}

function isSystemCli(cli: string): cli is SystemCliType {
  return (SYSTEM_CLI_TYPES as readonly string[]).includes(cli);
}

/** opencode and Pi models are `provider/model`; the part before the first `/` is the provider. */
function providerFromModelId(model: string): string | null {
  const slash = model.indexOf('/');
  return slash > 0 ? model.slice(0, slash) : null;
}

function systemRows(
  orchestration: NonNullable<CliMatrixSources['orchestration']>,
): SystemCliMatrixRow[] {
  const disabled = new Set(
    Array.isArray(orchestration.disabledClis) ? orchestration.disabledClis : [],
  );
  const rows: SystemCliMatrixRow[] = [];
  const seen = new Set<SystemCliType>();
  const detections = Array.isArray(orchestration.detectedClis)
    ? orchestration.detectedClis
    : [];
  const codex = detections.find(
    (item) => item.cli === 'codex' && !item.ptahCliId,
  );
  for (const detected of detections) {
    // Ptah instances come from `cliAgents()`, not from detection.
    if (
      detected.ptahCliId ||
      !isSystemCli(detected.cli) ||
      seen.has(detected.cli)
    )
      continue;
    seen.add(detected.cli);
    const cli = detected.cli;
    const spec = SYSTEM_CLIS[cli];
    const enabled = !disabled.has(cli);
    const installed = detected.installed;
    const model = spec.modelKey ? (orchestration[spec.modelKey] ?? '') : '';
    const missingApi = cli === 'codex-api' && !installed;
    const updateCodex =
      missingApi && codex?.installed && needsCodexUpdate(codex.version);
    if (
      missingApi &&
      codex?.installed === false &&
      detected.codexReason !== 'needs-key'
    )
      continue;
    const credentialAction =
      cli === 'cursor' ||
      (missingApi && !updateCodex && detected.codexReason === 'needs-key');
    const status: CliMatrixStatus = updateCodex
      ? { kind: 'update-codex', label: 'Update Codex', tone: 'warning' }
      : installed
        ? enabled
          ? READY
          : DISABLED
        : credentialAction
          ? NEEDS_KEY
          : NOT_INSTALLED;
    const version = detected.version?.trim();
    const codexStatusLine =
      (cli === 'codex' || cli === 'codex-api') &&
      installed &&
      version &&
      detected.codexSource
        ? `${detected.codexSource === 'installed' ? 'Installed' : 'Bundled'} Codex ${version}` +
          (detected.codexSource === 'bundled' && detected.codexReason
            ? ` — ${detected.codexReason.split('; using bundled Codex')[0]}`
            : '')
        : null;
    rows.push({
      kind: 'system',
      manifest: detected.manifest,
      id: cli,
      cli,
      name: spec.name,
      status,
      enabled,
      installed,
      interactive: installed && enabled && spec.modelKey !== null,
      version:
        version && !(cli === 'cursor' && version === 'sdk') ? version : null,
      versionLabel:
        version && !(cli === 'cursor' && version === 'sdk')
          ? cliVersionLabel(version)
          : null,
      codexStatusLine,
      provider: installed
        ? (spec.provider ?? providerFromModelId(model))
        : null,
      model: { key: spec.modelKey, value: model },
      effort: spec.effortKey
        ? { key: spec.effortKey, value: orchestration[spec.effortKey] ?? '' }
        : null,
      permission: cliPermissionNote(cli),
      credentialAction,
    });
  }
  // Detection appends new lanes. Group Codex lanes before applying saved order.
  const apiIndex = rows.findIndex((row) => row.cli === 'codex-api');
  if (apiIndex >= 0 && seen.has('codex')) {
    const [api] = rows.splice(apiIndex, 1);
    rows.splice(rows.findIndex((row) => row.cli === 'codex') + 1, 0, api);
  }
  return rows;
}

function keyStatus(agent: PtahCliSummary): CliKeyStatus {
  if (agent.hasStoredKey) return { kind: 'key-set', label: 'Key set' };
  if (agent.hasApiKey) {
    return {
      kind: 'keyless',
      label:
        agent.providerId === SIGN_IN_PROVIDER_ID
          ? 'Cloud sign-in'
          : 'No key needed',
    };
  }
  return { kind: 'missing', label: 'No API key' };
}

function instanceRow(
  agent: PtahCliSummary,
  models: ProvidersCliModels | null,
  test: ProvidersCliTest | null,
  manifest?: CliAdapterManifest,
): InstanceCliMatrixRow {
  const saved = models?.[agent.id];
  const mappings = saved?.tierMappings;
  return {
    kind: 'instance',
    manifest,
    id: agent.id,
    name: agent.name,
    status: agent.enabled ? READY : DISABLED,
    runtimeStatus:
      agent.status === 'error'
        ? 'Error'
        : agent.status === 'initializing'
          ? 'Initializing'
          : null,
    enabled: agent.enabled,
    interactive: agent.enabled,
    providerId: agent.providerId,
    provider: connectionDisplayName(agent.providerId) ?? agent.providerName,
    keyStatus: keyStatus(agent),
    tiers: saved
      ? TIERS.flatMap(({ tier, label }) => {
          const model = mappings?.[tier]?.trim();
          return model ? [{ tier, label, model }] : [];
        })
      : null,
    selectedModel: saved ? (saved.selectedModel ?? '') : null,
    effort: agent.reasoningEffort ?? '',
    lastTest:
      test?.id === agent.id
        ? {
            success: test.success,
            latencyMs: test.latencyMs,
            reason: test.reason,
          }
        : null,
    permission: cliPermissionNote('ptah-cli'),
  };
}

/**
 * Same rank rule as the Orchestration order list (`agent-orchestration-config.component.ts:380-389`): the
 * position in `preferredAgentOrder`, unranked ids after every ranked one, ties kept in input order.
 */
function byPreferredOrder<T extends { readonly id: string }>(
  rows: readonly T[],
  preferred: readonly string[],
): T[] {
  if (preferred.length === 0) return [...rows];
  const rank = (id: string): number => {
    const index = preferred.indexOf(id);
    return index === -1 ? preferred.length : index;
  };
  return [...rows].sort((a, b) => rank(a.id) - rank(b.id));
}

/**
 * Builds the CLI matrix rows: installed system CLIs and Ptah instances (detection order, then instance list
 * order, ranked by `preferredAgentOrder`), then the system CLIs detection reports as not installed.
 */
export function cliMatrixRows(sources: CliMatrixSources): CliMatrixRows {
  const orchestration = sources.orchestration;
  const missing = new Set(orchestration?.missingFields ?? []);
  for (const field of [
    'detectedClis',
    'disabledClis',
    'preferredAgentOrder',
  ] as const) {
    if (orchestration && !Array.isArray(orchestration[field]))
      missing.add(field);
  }
  const detected = Array.isArray(orchestration?.detectedClis)
    ? orchestration.detectedClis
    : [];
  const system = sources.orchestration ? systemRows(sources.orchestration) : [];
  for (const field of sources.cliAgents?.missingFields ?? [])
    missing.add(field);
  if (sources.cliAgents !== null && !Array.isArray(sources.cliAgents))
    missing.add('cliAgents');
  const instances = (
    Array.isArray(sources.cliAgents) ? sources.cliAgents : []
  ).map((agent) =>
    instanceRow(
      agent,
      sources.cliModels,
      sources.cliTest,
      detected.find((detected) => detected.ptahCliId === agent.id)?.manifest,
    ),
  );
  return {
    missing: [...missing],
    installed: byPreferredOrder<CliMatrixRow>(
      [...system.filter((row) => row.installed), ...instances],
      Array.isArray(orchestration?.preferredAgentOrder)
        ? orchestration.preferredAgentOrder
        : [],
    ),
    uninstalled: system.filter((row) => !row.installed),
  };
}
