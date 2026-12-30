import { ADVANCED_SETTINGS } from './advanced-settings.types';
import { SESSION_BUDGET_SETTINGS } from './session-budget.types';

/**
 * Permission-level keys. A paired device changes them with `settings:set`
 * like the desktop does; the page asks for the same confirmation first, and
 * the host applies them through the permission transition guard. They are
 * part of the writable and readable lists below.
 */
export const REMOTE_PERMISSION_SETTING_KEYS: readonly string[] = [
  'autopilot.enabled',
  'autopilot.permissionLevel',
  'agentOrchestration.codexAutoApprove',
  'agentOrchestration.codexSandboxMode',
  'agentOrchestration.cliLaneDefaults',
  'mcp.externalCallerAccess',
];

/**
 * The keys that a paired device can write with `settings:set` and read with
 * `settings:get`: the keys of the settings pages. Every other key is refused,
 * because the settings file also holds provider addresses, keys and raw
 * definitions that have their own checked methods.
 */
export const REMOTE_WRITABLE_SETTING_KEYS: readonly string[] = [
  ...REMOTE_PERMISSION_SETTING_KEYS,
  ...ADVANCED_SETTINGS.map((setting) => setting.key),
  ...Object.values(SESSION_BUDGET_SETTINGS).map((setting) => setting.key),
  'agentOrchestration.hostRouting',
  'agentOrchestration.laneRotation',
  'agentOrchestration.performanceRouting',
  'agentOrchestration.decisionModelTimeoutMs',
  'agentOrchestration.benchmarkSources',
  'skillSynthesis.enabled',
  'skills.telemetry.enabled',
  'skills.enhancement.provider',
  'skills.enhancement.model',
  'skills.enhancement.timeoutMs',
  'training.intern.provider',
  'training.intern.model',
  'voice.refiner.provider',
  'voice.refiner.model',
  'diff.renderSideBySide',
  'editorLauncher.lastTarget',
];

/** `ptahCliAgents` is written with `ptahCli:update`; a device gets its model fields only. */
export const REMOTE_READABLE_SETTING_KEYS: readonly string[] = [
  ...REMOTE_WRITABLE_SETTING_KEYS,
  'ptahCliAgents',
];
