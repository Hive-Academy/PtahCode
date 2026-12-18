import 'reflect-metadata';

import type { RouteRef } from '@ptah-extension/lane-routing';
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

const REAL_PHASES = [
  ['arch-1', 'architecture'],
  ['batch-1', 'batch'],
  ['doc-rev', 'document-review'],
  ['tests-1', 'tests'],
] as const;

function roster(routeId: string, labels: readonly (string | null)[], lanes: readonly string[]): RouteRef {
  return {
    routeId, lanes,
    phases: REAL_PHASES.map(([phaseId, kind], i) => ({ phaseId, kind, laneLabel: labels[i] ?? null })),
  };
}

const rules: ReminderLabels = {
  taskType: { value: 'FEATURE', source: 'rules', confidence: null },
  depth: { value: 'Full', source: 'rules', confidence: null },
};

describe('formatRoutingReminder', () => {
  it('formats real phases directly without fabricating p1..p6 ids', () => {
    const lanes = ['codex', 'opencode', 'copilot', 'glm-local'];
    const text = formatRoutingReminder(rules, roster('rt_7f3a9c', ['codex', 'opencode', 'copilot', null], lanes));
    expect(text).toBe(
      'Routing: taskType=FEATURE (rules); depth=Full (rules). Use this roster directly: pass route {routeId:"rt_7f3a9c", phaseId} to ptah_agent_spawn. Roster: arch-1 architecture=codex; batch-1 batch=opencode; doc-rev document-review=copilot; tests-1 tests=unavailable. Lanes: codex, opencode, copilot, glm-local.',
    );
    expect(text).not.toMatch(/p1 plan|p2 implement/);
    expect(ROUTING_NUDGE_TEXT).not.toContain('route_decide');
    expect(ROUTING_NUDGE_TEXT.startsWith('Routing:')).toBe(true);
  });

  it('formats mixed-source labels with real phase entries and full selector names', () => {
    const labels: ReminderLabels = {
      taskType: { value: 'BUGFIX', source: 'model', confidence: 0.82 },
      depth: { value: 'Minimal', source: 'rules', confidence: null },
    };
    const longSelector = 'provider-lane-with-very-long-selector-name-42';
    const route: RouteRef = {
      routeId: 'rt_0c21e4',
      lanes: [longSelector, 'opencode'],
      phases: [
        { phaseId: 'arch', kind: 'architecture', laneLabel: 'subagent:software-architect' },
        { phaseId: 'fix-1', kind: 'implement', laneLabel: longSelector },
      ],
    };
    const text = formatRoutingReminder(labels, route);
    expect(text).toContain(`fix-1 implement=${longSelector}`);
    expect(text).toContain(`Lanes: ${longSelector}, opencode.`);
  });

  it('caps whole phase entries with omitted count and reroute guidance without truncating a selector', () => {
    const longLane = 'pc-custom-provider-lane-identifier-0123456789';
    const route: RouteRef = {
      routeId: 'rt_7f3a9c',
      lanes: [longLane],
      phases: Array.from({ length: 12 }, (_, i) => ({
        phaseId: `batch-${i + 1}`,
        kind: 'batch',
        laneLabel: longLane,
      })),
    };
    const text = formatRoutingReminder(rules, route);
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain(`batch-1 batch=${longLane}`);
    expect(text).toMatch(/\+\d+ more \(call ptah_route_decide for omitted phases\)\.$/);
    // No selector is ever truncated mid-identifier.
    const matches = [...text.matchAll(/batch-\d+ batch=([^\s;.]+)/g)];
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every(([, lane]) => lane === longLane)).toBe(true);
  });

  it('keeps both labels and asks for real phases via ptah_route_decide when no roster or phases exist', () => {
    const expected = 'Routing: taskType=FEATURE (rules); depth=Full (rules). Call ptah_route_decide with real phases before spawning lanes.';
    expect(formatRoutingReminder(rules, null)).toBe(expected);
    expect(formatRoutingReminder(rules, { routeId: 'rt_empty', phases: [], lanes: ['codex'] })).toBe(expected);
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
