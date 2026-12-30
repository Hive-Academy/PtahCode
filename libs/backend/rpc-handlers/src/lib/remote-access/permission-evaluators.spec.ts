import 'reflect-metadata';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { PTAH_CLI_PERMISSION_CAPABILITIES } from '@ptah-extension/shared';
import { nextCliLaneDefaultsWrite } from '../handlers/agent-config/cli-lane-defaults-config';
import {
  PERMISSION_BEARING_METHODS,
  PERMISSION_EVALUATORS,
  type EvaluatorInput,
  type PermissionBearingMethod,
} from './permission-evaluators';
import { introducesYolo, laneWriteTransition } from './permission-fields';
import { PermissionTransitionGuard } from './permission-transition-guard';

function workspace(values: Record<string, unknown> = {}) {
  return {
    getConfiguration: (_: string, key: string, fallback: unknown) =>
      key in values ? values[key] : fallback,
  } as unknown as IWorkspaceProvider;
}
const capabilities = () => PTAH_CLI_PERMISSION_CAPABILITIES;
const noCapabilities = () => undefined;
const enabled = 'autopilot.enabled';
const level = 'autopilot.permissionLevel';
const defaults = 'agentOrchestration.cliLaneDefaults';
const legacy = 'agentOrchestration.codexSandboxMode';

function laneWrite(
  w: IWorkspaceProvider,
  patch: Parameters<typeof nextCliLaneDefaultsWrite>[1],
) {
  return nextCliLaneDefaultsWrite(w, patch, undefined, capabilities);
}

describe('PERMISSION_EVALUATORS completeness', () => {
  it('declares exactly one evaluator per permission-bearing method', () => {
    expect(new Set(PERMISSION_BEARING_METHODS).size).toBe(
      PERMISSION_BEARING_METHODS.length,
    );
    expect(Object.keys(PERMISSION_EVALUATORS).sort()).toEqual(
      [...PERMISSION_BEARING_METHODS].sort(),
    );
    for (const method of PERMISSION_BEARING_METHODS)
      expect(typeof PERMISSION_EVALUATORS[method]).toBe('function');
  });
});

describe('settings:set', () => {
  it.each([
    ['agentOrchestration.codexAutoApprove', true],
    ['agentOrchestration.codexAutoApprove', false],
  ])('accepts valid %s values', (key, value) => {
    expect(() =>
      PERMISSION_EVALUATORS['settings:set']({
        workspace: workspace(),
        key: key as string,
        value,
        capabilities,
      }),
    ).not.toThrow();
  });
  it.each([
    ['mcp.externalCallerAccess', 'full'],
    ['mcp.externalCallerAccess', 'read-only'],
  ])('refuses a remote write of %s through settings:set', (key, value) => {
    expect(() =>
      PERMISSION_EVALUATORS['settings:set']({
        workspace: workspace(),
        key,
        value,
        capabilities,
      }),
    ).toThrow();
  });
  it.each([
    ['agentOrchestration.codexAutoApprove', 'true'],
    ['mcp.externalCallerAccess', 'invalid'],
  ])('refuses malformed %s values', (key, value) => {
    expect(() =>
      PERMISSION_EVALUATORS['settings:set']({
        workspace: workspace(),
        key,
        value,
        capabilities,
      }),
    ).toThrow();
  });

  const evaluate = PERMISSION_EVALUATORS['settings:set'];

  it('computes the saved transition of a permission setting', () => {
    const { before, after } = evaluate({
      workspace: workspace({ [enabled]: true, [level]: 'ask' }),
      key: level,
      value: 'yolo',
      capabilities,
    });
    expect(introducesYolo(before, after)).toEqual([
      level,
      'autopilot.effectiveDefault',
    ]);
  });

  it('computes the lane transition of the legacy sandbox key', () => {
    // An explicit codex row pins rows.codex so that only the raw legacy flag
    // (not DEFAULT_CODEX_SANDBOX_MODE's yolo fallback) drives codex:sandbox.
    const { before, after } = evaluate({
      workspace: workspace({
        [legacy]: 'workspace-write-no-network',
        [defaults]: { codex: { permission: 'auto-edit', network: 'allow' } },
      }),
      key: legacy,
      value: 'danger-full-access',
      capabilities,
    });
    expect(introducesYolo(before, after)).toEqual(['codex:sandbox']);
  });

  it('refuses a key that is not a permission setting', () => {
    for (const key of ['ui.theme', '', 'autopilot'])
      expect(() =>
        evaluate({ workspace: workspace(), key, value: 'ask', capabilities }),
      ).toThrow('Not a permission setting');
    expect(() =>
      evaluate({
        workspace: workspace(),
        key: 42 as unknown as string,
        value: 'ask',
        capabilities,
      }),
    ).toThrow('Not a permission setting');
  });

  it('refuses a malformed value or unsupported lane choice', () => {
    for (const [key, value] of [
      [level, 'root'],
      [enabled, 'yes'],
      [legacy, 'full'],
      [defaults, null],
      [defaults, { codex: { permission: 'everything' } }],
    ] as const)
      expect(() =>
        evaluate({ workspace: workspace(), key, value, capabilities }),
      ).toThrow();
    expect(() =>
      evaluate({
        workspace: workspace(),
        key: defaults,
        value: { codex: { permission: 'ask' } },
        capabilities: noCapabilities,
      }),
    ).toThrow();
  });
});

describe('settings:import', () => {
  it('refuses any source', () => {
    expect(() => PERMISSION_EVALUATORS['settings:import']({})).toThrow(
      'Remote settings import refused',
    );
  });
});

describe('config:model-set', () => {
  const evaluate = PERMISSION_EVALUATORS['config:model-set'];

  it('computes the transition of the saved autopilot flag', () => {
    const { before, after } = evaluate({
      workspace: workspace({ [enabled]: false, [level]: 'yolo' }),
      autopilot: true,
    });
    expect(introducesYolo(before, after)).toEqual([
      'autopilot.effectiveDefault',
    ]);
  });

  it('refuses a malformed flag or malformed stored state', () => {
    for (const autopilot of ['yes', 1, null, undefined, {}])
      expect(() => evaluate({ workspace: workspace(), autopilot })).toThrow();
    expect(() =>
      evaluate({ workspace: workspace({ [level]: 'root' }), autopilot: false }),
    ).toThrow();
  });
});

describe('config:autopilot-toggle', () => {
  const evaluate = PERMISSION_EVALUATORS['config:autopilot-toggle'];
  const base = {
    workspace: workspace(),
    params: { enabled: true, permissionLevel: 'auto-edit' },
    sdkLevel: 'ask',
  };

  it('computes the saved, live and target session transition', () => {
    const { before, after } = evaluate({
      ...base,
      params: { enabled: true, permissionLevel: 'yolo', sessionId: 'id' },
      target: 'id',
      sessionLevel: 'ask',
    });
    expect(introducesYolo(before, after)).toEqual([
      level,
      'autopilot.effectiveDefault',
      'live:sdkHandler',
      'session:id',
    ]);
  });

  it('refuses malformed parameters', () => {
    for (const params of [
      undefined,
      null,
      'yolo',
      { enabled: true },
      { enabled: 'yes', permissionLevel: 'ask' },
      { enabled: true, permissionLevel: 'root' },
      { enabled: true, permissionLevel: 'ask', extra: 1 },
    ])
      expect(() => evaluate({ ...base, params })).toThrow();
  });

  it('refuses a malformed live, session or target value', () => {
    expect(() => evaluate({ ...base, sdkLevel: 'root' })).toThrow();
    expect(() =>
      evaluate({ ...base, target: 'id', sessionLevel: 'root' }),
    ).toThrow();
    expect(() => evaluate({ ...base, target: '' })).toThrow(
      'Invalid target session',
    );
    expect(() => evaluate({ ...base, target: 7 as unknown as string })).toThrow(
      'Invalid target session',
    );
  });
});

describe('agent:setConfig', () => {
  const evaluate = PERMISSION_EVALUATORS['agent:setConfig'];

  it('returns an empty transition when no permission field is present', () => {
    const { before, after } = evaluate({
      params: { cursorApiKey: 'key', cliLaneDefaults: undefined },
      prepared: undefined,
      capabilities,
    });
    expect(before.size).toBe(0);
    expect(after.size).toBe(0);
  });

  it('computes the transition of the exact prepared lane write', () => {
    const w = workspace({ [defaults]: { codex: { permission: 'auto-edit' } } });
    const prepared = laneWrite(w, { codex: { permission: 'yolo' } });
    const result = evaluate({
      params: { cliLaneDefaults: { codex: { permission: 'yolo' } } },
      prepared,
      capabilities,
    });
    expect(result).toEqual(laneWriteTransition(prepared, capabilities));
    // codex:sandbox tracks the raw legacy flag, which this lane-row write
    // does not touch, so only the row fields change.
    expect(introducesYolo(result.before, result.after)).toEqual([
      'lane:codex',
      'codex:rowSandbox',
    ]);
  });

  it('refuses parameters that are not an object', () => {
    for (const params of [undefined, null, 'x', 1, []])
      expect(() =>
        evaluate({ params, prepared: undefined, capabilities }),
      ).toThrow('Invalid agent config');
  });

  it.each([
    { codexAutoApprove: true },
    { codexAutoApprove: false },
    { mcpExternalCallerAccess: 'read-only' },
    { mcpExternalCallerAccess: 'full' },
  ])('accepts permission controls %j', (params) => {
    expect(evaluate({ params, prepared: undefined, capabilities })).toEqual({
      before: new Map(),
      after: new Map(),
    });
  });

  it('refuses a lane change without its prepared write and the reverse', () => {
    expect(() =>
      evaluate({
        params: { codexSandboxMode: 'read-only' },
        prepared: undefined,
        capabilities,
      }),
    ).toThrow('Missing lane write');
    expect(() =>
      evaluate({
        params: { cursorApiKey: 'key' },
        prepared: laneWrite(workspace(), {}),
        capabilities,
      }),
    ).toThrow('Unexpected lane write');
  });

  it('refuses a prepared write with an unsupported lane', () => {
    const prepared = laneWrite(workspace(), { codex: { permission: 'ask' } });
    expect(() =>
      evaluate({
        params: { cliLaneDefaults: { codex: { permission: 'ask' } } },
        prepared,
        capabilities: noCapabilities,
      }),
    ).toThrow();
  });
});

describe('remote refusal through the guard', () => {
  const malformed: {
    [M in PermissionBearingMethod]: () => EvaluatorInput[M];
  } = {
    'settings:set': () => ({
      workspace: workspace(),
      key: level,
      value: 'root',
      capabilities,
    }),
    'settings:import': () => ({}),
    'config:model-set': () => ({ workspace: workspace(), autopilot: 'yes' }),
    'config:autopilot-toggle': () => ({
      workspace: workspace(),
      params: { enabled: true, permissionLevel: 'ask', extra: 1 },
      sdkLevel: 'ask',
    }),
    'agent:setConfig': () => ({
      params: { codexAutoApprove: 'invalid' },
      prepared: undefined,
      capabilities,
    }),
  };

  it.each(PERMISSION_BEARING_METHODS)(
    'refuses malformed %s input with REMOTE_FORBIDDEN',
    async (method) => {
      const guard = new PermissionTransitionGuard({ warn: jest.fn() });
      const remote = {
        kind: 'remote',
        deviceId: 'device',
        clientId: 'client',
      } as const;
      await expect(
        guard.serialize(remote, method, async (tx) =>
          guard.evaluate(tx, method, malformed[method]),
        ),
      ).rejects.toMatchObject({ errorCode: 'REMOTE_FORBIDDEN' });
    },
  );
});
