import 'reflect-metadata';

import { REMINDER_PHASES, type RouteRef } from '@ptah-extension/lane-routing';
import {
  formatRoutingReminder,
  formatSurfaceRouteReminder,
  formatGateReminder,
  ROUTING_NUDGE_TEXT,
  type ReminderLabels,
} from './routing-reminder.format';

it('formats the approved plan’s route and keeps all rows that fit', () => {
  const reminder = formatGateReminder('r1', [
    { phaseId: 'B1', kind: 'implement', status: 'chosen', executor: { kind: 'lane', id: 'codex' } },
    { phaseId: 'B2', kind: 'review', status: 'unavailable' },
  ]);
  expect(reminder).toBe('Routing: Gate 0.1 route for the approved plan. Pass route {routeId:"r1", phaseId} to ptah_agent_spawn. Roster: B1 implement=codex; B2 review=unavailable');
});

it('clips lane labels and keeps the omitted row count within the reminder budget', () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({
    phaseId: `batch-${index}`, kind: 'implement', status: 'chosen' as const,
    executor: { kind: 'lane' as const, id: 'x'.repeat(40) },
  }));
  const reminder = formatGateReminder('r'.repeat(64), rows);
  const kept = [...reminder.matchAll(/batch-\d+ implement=(x+)/g)];
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.every((match) => match[1].length === 32)).toBe(true);
  expect(reminder.endsWith(` +${12 - kept.length} more`)).toBe(true);
  expect(reminder.length).toBeLessThanOrEqual(600);
});

function roster(routeId: string, labels: readonly (string | null)[], lanes: readonly string[]): RouteRef {
  return {
    routeId, lanes,
    phases: REMINDER_PHASES.map(([phaseId, kind], i) => ({ phaseId, kind, laneLabel: labels[i] })),
  };
}

const rules: ReminderLabels = {
  taskType: { value: 'FEATURE', source: 'rules', confidence: null },
  depth: { value: 'Full', source: 'rules', confidence: null },
};

describe('formatRoutingReminder', () => {
  it('formats the six-phase rules example', () => {
    const lanes = ['codex', 'opencode', 'copilot', 'glm-local'];
    const text = formatRoutingReminder(rules, roster('rt_7f3a9c', [...lanes, 'codex', null], lanes));
    expect(text).toBe('Routing: taskType=FEATURE (rules); depth=Full (rules). Use this roster directly: pass route {routeId:"rt_7f3a9c", phaseId} to ptah_agent_spawn. Roster: p1 plan=codex; p2 implement=opencode; p3 review=copilot; p4 research=glm-local; p5 tests=codex; p6 docs=unavailable. Lanes: codex, opencode, copilot, glm-local.');
    expect(text).toHaveLength(312);
    expect(text).not.toMatch(/gate-0\.1|route_decide|ptah_artifact_publish|ptah-surface-authoring/);
    expect(ROUTING_NUDGE_TEXT).not.toContain('route_decide');
    expect(ROUTING_NUDGE_TEXT.startsWith('Routing:')).toBe(true);
  });

  it('formats the mixed-source example', () => {
    const labels: ReminderLabels = {
      taskType: { value: 'BUGFIX', source: 'model', confidence: 0.82 },
      depth: { value: 'Minimal', source: 'rules', confidence: null },
    };
    const route = roster('rt_0c21e4', [
      'subagent:software-architect', 'codex', 'subagent:code-logic-reviewer', null, 'opencode', null,
    ], ['codex', 'opencode']);
    const text = formatRoutingReminder(labels, route);
    expect(text).toBe('Routing: taskType=BUGFIX (model, 0.82); depth=Minimal (rules). Use this roster directly: pass route {routeId:"rt_0c21e4", phaseId} to ptah_agent_spawn. Roster: p1 plan=subagent:software-architect; p2 implement=codex; p3 review=subagent:code-logic-reviewer; p4 research=unavailable; p5 tests=opencode; p6 docs=unavailable. Lanes: codex, opencode.');
    expect(text).toHaveLength(345);
  });

  it('drops only the lane list tail at 600 characters', () => {
    const lanes = Array.from({ length: 30 }, (_, i) => String(i).padStart(32, 'x'));
    const text = formatRoutingReminder(rules, roster('rt_7f3a9c', lanes, lanes));
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain(`p6 docs=${lanes[5]}.`);
    expect(text).toMatch(/ Lanes: .* \+\d+ more\.$/);
  });

  it('keeps both labels when no roster is available', () => {
    expect(formatRoutingReminder(rules, null)).toBe('Routing: taskType=FEATURE (rules); depth=Full (rules). No roster available.');
  });
});

describe('formatSurfaceRouteReminder', () => {
  const report = 'send me a report of all in-progress tasks';

  it('names skills for a report when the host can load skill files', () => {
    const text = formatSurfaceRouteReminder(report, true);
    expect(text).toContain('ptah-surface-authoring');
    expect(text).toContain('frontend-design');
    expect(text).toContain('dataviz');
    expect(text).toContain('ptah_artifact_publish');
  });

  it('publishes HTML without a skill-file lookup when the host has none', () => {
    const text = formatSurfaceRouteReminder(report, false);
    expect(text).toContain('ptah_artifact_publish');
    expect(text).not.toContain('skill');
    expect(text).not.toContain('ptah-surface-authoring');
    expect(text).not.toContain('frontend-design');
  });

  it('returns null for a compact summary', () => {
    expect(formatSurfaceRouteReminder('summarize this turn', true)).toBeNull();
    expect(formatSurfaceRouteReminder('show the test results', false)).toBeNull();
  });
});
