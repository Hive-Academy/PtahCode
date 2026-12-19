import 'reflect-metadata';

import type { AgentProcessManager, CliDetectionService } from '@ptah-extension/cli-agent-runtime';
import {
  applicableLimits, classifyLaneState, FRESHNESS_MS, NEAR_LIMIT_PERCENT,
  type PlanLimitOwnerSnapshot, type RouteSpawnFacts, type SpawnAgentRequest,
} from '@ptah-extension/shared';

import { formatAlternatives, type AgentLimit } from '../code-execution/mcp-core/agent-limit.formatter';
import { spawnGateVerdict } from '../code-execution/mcp-core/agent-spawn-limit-gate';
import {
  resolveSpawnRoute, spawnRouteContext, type SpawnRouteReader,
} from '../code-execution/mcp-core/spawn-route-resolver';
import { buildAgentNamespace } from '../code-execution/namespace-builders/agent-namespace.builder';
import { recordMetric, SCORING_BASELINES } from './scoring.test-support';

const stored = {
  routeId: 'stored', phaseId: 'p1', laneId: 'codex', source: 'model',
  model: 'saved-model', effort: 'medium', decisionModel: null, proposalConfidence: null,
  calibration: { taskType: null, depth: 'Full', proposalTaskType: null, proposalDepth: null, proposalConfidence: null },
} as const satisfies RouteSpawnFacts;
const ref = { routeId: stored.routeId, phaseId: stored.phaseId };
const fixtures = [
  { task: 'implement' },
  { task: 'review', cli: 'cursor', pinReason: 'benchmark pin' },
  { task: 'route', route: ref },
  { task: 'resume', resume_session_id: 'previous' },
] as const;

async function admit(args: Parameters<typeof resolveSpawnRoute>[0]) {
  const decide = jest.fn(() => { throw new Error('unexpected route decision'); });
  const route = {
    decide,
    rankForSpawn: jest.fn<ReturnType<SpawnRouteReader['rankForSpawn']>, Parameters<SpawnRouteReader['rankForSpawn']>>(
      async input => {
        const cli = input.pin === 'cursor' ? 'cursor' : 'codex';
        const facts: RouteSpawnFacts = {
          ...stored, routeId: 'ranked', laneId: cli, source: input.pin ? 'pin' : 'ranking',
          calibration: input.calibration ?? null,
        };
        return { kind: 'chosen', facts, executor: { cli }, alternative: null };
      }),
    spawnFacts: () => stored,
  };
  const { spawnArgs, routing } = await resolveSpawnRoute(args, {
    route, callerSessionId: 'caller', resumeRecord: async () => ({ cli: 'codex', routeFacts: stored }),
  });
  if (!routing) throw new Error('Missing spawn route');
  const spawn = jest.fn(async (_request: SpawnAgentRequest) => ({ agentId: 'admitted' }));
  const namespace = buildAgentNamespace({
    agentProcessManager: { spawn } as unknown as AgentProcessManager,
    cliDetectionService: { detectAll: async () => [] } as unknown as CliDetectionService,
    getWorkspaceRoot: () => 'D:/ws', logger: { warn: jest.fn() },
  });
  await spawnRouteContext.run(routing, () => namespace.spawn({
    task: args.task, cli: spawnArgs.cli, route: spawnArgs.route, resumeSessionId: spawnArgs.resume_session_id,
  }));
  expect(spawn).toHaveBeenCalledTimes(1);
  return { facts: spawn.mock.calls[0][0].routeFacts, decide, rank: route.rankForSpawn };
}

function score(id: keyof typeof SCORING_BASELINES, value: number, target: 0 | 100) {
  const pass = value === target;
  expect(value).toBe(target);
  recordMetric({ id, ...SCORING_BASELINES[id], value: target === 100 ? value + '%' : value, pass });
}

describe('spawn routing scores', () => {
  it('pins each owned baseline', () => {
    for (const id of [1, 2, 5, 9, 12] as const) expect(SCORING_BASELINES[id].baseline).toBeTruthy();
  });

  it.each([1, 2] as const)('counts complete facts at admission for row %i', async id => {
    const expected = [
      ['ranked', 'codex', 'ranking'], ['ranked', 'cursor', 'pin'],
      ['stored', 'codex', 'model'], ['stored', 'codex', 'model'],
    ];
    let complete = 0;
    for (const [index, args] of fixtures.entries()) {
      const { facts } = await admit(args);
      const [routeId, laneId, source] = expected[index];
      if (facts?.routeId === routeId && facts.phaseId === 'p1' && facts.laneId === laneId &&
        facts.source === source && facts.model === stored.model && facts.effort === stored.effort &&
        facts.decisionModel === null && facts.proposalConfidence === null) complete++;
    }
    score(id, 100 * complete / fixtures.length, 100);
  });

  it('counts at-limit lanes admitted by the gate or listed among eligible alternatives', () => {
    const now = Date.UTC(2026, 9, 3, 12);
    function lane(cli: AgentLimit['row']['cli'], evidence: Partial<PlanLimitOwnerSnapshot>): AgentLimit {
      const snapshot: PlanLimitOwnerSnapshot = {
        owner: { key: cli, providerId: cli, identityKind: 'account', label: cli },
        status: 'available', windows: [], ownerEvidence: [], windowSetEstablished: true, ...evidence,
      };
      return { row: { cli, installed: true, messagingMode: 'queue' }, snapshot, lookup: 'ok',
        state: classifyLaneState(applicableLimits(snapshot, null), {
          now, freshnessMs: FRESHNESS_MS, nearLimitPercent: NEAR_LIMIT_PERCENT,
        }) };
    }
    const rows = [
      lane('codex', { cooldown: { observedAt: now, until: now + 900000 } }),
      lane('antigravity', { windows: [{ key: 'five_hour', kind: 'five_hour', label: '5 hours',
        used: { kind: 'percent', percent: 100 }, usedSource: 'provider-unofficial',
        resetsAt: now + 7200000, resetSource: 'provider-api', observedAt: now }] }),
      lane('grok', { status: 'no-usage-source', ownerEvidence: [{ observedAt: now, source: 'error-derived' }] }),
      lane('copilot', {}),
    ];
    const roster = formatAlternatives(rows, { now });
    expect(roster).toContain('**At limit:**');
    const [available, blocked] = roster.split('**At limit:**');
    expect(available).toContain('- copilot:');
    let count = 0;
    for (const { row } of rows.slice(0, 3)) {
      expect(blocked).toContain('- ' + row.cli + ':');
      if (spawnGateVerdict(rows, { cli: row.cli }, now).kind !== 'blocked') count++;
      if (available.includes('- ' + row.cli + ':')) count++;
    }
    score(5, count, 0);
  });

  it('counts decision calls for automatic spawns', async () => {
    let count = 0;
    for (const task of ['implement', 'review']) {
      const { decide, rank } = await admit({ task });
      expect(rank).toHaveBeenCalledTimes(1);
      count += decide.mock.calls.length;
    }
    score(9, count, 0);
  });

  it('counts route records retaining classification and explicit absent proposal fields', async () => {
    const cases = [fixtures[2], fixtures[3]];
    let complete = 0;
    for (const args of cases) {
      const { facts } = await admit(args);
      const c = facts?.calibration;
      if (c?.depth === 'Full' && c.taskType === null && c.proposalTaskType === null &&
        c.proposalDepth === null && c.proposalConfidence === null) complete++;
    }
    score(12, 100 * complete / cases.length, 100);
  });
});
