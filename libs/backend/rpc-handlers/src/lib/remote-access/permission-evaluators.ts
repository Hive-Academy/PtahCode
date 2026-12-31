import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { RpcMethodName } from '@ptah-extension/shared';
import type { nextCliLaneDefaultsWrite } from '../handlers/agent-config/cli-lane-defaults-config';
import {
  laneWriteTransition,
  permissionSettings,
  savedTransition,
  settingTransition,
  toggleTransition,
  type PermissionFields,
} from './permission-fields';

/** Every RPC method that can change a permission field (R-P2-03). */
export const PERMISSION_BEARING_METHODS = [
  'settings:set',
  'settings:import',
  'config:model-set',
  'config:autopilot-toggle',
  'agent:setConfig',
] as const satisfies readonly RpcMethodName[];

export type PermissionBearingMethod =
  (typeof PERMISSION_BEARING_METHODS)[number];

export type LaneCapabilities = Parameters<typeof settingTransition>[3];

export interface PermissionTransition {
  before: PermissionFields;
  after: PermissionFields;
}

/** What each handler computes inside its guard transaction for its evaluator. */
export interface EvaluatorInput {
  'settings:set': {
    workspace: IWorkspaceProvider;
    key: string;
    value: unknown;
    capabilities: LaneCapabilities;
  };
  'settings:import': Record<string, never>;
  'config:model-set': {
    workspace: IWorkspaceProvider;
    autopilot: unknown;
  };
  'config:autopilot-toggle': {
    workspace: IWorkspaceProvider;
    params: unknown;
    sdkLevel: unknown;
    target?: string;
    sessionLevel?: unknown;
  };
  'agent:setConfig': {
    params: unknown;
    /** The exact write the handler then saves; set only for a lane change. */
    prepared: ReturnType<typeof nextCliLaneDefaultsWrite> | undefined;
    capabilities: LaneCapabilities;
  };
}

export type PermissionEvaluators = {
  readonly [M in PermissionBearingMethod]: (
    input: EvaluatorInput[M],
  ) => PermissionTransition;
};

function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`Invalid ${what}`);
  return value as Record<string, unknown>;
}

function emptyTransition(): PermissionTransition {
  return { before: new Map(), after: new Map() };
}

/**
 * One evaluator per permission-bearing method. The guard runs them only for
 * remote transactions. A throw refuses the change with REMOTE_FORBIDDEN.
 */
export const PERMISSION_EVALUATORS: PermissionEvaluators = {
  'settings:set': ({ workspace, key, value, capabilities }) => {
    if (typeof key !== 'string' || !permissionSettings.has(key))
      throw new Error('Not a permission setting');
    if (key === 'agentOrchestration.codexAutoApprove') {
      if (typeof value !== 'boolean')
        throw new Error('Invalid automatic approval');
      return emptyTransition();
    }
    // Changing it must clamp live bindings, which only agent:setConfig does.
    if (key === 'mcp.externalCallerAccess')
      throw new Error('Use agent configuration for external caller access');
    return settingTransition(workspace, key, value, capabilities);
  },
  'settings:import': () => {
    throw new Error('Remote settings import refused');
  },
  'config:model-set': ({ workspace, autopilot }) =>
    savedTransition(workspace, 'autopilot.enabled', autopilot),
  'config:autopilot-toggle': ({
    workspace,
    params,
    sdkLevel,
    target,
    sessionLevel,
  }) => {
    if (target !== undefined && (typeof target !== 'string' || !target))
      throw new Error('Invalid target session');
    return toggleTransition(workspace, params, sdkLevel, target, sessionLevel);
  },
  'agent:setConfig': ({ params, prepared, capabilities }) => {
    const fields = requireObject(params, 'agent config');
    if (
      Object.hasOwn(fields, 'codexAutoApprove') &&
      typeof fields['codexAutoApprove'] !== 'boolean'
    )
      throw new Error('Invalid automatic approval');
    if (
      Object.hasOwn(fields, 'mcpExternalCallerAccess') &&
      fields['mcpExternalCallerAccess'] !== 'read-only' &&
      fields['mcpExternalCallerAccess'] !== 'full'
    )
      throw new Error('Invalid external caller access');
    const laneChange =
      fields['cliLaneDefaults'] !== undefined ||
      fields['codexSandboxMode'] !== undefined;
    if (!laneChange) {
      if (prepared !== undefined) throw new Error('Unexpected lane write');
      return emptyTransition();
    }
    if (prepared === undefined) throw new Error('Missing lane write');
    return laneWriteTransition(prepared, capabilities);
  },
};
