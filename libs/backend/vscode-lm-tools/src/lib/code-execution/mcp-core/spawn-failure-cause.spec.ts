// The cli-agent-runtime barrel reaches tsyringe, which needs the polyfill.
import 'reflect-metadata';
import {
  AgentCapacityError,
  AgentRoleError,
  CliCommandLineTooLongError,
  LaneModelBlockedError,
  LaneSpawnPolicyError,
} from '@ptah-extension/cli-agent-runtime';
import {
  applicableLimits,
  classifyLaneState,
  FRESHNESS_MS,
  NEAR_LIMIT_PERCENT,
  type CliDetectionResult,
  type LaneSpawnPolicyRefusal,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { MCPRequest, PtahAPI } from '../types';
import type { AgentLimit } from './agent-limit.state';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import { reportSpawnFailure, spawnFailureCause } from './spawn-failure-cause';
import {
  SpawnRouteRefusal,
  type SpawnRouteRefusalCode,
} from './spawn-route-resolver';

function routeRefusal(code: SpawnRouteRefusalCode): SpawnRouteRefusal {
  return new SpawnRouteRefusal(
    { code, message: 'refused' },
    {
      policy: 'enforce',
      intent: 'unpinned',
      laneSelectedBy: 'ranking',
      hasPinReason: false,
    },
  );
}

function withCode(code: string): Error {
  return Object.assign(new Error('spawn failed'), { code });
}

const ROUTE_CAUSES: Record<
  SpawnRouteRefusalCode,
  ReturnType<typeof spawnFailureCause>
> = {
  'ranking-unavailable': 'no-ranked-lane',
  'unknown-lane': 'unknown-lane',
  'policy-unjustified-pin': null,
  'non-lane-executor': null,
  'expired-route': null,
  'foreign-route': null,
  'invalid-route-phase': null,
  'missing-author-context': null,
  'resume-record-missing': null,
  'routing-unavailable': null,
};

const POLICY_REFUSAL = { reason: 'refused' } as LaneSpawnPolicyRefusal;

const CORRECTABLE: readonly (readonly [string, Error])[] = [
  ['AgentCapacityError', new AgentCapacityError('full')],
  ['LaneSpawnPolicyError', new LaneSpawnPolicyError(POLICY_REFUSAL)],
  ['AgentRoleError', new AgentRoleError('unknown_role', 'no such role')],
  [
    'CliCommandLineTooLongError',
    new CliCommandLineTooLongError(9_000, 8_191, 2, 8_500, 'UTF-16 units'),
  ],
  ['LaneModelBlockedError', new LaneModelBlockedError('m')],
];

describe('spawnFailureCause', () => {
  it('reads a refusal at the limit as at-limit', () => {
    expect(spawnFailureCause(new Error('refused'), true)).toBe('at-limit');
  });

  it.each(Object.entries(ROUTE_CAUSES))(
    'maps the route refusal %s to %s',
    (code, cause) => {
      const failure = routeRefusal(code as SpawnRouteRefusalCode);
      expect(spawnFailureCause(failure, false)).toBe(cause);
    },
  );

  it.each([
    ['ENOENT', withCode('ENOENT')],
    ['E2BIG', withCode('E2BIG')],
    ['no CLI', new Error('No CLI agent available. Install Codex CLI.')],
    ['missing CLI', new Error('codex CLI is not installed. Install it.')],
  ])('reads %s as process-start', (_name, failure) => {
    expect(spawnFailureCause(failure, false)).toBe('process-start');
  });

  it.each(CORRECTABLE)('keeps the gate closed for %s', (_name, failure) => {
    expect(spawnFailureCause(failure, false)).toBeNull();
  });

  it('puts the error class before a message that looks like a process start', () => {
    const failure = new AgentRoleError(
      'unknown_role',
      'x CLI is not installed.',
    );
    expect(spawnFailureCause(failure, false)).toBeNull();
  });

  it.each([
    ['a plain error', new Error('no slot')],
    ['a code that is no system code', withCode('ERR_INVALID_ARG_TYPE')],
    ['a lower-case code', withCode('busy')],
    ['a string', 'No CLI agent available.'],
    ['undefined', undefined],
  ])('gives null for %s', (_name, failure) => {
    expect(spawnFailureCause(failure, false)).toBeNull();
  });
});

describe('reportSpawnFailure', () => {
  function report(
    failure: unknown,
    overrides: Partial<Parameters<typeof reportSpawnFailure>[2]> = {},
  ) {
    const note = jest.fn();
    const logger = { info: jest.fn(), warn: jest.fn() };
    reportSpawnFailure(failure, false, {
      callerAgentId: undefined,
      callerSessionId: 'session-1',
      note,
      logger,
      ...overrides,
    });
    return { note, logger };
  }

  it('logs an unknown error once, with its name only', () => {
    const { note, logger } = report(new TypeError('secret detail'));
    expect(note).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0][2]).toEqual({ errorName: 'TypeError' });
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('secret');
  });

  it('does not log a known correctable error', () => {
    const { note, logger } = report(new AgentCapacityError('full'));
    expect(note).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it.each([
    ['a lane caller', { callerAgentId: 'lane-1' }],
    ['a caller without a session', { callerSessionId: undefined }],
  ])('reports nothing for %s', (_name, overrides) => {
    expect(report(withCode('ENOENT'), overrides).note).not.toHaveBeenCalled();
  });

  it('keeps an exception of the listener away from the spawn', () => {
    const note = jest.fn(() => {
      throw new RangeError('secret detail');
    });
    const { logger } = report(withCode('ENOENT'), { note });
    expect(note).toHaveBeenCalledWith('session-1', 'process-start');
    expect(logger.warn.mock.calls[0][2]).toEqual({ errorName: 'RangeError' });
  });
});

describe('ptah_agent_spawn failure report', () => {
  const NOW = Date.now();
  const ROW: CliDetectionResult = {
    cli: 'codex',
    installed: true,
    messagingMode: 'steer',
  };
  const OWNER = {
    key: 'provider#account:c0de',
    providerId: 'provider',
    identityKind: 'account' as const,
    label: 'Account',
  };
  const SNAPSHOT = {
    owner: OWNER,
    status: 'available' as const,
    windowSetEstablished: true,
    windows: [],
    ownerEvidence: [],
    cooldown: { until: NOW + 600_000, observedAt: NOW - 60_000 },
  };
  const COOLDOWN: AgentLimit = {
    row: ROW,
    lookup: 'ok',
    owner: OWNER,
    snapshot: SNAPSHOT,
    state: classifyLaneState(applicableLimits(SNAPSHOT, null), {
      now: NOW,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
    }),
  };

  const ROUTE: PtahAPI['route'] = {
    decide: jest.fn(),
    readSpawnRoutingPolicy: () => 'advise',
    rankForSpawn: async () => ({
      kind: 'chosen',
      executor: { cli: 'codex' },
      facts: {
        routeId: 'route-1',
        phaseId: 'spawn',
        laneId: 'codex',
        source: 'pin',
        model: 'default',
        effort: 'medium',
        decisionModel: null,
        proposalConfidence: null,
      },
      alternative: null,
    }),
    spawnFacts: () => null,
  };

  async function call(options: {
    readonly args?: Record<string, unknown>;
    readonly limits?: readonly AgentLimit[];
    readonly request?: Partial<MCPRequest>;
    readonly note?: ProtocolHandlerDependencies['noteSpawnFailure'];
  }) {
    const note = jest.fn(options.note);
    const spawn = jest.fn().mockRejectedValue(withCode('ENOENT'));
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger;
    const response = await handleMCPRequest(
      {
        jsonrpc: '2.0',
        id: 'spawn-1',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_spawn',
          arguments: options.args ?? { task: 'Review', cli: 'codex' },
        },
        _callerSessionId: 'session-1',
        ...options.request,
      },
      {
        ptahAPI: {
          agent: {
            spawn,
            list: jest.fn(async () => [ROW]),
            limits: jest.fn(async () => options.limits),
          },
          route: ROUTE,
        } as unknown as PtahAPI,
        permissionPromptService:
          {} as ProtocolHandlerDependencies['permissionPromptService'],
        logger,
        noteSpawnFailure: note,
      },
    );
    return { note, spawn, result: response.result };
  }

  it('reports a limit refusal once as at-limit', async () => {
    const { note, spawn } = await call({ limits: [COOLDOWN] });
    expect(spawn).not.toHaveBeenCalled();
    expect(note.mock.calls).toEqual([['session-1', 'at-limit']]);
  });

  it('reports the original error of a failed process start', async () => {
    const { note, spawn } = await call({});
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(note.mock.calls).toEqual([['session-1', 'process-start']]);
  });

  it('reports nothing for invalid arguments', async () => {
    const { note, spawn } = await call({ args: { cli: 'codex' } });
    expect(spawn).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a lane with a credential',
      {
        _callerAgentId: 'lane-a',
        _callerBinding: {
          kind: 'agent',
          capability: 'privileged',
          agentId: 'lane-a',
        } as const,
      },
    ],
    ['a lane without a credential', { _callerAgentId: 'lane-a' }],
  ])('reports nothing for %s', async (_name, request) => {
    const { note, spawn } = await call({ request });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(note).not.toHaveBeenCalled();
  });

  it('gives the same answer when the report throws', async () => {
    const plain = await call({});
    const throwing = await call({
      note: () => {
        throw new Error('store closed');
      },
    });
    expect(throwing.note).toHaveBeenCalledTimes(1);
    expect(throwing.result).toEqual(plain.result);
  });
});
