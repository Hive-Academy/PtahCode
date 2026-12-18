import { CLI_LANE_BUILT_IN_PERMISSION_ORDER, CLI_LANE_DEFAULTS_SCHEMA, codexSandboxModeSchema, DEFAULT_CODEX_SANDBOX_MODE, resolveCliLaneDefaultPair } from '@ptah-extension/shared';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  CliAdapterManifest, CliLaneDefaults, CliType, EffectiveLanePolicy,
} from '@ptah-extension/shared';
import { LaneSpawnPolicyError, validateLaneSpawnPolicy } from './lane-spawn-policy';

export function codexLegacyPolicy(mode: string): CliLaneDefaults['codex'] {
  switch (mode) {
    case 'read-only': return { permission: 'plan', network: 'deny' };
    case 'workspace-write-no-network': return { permission: 'auto-edit', network: 'deny' };
    case 'workspace-write-network': return { permission: 'auto-edit', network: 'allow' };
    case 'danger-full-access': return { permission: 'yolo', network: 'allow' };
    default: throw new Error('Invalid agentOrchestration.codexSandboxMode setting');
  }
}

/** Compatibility projection for Codex lane composition in every host. */
export function codexLaneSandboxMode(workspace: IWorkspaceProvider) {
  const saved = CLI_LANE_DEFAULTS_SCHEMA.parse(workspace.getConfiguration<unknown>(
    'ptah', 'agentOrchestration.cliLaneDefaults', {},
  ));
  const policy = saved.codex;
  if (!policy) return codexSandboxModeSchema.parse(workspace.getConfiguration(
    'ptah', 'agentOrchestration.codexSandboxMode', DEFAULT_CODEX_SANDBOX_MODE,
  ));
  return codexSandboxModeSchema.parse(policy.permission === 'plan' ? 'read-only'
    : policy.permission === 'yolo' ? 'danger-full-access'
    : policy.network === 'deny' ? 'workspace-write-no-network' : 'workspace-write-network');
}

/** Every choice comes from the live manifest; an unverified mode has no default. */
export function builtInLanePolicy(manifest: CliAdapterManifest): EffectiveLanePolicy {
  const pair = resolveCliLaneDefaultPair(manifest);
  return 'unsupported' in pair ? {} : pair;
}

function policySourceLabel(source: EffectiveLanePolicy['permissionSource']): string {
  switch (source) {
    case 'spawn': return 'Spawn request';
    case 'saved': return 'Saved default';
    case 'parent-plan': return 'Parent session level';
    default: return 'Built-in default';
  }
}

function validateResolvedPolicy(
  cli: CliType, manifest: CliAdapterManifest, requested: EffectiveLanePolicy,
): EffectiveLanePolicy {
  try {
    return validateLaneSpawnPolicy(cli, manifest, requested);
  } catch (error: unknown) {
    if (!(error instanceof LaneSpawnPolicyError)) throw error;
    const { field } = error.refusal;
    const label = field === 'permission' ? policySourceLabel(requested.permissionSource)
      : field === 'network' ? policySourceLabel(requested.networkSource)
      : `${policySourceLabel(requested.permissionSource)} permission and ${policySourceLabel(requested.networkSource)} network`;
    throw new LaneSpawnPolicyError({ ...error.refusal, reason: `${label}: ${error.refusal.reason}` });
  }
}

function resolveParentCeiling(
  input: Pick<LanePolicyInput, 'cli' | 'manifest' | 'parentLevel' | 'logInfo'>,
  policy: EffectiveLanePolicy,
  selectedNetwork: EffectiveLanePolicy['network'],
): EffectiveLanePolicy | undefined {
  const { permission, networkSource } = policy;
  // Fresh and resumed auto-edit lanes inherit full auto only on a compatible network.
  if (input.parentLevel === 'yolo' && permission === 'auto-edit') {
    const pair = resolveCliLaneDefaultPair(input.manifest, { permission: 'yolo', network: policy.network });
    const decision = `${input.cli} requested=${permission} parent=${input.parentLevel}`;
    if ('unsupported' in pair) {
      input.logInfo?.(`${decision} skipped raise: yolo unsupported for network=${policy.network ?? 'default'}`);
    } else {
      const raised = validateResolvedPolicy(input.cli, input.manifest, {
        permission: 'yolo', permissionSource: 'parent-plan',
        network: pair.network, networkSource: networkSource ?? pair.networkSource,
      });
      input.logInfo?.(`${decision} resolved=${raised.permission}`);
      return raised;
    }
  }
  if (input.parentLevel !== undefined) {
    const order = CLI_LANE_BUILT_IN_PERMISSION_ORDER;
    const ceiling = order.findIndex((mode) => mode === input.parentLevel);
    const parentRank = ceiling < 0 ? order.length - 1 : ceiling;
    if (order[parentRank] === 'plan' || (permission ? order.indexOf(permission) < parentRank : parentRank > 0)) {
      for (const mode of order.slice(parentRank)) {
        const codexReadOnly = mode === 'plan' && isCodexLane(input.cli);
        const capped = resolveCliLaneDefaultPair(input.manifest, {
          permission: mode, network: codexReadOnly ? 'deny' : selectedNetwork,
        });
        if ('unsupported' in capped) continue;
        return validateResolvedPolicy(input.cli, input.manifest, {
          permission: mode, network: capped.network, permissionSource: 'parent-plan',
          networkSource: codexReadOnly ? 'parent-plan' : networkSource ?? capped.networkSource,
        });
      }
      const codexReadOnly = order[parentRank] === 'plan' && isCodexLane(input.cli);
      return validateResolvedPolicy(input.cli, input.manifest, {
        permission: order[parentRank], network: codexReadOnly ? 'deny' : selectedNetwork,
        permissionSource: 'parent-plan', networkSource: codexReadOnly ? 'parent-plan' : networkSource,
      });
    }
  }
  return undefined;
}

/**
 * The one built-in permission mode whose whole purpose is to park the SDK
 * waiting for a human to answer every tool call. `auto-edit` still prompts
 * for some tools, but prompting is not its purpose, so it is not refused
 * here; `plan` never prompts a human (it only restricts to read-only tools).
 */
const PROMPTING_PERMISSION_MODE = 'ask';

/**
 * A lane may never be spawned (or resumed) in `ask` while its parent runs
 * full auto (yolo): nobody is watching for the prompt that `ask` would raise.
 * Refusing at once, rather than silently raising to the parent's level, keeps
 * an agent's explicit choice of `ask` visible instead of overriding it.
 */
function refusePromptingUnderFullAuto(
  cli: CliType,
  requested: EffectiveLanePolicy,
): never {
  throw new LaneSpawnPolicyError({
    code: 'PARENT_FULL_AUTO_REFUSES_PROMPT',
    field: 'permission',
    cli,
    requested,
    reason:
      'The parent session runs in full auto (yolo); a lane cannot be spawned or resumed ' +
      'in "ask", which would prompt a human nobody is watching for. Omit "permission" to ' +
      'inherit the parent\'s full-auto level, or leave full auto before spawning a lane ' +
      'that needs "ask".',
  });
}

function isCodexLane(cli: CliType): boolean {
  return cli === 'codex' || cli === 'codex-api';
}

interface LanePolicyInput {
  cli: CliType;
  manifest: CliAdapterManifest;
  request: Pick<EffectiveLanePolicy, 'permission' | 'network'>;
  saved: unknown;
  legacyCodexMode?: string;
  parentLevel?: string;
  resumePolicy?: EffectiveLanePolicy;
  logInfo?: (message: string) => void;
}

export function resolveCliLanePolicy(input: LanePolicyInput): EffectiveLanePolicy {
  const parentFullAuto = input.parentLevel === 'yolo';

  if (input.resumePolicy) {
    const snapshot = input.resumePolicy;
    if (parentFullAuto && snapshot.permission === PROMPTING_PERMISSION_MODE) {
      refusePromptingUnderFullAuto(input.cli, snapshot);
    }
    if (input.parentLevel !== 'plan' && !snapshot.permission && !snapshot.network) {
      throw new LaneSpawnPolicyError({
        code: 'UNSUPPORTED_LANE_POLICY',
        field: 'permission',
        cli: input.cli,
        requested: snapshot,
        reason: `Resumed policy is empty: both permission and network are undefined.`,
      });
    }
    if (input.parentLevel === 'plan') {
      return validateResolvedPolicy(input.cli, input.manifest, {
        ...snapshot, permission: 'plan', permissionSource: 'parent-plan',
        ...(isCodexLane(input.cli) ? { network: 'deny' as const, networkSource: 'parent-plan' as const } : {}),
      });
    }
    return resolveParentCeiling(input, snapshot, snapshot.network)
      ?? validateResolvedPolicy(input.cli, input.manifest, snapshot);
  }
  if (parentFullAuto && input.request.permission === PROMPTING_PERMISSION_MODE) {
    refusePromptingUnderFullAuto(input.cli, input.request);
  }
  const saved = CLI_LANE_DEFAULTS_SCHEMA.parse(input.saved ?? {});
  const configured = saved[input.cli] ?? (isCodexLane(input.cli) && input.legacyCodexMode
    ? codexLegacyPolicy(input.legacyCodexMode) : undefined);
  // Under a full-auto parent, an unspecified permission takes the parent's own
  // full-auto level as the default instead of a (possibly stricter) saved or
  // built-in one: the user runs unattended and must never be left waiting on
  // a lane prompt. Parent policy also handles explicit auto-edit below.
  const selectedPermission = input.request.permission
    ?? (parentFullAuto ? undefined : configured?.permission);
  const selectedNetwork = input.request.network ?? configured?.network;
  const pair = resolveCliLaneDefaultPair(input.manifest, {
    permission: selectedPermission, network: selectedNetwork,
  });
  const permission = 'unsupported' in pair ? selectedPermission : pair.permission;
  const network = 'unsupported' in pair ? selectedNetwork : pair.network;
  const permissionSource = input.request.permission !== undefined ? 'spawn'
    : parentFullAuto ? 'parent-plan'
    : configured?.permission !== undefined ? 'saved' : 'unsupported' in pair ? undefined : pair.permissionSource;
  const networkSource = input.request.network !== undefined ? 'spawn'
    : configured?.network !== undefined ? 'saved' : 'unsupported' in pair ? undefined : pair.networkSource;
  const requested: EffectiveLanePolicy = { permission, network, permissionSource, networkSource };
  // The built-in default walk (above) can land on "ask" itself when a
  // manifest supports neither "yolo" nor "auto-edit" — not only an explicit
  // request can resolve to it, so the refusal above is not enough on its own.
  if (parentFullAuto && permission === PROMPTING_PERMISSION_MODE) {
    refusePromptingUnderFullAuto(input.cli, requested);
  }
  const capped = resolveParentCeiling(input, requested, selectedNetwork);
  if (capped) return capped;
  if ('unsupported' in pair && selectedPermission === undefined) {
    throw new LaneSpawnPolicyError({
      code: 'UNSUPPORTED_LANE_POLICY',
      field: 'permission',
      cli: input.cli,
      requested,
      reason: `The ${input.cli} adapter supports no verified permission mode for a built-in default and no explicit permission was provided.`,
    });
  }
  return validateResolvedPolicy(input.cli, input.manifest, requested);
}
