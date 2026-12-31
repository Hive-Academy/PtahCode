import { z } from 'zod';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  CLI_LANE_DEFAULTS_SCHEMA,
  DEFAULT_CODEX_SANDBOX_MODE,
  PTAH_CLI_PERMISSION_CAPABILITIES,
  codexSandboxModeSchema,
  resolveCliLaneDefaultPair,
  type CliLaneDefaults,
  type CliType,
  type CodexSandboxMode,
  type PermissionLevel,
} from '@ptah-extension/shared';
import { resolveSavedCodexPermissionLevel } from '../chat/codex-host/codex-saved-permission-level';
import { PermissionLevelSchema } from '../handlers/config-rpc.schema';
import {
  normalizeCliLaneDefaults,
  readRawLaneSetting,
  UnsupportedCliLaneDefaultError,
  type validateLaneCapabilities,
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
  'agentOrchestration.codexAutoApprove',
  'mcp.externalCallerAccess',
]);

export type PermissionFieldKey =
  | typeof levelKey
  | 'autopilot.effectiveDefault'
  | 'live:sdkHandler'
  | 'codex:sandbox'
  | 'codex:rowSandbox'
  | `session:${string}`
  | `lane:${CliType}`;
export type PermissionFields = ReadonlyMap<
  PermissionFieldKey,
  PermissionLevel | undefined
>;

export function introducesYolo(
  before: PermissionFields,
  after: PermissionFields,
): PermissionFieldKey[] {
  const changes: PermissionFieldKey[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (after.get(key) === 'yolo' && before.get(key) !== 'yolo')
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

type Capabilities = Parameters<typeof validateLaneCapabilities>[1];
type LaneManifest = NonNullable<ReturnType<Capabilities>>;

interface LaneState {
  rows: CliLaneDefaults;
  legacy: CodexSandboxMode | undefined;
}

function laneState(defaults: unknown, rawLegacy: unknown): LaneState {
  // Persisted null is invalid even though desktop reads tolerate it as absent.
  if (defaults === null) throw new Error('Invalid lane defaults');
  const legacy = codexSandboxModeSchema.optional().parse(rawLegacy);
  return {
    rows: normalizeCliLaneDefaults(
      defaults,
      legacy ?? DEFAULT_CODEX_SANDBOX_MODE,
    ),
    legacy,
  };
}

function laneFields(
  { rows, legacy }: LaneState,
  manifests: ReadonlyMap<CliType, LaneManifest>,
): PermissionFields {
  const fields = new Map<PermissionFieldKey, PermissionLevel>();
  for (const [cli, manifest] of manifests) {
    const pair = resolveCliLaneDefaultPair(manifest, rows[cli] ?? {});
    if ('unsupported' in pair || !pair.permission)
      throw new UnsupportedCliLaneDefaultError(cli);
    fields.set(`lane:${cli}`, pair.permission);
  }
  // Main chat reads the legacy setting directly even when a Codex row exists.
  fields.set(
    'codex:sandbox',
    (legacy ?? DEFAULT_CODEX_SANDBOX_MODE) === 'danger-full-access'
      ? 'yolo'
      : 'auto-edit',
  );
  fields.set('codex:rowSandbox', rows.codex?.permission ?? 'auto-edit');
  return fields;
}

function laneTransition(
  previous: LaneState,
  next: LaneState,
  capabilities: Capabilities,
) {
  // Resolve added and removed rows on both sides with the same manifest.
  const manifests = new Map<CliType, LaneManifest>();
  for (const cli of Object.keys({
    ...previous.rows,
    ...next.rows,
  }) as CliType[]) {
    const manifest =
      cli === 'ptah-cli' ? PTAH_CLI_PERMISSION_CAPABILITIES : capabilities(cli);
    if (!manifest) throw new UnsupportedCliLaneDefaultError(cli);
    manifests.set(cli, manifest);
  }
  return {
    before: laneFields(previous, manifests),
    after: laneFields(next, manifests),
  };
}

export function laneWriteTransition(
  write: ReturnType<typeof nextCliLaneDefaultsWrite>,
  capabilities: Capabilities,
) {
  return laneTransition(
    laneState(write.previousDefaults, write.previousLegacy),
    laneState(write.merged, write.nextLegacy),
    capabilities,
  );
}

export function settingTransition(
  workspace: IWorkspaceProvider,
  key: string,
  value: unknown,
  capabilities: Capabilities,
) {
  if (key === enabledKey || key === levelKey)
    return savedTransition(workspace, key, value);
  const defaults = readRawLaneSetting(workspace, defaultsKey);
  const legacy = readRawLaneSetting(workspace, legacyKey);
  const before = laneState(defaults, legacy);
  if (key === legacyKey)
    return laneTransition(
      before,
      laneState(defaults, codexSandboxModeSchema.parse(value)),
      capabilities,
    );
  if (key !== defaultsKey) throw new Error('Unknown permission setting');
  const replacement = CLI_LANE_DEFAULTS_SCHEMA.parse(value);
  return laneTransition(before, laneState(replacement, legacy), capabilities);
}
