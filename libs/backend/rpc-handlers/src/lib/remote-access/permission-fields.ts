import { z } from 'zod';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  CLI_LANE_BUILT_IN_PERMISSION_ORDER,
  CLI_LANE_DEFAULTS_SCHEMA,
  DEFAULT_CODEX_SANDBOX_MODE,
  codexSandboxModeSchema,
  type CliType,
  type PermissionLevel,
} from '@ptah-extension/shared';
import { resolveSavedCodexPermissionLevel } from '../chat/codex-host/codex-saved-permission-level';
import { PermissionLevelSchema } from '../handlers/config-rpc.schema';
import {
  normalizeCliLaneDefaults,
  readRawLaneSetting,
  validateLaneCapabilities,
  type nextCliLaneDefaultsWrite,
} from '../handlers/agent-config/cli-lane-defaults-config';

const enabledKey = 'autopilot.enabled';
const levelKey = 'autopilot.permissionLevel';
const defaultsKey = 'agentOrchestration.cliLaneDefaults';
const legacyKey = 'agentOrchestration.codexSandboxMode';
export const permissionSettings = new Set<string>([
  enabledKey,
  levelKey,
  defaultsKey,
  legacyKey,
]);

export type PermissionFieldKey =
  | typeof levelKey
  | 'autopilot.effectiveDefault'
  | 'live:sdkHandler'
  | `session:${string}`
  | `lane:${CliType}`;
export type PermissionFields = ReadonlyMap<
  PermissionFieldKey,
  PermissionLevel | undefined
>;

function effectiveLevel(fields: PermissionFields, key: PermissionFieldKey) {
  // Removing a lane or just its permission restores the built-in choice.
  return (
    fields.get(key) ??
    (key.startsWith('lane:')
      ? CLI_LANE_BUILT_IN_PERMISSION_ORDER[0]
      : undefined)
  );
}

export function introducesYolo(
  before: PermissionFields,
  after: PermissionFields,
): PermissionFieldKey[] {
  const changes: PermissionFieldKey[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (
      effectiveLevel(after, key) === 'yolo' &&
      effectiveLevel(before, key) !== 'yolo'
    )
      changes.push(key);
  }
  return changes;
}

function savedFields(enabled: unknown, level: unknown) {
  z.boolean().optional().parse(enabled);
  const stored = PermissionLevelSchema.optional().parse(level);
  const effective = resolveSavedCodexPermissionLevel(
    (key) => (key === enabledKey ? enabled : stored),
    () => {
      throw new Error('Invalid saved permission');
    },
  );
  return new Map<PermissionFieldKey, PermissionLevel | undefined>([
    [levelKey, stored],
    ['autopilot.effectiveDefault', effective],
  ]);
}

function readSaved(workspace: IWorkspaceProvider) {
  const enabled = readRawLaneSetting(workspace, enabledKey);
  const level = readRawLaneSetting(workspace, levelKey);
  return { enabled, level, before: savedFields(enabled, level) };
}

export function savedTransition(
  workspace: IWorkspaceProvider,
  key: string,
  value: unknown,
) {
  const { enabled, level, before } = readSaved(workspace);
  const after =
    key === enabledKey
      ? savedFields(z.boolean().parse(value), level)
      : savedFields(enabled, PermissionLevelSchema.parse(value));
  return { before, after };
}

const toggleSchema = z
  .object({
    enabled: z.boolean(),
    permissionLevel: PermissionLevelSchema,
    sessionId: z.string().nullish(),
  })
  .strict();

export function toggleTransition(
  workspace: IWorkspaceProvider,
  params: unknown,
  sdkLevel: unknown,
  target?: string,
  sessionLevel?: unknown,
) {
  const { enabled, permissionLevel } = toggleSchema.parse(params);
  const { before } = readSaved(workspace);
  const after = savedFields(enabled, permissionLevel);
  const live = enabled ? permissionLevel : 'ask';
  before.set('live:sdkHandler', PermissionLevelSchema.parse(sdkLevel));
  after.set('live:sdkHandler', live);
  if (target) {
    before.set(
      `session:${target}`,
      PermissionLevelSchema.optional().parse(sessionLevel),
    );
    after.set(`session:${target}`, live);
  }
  return { before, after };
}

function laneFields(defaults: unknown, legacy: unknown): PermissionFields {
  // Persisted null is invalid even though desktop reads tolerate it as absent.
  if (defaults === null) throw new Error('Invalid lane defaults');
  const rows = normalizeCliLaneDefaults(
    defaults,
    legacy ?? DEFAULT_CODEX_SANDBOX_MODE,
  );
  const fields = new Map<PermissionFieldKey, PermissionLevel | undefined>();
  for (const [cli, row] of Object.entries(rows))
    fields.set(`lane:${cli as CliType}`, row.permission);
  return fields;
}

export function laneWriteTransition(
  write: ReturnType<typeof nextCliLaneDefaultsWrite>,
) {
  return {
    before: laneFields(write.previousDefaults, write.previousLegacy),
    after: laneFields(write.merged, write.nextLegacy),
  };
}

export function settingTransition(
  workspace: IWorkspaceProvider,
  key: string,
  value: unknown,
  capabilities: Parameters<typeof validateLaneCapabilities>[1],
) {
  if (key === enabledKey || key === levelKey)
    return savedTransition(workspace, key, value);
  const defaults = readRawLaneSetting(workspace, defaultsKey);
  const legacy = readRawLaneSetting(workspace, legacyKey);
  const before = laneFields(defaults, legacy);
  if (key === legacyKey)
    return {
      before,
      after: laneFields(defaults, codexSandboxModeSchema.parse(value)),
    };
  if (key !== defaultsKey) throw new Error('Unknown permission setting');
  const replacement = CLI_LANE_DEFAULTS_SCHEMA.parse(value);
  validateLaneCapabilities(replacement, capabilities);
  return { before, after: laneFields(replacement, legacy) };
}
