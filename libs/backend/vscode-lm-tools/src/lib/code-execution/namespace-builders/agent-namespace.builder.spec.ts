/**
 * Specs for buildAgentNamespace.
 *
 * Covers the 7 methods exposed on ptah.agent.*:
 *   - spawn — ptah-cli routing, disabled-CLI guard, enrichment of spawn request
 *   - status / read / message / stop — thin delegation to AgentProcessManager
 *   - list   — merging cliDetectionService + PtahCliRegistry + preferred-order
 *              ranking
 *   - waitFor / waitForAgents — the event-driven manager wait, no polling
 *
 * The builder only uses a small slice of the AgentProcessManager and
 * CliDetectionService surfaces, so we mock them with typed `jest.Mocked<T>`
 * partials. No `as any` casts.
 */
// The builder imports `@ptah-extension/lane-routing`, whose index loads tsyringe.
import 'reflect-metadata';
import { desktopApprovalGuard } from '@ptah-extension/vscode-core';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Use the real host call context with fake registry and process-manager dependencies.
jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  AgentMessageError: class extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
  AgentSpawnEnvironment: jest.requireActual<
    typeof import('@ptah-extension/cli-agent-runtime')
  >('@ptah-extension/cli-agent-runtime').AgentSpawnEnvironment,
  limitedChildLaneRefusal: jest.requireActual<
    typeof import('@ptah-extension/cli-agent-runtime')
  >('@ptah-extension/cli-agent-runtime').limitedChildLaneRefusal,
  MAX_AGENT_WAIT_MS: 900_000,
  PTAH_CLI_ROLE_DELIVERY: {
    roleDelivery: 'native',
    roleChannel: 'agent-selection',
  },
  // Stubbed with a recognizable marker rather than the real renderer: these
  // tests assert what the builder PASSES ON, and the contract text itself is
  // pinned by `cli-adapter.utils.spec.ts` (TASK_2026_515).
  renderLaneCompletionContract: jest.fn(() => 'LANE_COMPLETION_CONTRACT'),
}));

import { AgentSpawnEnvironment } from '@ptah-extension/cli-agent-runtime';
import type {
  AgentProcessManager,
  AgentRoleErrorCode,
  CliDetectionService,
  SdkHandle,
} from '@ptah-extension/cli-agent-runtime';
import type {
  AgentProcessInfo,
  AgentRoleDefinition,
  CliDetectionResult,
  SpawnAgentRequest,
  SpawnAgentResult,
} from '@ptah-extension/shared';
import {
  OUTCOME_ROUTING_SOURCES,
  OUTCOME_TASK_KINDS,
} from '@ptah-extension/shared';
import { LANE_ROUTING_TOKENS } from '@ptah-extension/lane-routing';
import { Logger } from '@ptah-extension/vscode-core';
import type { PtahAPI } from '../types';
import {
  bindSpawnRouteToAgent,
  SpawnRouteRefusal,
  spawnRouteContext,
} from '../mcp-core/spawn-route-resolver';
import { buildRouteNamespace } from './route-namespace.builder';
import { runWithMcpRequestContext } from '../mcp-core/mcp-request-context';
import {
  agentSpawnTiming,
  type AgentSpawnTiming,
} from '../mcp-core/agent-spawn-dedupe';
import { AgentMessageControlIdentityError } from './agent-message-control-actor';
import {
  EXECUTION_CANCELLED_MESSAGE,
  executeCode,
} from '../mcp-core/code-execution.engine';
import {
  buildAgentNamespace,
  markTransportDispatch,
  type AgentNamespaceDependencies,
} from './agent-namespace.builder';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface ProcessManagerMock {
  resumeRecord: jest.Mock;
  spawn: jest.Mock;
  beginSpawn: jest.Mock;
  failSpawn: jest.Mock;
  assertSpawnActive: jest.Mock;
  executeSpawn: jest.Mock;
  spawnFromSdkHandle: jest.Mock;
  prepareSdkHandleSpawn: jest.Mock;
  reserveAgentId: jest.Mock;
  revokeReservedAgentToken: jest.Mock;
  laneToolGateFor: jest.Mock;
  getStatus: jest.Mock;
  readOutput: jest.Mock;
  sendToAgent: jest.Mock;
  stop: jest.Mock;
  waitForAgents: jest.Mock;
}

interface DetectionMock {
  detectAll: jest.Mock;
}

interface RegistryMock {
  listAgents: jest.Mock;
  spawnAgent: jest.Mock;
}

/** The gate the manager hands out for a reserved Ptah CLI agent id. */
const LANE_TOOL_GATE = jest.fn(() => undefined);

function createProcessManager(): ProcessManagerMock {
  return {
    resumeRecord: jest.fn(),
    spawn: jest.fn(),
    beginSpawn: jest.fn(),
    failSpawn: jest.fn(),
    assertSpawnActive: jest.fn(),
    executeSpawn: jest.fn(),
    spawnFromSdkHandle: jest.fn(),
    // Pass-through by default: no resume id, nothing to gate or refuse.
    prepareSdkHandleSpawn: jest.fn(
      async (input: { task: string; resumeSessionId?: string }) => ({
        task: input.task,
        ...(input.resumeSessionId
          ? { resumeSessionId: input.resumeSessionId }
          : {}),
      }),
    ),
    // One id per spawn, minted BEFORE the handle exists (TASK_2026_402), so
    // the handle's MCP URL can carry it.
    reserveAgentId: jest.fn().mockReturnValue('reserved-1'),
    revokeReservedAgentToken: jest.fn(),
    laneToolGateFor: jest.fn(() => LANE_TOOL_GATE),
    getStatus: jest.fn(),
    readOutput: jest.fn(),
    sendToAgent: jest.fn().mockResolvedValue({ mode: 'queue-next-turn' }),
    stop: jest.fn(),
    waitForAgents: jest.fn(),
  };
}

function createDetection(): DetectionMock {
  return { detectAll: jest.fn().mockResolvedValue([]) };
}

function createRegistry(): RegistryMock {
  return { listAgents: jest.fn(), spawnAgent: jest.fn() };
}

function makeDeps(
  overrides: Partial<{
    processManager: ProcessManagerMock;
    detection: DetectionMock;
    registry: RegistryMock | undefined;
    getWorkspaceRoot: () => string;
    getProjectGuidance: () => Promise<string | undefined>;
    getPluginPaths: () => Promise<string[] | undefined>;
    getDisabledClis: () => string[];
    getPreferredAgentOrder: () => string[];
    resolveSessionId: (s: string) => string;
    resolveAgentRole: AgentNamespaceDependencies['resolveAgentRole'];
    listAgentRoles: AgentNamespaceDependencies['listAgentRoles'];
  }> = {},
): {
  deps: AgentNamespaceDependencies;
  mocks: {
    processManager: ProcessManagerMock;
    detection: DetectionMock;
    registry: RegistryMock | undefined;
    warn: jest.Mock;
  };
} {
  const warn = jest.fn();
  const processManager = overrides.processManager ?? createProcessManager();
  const detection = overrides.detection ?? createDetection();
  const registry =
    'registry' in overrides ? overrides.registry : createRegistry();

  const deps: AgentNamespaceDependencies = {
    agentProcessManager: processManager as unknown as AgentProcessManager,
    cliDetectionService: detection as unknown as CliDetectionService,
    getWorkspaceRoot: overrides.getWorkspaceRoot ?? (() => 'D:/ws'),
    getProjectGuidance: overrides.getProjectGuidance,
    getPluginPaths: overrides.getPluginPaths,
    getPtahCliRegistry: registry ? () => registry as never : undefined,
    getDisabledClis: overrides.getDisabledClis,
    getPreferredAgentOrder: overrides.getPreferredAgentOrder,
    resolveSessionId: overrides.resolveSessionId,
    resolveAgentRole: overrides.resolveAgentRole,
    listAgentRoles: overrides.listAgentRoles,
    logger: { warn },
  };

  return { deps, mocks: { processManager, detection, registry, warn } };
}

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — shape', () => {
  it('forwards force through both real namespace entry points to memory admission', async () => {
    jest.useFakeTimers();
    try {
      const { deps, mocks } = makeDeps();
      const tracked = {
        info: {
          agentId: 'force-test' as AgentProcessInfo['agentId'],
          status: 'starting',
          startedAt: new Date().toISOString(),
        },
      };
      const memoryGate = { wait: jest.fn().mockResolvedValue(undefined) };
      const result = { agentId: 'force-test' } as SpawnAgentResult;
      mocks.processManager.spawn.mockImplementation(async (_request, force) => {
        await memoryGate.wait(tracked, force);
        return result;
      });
      const ticket = {
        agentId: tracked.info.agentId,
        startedAt: tracked.info.startedAt,
      };
      Object.assign(mocks.processManager, {
        executeSpawn: jest.fn(async (_ticket, _request, force) => {
          await memoryGate.wait(tracked, force);
          return result;
        }),
      });
      const namespace = buildAgentNamespace(deps);
      await expect(
        namespace.spawn({ task: 'work', cli: 'codex' }, true),
      ).resolves.toMatchObject(result);
      await expect(
        namespace.executeSpawn(ticket, { task: 'work', cli: 'codex' }, true),
      ).resolves.toMatchObject(result);
      expect(memoryGate.wait).toHaveBeenNthCalledWith(1, tracked, true);
      expect(memoryGate.wait).toHaveBeenNthCalledWith(2, tracked, true);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
  it('exposes spawn/status/read/message/report/stop/list/waitFor', () => {
    const { deps } = makeDeps();
    const ns = buildAgentNamespace(deps);

    expect(typeof ns.spawn).toBe('function');
    expect(typeof ns.status).toBe('function');
    expect(typeof ns.read).toBe('function');
    expect(typeof ns.message).toBe('function');
    expect(typeof ns.report).toBe('function');
    expect(typeof ns.stop).toBe('function');
    expect(typeof ns.list).toBe('function');
    expect(typeof ns.listRoles).toBe('function');
    expect(typeof ns.waitFor).toBe('function');
    expect(typeof ns.waitForAgents).toBe('function');
  });
  it('returns a coded not-found error for invalid message agent ids', async () => {
    const { deps } = makeDeps();
    const ns = buildAgentNamespace(deps);
    await expect(ns.message('invalid', 'hello')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(ns.messageStatus('invalid', 'receipt')).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

// ---------------------------------------------------------------------------
// spawn — standard path
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — outcome metadata validation', () => {
  it.each(['system', 'ptahCliId'] as const)(
    'rejects invalid taskKind on %s before spawning and names allowed values',
    async (branch) => {
      const { deps, mocks } = makeDeps();
      const request: SpawnAgentRequest =
        branch === 'system'
          ? { task: 'task', cli: 'codex' }
          : { task: 'task', ptahCliId: 'agent-a' };
      await expect(
        buildAgentNamespace(deps).spawn({
          ...request,
          taskKind: 'invalid' as SpawnAgentRequest['taskKind'],
        }),
      ).rejects.toThrow(
        new RegExp(`taskKind.*${OUTCOME_TASK_KINDS.join(', ')}`),
      );
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
      expect(mocks.registry?.spawnAgent).not.toHaveBeenCalled();
    },
  );

  it.each(['system', 'ptahCliId'] as const)(
    'rejects invalid routingSource on %s before spawning and names allowed values',
    async (branch) => {
      const { deps, mocks } = makeDeps();
      const request: SpawnAgentRequest =
        branch === 'system'
          ? { task: 'task', cli: 'codex' }
          : { task: 'task', ptahCliId: 'agent-a' };
      await expect(
        buildAgentNamespace(deps).spawn({
          ...request,
          routingSource: 'invalid' as SpawnAgentRequest['routingSource'],
        }),
      ).rejects.toThrow(
        new RegExp(`routingSource.*${OUTCOME_ROUTING_SOURCES.join(', ')}`),
      );
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
      expect(mocks.registry?.spawnAgent).not.toHaveBeenCalled();
    },
  );
});

describe('buildAgentNamespace — spawn (non-ptahCli)', () => {
  it('accepts a relative in-workspace skill and refuses an outside skill', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ptah-agent-skills-'));
    const outside = mkdtempSync(join(tmpdir(), 'ptah-agent-outside-'));
    try {
      writeFileSync(join(workspace, 'SKILL.md'), 'Check evidence');
      const outsidePath = join(outside, 'SKILL.md');
      writeFileSync(outsidePath, 'Outside');
      const { deps, mocks } = makeDeps({ getWorkspaceRoot: () => workspace });
      mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
      const agent = buildAgentNamespace(deps);
      await expect(
        agent.spawn({
          task: 'work',
          skills: [{ name: 'review', path: outsidePath }],
        }),
      ).rejects.toThrow(/outside the session workspace/);
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
      const result = await agent.spawn({
        task: 'work',
        skills: [{ name: 'review', path: 'SKILL.md' }],
      });
      expect(mocks.processManager.spawn).toHaveBeenCalledWith(
        expect.objectContaining({
          task: expect.stringContaining('Check evidence'),
        }),
      );
      expect(result).toEqual(
        expect.objectContaining({ skillDelivery: 'inline' }),
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  // #1732 G5c: the host alone resolves a lane credential (D-12, no fallback).
  it('forwards nativeConnectionId gemini-api on an antigravity lane', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await buildAgentNamespace(deps).spawn({
      task: 'work',
      cli: 'antigravity',
      nativeConnectionId: 'gemini-api',
    });
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        cli: 'antigravity',
        nativeConnectionId: 'gemini-api',
      }),
    );
  });

  it.each([
    [
      'gemini-api on a codex lane',
      { cli: 'codex', nativeConnectionId: 'gemini-api' },
    ],
    [
      'an unknown connection id',
      { cli: 'antigravity', nativeConnectionId: 'codex-api' },
    ],
    [
      'an env override',
      {
        cli: 'antigravity',
        env: { GEMINI_API_KEY: 'sentinel-not-a-key-0000' },
      },
    ],
    [
      'an apiKey override',
      { cli: 'antigravity', apiKey: 'sentinel-not-a-key-0000' },
    ],
  ])(
    'refuses %s before spawning and never echoes a value',
    async (_label, fields) => {
      const { deps, mocks } = makeDeps();
      const spawn = buildAgentNamespace(deps).spawn({
        task: 'work',
        ...fields,
      } as unknown as SpawnAgentRequest);
      await expect(spawn).rejects.toThrow(/not spawned/);
      await spawn.catch((error: Error) =>
        expect(error.message).not.toContain('sentinel-not-a-key-0000'),
      );
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
    },
  );

  it('validates skill shape before spawning', async () => {
    const { deps, mocks } = makeDeps();
    await expect(
      buildAgentNamespace(deps).spawn({
        task: 'work',
        skills: [{ name: 'review' }],
      }),
    ).rejects.toThrow();
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it('delivers resolved discipline and skills inline when CLI skill loading is unavailable', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
    } as SpawnAgentResult);
    const result = await buildAgentNamespace(deps).spawn({
      task: 'work',
      skills: [{ name: 'review', text: 'Check evidence' }],
    });
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        task: expect.stringContaining('Check evidence'),
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({ skillDelivery: 'inline' }),
    );
  });
  it('forwards the verified parent plan level and drops caller policy metadata', async () => {
    const { deps, mocks } = makeDeps();
    deps.getParentLevel = (id) => (id === 'verified' ? 'plan' : undefined);
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
      buildAgentNamespace(deps).spawn({
        task: 't',
        parentLevel: 'yolo',
        resumePolicy: { permission: 'yolo', network: 'allow' },
      }),
    );
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ parentLevel: 'plan' }),
    );
    expect(
      mocks.processManager.spawn.mock.calls[0][0].resumePolicy,
    ).toBeUndefined();
  });

  it.each([
    ['ask', true, true],
    ['auto-edit', true, true],
    ['plan', true, true],
    ['yolo', true, false],
    ['ask', false, false],
  ] as const)(
    'marks a lane of a %s caller (child %s) as limited: %s',
    async (level, isChild, marked) => {
      const { deps, mocks } = makeDeps();
      deps.getParentLevel = () => level;
      deps.isChildCaller = () => isChild;
      mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
      await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
        buildAgentNamespace(deps).spawn({
          workingDirectory: '/work/tree',
          task: 't',
          limitedByChild: false,
        } as never),
      );
      const sent = mocks.processManager.spawn.mock.calls[0][0];
      expect(sent.limitedByChild).toBe(marked ? true : undefined);
    },
  );

  it('fails closed at plan for a recognized child caller with an unknown parent level', async () => {
    const { deps, mocks } = makeDeps();
    deps.getParentLevel = () => undefined;
    deps.isChildCaller = () => true;
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await expect(
      runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
        buildAgentNamespace(deps).spawn({
          task: 't',
          cli: 'codex',
          pinReason: 'test pin',
        } as never),
      ),
    ).rejects.toThrow('limited child session');
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
    await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
      buildAgentNamespace(deps).spawn({
        workingDirectory: '/work/tree',
        task: 't',
        cli: 'claude',
        pinReason: 'test pin',
      } as never),
    );
    const sent = mocks.processManager.spawn.mock.calls[0][0];
    expect(sent.limitedByChild).toBe(true);
    expect(sent.parentLevel).toBe('plan');
  });

  it.each([
    ['ptahCliId', { ptahCliId: 'agent-a' }],
    ['pi', { cli: 'pi' }],
    ['codex', { cli: 'codex' }],
    ['kimi at plan', { cli: 'kimi', permission: 'plan' }],
    ['cursor at ask', { cli: 'cursor', permission: 'ask' }],
  ] as const)(
    'refuses a %s lane for a limited child before any spawn',
    async (_name, lane) => {
      const { deps, mocks } = makeDeps();
      deps.getParentLevel = () => 'auto-edit';
      deps.isChildCaller = () => true;
      await expect(
        runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
          buildAgentNamespace(deps).spawn({
            task: 't',
            pinReason: 'test pin',
            ...lane,
          } as never),
        ),
      ).rejects.toThrow('limited child session');
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
      expect(mocks.processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
      expect(mocks.registry?.spawnAgent).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['unrestricted parent', 'yolo', true],
    ['top-level caller', 'ask', false],
  ] as const)(
    'does not refuse a Pi lane for a %s',
    async (_name, level, isChild) => {
      const { deps, mocks } = makeDeps();
      deps.getParentLevel = () => level;
      deps.isChildCaller = () => isChild;
      mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
      await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
        buildAgentNamespace(deps).spawn({
          task: 't',
          cli: 'pi',
          pinReason: 'test pin',
        } as never),
      );
      expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['ask', 'auto-edit', 'plan'] as const)(
    'allows a Claude lane for a limited child at %s',
    async (level) => {
      const { deps, mocks } = makeDeps();
      deps.getParentLevel = () => level;
      deps.isChildCaller = () => true;
      mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
      await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
        buildAgentNamespace(deps).spawn({
          workingDirectory: '/work/tree',
          task: 't',
          cli: 'claude',
          pinReason: 'test pin',
        } as never),
      );
      expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['codex', 'kimi', 'cursor'] as const)(
    'does not refuse a %s lane for a parent with no limit',
    async (cli) => {
      const { deps, mocks } = makeDeps();
      deps.getParentLevel = () => 'yolo';
      deps.isChildCaller = () => true;
      mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
      await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
        buildAgentNamespace(deps).spawn({
          task: 't',
          cli,
          pinReason: 'test pin',
        } as never),
      );
      expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the limit and caps the level for a lane of a limited child that starts a lane', async () => {
    const { deps, mocks } = makeDeps();
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => ({
      limitedByChild: true,
      effectivePolicy: { permission: 'auto-edit' },
    }));
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await runWithMcpRequestContext({ callerAgentId: 'lane-1' }, () =>
      buildAgentNamespace(deps).spawn({
        workingDirectory: '/work/tree',
        task: 't',
        cli: 'claude',
        pinReason: 'test pin',
      } as never),
    );
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        limitedByChild: true,
        parentLevel: 'auto-edit',
      }),
    );
  });

  it('refuses a lane of a limited child that gives no workingDirectory', async () => {
    const { deps, mocks } = makeDeps();
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => ({
      limitedByChild: true,
      effectivePolicy: { permission: 'ask' },
    }));
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    const run = runWithMcpRequestContext({ callerAgentId: 'lane-1' }, () =>
      buildAgentNamespace(deps).spawn({
        task: 't',
        cli: 'claude',
        pinReason: 'test pin',
      } as never),
    );
    await expect(run).rejects.toThrow('[limited-child-lane-refused]');
    await expect(run).rejects.toThrow('workingDirectory');
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it('lets a lane of a limited child start when it gives a workingDirectory', async () => {
    const { deps, mocks } = makeDeps();
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => ({
      limitedByChild: true,
      effectivePolicy: { permission: 'ask' },
    }));
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await runWithMcpRequestContext({ callerAgentId: 'lane-1' }, () =>
      buildAgentNamespace(deps).spawn({
        task: 't',
        cli: 'claude',
        pinReason: 'test pin',
        workingDirectory: '/work/tree',
      } as never),
    );
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ limitedByChild: true }),
    );
  });

  it('does not require a workingDirectory from an unlimited caller', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await buildAgentNamespace(deps).spawn({
      task: 't',
      cli: 'claude',
      pinReason: 'test pin',
    } as never);
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
  });

  it('tells a limited child that project settings are not loaded and a Claude lane gets the project CLAUDE.md as text', async () => {
    const { deps, mocks } = makeDeps();
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => ({
      limitedByChild: true,
      effectivePolicy: { permission: 'ask' },
    }));
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
      status: 'running',
    });
    const result = await runWithMcpRequestContext(
      { callerAgentId: 'lane-1' },
      () =>
        buildAgentNamespace(deps).spawn({
          workingDirectory: '/work/tree',
          task: 't',
          cli: 'claude',
          pinReason: 'test pin',
        } as never),
    );
    expect((result as { notice?: string }).notice).toContain(
      'project settings are not loaded. A Claude lane gets the project CLAUDE.md, when the lane directory has one, as plain text',
    );
    const { deps: freeDeps, mocks: freeMocks } = makeDeps();
    freeMocks.processManager.spawn.mockResolvedValue({
      agentId: 'a2',
      status: 'running',
    });
    const free = await buildAgentNamespace(freeDeps).spawn({
      task: 't',
      cli: 'claude',
      pinReason: 'test pin',
    } as never);
    expect((free as { notice?: string }).notice ?? '').not.toContain(
      'project settings',
    );
  });

  it('refuses a Ptah CLI lane started by a lane of a limited child', async () => {
    const { deps, mocks } = makeDeps();
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => ({ limitedByChild: true }));
    await expect(
      runWithMcpRequestContext({ callerAgentId: 'lane-1' }, () =>
        buildAgentNamespace(deps).spawn({
          task: 't',
          ptahCliId: 'agent-a',
          pinReason: 'test pin',
        } as never),
      ),
    ).rejects.toThrow('limited child session');
  });

  const LANE_ROWS = [
    { cli: 'claude', installed: true, messagingMode: 'queue' },
    { cli: 'codex', installed: true, messagingMode: 'steer' },
    { cli: 'kimi', installed: true, messagingMode: 'interrupt' },
  ];

  it.each([
    ['ask', true, ['claude']],
    ['auto-edit', true, ['claude']],
    ['plan', true, ['claude']],
    ['yolo', true, ['claude', 'codex', 'kimi']],
    ['ask', false, ['claude', 'codex', 'kimi']],
  ] as const)(
    'lists for a %s caller (child %s) the lanes %j',
    async (level, isChild, expected) => {
      const { deps, mocks } = makeDeps();
      deps.getParentLevel = () => level;
      deps.isChildCaller = () => isChild;
      mocks.detection.detectAll.mockResolvedValue(LANE_ROWS);
      const rows = await runWithMcpRequestContext(
        { callerSessionId: 'verified' },
        () => buildAgentNamespace(deps).list(),
      );
      expect(rows.map((row) => row.cli)).toEqual(expected);
    },
  );

  it('lists every lane outside a request and for a lane of an unlimited parent', async () => {
    const { deps, mocks } = makeDeps();
    mocks.detection.detectAll.mockResolvedValue(LANE_ROWS);
    expect(
      (await buildAgentNamespace(deps).list()).map((row) => row.cli),
    ).toEqual(['claude', 'codex', 'kimi']);
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => ({
      effectivePolicy: { permission: 'yolo' },
    }));
    const rows = await runWithMcpRequestContext(
      { callerAgentId: 'lane-1' },
      () => buildAgentNamespace(deps).list(),
    );
    expect(rows).toHaveLength(3);
  });

  it('treats a nested call with no lane record as limited, at plan', async () => {
    const { deps, mocks } = makeDeps();
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => undefined);
    mocks.detection.detectAll.mockResolvedValue(LANE_ROWS);
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    const namespace = buildAgentNamespace(deps);
    await expect(
      runWithMcpRequestContext({ callerAgentId: 'lane-gone' }, () =>
        namespace.spawn({
          task: 't',
          cli: 'codex',
          pinReason: 'test pin',
        } as never),
      ),
    ).rejects.toThrow('[limited-child-lane-refused]');
    await runWithMcpRequestContext({ callerAgentId: 'lane-gone' }, () =>
      namespace.spawn({
        workingDirectory: '/work/tree',
        task: 't',
        cli: 'claude',
        pinReason: 'test pin',
      } as never),
    );
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ limitedByChild: true, parentLevel: 'plan' }),
    );
    expect(
      (
        await runWithMcpRequestContext({ callerAgentId: 'lane-gone' }, () =>
          namespace.list(),
        )
      ).map((row) => row.cli),
    ).toEqual(['claude']);
  });

  it('does not limit a lane that a lane of an unlimited parent starts', async () => {
    const { deps, mocks } = makeDeps();
    (
      mocks.processManager as unknown as { findAgentInfo: jest.Mock }
    ).findAgentInfo = jest.fn(() => ({
      effectivePolicy: { permission: 'yolo' },
    }));
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await runWithMcpRequestContext({ callerAgentId: 'lane-1' }, () =>
      buildAgentNamespace(deps).spawn({
        task: 't',
        cli: 'claude',
        pinReason: 'test pin',
      } as never),
    );
    const sent = mocks.processManager.spawn.mock.calls[0][0];
    expect(sent.limitedByChild).toBeUndefined();
    expect(sent.parentLevel).toBeUndefined();
  });

  it('ignores a caller-supplied limitedByChild marker', async () => {
    const { deps, mocks } = makeDeps();
    deps.getParentLevel = () => 'ask';
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
      buildAgentNamespace(deps).spawn({
        task: 't',
        limitedByChild: true,
      } as never),
    );
    expect(
      mocks.processManager.spawn.mock.calls[0][0].limitedByChild,
    ).toBeUndefined();
  });

  it.each([
    ['yolo', true, true],
    ['yolo', false, false],
    ['ask', true, false],
  ] as const)(
    'marks a lane of a %s caller (child %s) as unrestricted: %s',
    async (level, isChild, marked) => {
      const { deps, mocks } = makeDeps();
      deps.getParentLevel = () => level;
      deps.isChildCaller = () => isChild;
      mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
      await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
        buildAgentNamespace(deps).spawn({
          workingDirectory: '/work/tree',
          task: 't',
          unrestrictedByChild: true,
        } as never),
      );
      expect(
        mocks.processManager.spawn.mock.calls[0][0].unrestrictedByChild,
      ).toBe(marked ? true : undefined);
    },
  );

  it('uses the verified execute_code caller and reports an ownerless spawn', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
    } as SpawnAgentResult);
    const agent = buildAgentNamespace(deps);
    await runWithMcpRequestContext({ callerSessionId: 'verified' }, () =>
      agent.spawn({ task: 't', parentSessionId: 'untrusted' }),
    );
    expect(mocks.processManager.spawn.mock.calls[0][0].parentSessionId).toBe(
      'verified',
    );

    const result = await runWithMcpRequestContext({}, () =>
      agent.spawn({ task: 't' }),
    );
    expect(
      mocks.processManager.spawn.mock.calls[1][0].parentSessionId,
    ).toBeUndefined();
    expect(result).toEqual(
      expect.objectContaining({
        parentSessionId: undefined,
        notice: expect.stringContaining(
          'completion delivery is unavailable. Re-check with ptah_agent_status / ptah_agent_read at most 5 times, each at least 60 s apart.',
        ),
      }),
    );
    expect(mocks.warn).toHaveBeenCalledWith(expect.any(String), {
      transport: 'http',
      agentId: 'a1',
    });
  });
  it('forwards taskKind and discards client routingSource through the system CLI branch', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    await buildAgentNamespace(deps).spawn({
      task: 'implement feature',
      cli: 'codex',
      taskKind: 'implement',
      routingSource: 'model',
    });
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ taskKind: 'implement' }),
    );
    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'routingSource',
    );
  });

  it('delegates to agentProcessManager.spawn and enriches with session/guidance', async () => {
    const { deps, mocks } = makeDeps({
      resolveSessionId: (s) => (s === 'tab-1' ? 'session-uuid-1' : s),
      getProjectGuidance: async () => 'project rules',
      getPluginPaths: async () => undefined,
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
    } as SpawnAgentResult);

    const req: SpawnAgentRequest = {
      task: 'do thing',
      cli: 'codex',
      parentSessionId: 'tab-1',
    } as SpawnAgentRequest;
    const out = await buildAgentNamespace(deps).spawn(req);

    expect(out).toEqual({ agentId: 'a1' });
    const enriched = mocks.processManager.spawn.mock.calls[0][0];
    expect(enriched.task).toBe('do thing');
    expect(enriched.cli).toBe('codex');
    expect(enriched.parentSessionId).toBe('session-uuid-1');
    expect(enriched.projectGuidance).toBe('project rules');
    expect(enriched.systemPrompt).toBeUndefined();
    expect(enriched.pluginPaths).toBeUndefined();
  });

  it('resolves caller parent IDs with the same resolver used by spawn', async () => {
    const resolver = jest.fn((id: string) =>
      id === 'tab-1' ? 'session-uuid-1' : id,
    );
    const { deps, mocks } = makeDeps({ resolveSessionId: resolver });
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
    const agent = buildAgentNamespace(deps);

    expect(agent.resolveCallerParentId?.('tab-1')).toBe('session-uuid-1');
    expect(agent.resolveCallerParentId?.('other')).toBe('other');
    await agent.spawn({
      task: 'do thing',
      cli: 'codex',
      parentSessionId: 'tab-1',
    });
    expect(mocks.processManager.spawn.mock.calls[0][0].parentSessionId).toBe(
      'session-uuid-1',
    );
    expect(resolver).toHaveBeenCalledWith('tab-1');
  });

  it('uses the caller session identity supplied by the transport', async () => {
    const { deps, mocks } = makeDeps({
      resolveSessionId: (s) => s,
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      parentSessionId: 'request-parent',
    } as SpawnAgentRequest);

    expect(mocks.processManager.spawn.mock.calls[0][0].parentSessionId).toBe(
      'request-parent',
    );
  });

  // TASK_2026_295 — an empty request.parentSessionId is absent, not supplied.
  // `request.parentSessionId ?? getActiveSessionId?.()` does NOT fall through
  // on '', so the empty id both suppressed the fallback AND was then discarded
  // by the truthiness check — the spawn proceeded with no parent at all.
  it('treats an empty caller identity as parentless', async () => {
    const { deps, mocks } = makeDeps({
      resolveSessionId: (s) => (s === 'tab-1' ? 'session-uuid-1' : s),
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      parentSessionId: '',
    } as SpawnAgentRequest);

    expect(
      mocks.processManager.spawn.mock.calls[0][0].parentSessionId,
    ).toBeUndefined();
  });

  it('leaves parentSessionId undefined when it is empty and there is no active session', async () => {
    const { deps, mocks } = makeDeps({ resolveSessionId: (s) => s });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      parentSessionId: '',
    } as SpawnAgentRequest);

    expect(
      mocks.processManager.spawn.mock.calls[0][0].parentSessionId,
    ).toBeUndefined();
  });

  it('throws when request.cli is listed in getDisabledClis', async () => {
    const { deps } = makeDeps({ getDisabledClis: () => ['codex'] });
    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        cli: 'codex',
      } as SpawnAgentRequest),
    ).rejects.toThrow(/disabled/i);
  });

  it('adds pluginPaths only when non-empty', async () => {
    const { deps, mocks } = makeDeps({
      getPluginPaths: async () => ['/p/one', '/p/two'],
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'ok',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
    } as SpawnAgentRequest);

    const call = mocks.processManager.spawn.mock.calls[0][0];
    expect(call.pluginPaths).toEqual(['/p/one', '/p/two']);
    expect(call.projectGuidance).toBeUndefined();
  });

  it('gives a system-CLI lane the capped guidance once and never a system prompt (TASK_2026_597)', async () => {
    const getProjectGuidance = jest.fn(async () => 'capped project rules');
    const { deps, mocks } = makeDeps({ getProjectGuidance });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'ok',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      cli: 'opencode',
    } as SpawnAgentRequest);

    expect(getProjectGuidance).toHaveBeenCalledTimes(1);
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
    const call = mocks.processManager.spawn.mock.calls[0][0];
    expect(call.projectGuidance).toBe('capped project rules');
    expect(call).not.toHaveProperty('systemPrompt');
    expect(JSON.stringify(call).split('capped project rules').length - 1).toBe(
      1,
    );
  });
});

// ---------------------------------------------------------------------------
// spawn — ptah-cli registry path
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — spawn (ptahCliId)', () => {
  it('keeps the completion contract and omits messaging on an explicit restored resume', async () => {
    const { deps, mocks } = makeDeps();
    mocks.registry?.spawnAgent.mockResolvedValue({
      handle: {
        abort: new AbortController(),
        done: Promise.resolve(0),
        onOutput: jest.fn(),
      },
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    });
    await buildAgentNamespace(deps).spawn({
      task: 'Continue work',
      ptahCliId: 'agent-a',
      resumeSessionId: 'restored-thread',
    });
    const { renderLaneCompletionContract } = jest.requireMock<{
      renderLaneCompletionContract: jest.Mock;
    }>('@ptah-extension/cli-agent-runtime');
    expect(renderLaneCompletionContract).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeMessaging: false }),
    );
    expect(mocks.registry?.spawnAgent).toHaveBeenCalledWith(
      'agent-a',
      'Continue work\n\nLANE_COMPLETION_CONTRACT',
      expect.objectContaining({ resumeSessionId: 'restored-thread' }),
    );
  });

  it('forwards permission and network to the provider before SDK spawn', async () => {
    const { deps, mocks } = makeDeps();
    const handle: SdkHandle = {
      abort: new AbortController(),
      done: Promise.resolve(0),
      onOutput: jest.fn(),
    };
    mocks.registry?.spawnAgent.mockResolvedValue({
      handle,
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);
    await buildAgentNamespace(deps).spawn({
      task: 'work',
      ptahCliId: 'agent-a',
      permission: 'plan',
      network: 'allow',
    });
    expect(mocks.registry?.spawnAgent).toHaveBeenCalledWith(
      'agent-a',
      expect.any(String),
      expect.objectContaining({ permission: 'plan', network: 'allow' }),
    );
    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        requestedPolicy: { permission: 'plan', network: 'allow' },
      }),
    );
    // The contract renderer is stubbed (see the jest.mock above): pin the
    // effective level the builder passes on. The "BLOCKED: plan mode" text
    // itself is pinned by lane-reporting-contract.spec.ts.
    const { renderLaneCompletionContract } = jest.requireMock<{
      renderLaneCompletionContract: jest.Mock;
    }>('@ptah-extension/cli-agent-runtime');
    expect(renderLaneCompletionContract).toHaveBeenLastCalledWith(
      expect.objectContaining({
        effectivePermission: 'plan',
        includeMessaging: true,
        canUsePtahMcp: false,
      }),
    );
  });

  // Issue #1605: the raw request's `permission` alone cannot catch a lane
  // whose EFFECTIVE permission resolves to `plan` through a `parentLevel`
  // ceiling or a saved `cliLaneDefaults` entry. `PtahCliRegistry.spawnAgent`
  // is the authoritative check for that, but only once it is given the
  // declared deliverables — forwarded here.
  it('forwards deliverables to the registry for its resolved-permission refusal check', async () => {
    const { deps, mocks } = makeDeps();
    mocks.registry?.spawnAgent.mockResolvedValue({
      handle: { id: 'h' } as unknown as SdkHandle,
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 'work',
      ptahCliId: 'agent-a',
      permission: 'auto-edit',
      deliverables: ['report.md'],
    });

    expect(mocks.registry?.spawnAgent).toHaveBeenCalledWith(
      'agent-a',
      expect.any(String),
      expect.objectContaining({ deliverables: ['report.md'] }),
    );
  });

  it('forwards taskKind and discards client routingSource for the SDK handle spawn', async () => {
    const { deps, mocks } = makeDeps();
    mocks.registry?.spawnAgent.mockResolvedValue({
      handle: { id: 'h' } as unknown as SdkHandle,
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 'implement feature',
      ptahCliId: 'agent-a',
      taskKind: 'implement',
      routingSource: 'model',
    });

    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ taskKind: 'implement' }),
    );
    expect(
      mocks.processManager.spawnFromSdkHandle.mock.calls[0][1]?.routingSource,
    ).toBeUndefined();
  });

  it('throws if ptahCliId is set but no registry is wired', async () => {
    const { deps } = makeDeps({ registry: undefined });
    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        ptahCliId: 'agent-a',
      } as SpawnAgentRequest),
    ).rejects.toThrow(/Ptah CLI registry not available/);
  });

  it.each([undefined, 'sess-1'])(
    'does not send the query when the ticket stops during setup (resume: %s)',
    async (resumeSessionId) => {
      const { deps, mocks } = makeDeps();
      const ticket = { agentId: 'a', startedAt: 'now' } as ReturnType<
        AgentProcessManager['beginSpawn']
      >;
      const stopped = new Error('Spawn stopped before launch: a');
      const query = jest.fn();
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      mocks.registry!.spawnAgent.mockImplementation(
        async (
          _id: string,
          _task: string,
          options: { checkSpawnActive?: () => void },
        ) => {
          mocks.processManager.assertSpawnActive.mockImplementation(() => {
            throw stopped;
          });
          options.checkSpawnActive?.();
          query();
          return { handle: {}, agentName: 'MyAgent', setAgentId: jest.fn() };
        },
      );

      await expect(
        buildAgentNamespace(deps).executeSpawn(ticket, {
          task: 't',
          ptahCliId: 'agent-a',
          resumeSessionId,
        }),
      ).rejects.toThrow(stopped);

      expect(query).not.toHaveBeenCalled();
      expect(mocks.processManager.assertSpawnActive).toHaveBeenCalledWith(
        ticket,
      );
      expect(mocks.processManager.failSpawn).toHaveBeenCalledWith(
        ticket,
        stopped,
      );
      expect(mocks.processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
    },
  );

  it('fails the starting ticket if the Pi admission context has expired', async () => {
    const { deps, mocks } = makeDeps();
    const namespace = buildAgentNamespace(deps);
    const request = { task: 'check', cli: 'codex' as const };
    mocks.processManager.beginSpawn.mockReturnValue({
      agentId: 'a',
      startedAt: 'now',
    });
    const check = jest.fn();
    const ticket = AgentSpawnEnvironment.withPiCall(
      { ownerId: 'owner', chatMode: 'ask', check },
      () => {
        const admission = namespace.beginSpawn(request);
        AgentSpawnEnvironment.captureSpawnAdmission(admission);
        return admission;
      },
    );
    const expired = new Error('closed');
    check.mockImplementation(() => {
      throw expired;
    });
    await expect(namespace.executeSpawn(ticket, request)).rejects.toThrow(
      expired,
    );
    expect(mocks.processManager.failSpawn).toHaveBeenCalledWith(
      ticket,
      expired,
    );
    expect(mocks.processManager.executeSpawn).not.toHaveBeenCalled();
  });

  it.each([
    ['ask', true, 'claude', true],
    ['ask', true, 'codex', undefined],
    ['yolo', true, 'codex', false],
    ['ask', false, 'codex', false],
  ] as const)(
    'applies the caller limit to a Pi chat at %s (child %s) that starts a %s lane',
    async (level, isChild, cli, limited) => {
      const folder = AgentSpawnEnvironment.piFolder(process.cwd());
      const { deps, mocks } = makeDeps({ getWorkspaceRoot: () => folder });
      deps.getParentLevel = jest.fn(() => level);
      deps.isChildCaller = jest.fn(() => isChild);
      mocks.processManager.spawn.mockResolvedValue({ agentId: 'a1' });
      // The caller id comes from the Pi call alone, as outside a request.
      const run = AgentSpawnEnvironment.withPiCall(
        {
          ownerId: 'pi-chat',
          chatMode: level,
          check: jest.fn(),
          card: {
            action: 'spawn',
            target: cli,
            folder,
            instruction: 'check',
            effectiveMode: 'plan',
            proposedMode: 'plan',
            network: true,
            separateLaneSpending: true,
          },
        },
        () =>
          buildAgentNamespace(deps).spawn({
            task: 'check',
            cli,
            permission: 'plan',
            workingDirectory: folder,
          }),
      );
      if (limited === undefined) {
        await expect(run).rejects.toThrow('[limited-child-lane-refused]');
        expect(mocks.processManager.spawn).not.toHaveBeenCalled();
        return;
      }
      await run;
      expect(deps.isChildCaller).toHaveBeenCalledWith('pi-chat');
      const sent = mocks.processManager.spawn.mock.calls[0][0];
      expect(sent.limitedByChild).toBe(limited ? true : undefined);
      expect(sent.parentLevel).toBe(level);
    },
  );

  function piRegistrySpawn(target: string, targetId: string) {
    const folder = AgentSpawnEnvironment.piFolder(process.cwd());
    const { deps, mocks } = makeDeps({ getWorkspaceRoot: () => folder });
    const registry = mocks.registry;
    if (!registry) throw new Error('Expected a fake registry');
    registry.spawnAgent.mockResolvedValue({
      handle: { id: 'h' } as unknown as SdkHandle,
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);
    const spawn = () =>
      AgentSpawnEnvironment.withPiCall(
        {
          ownerId: 'owner',
          chatMode: 'ask',
          check: jest.fn(),
          card: {
            action: 'spawn',
            target,
            targetId,
            folder,
            instruction: 'review',
            effectiveMode: 'plan',
            proposedMode: 'plan',
            network: true,
            separateLaneSpending: true,
            configuredAgent:
              target === 'ptah-cli'
                ? {
                    name: 'MyAgent',
                    providerId: 'anthropic',
                    model: 'agent default',
                    modelTier: 'sonnet',
                    credentialSource: 'instance',
                    updatedAt: 1,
                  }
                : undefined,
          },
        },
        () =>
          buildAgentNamespace(deps).spawn({
            task: 'review',
            ptahCliId: 'agent-a',
            permission: 'plan',
          }),
      );
    return { spawn, registry, processManager: mocks.processManager };
  }

  it.each([
    ['codex', 'agent-a'],
    ['ptah-cli', 'agent-b'],
  ])(
    'refuses a mismatched Pi card for %s / %s before registry access',
    async (target, id) => {
      const { spawn, registry, processManager } = piRegistrySpawn(target, id);
      await expect(spawn()).rejects.toThrow('Live target differs');
      expect(registry.listAgents).not.toHaveBeenCalled();
      expect(registry.spawnAgent).not.toHaveBeenCalled();
      expect(processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
    },
  );

  it('starts the configured agent on a matching Pi card', async () => {
    const { spawn, registry, processManager } = piRegistrySpawn(
      'ptah-cli',
      'agent-a',
    );
    await expect(spawn()).resolves.toMatchObject({ agentId: 'spawned-1' });
    expect(registry.spawnAgent.mock.calls[0][0]).toBe('agent-a');
    expect(processManager.spawnFromSdkHandle).toHaveBeenCalledTimes(1);
  });

  it('refuses effort and files on a configured Pi spawn and forwards all supported options', async () => {
    const folder = AgentSpawnEnvironment.piFolder(process.cwd());
    const { deps, mocks } = makeDeps({
      getWorkspaceRoot: () => folder,
      resolveAgentRole: jest.fn(async (_root, name) => ({
        ...ROLE_DEFINITION,
        name,
      })),
    });
    const registry = mocks.registry;
    if (!registry) throw new Error('Expected a fake registry');
    registry.spawnAgent.mockResolvedValue({
      handle: { id: 'h' } as unknown as SdkHandle,
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);
    const configuredAgent = {
      name: 'MyAgent',
      providerId: 'anthropic',
      model: 'claude-sonnet',
      modelTier: 'haiku' as const,
      credentialSource: 'instance' as const,
      updatedAt: 1,
    };
    const runWithCard = (
      extra: Record<string, unknown>,
      cardOptions: Record<string, unknown>,
    ) =>
      AgentSpawnEnvironment.withPiCall(
        {
          ownerId: 'owner',
          chatMode: 'ask',
          check: jest.fn(),
          card: {
            action: 'spawn',
            target: 'ptah-cli',
            targetId: 'agent-a',
            folder,
            instruction: 'review',
            effectiveMode: 'ask',
            proposedMode: 'ask',
            network: true,
            separateLaneSpending: true,
            configuredAgent,
            options: cardOptions,
          },
        },
        () =>
          buildAgentNamespace(deps).spawn({
            task: 'review',
            ptahCliId: 'agent-a',
            permission: 'ask',
            ...extra,
          } as SpawnAgentRequest),
      );

    await expect(
      runWithCard({ effort: 'low' }, { effort: 'low' }),
    ).rejects.toThrow(/saved agent/i);
    await expect(
      runWithCard({ files: ['src/app.ts'] }, { files: ['src/app.ts'] }),
    ).rejects.toThrow(/task text/i);
    expect(registry.spawnAgent).not.toHaveBeenCalled();

    const supported = {
      model: 'claude-sonnet',
      modelTier: 'haiku' as const,
      role: 'reviewer',
      deliverables: ['report.md'],
      taskFolder: '.ptah/specs/demo',
      timeout: 45_000,
    };
    await expect(runWithCard(supported, supported)).resolves.toMatchObject({
      agentId: 'spawned-1',
    });
    expect(registry.spawnAgent).toHaveBeenCalledWith(
      'agent-a',
      'review',
      expect.objectContaining({
        model: 'claude-sonnet',
        modelTier: 'haiku',
        role: expect.objectContaining({ name: 'reviewer' }),
        deliverables: ['report.md'],
      }),
    );
    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        model: 'claude-sonnet',
        taskFolder: '.ptah/specs/demo',
        deliverables: ['report.md'],
        timeout: 45_000,
        roleStamp: expect.objectContaining({ role: 'reviewer' }),
      }),
    );
  });

  it('routes through registry.spawnAgent and wires agentId back onto the SDK handle', async () => {
    const setAgentId = jest.fn();
    const { deps, mocks } = makeDeps();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.spawnAgent.mockResolvedValue({
      handle: { id: 'h' } as unknown as SdkHandle,
      agentName: 'MyAgent',
      setAgentId,
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);

    const out = await buildAgentNamespace(deps).spawn({
      task: 'task body',
      ptahCliId: 'agent-a',
    } as SpawnAgentRequest);

    expect(out).toEqual({ agentId: 'spawned-1' });
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(mocks.registry!.spawnAgent).toHaveBeenCalledWith(
      'agent-a',
      // The Ptah CLI lane never reaches `buildTaskPrompt`, so the builder
      // appends the completion contract itself (TASK_2026_515).
      'task body\n\nLANE_COMPLETION_CONTRACT',
      expect.objectContaining({
        workingDirectory: 'D:/ws',
        agentId: 'reserved-1',
        // The manager's tool gate for the reserved id, so a paused lane's
        // registry handle refuses new tools.
        laneToolGate: LANE_TOOL_GATE,
      }),
    );
    expect(mocks.processManager.laneToolGateFor).toHaveBeenCalledWith(
      'reserved-1',
    );
    // The RECORD keeps the caller's task, not the prompt with the contract on
    // it: the tile, the persisted reference and the completion signal's
    // headline all read that field.
    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ task: 'task body' }),
    );
    // The SAME reserved id reaches the tracker, so the record and the child's
    // `/agent/{id}` URL cannot disagree.
    expect(mocks.processManager.reserveAgentId).toHaveBeenCalledTimes(1);
    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentId: 'reserved-1' }),
    );
    expect(setAgentId).toHaveBeenCalledWith('spawned-1');
  });

  it('forwards the raw model override and modelTier into registry.spawnAgent', async () => {
    const { deps, mocks } = makeDeps();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.spawnAgent.mockResolvedValue({
      handle: { id: 'h' } as unknown as SdkHandle,
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-2',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 'task body',
      ptahCliId: 'agent-a',
      model: 'raw-override-model',
      modelTier: 'opus',
    } as SpawnAgentRequest);

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(mocks.registry!.spawnAgent).toHaveBeenCalledWith(
      'agent-a',
      expect.stringContaining('task body'),
      expect.objectContaining({
        model: 'raw-override-model',
        modelTier: 'opus',
      }),
    );
  });

  it('gates a resume before the handle is built and surfaces a `fresh` decision (E.4)', async () => {
    const { deps, mocks } = makeDeps();
    const fresh = {
      decision: 'fresh' as const,
      reason: 'last request 61000 tokens exceeds 60000',
      sessionKnown: true,
    };
    mocks.processManager.prepareSdkHandleSpawn.mockResolvedValueOnce({
      task: '[LANE HANDOFF]\n...\nNew instruction:\nnext step',
      resumeDecision: fresh,
      originalTask: 'first task',
    });
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.spawnAgent.mockResolvedValue({
      handle: { id: 'h' } as unknown as SdkHandle,
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockImplementation(
      async (_handle: unknown, meta: { resumeDecision?: unknown }) => ({
        agentId: 'spawned-3',
        resumeDecision: meta.resumeDecision,
      }),
    );

    const out = await buildAgentNamespace(deps).spawn({
      task: 'next step',
      ptahCliId: 'agent-a',
      model: 'some-model',
      resumeSessionId: 'sess-1',
    } as SpawnAgentRequest);

    expect(mocks.processManager.prepareSdkHandleSpawn).toHaveBeenCalledWith({
      cli: 'ptah-cli',
      task: 'next step',
      model: 'some-model',
      resumeSessionId: 'sess-1',
    });
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const [, prompt, options] = mocks.registry!.spawnAgent.mock.calls[0];
    expect(prompt).toBe(
      '[LANE HANDOFF]\n...\nNew instruction:\nnext step\n\nLANE_COMPLETION_CONTRACT',
    );
    expect(options.resumeSessionId).toBeUndefined();
    const meta = mocks.processManager.spawnFromSdkHandle.mock.calls[0][1];
    expect(meta).toEqual(
      expect.objectContaining({
        task: 'next step',
        resumeDecision: fresh,
        originalTask: 'first task',
      }),
    );
    expect(meta.resumeSessionId).toBeUndefined();
    expect(out.resumeDecision).toEqual(fresh);
  });

  it('refuses a blocked model before the registry builds a handle (B-m2)', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.prepareSdkHandleSpawn.mockRejectedValueOnce(
      new Error('Model `mimo-v2.6-flash-free` is blocked for lanes'),
    );

    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        ptahCliId: 'agent-a',
        model: 'mimo-v2.6-flash-free',
      } as SpawnAgentRequest),
    ).rejects.toThrow(/blocked for lanes/);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(mocks.registry!.spawnAgent).not.toHaveBeenCalled();
    expect(mocks.processManager.reserveAgentId).not.toHaveBeenCalled();
    expect(mocks.processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
  });

  it('throws with helpful message when registry returns a failure status', async () => {
    const { deps, mocks } = makeDeps();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.spawnAgent.mockResolvedValue({
      status: 'no_api_key',
      message: 'missing API key',
    });

    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        ptahCliId: 'agent-a',
      } as SpawnAgentRequest),
    ).rejects.toThrow(/missing API key/);
  });
});

// ---------------------------------------------------------------------------
// spawn — role resolution
// ---------------------------------------------------------------------------

class AgentRoleError extends Error {
  constructor(
    readonly code: AgentRoleErrorCode,
    message: string,
    readonly availableRoles: string[] = [],
  ) {
    super(message);
    this.name = 'AgentRoleError';
  }
}

const ROLE_DEFINITION: AgentRoleDefinition = {
  name: 'code-logic-reviewer',
  body: 'Review the logic.',
  sourcePath: 'D:/ws/.claude/agents/code-logic-reviewer.md',
  bytes: 17,
};

function mockPtahCliSpawn(mocks: { registry: RegistryMock | undefined }): void {
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  mocks.registry!.spawnAgent.mockResolvedValue({
    handle: { id: 'h' } as unknown as SdkHandle,
    agentName: 'MyAgent',
    setAgentId: jest.fn(),
  });
}

describe('buildAgentNamespace — spawn (route facts)', () => {
  const route = { routeId: 'route-1', phaseId: 'B28' };
  const facts = {
    ...route,
    laneId: 'codex',
    model: 'gpt-5',
    effort: 'high',
    source: 'ranking',
    decisionModel: 'decision-model',
    proposalConfidence: 0.85,
  } satisfies NonNullable<SpawnAgentRequest['routeFacts']>;

  it('returns the resume lookup including source and calibration', async () => {
    const { deps, mocks } = makeDeps();
    const record = {
      cli: 'codex',
      routeFacts: {
        ...facts,
        calibration: {
          taskType: null,
          depth: 'Full',
          proposalTaskType: null,
          proposalDepth: null,
          proposalConfidence: null,
        },
      },
    };
    mocks.processManager.resumeRecord
      .mockReturnValueOnce(record)
      .mockReturnValueOnce(null);
    const namespace = buildAgentNamespace(deps);
    await expect(namespace.resumeRecord?.('known')).resolves.toEqual(record);
    await expect(namespace.resumeRecord?.('unknown')).resolves.toBeNull();
    expect(mocks.processManager.resumeRecord).toHaveBeenCalledWith(
      'known',
      undefined,
    );
  });

  it('returns the stamped antigravity model and the resolver alternative', async () => {
    const { deps, mocks } = makeDeps();
    const roster = { ...facts, laneId: 'antigravity', calibration: null };
    const stamped = { ...roster, model: 'saved-opus' };
    const alternative = { laneId: 'codex', total: 4 };
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
      routing: { facts: stamped, alternative: null },
    });
    const namespace = buildAgentNamespace(deps);
    const request = {
      task: 't',
      cli: 'antigravity',
      route,
    } satisfies SpawnAgentRequest;
    const result = await spawnRouteContext.run(
      { facts: roster, alternative },
      () => namespace.spawn(request),
    );
    expect(mocks.processManager.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ routeFacts: roster }),
    );
    expect(result.routing).toEqual({ facts: stamped, alternative });
    mocks.processManager.spawn.mockRejectedValue(new Error('refused'));
    await expect(
      spawnRouteContext.run({ facts: roster, alternative }, () =>
        namespace.spawn(request),
      ),
    ).rejects.toThrow('refused');
  });

  it('reads route facts at execution and stamps them on a matching system lane', async () => {
    const { deps, mocks } = makeDeps();
    const spawnFacts = jest.fn().mockReturnValue(facts);
    deps.getRouteRecordReader = () => ({
      spawnFacts,
      spawnContext: () => null,
    });
    mocks.processManager.executeSpawn.mockResolvedValue({ agentId: 'a' });
    const admission = { agentId: 'a' };
    mocks.processManager.beginSpawn.mockReturnValue(admission);
    const namespace = buildAgentNamespace(deps);
    const request = {
      task: 't',
      cli: 'codex',
      route,
    } satisfies SpawnAgentRequest;

    const ticket = namespace.beginSpawn(request);
    expect(spawnFacts).not.toHaveBeenCalled();
    await namespace.executeSpawn(ticket, request);

    expect(spawnFacts).toHaveBeenCalledWith(route.routeId, route.phaseId);
    expect(mocks.processManager.executeSpawn).toHaveBeenCalledWith(
      admission,
      expect.objectContaining({ routeFacts: facts }),
    );
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown route or phase', null],
    ['other lane', { ...facts, laneId: 'claude' }],
  ])('spawns without facts for %s and logs only IDs', async (_name, lookup) => {
    const { deps, mocks } = makeDeps();
    deps.getRouteRecordReader = () => ({
      spawnFacts: () => lookup,
      spawnContext: () => null,
    });
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a' });

    await buildAgentNamespace(deps).spawn({ task: 't', cli: 'codex', route });

    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'routeFacts',
    );
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.stringContaining('No route facts'),
      { ...route, laneId: 'codex' },
    );
  });

  it('drops caller-supplied facts in both admission and spawn', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({ agentId: 'a' });
    const namespace = buildAgentNamespace(deps);
    const request = {
      task: 't',
      cli: 'codex',
      routingSource: 'model',
      routeFacts: { ...facts, pinOverride: true },
    } as const;

    namespace.beginSpawn(request);
    expect(await namespace.spawn(request)).not.toHaveProperty('routing');

    expect(mocks.processManager.beginSpawn.mock.calls[0][0]).not.toHaveProperty(
      'routeFacts',
    );
    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'routeFacts',
    );
    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'routingSource',
    );
    expect(mocks.processManager.beginSpawn.mock.calls[0][0]).not.toHaveProperty(
      'routingSource',
    );
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('uses the configured Ptah CLI ID to match route facts', async () => {
    const { deps, mocks } = makeDeps();
    const ptahCliFacts = { ...facts, laneId: 'agent-a' };
    deps.getRouteRecordReader = () => ({
      spawnFacts: () => ptahCliFacts,
      spawnContext: () => null,
    });
    mockPtahCliSpawn(mocks);
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({ agentId: 'a' });

    await buildAgentNamespace(deps).spawn({
      task: 't',
      ptahCliId: 'agent-a',
      route,
    });

    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        routeFacts: ptahCliFacts,
        spawnEffort: {
          requested: null,
          sent: null,
          source: 'none',
          provenance: 'unknown',
          disposition: 'none-requested',
        },
      }),
    );
    expect(mocks.warn).not.toHaveBeenCalled();
  });
});

describe('buildAgentNamespace — spawn (role)', () => {
  it('resolves the role before the ptah-cli branch reserves an id or spawns', async () => {
    const order: string[] = [];
    const resolveAgentRole = jest.fn(async () => {
      order.push('resolve');
      return ROLE_DEFINITION;
    });
    // The Ptah CLI spawn-options service reads the guidance itself; the
    // builder no longer fetches a second copy for that lane (TASK_2026_597).
    const getProjectGuidance = jest.fn(async () => {
      order.push('guidance');
      return 'project rules';
    });
    const { deps, mocks } = makeDeps({
      resolveAgentRole,
      getProjectGuidance,
    });
    mockPtahCliSpawn(mocks);
    mocks.processManager.reserveAgentId.mockImplementation(() => {
      order.push('reserve');
      return 'reserved-1';
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      ptahCliId: 'agent-a',
      role: 'code-logic-reviewer',
    } as SpawnAgentRequest);

    expect(resolveAgentRole).toHaveBeenCalledWith(
      'D:/ws',
      'code-logic-reviewer',
    );
    expect(order).toEqual(['resolve', 'reserve']);
    expect(getProjectGuidance).not.toHaveBeenCalled();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(mocks.registry!.spawnAgent.mock.calls[0][2]).not.toHaveProperty(
      'projectGuidance',
    );
  });

  it('resolves the role before the rival branch spawns', async () => {
    const order: string[] = [];
    const resolveAgentRole = jest.fn(async () => {
      order.push('resolve');
      return ROLE_DEFINITION;
    });
    const { deps, mocks } = makeDeps({
      resolveAgentRole,
      getProjectGuidance: async () => {
        order.push('guidance');
        return undefined;
      },
    });
    mocks.processManager.spawn.mockImplementation(async () => {
      order.push('spawn');
      return { agentId: 'a' } as SpawnAgentResult;
    });

    await buildAgentNamespace(deps).spawn({
      task: 't',
      cli: 'codex',
      role: 'code-logic-reviewer',
    } as SpawnAgentRequest);

    expect(order).toEqual(['resolve', 'guidance', 'spawn']);
  });

  it.each([
    ['ptah-cli', { ptahCliId: 'agent-a' }],
    ['rival', { cli: 'codex' }],
  ])(
    'an AgentRoleError on the %s branch spawns nothing and propagates unchanged',
    async (_branch, target) => {
      const failure = new AgentRoleError(
        'unknown_role',
        'Unknown role "nope".',
        ['code-logic-reviewer'],
      );
      const { deps, mocks } = makeDeps({
        resolveAgentRole: jest.fn().mockRejectedValue(failure),
      });

      await expect(
        buildAgentNamespace(deps).spawn({
          task: 't',
          role: 'nope',
          ...target,
        } as SpawnAgentRequest),
      ).rejects.toBe(failure);

      expect(mocks.processManager.reserveAgentId).not.toHaveBeenCalled();
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      expect(mocks.registry!.spawnAgent).not.toHaveBeenCalled();
      expect(mocks.processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
    },
  );

  it('a non-AgentRoleError resolver failure also spawns nothing', async () => {
    const failure = new Error('disk gone');
    const { deps, mocks } = makeDeps({
      resolveAgentRole: jest.fn().mockRejectedValue(failure),
    });

    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        cli: 'codex',
        role: 'code-logic-reviewer',
      } as SpawnAgentRequest),
    ).rejects.toBe(failure);
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it.each([
    ['ptah-cli', { ptahCliId: 'agent-a' }],
    ['rival', { cli: 'codex' }],
  ])(
    'throws a NAMED error on the %s branch when role is set and no resolver is wired',
    async (_branch, target) => {
      const { deps, mocks } = makeDeps();

      await expect(
        buildAgentNamespace(deps).spawn({
          task: 't',
          role: 'code-logic-reviewer',
          ...target,
        } as SpawnAgentRequest),
      ).rejects.toThrow(/Agent roles are unavailable/);

      expect(mocks.processManager.reserveAgentId).not.toHaveBeenCalled();
      expect(mocks.processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
    },
  );

  it('an empty role string is resolved, never treated as absent', async () => {
    const failure = new AgentRoleError('invalid_role_name', 'Invalid role ""');
    const resolveAgentRole = jest.fn().mockRejectedValue(failure);
    const { deps, mocks } = makeDeps({ resolveAgentRole });

    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        cli: 'codex',
        role: '',
      } as SpawnAgentRequest),
    ).rejects.toBe(failure);
    expect(resolveAgentRole).toHaveBeenCalledWith('D:/ws', '');
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it('ptah-cli branch passes the role to the registry and a roleStamp built from PTAH_CLI_ROLE_DELIVERY', async () => {
    const { deps, mocks } = makeDeps({
      resolveAgentRole: jest.fn().mockResolvedValue(ROLE_DEFINITION),
    });
    mockPtahCliSpawn(mocks);
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      ptahCliId: 'agent-a',
      role: 'code-logic-reviewer',
    } as SpawnAgentRequest);

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(mocks.registry!.spawnAgent).toHaveBeenCalledWith(
      'agent-a',
      expect.stringContaining('t'),
      expect.objectContaining({ role: ROLE_DEFINITION }),
    );
    const meta = mocks.processManager.spawnFromSdkHandle.mock.calls[0][1];
    expect(meta.roleStamp).toEqual({
      role: 'code-logic-reviewer',
      roleDelivery: 'native',
      roleChannel: 'agent-selection',
    });
  });

  it('role-less ptah-cli spawn carries no roleStamp key and no role', async () => {
    const { deps, mocks } = makeDeps();
    mockPtahCliSpawn(mocks);
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      ptahCliId: 'agent-a',
    } as SpawnAgentRequest);

    const meta = mocks.processManager.spawnFromSdkHandle.mock.calls[0][1];
    expect('roleStamp' in meta).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const options = mocks.registry!.spawnAgent.mock.calls[0][2];
    expect(options.role).toBeUndefined();
  });

  it('rival branch forwards the resolved roleDefinition on the enriched request', async () => {
    const { deps, mocks } = makeDeps({
      resolveAgentRole: jest.fn().mockResolvedValue(ROLE_DEFINITION),
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      cli: 'codex',
      role: 'code-logic-reviewer',
    } as SpawnAgentRequest);

    const enriched = mocks.processManager.spawn.mock.calls[0][0];
    expect(enriched.role).toBe('code-logic-reviewer');
    expect(enriched.roleDefinition).toBe(ROLE_DEFINITION);
  });

  it('rival branch drops a caller-supplied roleDefinition', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      cli: 'codex',
      roleDefinition: ROLE_DEFINITION,
    } as SpawnAgentRequest);

    const enriched = mocks.processManager.spawn.mock.calls[0][0];
    expect('roleDefinition' in enriched).toBe(false);
  });

  it.each([
    ['ptah-cli', { ptahCliId: 'agent-a' }],
    ['rival', { cli: 'codex' }],
  ])(
    'a nested-worktree workingDirectory on the %s branch still resolves roles from getWorkspaceRoot()',
    async (branch, target) => {
      const resolveAgentRole = jest.fn().mockResolvedValue(ROLE_DEFINITION);
      const worktree = 'D:/ws/.claude-worktrees/lane-1';
      const { deps, mocks } = makeDeps({
        resolveAgentRole,
        getWorkspaceRoot: () => 'D:/ws',
      });
      mockPtahCliSpawn(mocks);
      mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
        agentId: 'spawned-1',
      } as SpawnAgentResult);
      mocks.processManager.spawn.mockResolvedValue({
        agentId: 'a',
      } as SpawnAgentResult);

      await buildAgentNamespace(deps).spawn({
        task: 't',
        role: 'code-logic-reviewer',
        workingDirectory: worktree,
        ...target,
      } as SpawnAgentRequest);

      expect(resolveAgentRole).toHaveBeenCalledTimes(1);
      expect(resolveAgentRole).toHaveBeenCalledWith(
        'D:/ws',
        'code-logic-reviewer',
      );
      const spawnedIn =
        branch === 'ptah-cli'
          ? mocks.processManager.spawnFromSdkHandle.mock.calls[0][1]
              .workingDirectory
          : mocks.processManager.spawn.mock.calls[0][0].workingDirectory;
      expect(spawnedIn).toBe(worktree);
    },
  );
});

describe('buildAgentNamespace — listRoles', () => {
  it('returns the wired listAgentRoles result for the workspace root', async () => {
    const listAgentRoles = jest
      .fn()
      .mockResolvedValue(['architect', 'reviewer']);
    const { deps } = makeDeps({ listAgentRoles });

    await expect(buildAgentNamespace(deps).listRoles()).resolves.toEqual([
      'architect',
      'reviewer',
    ]);
    expect(listAgentRoles).toHaveBeenCalledWith('D:/ws');
  });

  it('returns [] when no listAgentRoles is wired', async () => {
    const { deps } = makeDeps();
    await expect(buildAgentNamespace(deps).listRoles()).resolves.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// status / read / message / report / stop — pure delegation
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — thin delegates', () => {
  it('status() forwards to getStatus and returns its value', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.getStatus.mockReturnValue({
      agentId: 'x',
      status: 'running',
    });
    const ns = buildAgentNamespace(deps);

    expect(await ns.status('x')).toEqual({ agentId: 'x', status: 'running' });
    expect(mocks.processManager.getStatus).toHaveBeenCalledWith('x');
  });

  it('read() forwards agentId + tail', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.readOutput.mockReturnValue({
      stdout: 'hi',
      stderr: '',
    });
    await buildAgentNamespace(deps).read('x', 50);
    expect(mocks.processManager.readOutput).toHaveBeenCalledWith(
      'x',
      50,
      undefined,
    );
  });

  // TASK_2026_559 Batch 13: offset reaches readOutput.
  it('read() forwards offset', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.readOutput.mockReturnValue({
      stdout: 'hi',
      stderr: '',
    });
    await buildAgentNamespace(deps).read('x', undefined, 120);
    expect(mocks.processManager.readOutput).toHaveBeenCalledWith(
      'x',
      undefined,
      120,
    );
  });

  it('read() refuses an agent that belongs to another workspace, same as getStatus', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.getStatus.mockImplementation(() => {
      throw new Error(
        'Agent x exists but belongs to another workspace: its working directory is /other, and this call is scoped to /mine.',
      );
    });

    await expect(buildAgentNamespace(deps).read('x')).rejects.toThrow(
      /belongs to another workspace/,
    );
    expect(mocks.processManager.getStatus).toHaveBeenCalledWith('x');
    expect(mocks.processManager.readOutput).not.toHaveBeenCalled();
  });

  it('message() routes through sendToAgent and RETURNS the outcome', async () => {
    // The outcome must not be swallowed: `unsupported` means nothing was
    // delivered and `interrupt-resume` means a turn's partial work is gone.
    const { deps, mocks } = makeDeps();
    mocks.processManager.sendToAgent.mockResolvedValue({
      mode: 'interrupt-resume',
      detail: 'turn aborted',
    });
    const outcome = await buildAgentNamespace(deps).message(
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      'go left',
    );
    expect(mocks.processManager.sendToAgent).toHaveBeenCalledWith(
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      'go left',
      undefined,
      undefined,
      undefined,
    );
    expect(outcome).toEqual({
      mode: 'interrupt-resume',
      detail: 'turn aborted',
    });
  });

  it('message() forwards partial-turn-loss consent on the fallback path', async () => {
    const { deps, mocks } = makeDeps();
    await buildAgentNamespace(deps).message(
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      'go left',
      'now',
      true,
    );
    expect(mocks.processManager.sendToAgent).toHaveBeenCalledWith(
      'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      'go left',
      'now',
      undefined,
      true,
    );
  });

  it('report() forwards to the wired deliverAgentReport', async () => {
    const deliverAgentReport = jest
      .fn()
      .mockResolvedValue({ delivered: true, parentSessionId: 'sess-1' });
    const { deps } = makeDeps();
    const ns = buildAgentNamespace({ ...deps, deliverAgentReport });

    await expect(
      ns.report({ agentId: 'a-1', message: 'blocked', summary: 'blocked' }),
    ).resolves.toEqual({ delivered: true, parentSessionId: 'sess-1' });
    expect(deliverAgentReport).toHaveBeenCalledWith({
      agentId: 'a-1',
      message: 'blocked',
      summary: 'blocked',
    });
  });

  it('report() throws a NAMED error when no router is wired', async () => {
    // Absent wiring is a host bug, not a state the calling agent can act on,
    // so it must not masquerade as a `delivered: false` refusal.
    const { deps } = makeDeps();
    await expect(
      buildAgentNamespace(deps).report({ agentId: 'a-1', message: 'x' }),
    ).rejects.toThrow(/Agent reporting is unavailable/);
  });

  it('stop() awaits and returns the manager result', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.stop.mockResolvedValue({
      agentId: 'x',
      status: 'stopped',
    } as AgentProcessInfo);
    expect(await buildAgentNamespace(deps).stop('x')).toEqual({
      agentId: 'x',
      status: 'stopped',
    });
  });
});

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — list', () => {
  it('returns raw CLI results annotated with preferredRank: 0 when no registry', async () => {
    const { deps, mocks } = makeDeps({ registry: undefined });
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'codex', installed: true, messagingMode: 'queue' },
    ] as CliDetectionResult[]);

    const list = await buildAgentNamespace(deps).list();
    expect(list).toEqual([
      {
        cli: 'codex',
        installed: true,
        messagingMode: 'queue',
        family: 'codex',
        preferredRank: 0,
      },
    ]);
  });

  // SC-5: the row builder is the one place family is computed. A Ptah CLI row
  // groups under its provider id, then the `ptah-cli:<id>` fallback, then
  // `ptah-cli`; a system CLI row groups under its cli value.
  it('stamps every row with its lane family (TASK_2026_646, SC-5)', async () => {
    const { deps, mocks } = makeDeps();
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'codex', installed: true, messagingMode: 'queue' },
    ] as CliDetectionResult[]);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.listAgents.mockResolvedValue([
      {
        id: 'ptah-alice',
        name: 'Alice',
        providerName: 'Z-ai',
        providerId: 'z-ai',
        hasApiKey: true,
        enabled: true,
      },
      {
        id: 'ptah-bob',
        name: 'Bob',
        providerName: 'No provider',
        hasApiKey: true,
        enabled: true,
      },
    ]);

    const list = await buildAgentNamespace(deps).list();

    expect(list.find((r) => r.cli === 'codex')?.family).toBe('codex');
    expect(list.find((r) => r.ptahCliId === 'ptah-alice')?.family).toBe('z-ai');
    expect(list.find((r) => r.ptahCliId === 'ptah-bob')?.family).toBe(
      'ptah-cli:ptah-bob',
    );
  });

  // `spawn` REJECTS an explicit disabled `cli`, so omitting disabled CLIs here
  // meant the only way to discover the restriction was to fail a spawn. They
  // are now reported with `disabled: true` instead.
  it('reports disabled CLIs with disabled: true instead of omitting them', async () => {
    const { deps, mocks } = makeDeps({
      registry: undefined,
      getDisabledClis: () => ['copilot'],
    });
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'codex', installed: true, messagingMode: 'queue' },
      { cli: 'copilot', installed: true, messagingMode: 'queue' },
    ] as CliDetectionResult[]);

    const list = await buildAgentNamespace(deps).list();

    expect(list.map((r) => r.cli)).toEqual(['codex', 'copilot']);
    expect(list.find((r) => r.cli === 'codex')?.disabled).toBeUndefined();
    expect(list.find((r) => r.cli === 'copilot')?.disabled).toBe(true);
  });

  it('leaves ptah-cli agents unmarked — disabledClis matches CLI types only', async () => {
    const { deps, mocks } = makeDeps({
      getDisabledClis: () => ['ptah-alice'],
    });
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'codex', installed: true, messagingMode: 'queue' },
    ] as CliDetectionResult[]);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.listAgents.mockResolvedValue([
      {
        id: 'ptah-alice',
        name: 'Alice',
        providerName: 'anthropic',
        hasApiKey: true,
        enabled: true,
      },
    ]);

    const list = await buildAgentNamespace(deps).list();
    const alice = list.find((r) => r.ptahCliId === 'ptah-alice');

    expect(alice).toBeDefined();
    expect(alice?.disabled).toBeUndefined();
  });

  it('stamps ptah-cli rows with PTAH_CLI_ROLE_DELIVERY and leaves detected CLI rows alone', async () => {
    const { deps, mocks } = makeDeps();
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'codex', installed: true, messagingMode: 'queue' },
    ] as CliDetectionResult[]);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.listAgents.mockResolvedValue([
      {
        id: 'ptah-alice',
        name: 'Alice',
        providerName: 'anthropic',
        hasApiKey: true,
        enabled: true,
      },
    ]);

    const list = await buildAgentNamespace(deps).list();
    const alice = list.find((r) => r.ptahCliId === 'ptah-alice');
    const codex = list.find((r) => r.cli === 'codex');

    expect(alice?.roleDelivery).toBe('native');
    expect(alice?.roleChannel).toBe('agent-selection');
    expect(codex?.roleDelivery).toBeUndefined();
    expect(codex?.roleChannel).toBeUndefined();
  });

  it('merges ptah-cli agents that are enabled+hasApiKey and honors preferred order', async () => {
    const { deps, mocks } = makeDeps({
      getPreferredAgentOrder: () => ['ptah-alice', 'codex'],
    });
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'codex', installed: true, messagingMode: 'queue' },
    ] as CliDetectionResult[]);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.listAgents.mockResolvedValue([
      {
        id: 'ptah-alice',
        name: 'Alice',
        providerName: 'anthropic',
        hasApiKey: true,
        enabled: true,
      },
      {
        id: 'ptah-bob',
        name: 'Bob',
        providerName: 'anthropic',
        hasApiKey: false,
        enabled: true,
      },
    ]);

    const list = await buildAgentNamespace(deps).list();
    expect(
      list.map((r) => (r.cli === 'ptah-cli' ? r.ptahCliId : r.cli)),
    ).toEqual(['ptah-alice', 'codex']);
    expect(list[0].preferredRank).toBe(1);
    expect(list[1].preferredRank).toBe(2);
  });

  it('falls back to cli results when registry.listAgents throws', async () => {
    const { deps, mocks } = makeDeps();
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'codex', installed: true, messagingMode: 'queue' },
    ] as CliDetectionResult[]);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.listAgents.mockRejectedValue(new Error('registry down'));

    const list = await buildAgentNamespace(deps).list();
    expect(list).toHaveLength(1);
    expect(list[0].cli).toBe('codex');
  });
});

// ---------------------------------------------------------------------------
// waitFor
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — waitFor', () => {
  const info = { agentId: 'x', status: 'completed' } as AgentProcessInfo;

  it('resolves with the terminal record from one waitForAgents call, never polling', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.waitForAgents.mockResolvedValue({
      mode: 'all',
      timedOut: false,
      waitedMs: 12,
      entries: [{ agentId: 'x', state: 'exited', info }],
    });
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    const result = await buildAgentNamespace(deps).waitFor('x', {
      timeout: 5000,
    });

    expect(result).toBe(info);
    expect(mocks.processManager.waitForAgents).toHaveBeenCalledTimes(1);
    // No `execute_code` run in flight, so no signal rides along.
    expect(mocks.processManager.waitForAgents).toHaveBeenCalledWith(
      ['x'],
      'all',
      5000,
      undefined,
    );
    expect(mocks.processManager.getStatus).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });

  it('defaults the timeout to, and caps it at, MAX_AGENT_WAIT_MS', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.waitForAgents.mockResolvedValue({
      mode: 'all',
      timedOut: false,
      waitedMs: 0,
      entries: [{ agentId: 'x', state: 'exited', info }],
    });
    const ns = buildAgentNamespace(deps);

    await ns.waitFor('x');
    await ns.waitFor('x', { timeout: 60 * 60 * 1000 });

    expect(mocks.processManager.waitForAgents.mock.calls[0][2]).toBe(900_000);
    expect(mocks.processManager.waitForAgents.mock.calls[1][2]).toBe(900_000);
  });

  it('rejects with a timeout error when the lane is still running', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.waitForAgents.mockResolvedValue({
      mode: 'all',
      timedOut: true,
      waitedMs: 100,
      entries: [
        {
          agentId: 'x',
          state: 'running',
          info: { ...info, status: 'running' },
        },
      ],
    });

    await expect(
      buildAgentNamespace(deps).waitFor('x', { timeout: 100 }),
    ).rejects.toThrow(/timed out after 100ms for agent x/);
  });

  it('describes a starting lane as pending rather than exited', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.waitForAgents.mockResolvedValue({
      mode: 'all',
      timedOut: true,
      waitedMs: 100,
      entries: [
        {
          agentId: 'x',
          state: 'running',
          info: { ...info, status: 'starting' },
        },
      ],
    });
    await expect(
      buildAgentNamespace(deps).waitFor('x', { timeout: 100 }),
    ).rejects.toThrow('still starting');
  });

  it.each([
    [-5, 0],
    [Number.NaN, 0],
    ['soon' as unknown as number, 0],
    [1234.9, 1234],
  ])(
    'normalises timeout %p to %p ms, the same value the error names',
    async (requested, expected) => {
      const { deps, mocks } = makeDeps();
      mocks.processManager.waitForAgents.mockResolvedValue({
        mode: 'all',
        timedOut: true,
        waitedMs: expected,
        entries: [
          {
            agentId: 'x',
            state: 'running',
            info: { ...info, status: 'running' },
          },
        ],
      });

      await expect(
        buildAgentNamespace(deps).waitFor('x', { timeout: requested }),
      ).rejects.toThrow(`timed out after ${expected}ms for agent x`);
      expect(mocks.processManager.waitForAgents).toHaveBeenCalledWith(
        ['x'],
        'all',
        expected,
        undefined,
      );
    },
  );

  // TASK_2026_614 Batch 23: `execute_code` cancel reaches `waitFor`.
  it('rejects with a cancellation error when the wait was cancelled', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.waitForAgents.mockResolvedValue({
      mode: 'all',
      timedOut: false,
      cancelled: true,
      waitedMs: 5,
      entries: [
        {
          agentId: 'x',
          state: 'running',
          info: { ...info, status: 'running' },
        },
      ],
    });

    await expect(buildAgentNamespace(deps).waitFor('x')).rejects.toThrow(
      /waitFor cancelled for agent x: the caller stopped waiting/,
    );
    expect(mocks.processManager.getStatus).not.toHaveBeenCalled();
  });

  it('returns the record when the lane exited as the wait was cancelled', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.waitForAgents.mockResolvedValue({
      mode: 'all',
      timedOut: false,
      cancelled: true,
      waitedMs: 5,
      entries: [{ agentId: 'x', state: 'exited', info }],
    });

    await expect(buildAgentNamespace(deps).waitFor('x')).resolves.toBe(info);
  });

  it('receives the execute_code signal and ends the wait when it aborts', async () => {
    const { deps, mocks } = makeDeps();
    const controller = new AbortController();
    let waitSignal: AbortSignal | undefined;
    let waitSettled: Promise<unknown> = Promise.resolve();
    mocks.processManager.waitForAgents.mockImplementation(
      (
        _ids: string[],
        mode: string,
        _timeout: number,
        signal?: AbortSignal,
      ) => {
        waitSignal = signal;
        const settled = new Promise((resolve) => {
          signal?.addEventListener('abort', () =>
            resolve({
              mode,
              timedOut: false,
              cancelled: true,
              waitedMs: 1,
              entries: [
                {
                  agentId: 'x',
                  state: 'running',
                  info: { ...info, status: 'running' },
                },
              ],
            }),
          );
        });
        waitSettled = settled;
        // The caller goes away while the wait is pending.
        queueMicrotask(() => controller.abort());
        return settled;
      },
    );
    const ptahAPI = { agent: buildAgentNamespace(deps) } as unknown as PtahAPI;
    const logger = {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as unknown as Logger;

    await expect(
      executeCode("ptah.agent.waitFor('x')", 5000, {
        ptahAPI,
        logger,
        signal: controller.signal,
      }),
    ).rejects.toThrow(EXECUTION_CANCELLED_MESSAGE);
    expect(waitSignal).toBe(controller.signal);
    await expect(waitSettled).resolves.toMatchObject({ cancelled: true });
  });

  it.each([
    ['not_found', 'Agent not found: x. This host holds no record'],
    ['other_workspace', 'Agent x exists but belongs to another workspace'],
  ])(
    'rejects a %s id with the getStatus message for it',
    async (state, message) => {
      const { deps, mocks } = makeDeps();
      mocks.processManager.waitForAgents.mockResolvedValue({
        mode: 'all',
        timedOut: false,
        waitedMs: 0,
        entries: [{ agentId: 'x', state }],
      });
      mocks.processManager.getStatus.mockImplementation(() => {
        throw new Error(message);
      });

      await expect(buildAgentNamespace(deps).waitFor('x')).rejects.toThrow(
        message,
      );
    },
  );
});

describe('buildAgentNamespace — waitForAgents', () => {
  it('delegates ids, mode and timeout to the manager unchanged', async () => {
    const { deps, mocks } = makeDeps();
    const result = {
      mode: 'any',
      timedOut: false,
      waitedMs: 3,
      entries: [],
    };
    mocks.processManager.waitForAgents.mockResolvedValue(result);

    await expect(
      buildAgentNamespace(deps).waitForAgents(['a', 'b'], 'any', 30_000),
    ).resolves.toBe(result);
    expect(mocks.processManager.waitForAgents).toHaveBeenCalledWith(
      ['a', 'b'],
      'any',
      30_000,
      undefined,
    );
  });

  it('forwards the abort signal to the manager (TASK_2026_614 Task 10.1)', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.waitForAgents.mockResolvedValue({
      mode: 'all',
      timedOut: false,
      cancelled: true,
      waitedMs: 1,
      entries: [],
    });
    const controller = new AbortController();

    await buildAgentNamespace(deps).waitForAgents(
      ['a'],
      'all',
      1_000,
      controller.signal,
    );

    expect(mocks.processManager.waitForAgents).toHaveBeenCalledWith(
      ['a'],
      'all',
      1_000,
      controller.signal,
    );
  });
});

// ---------------------------------------------------------------------------
// spawn — execute_code boundary (F6-M1, PR1-M1)
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — spawn boundary', () => {
  it('passes the authenticated owner to the direct Ptah CLI lane', async () => {
    const { deps, mocks } = makeDeps();
    const authenticated = {
      transport: 'stdio' as const,
      principal: 'b'.repeat(32),
      exclusive: true,
    };
    mocks.registry?.spawnAgent.mockResolvedValue({
      handle: {
        abort: new AbortController(),
        done: Promise.resolve(0),
        onOutput: jest.fn(),
      },
      agentName: 'MyAgent',
      setAgentId: jest.fn(),
    });
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);
    await runWithMcpRequestContext({ externalOwner: authenticated }, () =>
      buildAgentNamespace(deps).spawn({
        task: 'work',
        ptahCliId: 'agent-a',
        pinReason: 'test authenticated owner',
      } as SpawnAgentRequest),
    );
    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ externalOwner: authenticated }),
    );
  });
  it('drops caller-supplied external owners from spawn and beginSpawn', async () => {
    const { deps, mocks } = makeDeps();
    const externalOwner = {
      transport: 'http' as const,
      principal: 'a'.repeat(32),
      exclusive: true,
    };
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);
    const namespace = buildAgentNamespace(deps);
    await namespace.spawn({ task: 't', cli: 'codex', externalOwner });
    namespace.beginSpawn({ task: 't', cli: 'codex', externalOwner });
    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'externalOwner',
    );
    expect(mocks.processManager.beginSpawn.mock.calls[0][0]).not.toHaveProperty(
      'externalOwner',
    );
  });

  it('drops a caller-supplied usageWorkspaceRoot before manager.spawn', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);
    const namespace = buildAgentNamespace(deps);
    await namespace.spawn({
      task: 't',
      cli: 'codex',
      usageWorkspaceRoot: 'D:/other-folder',
    });
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'usageWorkspaceRoot',
    );
  });

  it('drops a caller-supplied usageWorkspaceRoot before manager.beginSpawn', () => {
    const { deps, mocks } = makeDeps();
    const namespace = buildAgentNamespace(deps);
    namespace.beginSpawn({
      task: 't',
      cli: 'codex',
      usageWorkspaceRoot: 'D:/other-folder',
    });
    expect(mocks.processManager.beginSpawn).toHaveBeenCalledTimes(1);
    expect(mocks.processManager.beginSpawn.mock.calls[0][0]).not.toHaveProperty(
      'usageWorkspaceRoot',
    );
  });

  it('stamps only the authenticated request owner on both spawn paths', async () => {
    const { deps, mocks } = makeDeps();
    const forged = {
      transport: 'http' as const,
      principal: 'a'.repeat(32),
      exclusive: true,
    };
    const authenticated = { ...forged, principal: 'b'.repeat(32) };
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);
    const namespace = buildAgentNamespace(deps);
    await runWithMcpRequestContext(
      { externalOwner: authenticated },
      async () => {
        await namespace.spawn({
          task: 't',
          cli: 'codex',
          pinReason: 'test authenticated owner',
          externalOwner: forged,
        } as SpawnAgentRequest);
        namespace.beginSpawn({
          task: 't',
          cli: 'codex',
          externalOwner: forged,
        });
      },
    );
    expect(mocks.processManager.spawn.mock.calls[0][0].externalOwner).toEqual(
      authenticated,
    );
    expect(
      mocks.processManager.beginSpawn.mock.calls[0][0].externalOwner,
    ).toEqual(authenticated);
  });

  it('records a settled lane under the authenticated owner through the process-manager seam', async () => {
    const runtime = jest.requireActual<
      typeof import('@ptah-extension/cli-agent-runtime')
    >('@ptah-extension/cli-agent-runtime');
    const logger = Object.assign(Object.create(Logger.prototype) as Logger, {
      error: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
    });
    const outbox = new runtime.ExternalCompletionOutbox(logger);
    const recorder = new runtime.ExternalCompletionRecorder(logger, outbox);
    const forged = {
      transport: 'http' as const,
      principal: 'a'.repeat(32),
      exclusive: true,
    };
    const authenticated = { ...forged, principal: 'b'.repeat(32) };
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockImplementation(
      async (request: SpawnAgentRequest) => {
        recorder.recordFromSignal(
          {
            agentId: 'settled',
            completedAt: '2026-11-17T00:00:00Z',
          } as AgentProcessInfo,
          request.externalOwner,
          {
            delivered: false,
            reason: 'no-parent-recorded',
            completion: {
              parentSignal:
                '<agent-lane-completed>settled</agent-lane-completed>',
              verdict: 'delivered',
              phaseKind: null,
              executorId: 'codex',
              deliverableCheck: [],
              toolProfileAdapter: null,
            },
          },
        );
        return { agentId: 'settled' } as SpawnAgentResult;
      },
    );
    await runWithMcpRequestContext({ externalOwner: authenticated }, () =>
      buildAgentNamespace(deps).spawn({
        task: 't',
        cli: 'codex',
        pinReason: 'test authenticated owner',
        externalOwner: forged,
      } as SpawnAgentRequest),
    );
    expect(outbox.pendingCount(authenticated)).toBe(1);
    expect(outbox.pendingCount(forged)).toBe(0);
    expect(outbox.findForLane(authenticated, 'settled')?.body).toContain(
      '<agent-lane-completed>',
    );
  });

  it.each([
    ['a number', 3],
    ['an empty string', ''],
    ['an over-long string', 'x'.repeat(33)],
    ['an object', { level: 'high' }],
  ])('rejects effort as %s without spawning', async (_label, effort) => {
    const { deps, mocks } = makeDeps();

    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        effort,
      } as unknown as SpawnAgentRequest),
    ).rejects.toThrow(/"effort" must be a string of 1 to 32 characters/);
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it('refuses plan permission combined with declared deliverables, same message as the MCP schema', async () => {
    const { deps, mocks } = makeDeps();

    await expect(
      buildAgentNamespace(deps).spawn({
        task: 't',
        permission: 'plan',
        deliverables: ['report.md'],
      } as unknown as SpawnAgentRequest),
    ).rejects.toThrow(
      /permission "plan" refuses writes, so declared deliverables can never be produced/,
    );
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it('allows plan permission alone, and deliverables under another permission, without refusing', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'spawned-1',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      permission: 'plan',
    } as unknown as SpawnAgentRequest);
    await buildAgentNamespace(deps).spawn({
      task: 't',
      permission: 'yolo',
      deliverables: ['report.md'],
    } as unknown as SpawnAgentRequest);
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(2);
  });

  it('passes a valid effort through to a system-CLI lane', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      cli: 'codex',
      effort: 'e'.repeat(32),
    } as SpawnAgentRequest);

    expect(mocks.processManager.spawn.mock.calls[0][0].effort).toBe(
      'e'.repeat(32),
    );
  });

  it('drops a caller-supplied systemPrompt with one WARN', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      systemPrompt: 'You are a pirate.',
    } as unknown as SpawnAgentRequest);

    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'systemPrompt',
    );
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.warn.mock.calls[0][0]).toMatch(/"systemPrompt".*dropped/);
  });

  it('does not warn when no systemPrompt or effort is supplied', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({ task: 't' } as SpawnAgentRequest);

    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('warns once that a Ptah CLI lane ignores effort, and does not pass it on', async () => {
    const { deps, mocks } = makeDeps();
    mockPtahCliSpawn(mocks);
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'spawned',
    } as SpawnAgentResult);

    await buildAgentNamespace(deps).spawn({
      task: 't',
      ptahCliId: 'agent-a',
      effort: 'high',
    } as SpawnAgentRequest);

    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.stringMatching(/Ptah CLI lanes do not take "effort"/),
      { ptahCliId: 'agent-a', effort: 'high' },
    );
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const options = mocks.registry!.spawnAgent.mock.calls[0][2];
    expect(options).not.toHaveProperty('effort');
    expect(
      mocks.processManager.spawnFromSdkHandle.mock.calls[0][1].spawnEffort,
    ).toEqual({
      requested: 'high',
      sent: null,
      source: 'request',
      provenance: 'unknown',
      disposition: 'fallback-allowlist',
    });
  });
});

/**
 * `accountSelection` at the `execute_code` boundary (TASK_2026_712, Batch 28b).
 * The same rules as the MCP spawn schema: claude-only, named accepted on a
 * fresh spawn (the runtime admits it), and a resume never takes a named
 * account. Nothing is spawned when the value is refused.
 */
describe('buildAgentNamespace — spawn accountSelection', () => {
  // `execute_code` callers are untyped JavaScript: the builder parses
  // `accountSelection` as `unknown`, so the invalid-input cases are typed
  // that way here and handed over as a `SpawnAgentRequest` downcast.
  type AccountSpawnRequest = Omit<SpawnAgentRequest, 'accountSelection'> & {
    readonly accountSelection?: unknown;
  };

  async function spawnWith(request: AccountSpawnRequest) {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a',
    } as SpawnAgentResult);
    const outcome = buildAgentNamespace(deps).spawn(
      request as SpawnAgentRequest,
    );
    return { outcome, mocks };
  }

  it.each([
    ['ambient', { kind: 'ambient' as const }],
    ['omitted', { kind: 'omitted' as const }],
  ])(
    'forwards an %s selection on a claude lane to the process manager',
    async (_label, accountSelection) => {
      const { outcome, mocks } = await spawnWith({
        task: 't',
        cli: 'claude',
        accountSelection,
      });

      await expect(outcome).resolves.toEqual({ agentId: 'a' });
      const forwarded = mocks.processManager.spawn.mock.calls[0][0];
      expect(forwarded.cli).toBe('claude');
      expect(forwarded.accountSelection).toEqual(accountSelection);
    },
  );

  it('forwards no selection when the caller sends none', async () => {
    const { outcome, mocks } = await spawnWith({ task: 't', cli: 'claude' });

    await expect(outcome).resolves.toEqual({ agentId: 'a' });
    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'accountSelection',
    );
  });

  it('forwards the parsed selection, not the caller object', async () => {
    const raw = { kind: 'ambient' as const };
    const { outcome, mocks } = await spawnWith({
      task: 't',
      cli: 'claude',
      accountSelection: raw,
    });

    await expect(outcome).resolves.toEqual({ agentId: 'a' });
    const forwarded = mocks.processManager.spawn.mock.calls[0][0];
    expect(forwarded.accountSelection).toEqual({ kind: 'ambient' });
    expect(forwarded.accountSelection).not.toBe(raw);
  });

  it('keeps an ambient claude resume on its stored account', async () => {
    const { outcome, mocks } = await spawnWith({
      task: 't',
      cli: 'claude',
      resumeSessionId: 'sdk-session-1',
      accountSelection: { kind: 'ambient' },
    });

    await expect(outcome).resolves.toEqual({ agentId: 'a' });
    expect(mocks.processManager.spawn.mock.calls[0][0].resumeSessionId).toBe(
      'sdk-session-1',
    );
  });

  it('forwards a named claude account on a fresh spawn', async () => {
    const { outcome, mocks } = await spawnWith({
      task: 't',
      cli: 'claude',
      accountSelection: { kind: 'named', profileId: 'profile-0001' },
    });

    await expect(outcome).resolves.toEqual({ agentId: 'a' });
    expect(
      mocks.processManager.spawn.mock.calls[0][0].accountSelection,
    ).toEqual({ kind: 'named', profileId: 'profile-0001' });
  });

  it.each([
    ['another system CLI', { cli: 'codex' as const }],
    ['an auto-detected lane', {}],
    ['a Ptah CLI agent', { cli: 'claude' as const, ptahCliId: 'agent-a' }],
  ])('refuses a named account for %s', async (_label, target) => {
    const { outcome, mocks } = await spawnWith({
      task: 't',
      ...target,
      accountSelection: { kind: 'named', profileId: 'profile-0001' },
    });

    await expect(outcome).rejects.toThrow(/applies only to cli "claude" lanes/);
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it('refuses a named account on resume instead of overriding the stored one', async () => {
    const { outcome, mocks } = await spawnWith({
      task: 't',
      cli: 'claude',
      resumeSessionId: 'sdk-session-1',
      accountSelection: { kind: 'named', profileId: 'profile-0001' },
    });

    await expect(outcome).rejects.toThrow(/keeps the account stored/);
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it.each([
    ['another system CLI', { cli: 'codex' as const }],
    ['an auto-detected lane', {}],
    ['a Ptah CLI agent', { ptahCliId: 'agent-a' }],
  ])('refuses a selection for %s', async (_label, target) => {
    const { outcome, mocks } = await spawnWith({
      task: 't',
      ...target,
      accountSelection: { kind: 'ambient' },
    });

    await expect(outcome).rejects.toThrow(/applies only to cli "claude" lanes/);
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
    expect(mocks.processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
  });

  it.each([
    ['null', null],
    ['a bare string', 'ambient'],
    ['an unknown kind', { kind: 'default' }],
    ['a path field', { kind: 'ambient', configDir: '/home/u/.claude' }],
    ['an env bag', { kind: 'named', profileId: 'profile-0001', env: {} }],
    ['a token field', { kind: 'ambient', token: 'secret' }],
    ['a malformed profile id', { kind: 'named', profileId: '../x' }],
  ])(
    'refuses a malformed selection (%s) without spawning',
    async (_l, value) => {
      const { outcome, mocks } = await spawnWith({
        task: 't',
        cli: 'claude',
        accountSelection: value,
      });

      await expect(outcome).rejects.toThrow(/"accountSelection" must be/);
      expect(mocks.processManager.spawn).not.toHaveBeenCalled();
    },
  );
});

// ---------------------------------------------------------------------------
// messaging — sender, idempotency key, control (TASK_2026_AGENT_MESSAGING P1-E)
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — messaging', () => {
  const LANE = '11111111-2222-4333-8444-555555555555';
  const CALLER_LANE = '66666666-7777-4888-8999-aaaaaaaaaaaa';
  const MESSAGE = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';

  function withCoordinator() {
    const coordinator = {
      send: jest.fn().mockResolvedValue({ mode: 'queue-next-turn' }),
      getReceipt: jest
        .fn()
        .mockResolvedValue({ id: MESSAGE, state: 'accepted' }),
      retry: jest
        .fn()
        .mockResolvedValue({ mode: 'queue-next-turn', messageId: MESSAGE }),
      cancel: jest.fn().mockResolvedValue({ id: MESSAGE, state: 'cancelled' }),
      acknowledge: jest.fn().mockResolvedValue({
        ok: true,
        messageId: MESSAGE,
        ackState: 'read',
        changed: true,
      }),
    };
    const { deps } = makeDeps();
    const ns = buildAgentNamespace({
      ...deps,
      getMessageCoordinator: () => coordinator,
    });
    return { ns, coordinator };
  }

  it('sends as the calling session, with its idempotency key', async () => {
    const { ns, coordinator } = withCoordinator();
    await runWithMcpRequestContext({ callerSessionId: 'tab-1' }, () =>
      ns.message(LANE, 'go', 'queue', undefined, 'k-1'),
    );
    expect(coordinator.send).toHaveBeenCalledWith(
      {
        agentId: LANE,
        message: 'go',
        delivery: 'queue',
        allowPartialTurnLoss: undefined,
        idempotencyKey: 'k-1',
      },
      { kind: 'parent', sessionId: 'tab-1' },
    );
  });

  it('refuses an agent URL caller without a verified binding as identity-missing', async () => {
    const { ns, coordinator } = withCoordinator();
    const outcome = await runWithMcpRequestContext(
      { callerAgentId: CALLER_LANE, callerSessionId: 'tab-1' },
      () => ns.message(LANE, 'go'),
    );
    expect(outcome).toMatchObject({
      mode: 'unsupported',
      reasonCode: 'identity-missing',
    });
    const legacy = {
      kind: 'agent',
      agentId: CALLER_LANE,
      capability: 'read-only',
    } as const;
    await runWithMcpRequestContext(
      { callerAgentId: CALLER_LANE, callerBinding: legacy },
      () => ns.message(LANE, 'go'),
    );
    expect(coordinator.send).not.toHaveBeenCalled();
  });

  it('sends as the verified lane its binding names, with the binding root, ignoring the URL', async () => {
    const { ns, coordinator } = withCoordinator();
    const callerBinding = {
      kind: 'agent',
      agentId: CALLER_LANE,
      workspaceRoot: '/repo/wt',
      capability: 'privileged',
    } as const;
    await runWithMcpRequestContext(
      { callerAgentId: LANE, callerSessionId: 'victim-tab', callerBinding },
      () => ns.message(LANE, 'go'),
    );
    expect(coordinator.send).toHaveBeenCalledWith(
      {
        agentId: LANE,
        message: 'go',
        delivery: undefined,
        allowPartialTurnLoss: undefined,
      },
      { kind: 'lane', agentId: CALLER_LANE, verified: true },
      { agentId: CALLER_LANE, workspaceRoot: '/repo/wt' },
    );
  });

  it('scopes status to the verified lane viewer, and refuses an unproven lane caller', async () => {
    const { ns, coordinator } = withCoordinator();
    const callerBinding = {
      kind: 'agent',
      agentId: CALLER_LANE,
      capability: 'privileged',
    } as const;
    await runWithMcpRequestContext(
      { callerAgentId: CALLER_LANE, callerBinding },
      () => ns.messageStatus(LANE, MESSAGE),
    );
    expect(coordinator.getReceipt).toHaveBeenCalledWith(LANE, MESSAGE, {
      kind: 'lane',
      agentId: CALLER_LANE,
      verified: true,
    });
    await expect(
      runWithMcpRequestContext({ callerAgentId: CALLER_LANE }, () =>
        ns.messageStatus(LANE, MESSAGE),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(coordinator.getReceipt).toHaveBeenCalledTimes(1);
  });

  it('fails closed for lane callers when no coordinator is wired, and keeps the parent fallback', async () => {
    const { deps, mocks } = makeDeps();
    const ns = buildAgentNamespace({
      ...deps,
      getMessageCoordinator: () => undefined,
    });
    const callerBinding = {
      kind: 'agent',
      agentId: CALLER_LANE,
      workspaceRoot: '/repo',
      capability: 'privileged',
    } as const;

    await expect(
      runWithMcpRequestContext(
        { callerAgentId: CALLER_LANE, callerBinding },
        () => ns.message(LANE, 'go'),
      ),
    ).resolves.toMatchObject({
      mode: 'unsupported',
      reasonCode: 'delivery-refused',
    });
    await expect(
      runWithMcpRequestContext({ callerAgentId: CALLER_LANE }, () =>
        ns.message(LANE, 'go'),
      ),
    ).resolves.toMatchObject({
      mode: 'unsupported',
      reasonCode: 'identity-missing',
    });
    expect(mocks.processManager.sendToAgent).not.toHaveBeenCalled();

    await expect(
      runWithMcpRequestContext(
        { callerAgentId: CALLER_LANE, callerBinding },
        () => ns.messageStatus(LANE, MESSAGE),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });

    await runWithMcpRequestContext({ callerSessionId: 'tab-1' }, () =>
      ns.message(LANE, 'go'),
    );
    expect(mocks.processManager.sendToAgent).toHaveBeenCalledTimes(1);
  });

  it('sends as an anonymous parent without request identity, so a key is refused by the coordinator', async () => {
    const { ns, coordinator } = withCoordinator();
    coordinator.send.mockResolvedValueOnce({
      mode: 'unsupported',
      reasonCode: 'idempotency-key-requires-identity',
      detail: 'idempotency-key-requires-identity',
    });
    const outcome = await ns.message(LANE, 'go', undefined, undefined, 'k-1');
    expect(coordinator.send.mock.calls[0][1]).toEqual({ kind: 'parent' });
    expect(outcome).toMatchObject({
      mode: 'unsupported',
      reasonCode: 'idempotency-key-requires-identity',
    });
  });

  it('reads status through the alias-aware receipt lookup with no viewer filter', async () => {
    const { ns, coordinator } = withCoordinator();
    await ns.messageStatus(LANE, MESSAGE);
    expect(coordinator.getReceipt).toHaveBeenCalledWith(LANE, MESSAGE);
  });

  it('retries and cancels as the parent session its credential is bound to', async () => {
    const { ns, coordinator } = withCoordinator();
    const callerBinding = {
      kind: 'session',
      sessionId: 'tab-1',
      capability: 'privileged',
    } as const;
    await runWithMcpRequestContext(
      { callerSessionId: 'tab-1', callerBinding },
      async () => {
        await ns.control(LANE, MESSAGE, 'retry', true);
        await ns.control(LANE, MESSAGE, 'cancel');
      },
    );
    const actor = { kind: 'parent', sessionId: 'tab-1' };
    expect(coordinator.retry).toHaveBeenCalledWith(LANE, MESSAGE, actor, {
      confirmDuplicateRisk: true,
    });
    expect(coordinator.cancel).toHaveBeenCalledWith(LANE, MESSAGE, actor);
  });

  it('acts as the verified lane its credential is bound to', async () => {
    const { ns, coordinator } = withCoordinator();
    const callerBinding = {
      kind: 'agent',
      agentId: CALLER_LANE,
      capability: 'privileged',
    } as const;
    await runWithMcpRequestContext(
      { callerAgentId: CALLER_LANE, callerBinding },
      () => ns.control(LANE, MESSAGE, 'cancel'),
    );
    expect(coordinator.cancel).toHaveBeenCalledWith(LANE, MESSAGE, {
      kind: 'lane',
      agentId: CALLER_LANE,
      verified: true,
    });
  });

  it('ignores a spoofed URL identity and acts as the bound caller', async () => {
    const { ns, coordinator } = withCoordinator();
    const callerBinding = {
      kind: 'agent',
      agentId: CALLER_LANE,
      capability: 'privileged',
    } as const;
    await runWithMcpRequestContext(
      { callerAgentId: LANE, callerSessionId: 'victim-tab', callerBinding },
      () => ns.control(LANE, MESSAGE, 'retry'),
    );
    expect(coordinator.retry).toHaveBeenCalledWith(
      LANE,
      MESSAGE,
      { kind: 'lane', agentId: CALLER_LANE, verified: true },
      { confirmDuplicateRisk: undefined },
    );
  });

  it('refuses control with URL identity only, an unverified credential, or no owner identity', async () => {
    const { ns, coordinator } = withCoordinator();
    await expect(
      runWithMcpRequestContext(
        { callerAgentId: CALLER_LANE, callerSessionId: 'tab-1' },
        () => ns.control(LANE, MESSAGE, 'cancel'),
      ),
    ).rejects.toMatchObject({ code: 'identity-missing' });
    await expect(ns.control(LANE, MESSAGE, 'retry')).rejects.toBeInstanceOf(
      AgentMessageControlIdentityError,
    );
    const legacy = {
      kind: 'agent',
      agentId: CALLER_LANE,
      capability: 'read-only',
    } as const;
    await expect(
      runWithMcpRequestContext(
        { callerAgentId: CALLER_LANE, callerBinding: legacy },
        () => ns.control(LANE, MESSAGE, 'cancel'),
      ),
    ).rejects.toMatchObject({ code: 'identity-unverified' });
    const workspace = {
      kind: 'workspace',
      workspaceRoot: '/ws',
      capability: 'privileged',
    } as const;
    await expect(
      runWithMcpRequestContext(
        { callerAgentId: CALLER_LANE, callerBinding: workspace },
        () => ns.control(LANE, MESSAGE, 'cancel'),
      ),
    ).rejects.toMatchObject({ code: 'identity-missing' });
    expect(coordinator.retry).not.toHaveBeenCalled();
    expect(coordinator.cancel).not.toHaveBeenCalled();
  });

  it('acks as the lane its credential is bound to, ignoring the URL identity', async () => {
    const { ns, coordinator } = withCoordinator();
    const callerBinding = {
      kind: 'agent',
      agentId: CALLER_LANE,
      capability: 'lane-report',
    } as const;
    await runWithMcpRequestContext({ callerAgentId: LANE, callerBinding }, () =>
      ns.ack(MESSAGE, 'acted', 'done'),
    );
    expect(coordinator.acknowledge).toHaveBeenCalledWith(
      { messageId: MESSAGE, state: 'acted', note: 'done' },
      { agentId: CALLER_LANE },
    );
  });

  it('answers unattributed-caller without an agent-bound credential', async () => {
    const { ns, coordinator } = withCoordinator();
    const unattributed = {
      ok: false,
      messageId: MESSAGE,
      code: 'unattributed-caller',
    };
    expect(
      await runWithMcpRequestContext({ callerAgentId: CALLER_LANE }, () =>
        ns.ack(MESSAGE, 'read'),
      ),
    ).toEqual(unattributed);
    const legacy = {
      kind: 'agent',
      agentId: CALLER_LANE,
      capability: 'read-only',
    } as const;
    expect(
      await runWithMcpRequestContext(
        { callerAgentId: CALLER_LANE, callerBinding: legacy },
        () => ns.ack(MESSAGE, 'read'),
      ),
    ).toEqual(unattributed);
    const session = {
      kind: 'session',
      sessionId: 'tab-1',
      capability: 'privileged',
    } as const;
    expect(
      await runWithMcpRequestContext({ callerBinding: session }, () =>
        ns.ack(MESSAGE, 'read'),
      ),
    ).toEqual(unattributed);
    expect(await ns.ack(MESSAGE, 'read')).toEqual(unattributed);
    expect(coordinator.acknowledge).not.toHaveBeenCalled();
  });

  it('refuses control without a coordinator and for an invalid agent id', async () => {
    const { deps } = makeDeps();
    const ns = buildAgentNamespace(deps);
    await expect(ns.control(LANE, MESSAGE, 'cancel')).rejects.toThrow(
      /unavailable/,
    );
    await expect(
      ns.control('invalid', MESSAGE, 'cancel'),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

// ---------------------------------------------------------------------------
// spawn timing — namespace step marks on the agentSpawnTiming store
// ---------------------------------------------------------------------------

describe('buildAgentNamespace — spawn timing', () => {
  const emptyTiming = (): AgentSpawnTiming => ({
    namespaceResolutionMs: null,
    skillsMs: null,
    roleMs: null,
    guidanceMs: null,
    pluginPathsMs: null,
  });

  it('times guidance and plugin paths separately while they run in parallel', async () => {
    // A 40 ms real delay stays inside the suite's sleep budget and is far
    // above the scheduler jitter a rounded-millisecond compare could flip on.
    const { deps, mocks } = makeDeps({
      getProjectGuidance: () =>
        new Promise<string | undefined>((resolve) => {
          setTimeout(() => resolve('project rules'), 40);
        }),
      getPluginPaths: async () => [],
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
    } as SpawnAgentResult);
    const timing = emptyTiming();
    await agentSpawnTiming.run(timing, () =>
      buildAgentNamespace(deps).spawn({ task: 'work', cli: 'codex' }),
    );
    expect(typeof timing.guidanceMs).toBe('number');
    expect(typeof timing.pluginPathsMs).toBe('number');
    if (timing.guidanceMs === null || timing.pluginPathsMs === null) {
      throw new Error('parallel step timings must be numbers');
    }
    expect(timing.guidanceMs).toBeGreaterThan(timing.pluginPathsMs);
    expect(timing.guidanceMs).toBeGreaterThanOrEqual(30);
    expect(timing.namespaceResolutionMs).toBeGreaterThanOrEqual(
      timing.guidanceMs,
    );
  });

  it('leaves skillsMs and roleMs null when no skills and no role were requested', async () => {
    const { deps, mocks } = makeDeps({
      getProjectGuidance: async () => 'project rules',
      getPluginPaths: async () => ['D:/ws/plugins'],
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
    } as SpawnAgentResult);
    const timing = emptyTiming();
    await agentSpawnTiming.run(timing, () =>
      buildAgentNamespace(deps).spawn({ task: 'work', cli: 'codex' }),
    );
    expect(timing.skillsMs).toBeNull();
    expect(timing.roleMs).toBeNull();
    expect(typeof timing.guidanceMs).toBe('number');
    expect(typeof timing.pluginPathsMs).toBe('number');
    expect(timing.namespaceResolutionMs).not.toBeNull();
  });

  it('records numbers for the skill reads and role resolution that ran', async () => {
    const { deps, mocks } = makeDeps({
      resolveAgentRole: async () => ROLE_DEFINITION,
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
    } as SpawnAgentResult);
    const timing = emptyTiming();
    await agentSpawnTiming.run(timing, () =>
      buildAgentNamespace(deps).spawn({
        task: 'work',
        cli: 'codex',
        role: 'code-logic-reviewer',
        skills: [{ name: 'review', text: 'Check evidence' }],
      }),
    );
    expect(typeof timing.skillsMs).toBe('number');
    expect(typeof timing.roleMs).toBe('number');
    expect(timing.namespaceResolutionMs).not.toBeNull();
  });

  it('leaves guidanceMs and pluginPathsMs null when neither capability is wired', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a1',
    } as SpawnAgentResult);
    const timing = emptyTiming();
    await agentSpawnTiming.run(timing, () =>
      buildAgentNamespace(deps).spawn({ task: 'work', cli: 'codex' }),
    );
    expect(timing.guidanceMs).toBeNull();
    expect(timing.pluginPathsMs).toBeNull();
    expect(timing.namespaceResolutionMs).not.toBeNull();
  });

  it('keeps a failed step null while the total still records the wait', async () => {
    const { deps } = makeDeps({
      resolveAgentRole: jest
        .fn()
        .mockRejectedValue(
          new AgentRoleError('unknown_role', 'Unknown role "nope".', []),
        ),
    });
    const timing = emptyTiming();
    await expect(
      agentSpawnTiming.run(timing, () =>
        buildAgentNamespace(deps).spawn({
          task: 'work',
          cli: 'codex',
          role: 'nope',
        }),
      ),
    ).rejects.toThrow(/Unknown role/);
    expect(timing.roleMs).toBeNull();
    expect(timing.namespaceResolutionMs).not.toBeNull();
  });
});

it('ignores mismatched trusted context even when it carries a pin override', async () => {
  const { deps, mocks } = makeDeps();
  const resolveModel = jest.fn().mockReturnValue('runtime-default');
  deps.resolveModel = resolveModel;
  mocks.processManager.spawn.mockResolvedValue({ agentId: 'a' });
  const namespace = buildAgentNamespace(deps);
  const route = { routeId: 'original', phaseId: 'review' };
  const request = {
    task: 't',
    cli: 'codex',
    route,
  } satisfies SpawnAgentRequest;
  await spawnRouteContext.run(
    {
      facts: {
        ...route,
        laneId: 'claude',
        model: 'wrong',
        effort: 'high',
        source: 'pin',
        decisionModel: null,
        proposalConfidence: null,
        pinOverride: true,
      },
      alternative: null,
    },
    async () => {
      expect(namespace.spawnLimitModel?.(request)).toBe('runtime-default');
      await namespace.spawn(request);
    },
  );
  expect(resolveModel).toHaveBeenCalledWith(
    'codex',
    undefined,
    undefined,
    undefined,
  );
  expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
    'routeFacts',
  );
});

it('keeps trusted override facts separate from the caller model and effort for preview and execution', async () => {
  const { deps, mocks } = makeDeps();
  const resolveModel = jest.fn().mockReturnValue('explicit-model');
  deps.resolveModel = resolveModel;
  mocks.processManager.spawn.mockResolvedValue({ agentId: 'a' });
  const namespace = buildAgentNamespace(deps);
  const route = { routeId: 'original', phaseId: 'review' };
  const request = {
    task: 't',
    cli: 'codex',
    route,
    model: 'explicit-model',
    effort: 'low',
  } satisfies SpawnAgentRequest;
  const facts = {
    ...route,
    laneId: 'codex',
    source: 'pin',
    model: 'routed-model',
    effort: 'high',
    routedEffort: 'high',
    decisionModel: null,
    proposalConfidence: null,
    pinOverride: true,
    spawnRoutingPolicy: 'enforce',
  } as const;
  await spawnRouteContext.run({ facts, alternative: null }, async () => {
    expect(namespace.spawnLimitModel?.(request)).toBe('explicit-model');
    await namespace.spawn(request);
  });
  expect(resolveModel).toHaveBeenCalledWith(
    'codex',
    'explicit-model',
    undefined,
    facts,
  );
  expect(mocks.processManager.spawn).toHaveBeenCalledWith(
    expect.objectContaining({
      model: 'explicit-model',
      effort: 'low',
      routeFacts: facts,
      routingSource: 'pin',
    }),
  );
});

describe('buildAgentNamespace — Code Mode spawn routing enforcement (PR4 S2)', () => {
  const storedRoute = { routeId: 'r-code', phaseId: 'build' };
  const claudeFacts = {
    ...storedRoute,
    laneId: 'claude',
    model: 'claude-sonnet',
    effort: 'high',
    source: 'ranking' as const,
    decisionModel: null,
    proposalConfidence: null,
    calibration: null,
  };

  it.each([
    { cli: 'claude' as const, accountSelection: { kind: 'ambient' as const } },
    { cli: 'antigravity' as const, nativeConnectionId: 'gemini-api' as const },
  ])(
    'launches the resolved request after an unverified $cli Code Mode pin',
    async (pin) => {
      const { deps, mocks } = makeDeps();
      const namespace = buildAgentNamespace(deps);
      const verifyUserPin = jest.fn().mockReturnValue('not-named');
      const markPrimaryDispatched = jest.fn();
      bindSpawnRouteToAgent(namespace, {
        verifyUserPin,
        markPrimaryDispatched,
        rankForSpawn: async () => ({
          kind: 'chosen',
          executor: { cli: 'cursor' },
          alternative: null,
          facts: { ...claudeFacts, laneId: 'cursor' },
        }),
      });
      mocks.processManager.spawn.mockResolvedValue({
        agentId: 'cursor-start',
        cli: 'cursor',
        status: 'running',
        startedAt: '2026-12-01T00:00:00Z',
      });
      const result = await runWithMcpRequestContext(
        {
          callerSessionId: 'parent',
          callerAgentId: 'lane-a',
          callerBinding: {
            kind: 'agent',
            capability: 'privileged',
            agentId: 'lane-a',
          },
        },
        () =>
          namespace.spawn({
            ...pin,
            task: 'review changes',
            model: 'private-model',
            modelTier: 'opus',
            effort: 'high',
            pinReason: 'the parent named this lane',
          } as SpawnAgentRequest & { pinReason: string }),
      );
      expect(verifyUserPin).toHaveBeenCalledWith('lane-a', { cli: pin.cli });
      expect(markPrimaryDispatched).toHaveBeenCalledWith(
        'r-code',
        'build',
        'lane-a',
        { cli: 'cursor' },
      );
      expect(result).toMatchObject({
        notice: expect.stringContaining('Only the user can name a lane'),
      });
      expect(result.routingWarnings).toContainEqual({
        code: 'pin-not-user-named',
        ignoredLane: pin.cli,
        startedLane: 'cursor',
      });
      const launched: SpawnAgentRequest =
        mocks.processManager.spawn.mock.calls[0][0];
      expect(launched.cli).toBe('cursor');
      expect(launched.model).not.toBe('private-model');
      expect(launched.effort).not.toBe('high');
      expect(launched.modelTier).toBeUndefined();
      expect(launched.nativeConnectionId).toBeUndefined();
      expect(launched.accountSelection).toBeUndefined();
      expect(launched).not.toHaveProperty('pinReason');
    },
  );

  it('cannot use a request-supplied parent as user authorization outside MCP', async () => {
    const { deps, mocks } = makeDeps();
    const namespace = buildAgentNamespace(deps);
    const verifyUserPin = jest.fn().mockReturnValue('named');
    bindSpawnRouteToAgent(namespace, { verifyUserPin });
    await expect(
      namespace.spawn({
        task: 'review',
        cli: 'codex',
        parentSessionId: 'named-by-user',
        pinReason: 'use the parent',
      } as SpawnAgentRequest),
    ).rejects.toMatchObject({ refusal: { code: 'ranking-unavailable' } });
    expect(verifyUserPin).not.toHaveBeenCalledWith(
      'named-by-user',
      expect.anything(),
    );
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
  });

  it.each([{ cli: 'codex' }, { ptahCliId: 'configured-agent' }] as const)(
    'marks %j after role preflight and before a failed launch',
    async (selector) => {
      const { deps, mocks } = makeDeps();
      const namespace = buildAgentNamespace(deps);
      const mark = jest.fn();
      const invoke = (request: SpawnAgentRequest) => {
        markTransportDispatch(
          namespace.spawn,
          { markPrimaryDispatched: mark },
          'caller',
          request,
        );
        return spawnRouteContext.run(undefined, () => namespace.spawn(request));
      };
      const request = { ...selector, task: 'review', route: storedRoute };
      await expect(invoke({ ...request, role: 'missing' })).rejects.toThrow(
        'no role resolver',
      );
      expect(mark).not.toHaveBeenCalled();
      const launch =
        'cli' in selector
          ? mocks.processManager.spawn
          : mocks.registry?.spawnAgent;
      if (!launch) throw new Error('expected the configured agent registry');
      launch.mockImplementationOnce(() => {
        expect(mark).toHaveBeenCalledWith(
          'r-code',
          'build',
          'caller',
          selector,
        );
        throw new Error('launch failed');
      });
      await expect(invoke(request)).rejects.toThrow('launch failed');
      expect(mark).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses an unjustified direct pin in Code Mode under default enforce and allows it with pinReason stripped', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a-code',
      cli: 'codex',
      status: 'running',
      startedAt: '2026-12-01T00:00:00Z',
    });
    const namespace = buildAgentNamespace(deps);

    await expect(
      runWithMcpRequestContext({ callerSessionId: 'sess-1' }, () =>
        namespace.spawn({ task: 'direct pin', cli: 'codex' }),
      ),
    ).rejects.toThrow(SpawnRouteRefusal);
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();

    const reason = 'user: explicitly requested this lane';
    const result = await runWithMcpRequestContext(
      { callerSessionId: 'sess-1' },
      () =>
        namespace.spawn({
          task: 'direct pin with reason',
          cli: 'codex',
          pinReason: `  ${reason}  `,
        } as SpawnAgentRequest),
    );
    expect(result.status).toBe('running');
    expect(result.routingBypass).toMatchObject({
      policy: 'enforce',
      pinnedLane: 'codex',
      pinReason: reason,
    });
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.processManager.spawn.mock.calls[0][0]).not.toHaveProperty(
      'pinReason',
    );
    expect(
      JSON.stringify(mocks.processManager.spawn.mock.calls[0][0]),
    ).not.toContain(reason);
  });

  it('refuses route-plus-pin override without pinReason in Code Mode and allows matching route or reasoned override', async () => {
    const { deps, mocks } = makeDeps();
    deps.getRouteRecordReader = () => ({
      spawnFacts: (routeId, phaseId) =>
        routeId === storedRoute.routeId && phaseId === storedRoute.phaseId
          ? claudeFacts
          : null,
      spawnContext: (routeId, phaseId) =>
        routeId === storedRoute.routeId && phaseId === storedRoute.phaseId
          ? {
              phaseKind: 'implement',
              earlierAuthors: [],
              executor: { kind: 'lane', selector: { cli: 'claude' } },
              calibration: null,
            }
          : null,
    });
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a-route',
      cli: 'claude',
      status: 'running',
      startedAt: '2026-12-01T00:00:00Z',
    });
    const namespace = buildAgentNamespace(deps);

    await expect(
      runWithMcpRequestContext({ callerSessionId: 'sess-1' }, () =>
        namespace.spawn({ task: 'override', route: storedRoute, cli: 'codex' }),
      ),
    ).rejects.toMatchObject({
      refusal: { code: 'policy-unjustified-pin' },
    });
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();

    // Matching live route proceeds without pinReason.
    await runWithMcpRequestContext({ callerSessionId: 'sess-1' }, () =>
      namespace.spawn({ task: 'follow route', route: storedRoute }),
    );
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.processManager.spawn.mock.calls[0][0]).toMatchObject({
      cli: 'claude',
      route: storedRoute,
      routingSource: 'ranking',
    });

    // Reasoned route-plus-pin override proceeds with pinOverride and strips pinReason.
    await runWithMcpRequestContext({ callerSessionId: 'sess-1' }, () =>
      namespace.spawn({
        task: 'reasoned override',
        route: storedRoute,
        cli: 'codex',
        pinReason: 'user: requested codex override',
      } as SpawnAgentRequest),
    );
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(2);
    expect(mocks.processManager.spawn.mock.calls[1][0]).toMatchObject({
      cli: 'codex',
      route: storedRoute,
      routingSource: 'pin',
      routeFacts: expect.objectContaining({
        pinOverride: true,
        laneId: 'codex',
      }),
    });
    expect(
      JSON.stringify(mocks.processManager.spawn.mock.calls[1][0]),
    ).not.toContain('codex override');
  });

  it('honors bound RouteNamespace policy (advise vs enforce) for Code Mode spawns', async () => {
    const { deps, mocks } = makeDeps();
    mocks.processManager.spawn.mockResolvedValue({
      agentId: 'a-bound',
      cli: 'codex',
      status: 'running',
      startedAt: '2026-12-01T00:00:00Z',
    });
    const namespace = buildAgentNamespace(deps);
    let policy: 'enforce' | 'advise' = 'enforce';
    buildRouteNamespace({
      agent: namespace,
      container: undefined,
      hasIDECapabilities: false,
      readSpawnRoutingPolicy: () => policy,
    });

    await expect(
      namespace.spawn({ task: 'direct pin', cli: 'codex' }),
    ).rejects.toMatchObject({
      refusal: { code: 'policy-unjustified-pin' },
    });
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();

    policy = 'advise';
    const allowed = await namespace.spawn({ task: 'direct pin', cli: 'codex' });
    expect(allowed.status).toBe('running');
    expect(mocks.processManager.spawn).toHaveBeenCalledTimes(1);
  });

  it('prefixes [limited-child-lane-refused] on Code Mode route refusal once and keeps unlimited refusal exact', async () => {
    const { deps, mocks } = makeDeps();
    mocks.detection.detectAll.mockResolvedValue([
      { cli: 'claude', installed: true, messagingMode: 'queue' },
      { cli: 'codex', installed: true, messagingMode: 'steer' },
    ]);
    deps.getParentLevel = (id) => (id === 'child-ask' ? 'ask' : 'yolo');
    deps.isChildCaller = () => true;
    const namespace = buildAgentNamespace(deps);
    const rankForSpawn = jest
      .fn()
      .mockResolvedValueOnce({
        kind: 'unavailable',
        cause: 'unknown-lane',
        reason: 'unknown lane codex',
      })
      .mockResolvedValueOnce({
        kind: 'unavailable',
        cause: 'unknown-lane',
        reason: 'unknown lane kimi',
      });
    buildRouteNamespace({
      agent: namespace,
      container: {
        isRegistered: (token, recursive) =>
          recursive === true &&
          token === LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
        resolve: <T>() => ({ rankForSpawn }) as T,
      },
      hasIDECapabilities: false,
      readSpawnRoutingPolicy: () => 'enforce',
    });

    await expect(
      runWithMcpRequestContext({ callerSessionId: 'child-ask' }, () =>
        namespace.spawn({
          task: 'pin codex',
          cli: 'codex',
          pinReason: 'user requested',
        } as SpawnAgentRequest),
      ),
    ).rejects.toMatchObject({
      refusal: {
        code: 'unknown-lane',
        message: '[limited-child-lane-refused] unknown lane codex',
      },
    });
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();

    await expect(
      runWithMcpRequestContext({ callerSessionId: 'child-yolo' }, () =>
        namespace.spawn({
          task: 'pin kimi',
          cli: 'kimi',
          pinReason: 'user requested',
        } as SpawnAgentRequest),
      ),
    ).rejects.toMatchObject({
      refusal: {
        code: 'unknown-lane',
        message: 'unknown lane kimi',
      },
    });
  });
});

describe('buildAgentNamespace — while an agent controls the desktop', () => {
  const LANE = '11111111-2222-4333-8444-555555555555';
  const MESSAGE = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
  const refused = expect.objectContaining({
    errorCode: 'DESKTOP_GRANT_ACTIVE',
  });
  let active: boolean;
  let release: () => void;

  function withCoordinator() {
    const coordinator = {
      send: jest.fn().mockResolvedValue({ mode: 'queue-next-turn' }),
      getReceipt: jest.fn(),
      retry: jest
        .fn()
        .mockResolvedValue({ mode: 'queue-next-turn', messageId: MESSAGE }),
      cancel: jest.fn().mockResolvedValue({ id: MESSAGE, state: 'cancelled' }),
      acknowledge: jest.fn(),
    };
    const { deps, mocks } = makeDeps();
    const ns = buildAgentNamespace({
      ...deps,
      getMessageCoordinator: () => coordinator,
    });
    return { ns, coordinator, mocks };
  }
  const callerBinding = {
    kind: 'session',
    sessionId: 'tab-1',
    capability: 'privileged',
  } as const;
  const asParent = <T>(run: () => Promise<T>): Promise<T> =>
    runWithMcpRequestContext({ callerSessionId: 'tab-1', callerBinding }, run);

  beforeEach(() => {
    active = true;
    release = desktopApprovalGuard.bindGrantActivity(() => active);
  });
  afterEach(() => release());

  it('refuses spawn, beginSpawn and executeSpawn before a lane starts', async () => {
    const { ns, mocks } = withCoordinator();
    await expect(ns.spawn({ task: 'work' })).rejects.toEqual(refused);
    expect(() => ns.beginSpawn({ task: 'work' })).toThrow(refused);
    const ticket = {} as Parameters<typeof ns.executeSpawn>[0];
    await expect(ns.executeSpawn(ticket, { task: 'work' })).rejects.toEqual(
      refused,
    );
    expect(mocks.processManager.spawn).not.toHaveBeenCalled();
    expect(mocks.processManager.beginSpawn).not.toHaveBeenCalled();
    expect(mocks.processManager.failSpawn).toHaveBeenCalledWith(
      ticket,
      refused,
    );
  });

  it('refuses a message and a retry, and still cancels', async () => {
    const { ns, coordinator } = withCoordinator();
    await asParent(async () => {
      await expect(ns.message(LANE, 'go', 'queue')).rejects.toEqual(refused);
      await expect(ns.control(LANE, MESSAGE, 'retry', true)).rejects.toEqual(
        refused,
      );
      await ns.control(LANE, MESSAGE, 'cancel');
    });
    expect(coordinator.send).not.toHaveBeenCalled();
    expect(coordinator.retry).not.toHaveBeenCalled();
    expect(coordinator.cancel).toHaveBeenCalledTimes(1);
  });

  it('sends and retries when no grant is active', async () => {
    active = false;
    const { ns, coordinator } = withCoordinator();
    await asParent(async () => {
      await ns.message(LANE, 'go', 'queue');
      await ns.control(LANE, MESSAGE, 'retry', true);
    });
    expect(coordinator.send).toHaveBeenCalledTimes(1);
    expect(coordinator.retry).toHaveBeenCalledTimes(1);
  });
});

describe('buildAgentNamespace — desktop grant check at a Ptah CLI launch without an admission', () => {
  let active: boolean;
  let release: () => void;

  beforeEach(() => {
    active = false;
    release = desktopApprovalGuard.bindGrantActivity(() => active);
  });
  afterEach(() => release());

  /** A registry whose setup waits until `releaseSetup` before the launch check. */
  function heldRegistrySetup() {
    const { deps, mocks } = makeDeps();
    const query = jest.fn();
    let releaseSetup: () => void = () => undefined;
    const setupHeld = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    let setupStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      setupStarted = resolve;
    });
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    mocks.registry!.spawnAgent.mockImplementation(
      async (
        _id: string,
        _task: string,
        options: { checkSpawnActive?: () => void },
      ) => {
        setupStarted();
        await setupHeld;
        options.checkSpawnActive?.();
        query();
        return {
          handle: {
            abort: new AbortController(),
            done: Promise.resolve(0),
            onOutput: jest.fn(),
          },
          agentName: 'MyAgent',
          setAgentId: jest.fn(),
        };
      },
    );
    mocks.processManager.spawnFromSdkHandle.mockResolvedValue({
      agentId: 'reserved-1',
    });
    return { deps, mocks, query, started, releaseSetup };
  }

  it('starts the query when no grant is active at launch', async () => {
    const { deps, mocks, query, started, releaseSetup } = heldRegistrySetup();

    const pending = buildAgentNamespace(deps).spawn({
      task: 't',
      ptahCliId: 'agent-a',
    });
    await started;
    releaseSetup();
    await pending;

    expect(query).toHaveBeenCalledTimes(1);
    expect(mocks.processManager.spawnFromSdkHandle).toHaveBeenCalledTimes(1);
    expect(
      mocks.processManager.revokeReservedAgentToken,
    ).not.toHaveBeenCalled();
  });

  it('refuses the launch and revokes the reserved id token when a grant starts during setup', async () => {
    const { deps, mocks, query, started, releaseSetup } = heldRegistrySetup();

    const pending = buildAgentNamespace(deps).spawn({
      task: 't',
      ptahCliId: 'agent-a',
    });
    pending.catch(() => undefined);
    await started;
    active = true;
    releaseSetup();

    await expect(pending).rejects.toMatchObject({
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    expect(query).not.toHaveBeenCalled();
    expect(mocks.processManager.spawnFromSdkHandle).not.toHaveBeenCalled();
    expect(mocks.processManager.revokeReservedAgentToken).toHaveBeenCalledWith(
      'reserved-1',
    );
    expect(mocks.processManager.failSpawn).not.toHaveBeenCalled();
  });

  it('does not notify the refusal listeners when it refuses the launch', async () => {
    const { deps, started, releaseSetup } = heldRegistrySetup();
    const waiting = jest.fn();
    const stopListening = desktopApprovalGuard.onRefused(waiting);
    try {
      const pending = buildAgentNamespace(deps).spawn({
        task: 't',
        ptahCliId: 'agent-a',
      });
      pending.catch(() => undefined);
      await started;
      active = true;
      releaseSetup();

      await expect(pending).rejects.toMatchObject({
        errorCode: 'DESKTOP_GRANT_ACTIVE',
      });
      expect(waiting).not.toHaveBeenCalled();
    } finally {
      stopListening();
    }
  });
});
