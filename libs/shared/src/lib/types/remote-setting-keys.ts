import { VOICE_AGENT_PREFERENCES_KEY } from '../constants/chat-persona.constants';
import { ADVANCED_SETTINGS } from './advanced-settings.types';
import { SESSION_BUDGET_SETTINGS } from './session-budget.types';

/** Permission-level keys readable by a paired device. */
export const REMOTE_PERMISSION_SETTING_KEYS: readonly string[] = [
  'autopilot.enabled',
  'autopilot.permissionLevel',
  'agentOrchestration.codexAutoApprove',
  'agentOrchestration.codexSandboxMode',
  'agentOrchestration.cliLaneDefaults',
  'mcp.externalCallerAccess',
];

/** Changes live bindings, so only `agent:setConfig` writes it. */
export const REMOTE_AGENT_CONFIG_SETTING_KEYS: readonly string[] = [
  'mcp.externalCallerAccess',
];

/**
 * The keys that a paired device can write with `settings:set` and read with
 * `settings:get`: the keys of the settings pages. Every other key is refused,
 * because the settings file also holds provider addresses, keys and raw
 * definitions that have their own checked methods.
 */
export const REMOTE_WRITABLE_SETTING_KEYS: readonly string[] = [
  ...REMOTE_PERMISSION_SETTING_KEYS.filter(
    (key) => !REMOTE_AGENT_CONFIG_SETTING_KEYS.includes(key),
  ),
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
  VOICE_AGENT_PREFERENCES_KEY,
  'diff.renderSideBySide',
  'editorLauncher.lastTarget',
];

/** `ptahCliAgents` is written with `ptahCli:update`; a device gets its model fields only. */
export const REMOTE_READABLE_SETTING_KEYS: readonly string[] = [
  ...REMOTE_WRITABLE_SETTING_KEYS,
  ...REMOTE_AGENT_CONFIG_SETTING_KEYS,
  'ptahCliAgents',
];
