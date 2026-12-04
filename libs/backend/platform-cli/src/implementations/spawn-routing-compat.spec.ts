import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import { AgentToolDispatcher, type PtahAPI } from '@ptah-extension/vscode-lm-tools';
import { SpawnRoutingPolicySetting } from '@ptah-extension/lane-routing';
import { CliWorkspaceProvider } from './cli-workspace-provider';

it('starts named and route-plus-pin nested lanes using the live CLI workspace policy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ptah-spawn-routing-'));
  try {
    const workspace = new CliWorkspaceProvider(root, root);
    const setting = new SpawnRoutingPolicySetting(workspace);
    const spawn = jest.fn().mockResolvedValue({
      agentId: 'child', cli: 'codex', status: 'running', startedAt: '2026-12-02T00:00:00Z',
    });
    const facts = {
      routeId: 'stored', phaseId: 'implement', laneId: 'claude', model: 'default',
      effort: 'medium', source: 'ranking', decisionModel: null, proposalConfidence: null,
    };
    const api = {
      agent: { spawn },
      route: { readSpawnRoutingPolicy: () => setting.read(), spawnFacts: () => facts },
    } as unknown as PtahAPI;
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn() } as unknown as Logger;
    const dispatcher = new AgentToolDispatcher(api, logger, 'parent-session', 'parent-agent', Date.now, () => root);
    for (const policy of ['off', 'advise', 'enforce'] as const) {
      await workspace.setConfiguration('ptah', 'agentOrchestration.spawnRoutingPolicy', policy);
      expect(setting.read()).toBe(policy);
      const request = { jsonrpc: '2.0', id: policy, method: 'tools/call' } as const;
      await dispatcher.dispatch('agent_spawn', request, { task: policy, cli: 'codex', pinReason: 'benchmark pin' });
      await dispatcher.dispatch('agent_spawn', request, {
        task: policy, cli: 'codex', route: { routeId: facts.routeId, phaseId: facts.phaseId },
      });
    }
    expect(spawn).toHaveBeenCalledTimes(6);
    for (const [request] of spawn.mock.calls) {
      expect(request).toMatchObject({ cli: 'codex', parentSessionId: 'parent-session' });
    }
    expect(spawn.mock.calls[5]?.[0]).toMatchObject({
      route: { routeId: facts.routeId, phaseId: facts.phaseId }, routingSource: 'pin',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
