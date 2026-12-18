import 'reflect-metadata';
import {
  NextTurnReminderQueue,
  PlanApprovedCallbackRegistry,
  UserPromptSubmitCallbackRegistry,
  UserPromptSubmitHookHandler,
} from '@ptah-extension/agent-sdk';
import {
  DecisionGuard,
  DecisionModelConfig,
  RouteDecideService,
} from '@ptah-extension/lane-routing';
import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { HostRoutingCoordinator } from '@ptah-extension/rpc-handlers';
import type { AgentId, CliDetectionResult, SpawnAgentResult } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { AgentToolDispatcher, type PtahAPI } from '@ptah-extension/vscode-lm-tools';

it('spawns from the gate route delivered by the Electron prompt hook and audits a routed start', async () => {
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
  const approvals = new PlanApprovedCallbackRegistry(logger);
  const queue = new NextTurnReminderQueue({ register: () => () => undefined });
  const config = new DecisionModelConfig(
    createMockWorkspaceProvider(), createMockSecretStorage(), createMockStateStorage(), logger,
  );
  let routeSequence = 0;
  const routeService = new RouteDecideService({
    config, logger, guard: new DecisionGuard(logger),
    matrix: {
      load: async () => ({
        outcomeFigures: () => null,
        reasons: [],
        resolve: (family, model, taskKind) => ({
          family, model, taskKind, profileModel: model,
          cell: { kind: 'unknown' }, score: 50, noProfile: true,
        }),
      }),
    },
    rotation: {
      load: () => ({ state: { version: 1, entries: [] }, reason: null }),
      save: async () => ({ persisted: true }),
    },
    listing: { list: async () => [{ id: 'default', provenance: 'reported' }] },
    newRouteId: () => `gate-route${routeSequence++ === 0 ? '' : `-${routeSequence}`}`,
  });
  const list = async (): Promise<CliDetectionResult[]> => [
    { cli: 'codex', installed: true, messagingMode: 'none' },
  ];
  const coordinator = new HostRoutingCoordinator(
    logger,
    {
      isEnabled: () => true,
      getConfigurationGeneration: () => 1,
      onDidChange: () => ({ dispose: () => undefined }),
    },
    { assess: async () => ({
      kind: 'unavailable', usage: { requests: 0, inputTokens: null, outputTokens: null, costUsd: null },
    }) },
    routeService, config, queue, { build: () => ({ agent: { list, listRoles: async () => [] } }) },
    undefined, undefined, undefined, undefined, undefined, approvals,
  );
  const root = process.cwd();
  const sessionId = 'gate-parent-session';
  const tabId = 'gate-parent-tab';
  try {
    coordinator.admitUserTurn({ tabId, sessionId, prompt: 'fix the bug' });
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
    for (let step = 0; step < 10; step++) await turn();
    approvals.notifyAll({ sessionId, tabId, plan: '## Batch B6: fix the bug' });
    for (let step = 0; step < 100 && !routeService.spawnFacts('gate-route', 'B6'); step++) await turn();
    expect(routeService.spawnFacts('gate-route', 'B6')).toMatchObject({ laneId: 'codex' });

    const handler = new UserPromptSubmitHookHandler(
      logger, new UserPromptSubmitCallbackRegistry(logger), undefined, queue,
    );
    const submit = handler.createHooks(sessionId, root).UserPromptSubmit?.[0]?.hooks[0];
    if (!submit) throw new Error('Prompt submit hook unavailable');
    const input = { hook_event_name: 'UserPromptSubmit', session_id: sessionId, cwd: root, prompt: 'continue' } as Parameters<typeof submit>[0];
    const options = { signal: new AbortController().signal };
    await expect(submit({ ...input, agent_id: 'child' }, undefined, options)).resolves.toEqual({ continue: true });
    const output = await submit(input, undefined, options);
    const context = 'hookSpecificOutput' in output && output.hookSpecificOutput?.hookEventName === 'UserPromptSubmit'
      ? output.hookSpecificOutput.additionalContext : undefined;
    const deliveredRoute = context?.match(/routeId:"([^"]+)"/)?.[1];
    expect(deliveredRoute).toBe('gate-route');
    expect(context).toContain('B6 implement=codex');

    const spawn = jest.fn(async (): Promise<SpawnAgentResult> => ({
      agentId: 'gate-child' as AgentId, cli: 'codex', status: 'running', startedAt: '2026-12-02T12:00:00.000Z',
    }));
    const recordBypass = jest.fn();
    const api = {
      agent: { list, spawn },
      route: {
        spawnFacts: routeService.spawnFacts.bind(routeService),
        spawnContext: routeService.spawnContext.bind(routeService),
        rankForSpawn: routeService.rankForSpawn.bind(routeService),
        readSpawnRoutingPolicy: () => 'enforce',
        recordBypass,
      },
    } as unknown as PtahAPI;
    const dispatcher = new AgentToolDispatcher(api, logger, sessionId);
    const response = await dispatcher.dispatch(
      'agent_spawn', { jsonrpc: '2.0', id: 'gate-spawn', method: 'tools/call' },
      { task: 'fix the bug', route: { routeId: deliveredRoute, phaseId: 'B6' } },
    );
    expect(response?.result).toMatchObject({
      structuredContent: { routing: { facts: { routeId: deliveredRoute, phaseId: 'B6' } } },
    });
    expect(response?.result).not.toHaveProperty('structuredContent.routingBypass');
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ cli: 'codex', parentSessionId: sessionId }), undefined);
    expect(recordBypass.mock.calls).toEqual([[expect.objectContaining({ kind: 'routed', sessionId, eventId: 'gate-child' })]]);
    routeService.clearRouteRecords(sessionId);
    expect(routeService.spawnFacts('gate-route', 'B6')).toBeNull();
  } finally {
    coordinator.dispose();
    queue.dispose();
  }
});
