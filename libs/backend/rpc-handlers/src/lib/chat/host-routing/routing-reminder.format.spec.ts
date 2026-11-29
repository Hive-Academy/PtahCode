import 'reflect-metadata';

import { REMINDER_PHASES, type RouteRef } from '@ptah-extension/lane-routing';
import {
  formatRoutingReminder,
  formatSurfaceRouteReminder,
  ROUTING_NUDGE_TEXT,
  type ReminderLabels,
} from './routing-reminder.format';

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
