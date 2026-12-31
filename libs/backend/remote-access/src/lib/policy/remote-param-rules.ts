import {
  CODEX_SANDBOX_MODES,
  MESSAGE_TYPES,
  REMOTE_PERMISSION_SETTING_KEYS,
  REMOTE_READABLE_SETTING_KEYS,
  REMOTE_WRITABLE_SETTING_KEYS,
  SUBAGENT_PROMPT_CACHE_TTL_SETTINGS,
  type AgentSetConfigParams,
} from '@ptah-extension/shared';
import { SAFE_ID_PATTERN } from '../remote-access.constants';

export type RemoteParamRule = (
  params: unknown,
) => { allow: true; params: unknown } | { allow: false; error: string };

/**
 * The only `agent:setConfig` fields a remote caller may send (D34). Every
 * other field, including one added to `AgentSetConfigParams` later, is
 * refused. Left out on purpose: `codexAutoApprove` and
 * `mcpExternalCallerAccess`, which set the permission level. Keys are
 * write-only: `agent:getConfig` never returns one, and the key of a custom
 * decision model is bound to the origin that it was saved for.
 * Lane permission fields stay allowed: the permission transition guard in
 * `agent:setConfig` refuses a remote move to yolo.
 */
type FieldCheck = (value: unknown) => boolean;
const isString: FieldCheck = (v) => typeof v === 'string';
const isBoolean: FieldCheck = (v) => typeof v === 'boolean';
const isStringList: FieldCheck = (v) =>
  Array.isArray(v) && v.every((item) => typeof item === 'string');
const isPlainObject: FieldCheck = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const isOneOf =
  (values: readonly string[]): FieldCheck =>
  (v) =>
    typeof v === 'string' && values.includes(v);

/** Each allowed field with the value check it must pass before any write. */
const REMOTE_AGENT_CONFIG_FIELDS: Readonly<
  Partial<Record<keyof AgentSetConfigParams, FieldCheck>>
> = {
  // The handler parses lane rows with a strict schema.
  cliLaneDefaults: isPlainObject,
  codexSandboxMode: isOneOf(CODEX_SANDBOX_MODES),
  preferredAgentOrder: isStringList,
  maxConcurrentAgents: (v) => Number.isInteger(v) && (v as number) > 0,
  disabledClis: isStringList,
  workflowsDisabled: isBoolean,
  subagentPromptCacheTtl: isOneOf(SUBAGENT_PROMPT_CACHE_TTL_SETTINGS),
  codexWebSearch: isBoolean,
  codexModel: isString,
  copilotModel: isString,
  cursorModel: isString,
  antigravityModel: isString,
  grokModel: isString,
  opencodeModel: isString,
  piModel: isString,
  claudeModel: isString,
  codexReasoningEffort: isString,
  copilotReasoningEffort: isString,
  grokReasoningEffort: isString,
  antigravityReasoningEffort: isString,
  piReasoningEffort: isString,
  claudeReasoningEffort: isString,
  cursorApiKey: isString,
  // The handler parses the selection with its schema before any write.
  decisionModel: isPlainObject,
  decisionModelJevApiKey: isString,
  decisionModelCustomApiKey: isString,
  enabledClaudeBuiltinTools: isStringList,
  enabledClaudeBuiltinSkills: isStringList,
  disabledMcpNamespaces: isStringList,
  browserAllowLocalhost: isBoolean,
  mcpPort: (v) =>
    Number.isInteger(v) && (v as number) >= 1024 && (v as number) <= 65535,
};

function isRemoteAgentConfig(obj: object): boolean {
  return Object.entries(obj).every(([field, value]) => {
    const check = Object.hasOwn(REMOTE_AGENT_CONFIG_FIELDS, field)
      ? REMOTE_AGENT_CONFIG_FIELDS[field as keyof AgentSetConfigParams]
      : undefined;
    return check !== undefined && check(value);
  });
}

function isParamsObject(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

export const agentSetConfigRule: RemoteParamRule = (params) =>
  isParamsObject(params) && isRemoteAgentConfig(params)
    ? { allow: true, params }
    : { allow: false, error: 'This action is unavailable remotely.' };

/** Settings values can hold secrets, so only the listed keys can be read. */
export const settingsGetRule: RemoteParamRule = (params) => {
  const refused = {
    allow: false,
    error: 'This action is unavailable remotely.',
  } as const;
  // Read the key once, from an own property, so a getter or an inherited
  // value cannot change between the check and the value that is passed on.
  if (!isParamsObject(params) || !Object.hasOwn(params, 'key')) return refused;
  const key = params['key'];
  return typeof key === 'string' && REMOTE_READABLE_SETTING_KEYS.includes(key)
    ? { allow: true, params: { key } }
    : refused;
};

const PERMISSION_SETTING_REFUSED =
  'Permission settings can be changed only on the desktop.';

/** Passes on own properties only, for the same reason as `settingsGetRule`. */
export const settingsSetRule: RemoteParamRule = (params) => {
  const refused = {
    allow: false,
    error: 'This action is unavailable remotely.',
  } as const;
  if (!isParamsObject(params) || !Object.hasOwn(params, 'key')) return refused;
  const own = { ...params };
  const key = own['key'];
  if (typeof key !== 'string') return refused;
  if (REMOTE_PERMISSION_SETTING_KEYS.includes(key))
    return { allow: false, error: PERMISSION_SETTING_REFUSED };
  return REMOTE_WRITABLE_SETTING_KEYS.includes(key)
    ? { allow: true, params: own }
    : refused;
};

export function isSafeRemoteId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

export const permissionResponseRule: RemoteParamRule = (params) => {
  if (!isParamsObject(params) || !isSafeRemoteId(params['requestId'])) {
    return { allow: false, error: 'Invalid request.' };
  }
  const answer = { ...params };
  if (answer['decision'] === 'always_allow') answer['decision'] = 'allow';
  return { allow: true, params: answer };
};

export function normalizeRemotePromptAnswer(
  type: string,
  frame: Record<string, unknown>,
): unknown {
  if (type !== MESSAGE_TYPES.SDK_PERMISSION_RESPONSE) return frame;
  const answer = frame['response'] ?? frame['payload'];
  return isParamsObject(answer) && answer['decision'] === 'always_allow'
    ? { ...answer, decision: 'allow' }
    : answer;
}
