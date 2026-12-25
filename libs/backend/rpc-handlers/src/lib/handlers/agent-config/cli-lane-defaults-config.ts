import { isDeepStrictEqual } from 'node:util';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  CLI_LANE_DEFAULTS_SCHEMA,
  DEFAULT_CODEX_SANDBOX_MODE,
  PTAH_CLI_PERMISSION_CAPABILITIES,
  codexSandboxModeSchema,
  resolveCliLaneDefaultPair,
} from '@ptah-extension/shared';
import type {
  CliAdapterManifest,
  CliLaneDefaults,
  CliLaneDefaultsPatch,
  CliType,
  CodexSandboxMode,
} from '@ptah-extension/shared';

const section = 'ptah';
const defaultsKey = 'agentOrchestration.cliLaneDefaults';
const legacyKey = 'agentOrchestration.codexSandboxMode';

/** Unique default: only an absent key returns this exact object. */
const ABSENT: Readonly<Record<string, never>> = Object.freeze({});

export function readRawLaneSetting(
  workspace: IWorkspaceProvider,
  key: string,
): unknown {
  // File settings supply a registered fallback when no caller default is given.
  // A unique sentinel separates an absent key from that fallback, and keeps a
  // persisted null visible so that validation can refuse it.
  const value = workspace.getConfiguration<unknown>(section, key, ABSENT);
  return value === ABSENT ? undefined : value;
}

function codexChoice(mode: CodexSandboxMode): CliLaneDefaults['codex'] {
  switch (mode) {
    case 'read-only':
      return { permission: 'plan', network: 'deny' };
    case 'workspace-write-no-network':
      return { permission: 'auto-edit', network: 'deny' };
    case 'workspace-write-network':
      return { permission: 'auto-edit', network: 'allow' };
    case 'danger-full-access':
      return { permission: 'yolo', network: 'allow' };
  }
}

function codexMode(
  choice: NonNullable<CliLaneDefaults['codex']>,
): CodexSandboxMode {
  return choice.permission === 'plan'
    ? 'read-only'
    : choice.permission === 'yolo'
      ? 'danger-full-access'
      : choice.network === 'deny'
        ? 'workspace-write-no-network'
        : 'workspace-write-network';
}

export function readCliLaneDefaults(
  workspace: IWorkspaceProvider,
): CliLaneDefaults {
  const defaults = parseDefaults(readRawLaneSetting(workspace, defaultsKey));
  if (defaults.codex) return defaults;
  return withLegacy(defaults, readRawLaneSetting(workspace, legacyKey));
}

export function normalizeCliLaneDefaults(
  rawDefaults: unknown,
  legacy: unknown,
): CliLaneDefaults {
  return withLegacy(parseDefaults(rawDefaults), legacy);
}

function parseDefaults(rawDefaults: unknown): CliLaneDefaults {
  const parsed = CLI_LANE_DEFAULTS_SCHEMA.safeParse(rawDefaults ?? {});
  if (!parsed.success)
    throw new Error('Invalid agentOrchestration.cliLaneDefaults setting');
  return parsed.data;
}

function withLegacy(defaults: CliLaneDefaults, legacy: unknown): CliLaneDefaults {
  if (defaults.codex || legacy === undefined) return defaults;
  const mode = codexSandboxModeSchema.safeParse(legacy);
  if (!mode.success)
    throw new Error('Invalid agentOrchestration.codexSandboxMode setting');
  return { ...defaults, codex: codexChoice(mode.data) };
}

export function readCodexSandboxMode(
  workspace: IWorkspaceProvider,
): CodexSandboxMode {
  const saved = CLI_LANE_DEFAULTS_SCHEMA.parse(
    readRawLaneSetting(workspace, defaultsKey) ?? {},
  ).codex;
  if (saved) return codexMode(saved);
  const legacy = readRawLaneSetting(workspace, legacyKey);
  if (legacy === undefined) return DEFAULT_CODEX_SANDBOX_MODE;
  const parsed = codexSandboxModeSchema.safeParse(legacy);
  if (!parsed.success)
    throw new Error('Invalid agentOrchestration.codexSandboxMode setting');
  return parsed.data;
}

function mergeDefaults(
  current: CliLaneDefaults,
  patch: CliLaneDefaultsPatch,
): CliLaneDefaults {
  const merged = { ...current };
  for (const [name, choice] of Object.entries(patch)) {
    const cli = name as CliType;
    if (choice === null) {
      delete merged[cli];
      continue;
    }
    const row = { ...merged[cli] };
    if (choice.permission === null) delete row.permission;
    else if (choice.permission !== undefined)
      row.permission = choice.permission;
    if (choice.network === null) delete row.network;
    else if (choice.network !== undefined) row.network = choice.network;
    if ((cli === 'codex' || cli === 'codex-api') && Object.keys(row).length === 0)
      delete merged[cli];
    else merged[cli] = row;
  }
  return merged;
}

export class UnsupportedCliLaneDefaultError extends Error {
  constructor(readonly cli: CliType) {
    super(`Unsupported cliLaneDefaults choice for ${cli}`);
  }
}

export function validateCliLaneDefaultsPatch(
  workspace: IWorkspaceProvider,
  patch: CliLaneDefaultsPatch | undefined,
  legacyMode: CodexSandboxMode | undefined,
  capabilities: (
    cli: CliType,
  ) => Pick<CliAdapterManifest, 'permissionModes' | 'networkModes'> | undefined,
): CliLaneDefaults {
  const codexTouched =
    legacyMode !== undefined ||
    (patch !== undefined &&
      Object.prototype.hasOwnProperty.call(patch, 'codex'));
  const current = codexTouched
    ? readCliLaneDefaults(workspace)
    : CLI_LANE_DEFAULTS_SCHEMA.parse(
        readRawLaneSetting(workspace, defaultsKey) ?? {},
      );
  const base =
    legacyMode === undefined
      ? current
      : { ...current, codex: codexChoice(legacyMode) };
  const merged = patch === undefined ? base : mergeDefaults(base, patch);
  validateLaneCapabilities(merged, capabilities);
  return merged;
}

export function validateLaneCapabilities(
  merged: CliLaneDefaults,
  capabilities: (
    cli: CliType,
  ) => Pick<CliAdapterManifest, 'permissionModes' | 'networkModes'> | undefined,
): void {
  for (const [name, choice] of Object.entries(merged)) {
    const cli = name as CliType;
    const manifest =
      cli === 'ptah-cli' ? PTAH_CLI_PERMISSION_CAPABILITIES : capabilities(cli);
    if (
      !manifest ||
      'unsupported' in resolveCliLaneDefaultPair(manifest, choice)
    ) {
      throw new UnsupportedCliLaneDefaultError(cli);
    }
  }
}

/** Called inside the handler's serialized setConfig queue. */
export function nextCliLaneDefaultsWrite(
  workspace: IWorkspaceProvider,
  patch: CliLaneDefaultsPatch | undefined,
  legacyMode: CodexSandboxMode | undefined,
  capabilities: (
    cli: CliType,
  ) => Pick<CliAdapterManifest, 'permissionModes' | 'networkModes'> | undefined,
) {
  const previousDefaults = readRawLaneSetting(workspace, defaultsKey);
  const previousLegacy = readRawLaneSetting(workspace, legacyKey);
  const merged = validateCliLaneDefaultsPatch(
    workspace,
    patch,
    legacyMode,
    capabilities,
  );
  const codexTouched =
    legacyMode !== undefined ||
    (patch !== undefined &&
      Object.prototype.hasOwnProperty.call(patch, 'codex'));
  const nextLegacy = codexTouched
    ? merged.codex
      ? codexMode(merged.codex)
      : undefined
    : previousLegacy;
  // `readCodexSandboxMode` prefers `defaultsKey.codex` and falls back to
  // `legacyKey` only while that row is absent. Writing `legacyKey` first means
  // a reader only ever falls through to a value that already matches the
  // target state, never to the stale legacy value a row removal would
  // otherwise expose for the window before `defaultsKey` lands.
  const writes: ReadonlyArray<readonly [string, unknown]> = codexTouched
    ? [
        [legacyKey, nextLegacy],
        [defaultsKey, merged],
      ]
    : [[defaultsKey, merged]];
  return { previousDefaults, previousLegacy, merged, nextLegacy, writes };
}

export async function saveCliLaneDefaults(
  workspace: IWorkspaceProvider,
  patch: CliLaneDefaultsPatch | undefined,
  legacyMode: CodexSandboxMode | undefined,
  capabilities: (
    cli: CliType,
  ) => Pick<CliAdapterManifest, 'permissionModes' | 'networkModes'> | undefined,
  prepared?: ReturnType<typeof nextCliLaneDefaultsWrite>,
): Promise<{ defaults: CliLaneDefaults; codexSandboxMode: CodexSandboxMode }> {
  const { previousDefaults, previousLegacy, writes } =
    prepared ??
    nextCliLaneDefaultsWrite(workspace, patch, legacyMode, capabilities);
  try {
    for (const [key, value] of writes)
      await workspace.setConfiguration(section, key, value);
  } catch (error: unknown) {
    const recoveryErrors: unknown[] = [];
    for (const [key, previous] of writes.map(
      ([key]) =>
        [key, key === defaultsKey ? previousDefaults : previousLegacy] as const,
    )) {
      try {
        await workspace.setConfiguration(section, key, previous);
      } catch (rollbackError: unknown) {
        recoveryErrors.push(rollbackError);
      }
    }
    for (const [key, previous] of writes.map(
      ([key]) =>
        [key, key === defaultsKey ? previousDefaults : previousLegacy] as const,
    )) {
      try {
        if (!isDeepStrictEqual(readRawLaneSetting(workspace, key), previous)) {
          recoveryErrors.push(
            new Error(`CLI defaults recovery verification failed for ${key}`),
          );
        }
      } catch (readError: unknown) {
        recoveryErrors.push(readError);
      }
    }
    if (recoveryErrors.length)
      throw new AggregateError(
        [error, ...recoveryErrors],
        'CLI defaults write and recovery failed',
        { cause: error },
      );
    throw error;
  }
  return {
    defaults: readCliLaneDefaults(workspace),
    codexSandboxMode: readCodexSandboxMode(workspace),
  };
}
