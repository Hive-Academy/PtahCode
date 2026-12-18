import 'reflect-metadata';

import { NextTurnReminderQueue } from '@ptah-extension/agent-sdk';
import {
  DecisionModelConfig, HostRoutingSetting, PreflightReuseCache,
  type PreflightResult, type ScopeAssessment,
} from '@ptah-extension/lane-routing';
import {
  createMockSecretStorage, createMockStateStorage, createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { recordMetric, SCORING_BASELINES } from '../../scoring/scoring.test-support';
import { HostRoutingCoordinator } from './host-routing.coordinator';

jest.mock('@ptah-extension/vscode-lm-tools', () => ({
  buildRouteCandidateSource: (agent: { list(): Promise<unknown>; listRoles(): Promise<unknown> }) => ({
    rows: () => agent.list(), limits: async () => null, roles: () => agent.listRoles(),
  }),
}));

const cases = ['model-cold', 'low-confidence', 'unavailable', 'null engineering'] as const;
type Scenario = typeof cases[number];

async function queuedReminder(scenario: Scenario): Promise<string | null> {
  const usage = { requests: 1, inputTokens: 5, outputTokens: 1, costUsd: null };
  const yes = { value: 'yes', confidence: 0.9 } as const;
  const assessment: ScopeAssessment = scenario === 'unavailable' ? { kind: 'unavailable', usage } : {
    kind: 'answered', engineering: scenario === 'null engineering' ? null : yes,
    settled: yes, relation: null, materialChange: null, usage,
  };
  const decide = jest.fn(async (): Promise<PreflightResult> => {
    if (scenario !== 'low-confidence' && scenario !== 'model-cold') throw new Error('Unexpected pre-flight');
    const fallback = { value: null, source: 'skill-table', confidence: null, fallbackCause: scenario } as const;
    const low = scenario === 'low-confidence';
    return {
      stage: 'pre-flight', taskType: { ...fallback, modelProposal: low ? { option: 'FEATURE', confidence: 0.4 } : null },
      depth: { ...fallback, modelProposal: low ? { option: 'Full', confidence: 0.3 } : null },
      overallConfidence: low ? 0.3 : null, reasons: [], usage,
    };
  });
  const workspace = createMockWorkspaceProvider({
    config: { 'ptah.agentOrchestration.decisionModel': { kind: 'ollama', model: 'nimble' } },
  });
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const config = new DecisionModelConfig(workspace, createMockSecretStorage(), createMockStateStorage(), logger);
  const setting = new HostRoutingSetting(workspace, config);
  const registry = { register: () => jest.fn() };
  const queue = new NextTurnReminderQueue(registry);
  const agent = {
    list: async () => [{ cli: 'codex', installed: true, messagingMode: 'none' } as const],
    listRoles: async () => [],
  };
  const coordinator = new HostRoutingCoordinator(logger, setting, { assess: async () => assessment }, {
    decide, clearRouteRecords: jest.fn(), clearSessionPhaseContext: jest.fn(),
    rankReminderRoster: async (input) => ({
      routeId: 'rt_test', publish: jest.fn(), lanes: ['codex', 'grok'],
      phases: input.phases.map(({ id: phaseId, kind }) => ({ phaseId, kind, laneLabel: 'codex' })),
    }),
  }, config, queue, { build: () => ({ agent }) }, new PreflightReuseCache(setting),
  { onTurnEnded: () => jest.fn() }, registry);
  try {
    coordinator.admitUserTurn({
      tabId: 'tab-1', sessionId: 'sdk-1', prompt: 'fix the bug',
      phases: [{ id: 'fix-1', kind: 'implement' }, { id: 'verify-1', kind: 'tests' }],
    });
    expect(queue.take('sdk-1')).toBeNull();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(decide).toHaveBeenCalledTimes(scenario === 'model-cold' || scenario === 'low-confidence' ? 1 : 0);
    return queue.take('sdk-1');
  } finally {
    coordinator.dispose();
  }
}

function hasRoster(text: string): boolean {
  const roster = text.match(/ Roster: ([^.]+)\. Lanes: ([^.]+)\./);
  return text.match(/routeId:"rt_test"/g)?.length === 1 &&
    roster?.[1] === 'fix-1 implement=codex; verify-1 tests=codex' &&
    roster[2] === 'codex, grok';
}

describe('queued host routing reminder scores', () => {
  let reminders: string[];
  beforeAll(async () => {
    const results = await Promise.all(cases.map(queuedReminder));
    reminders = results.filter((text): text is string => text !== null);
  });

  it('queues a next-turn reminder for all four eligible outcomes', () => {
    expect(reminders).toHaveLength(cases.length);
    recordMetric({ id: 3, ...SCORING_BASELINES[3], value: reminders.length + ' of ' + cases.length, pass: true });
  });

  it('includes the route, six assigned phases and lane list', () => {
    const percent = 100 * reminders.filter(hasRoster).length / cases.length;
    expect(percent).toBe(100);
    recordMetric({ id: 4, ...SCORING_BASELINES[4], value: percent + '%', pass: true });
  });

  it('fits every complete reminder within the character budget', () => {
    expect(reminders).toHaveLength(cases.length);
    for (const text of reminders) {
      expect(text).toContain('taskType=BUGFIX (rules); depth=Minimal (rules)');
      expect(text).toContain('pass route {routeId:"rt_test", phaseId} to ptah_agent_spawn');
      expect(hasRoster(text)).toBe(true);
    }
    const value = Math.max(...reminders.map(text => text.length));
    expect(value).toBeLessThanOrEqual(600);
    recordMetric({ id: 8, ...SCORING_BASELINES[8], value, pass: true });
  });

  it('keeps candidate traces and score lists out of reminders', () => {
    expect(reminders).toHaveLength(cases.length);
    const trace = /candidate[\s_-]*trace|candidates|disposition|scores?["'\s:=]*\[|score[\s_-]*list/i;
    const value = reminders.filter(text => trace.test(text)).length;
    expect(value).toBe(0);
    recordMetric({ id: 11, ...SCORING_BASELINES[11], value, pass: true });
  });
});
