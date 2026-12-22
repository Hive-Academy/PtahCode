import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import type { ProjectRoadmapItem } from '@ptah-extension/shared';
import { emptyOutboxRecord } from '../state/apply-outbox';
import { RoadmapComponent } from './roadmap.component';
import { buildTimeline } from './roadmap-timeline';
import { makeDecision, makePart, makeState, viewOf } from './section-test-data';

const roadmap: ProjectRoadmapItem[] = [
  { id: 'r1', label: 'Foundations', weeks: 'Weeks 1-2', items: ['Set up the API', 'Sign in'], dependsOnDecisions: ['auth'], dependsOnParts: ['api'], startWeek: 1, endWeek: 2 },
  { id: 'r2', label: 'Payments', weeks: 'Weeks 3-4', items: ['Take money'], dependsOnDecisions: [], dependsOnParts: ['pay'], startWeek: 3, endWeek: 4 },
];
const parts = [makePart({ id: 'api' }), makePart({ id: 'pay', name: 'Payments', removable: true })];

function render(state = makeState({ parts, roadmap }), record = emptyOutboxRecord(state.stateId)) {
  const fixture = TestBed.createComponent(RoadmapComponent);
  fixture.componentRef.setInput('view', viewOf(state, record));
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

const buildPath = makeDecision({
  id: 'bp',
  title: 'How do you want to build it?',
  kind: 'build-path',
  expensive: false,
  status: 'decided',
  answer: 'convex',
  options: [
    { id: 'supabase', label: 'Platform A', description: 'a', costNow: 'x', costLater: 'y' },
    { id: 'convex', label: 'Platform B', description: 'b', costNow: 'x', costLater: 'y' },
    { id: 'custom', label: 'Custom', description: 'c', costNow: 'x', costLater: 'y' },
  ],
});

describe('RoadmapComponent', () => {
  it('lists the steps in order with weeks, and opens a step to show its items', () => {
    const { fixture, root } = render();
    const rows = root.querySelectorAll('[data-testid^="roadmap-r"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Weeks 1-2');
    const button = rows[0].querySelector('button.row-button') as HTMLButtonElement;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(rows[0].textContent).toContain('Set up the API');
  });

  it('draws a bar for each step with weeks, on the week axis', () => {
    const { root } = render();
    const bars = root.querySelectorAll<HTMLElement>('.bar');
    expect(bars).toHaveLength(2);
    expect(bars[0].style.gridColumn).toBe('2 / 4');
    expect(bars[1].style.gridColumn).toBe('4 / 6');
    expect(root.querySelectorAll('.axis-week').length).toBeGreaterThanOrEqual(4);
  });

  it('does not say a step waits for a decision the user put on hold', () => {
    const state = makeState({ parts, roadmap });
    const { root } = render(state, {
      ...emptyOutboxRecord(state.stateId),
      deferred: ['auth'],
    });
    expect(
      root.querySelector('[data-testid="roadmap-r1"]')?.textContent,
    ).not.toContain('Waits for');
  });

  it('says in text which decision a step waits for', () => {
    const { root } = render();
    const row = root.querySelector('[data-testid="roadmap-r1"]') as HTMLElement;
    expect(row.textContent).toContain('Waits for 1 open decision');
    expect(row.textContent).toContain('Depends on: How do people sign in');
    expect(root.querySelector('[data-testid="roadmap-r2"]')?.hasAttribute('data-blocked')).toBe(false);
  });

  it('drops the dependency note once the decision is decided and confirmed', () => {
    const state = makeState({ parts, roadmap, decisions: [makeDecision({ status: 'decided', answer: 'sso' })] });
    const { root } = render(state, { ...emptyOutboxRecord(state.stateId), confirmations: { auth: 'sso' } });
    expect(root.querySelector('[data-testid="roadmap-r1"]')?.textContent).not.toContain('Waits for');
  });

  it('counts a decision that is costly only after launch as a wait too', () => {
    const state = makeState({
      parts,
      roadmap,
      decisions: [makeDecision({ expensive: false, expensiveAfter: 'first-users' })],
    });
    const timeline = buildTimeline(viewOf(state));
    expect(timeline.rows[0].waitsForCostly).toBe(true);
    expect(timeline.rows[0].waitingFor).toHaveLength(1);
  });

  it('hides steps of a part the file removed', () => {
    const { root } = render(makeState({ parts: [parts[0], { ...parts[1], included: false }], roadmap }));
    expect(root.querySelector('[data-testid="roadmap-r2"]')).toBeNull();
    expect(root.querySelector('[data-testid="roadmap-r1"]')).not.toBeNull();
  });

  it('hides steps of a part whose removal waits to be sent', () => {
    const state = makeState({ parts, roadmap });
    const { root } = render(state, {
      ...emptyOutboxRecord(state.stateId),
      entries: [{ id: 'e', kind: 'part-removal', targetId: 'pay', value: 'remove', text: 'x', phase: 'drafted', createdAt: 1 }],
    });
    expect(root.querySelector('[data-testid="roadmap-r2"]')).toBeNull();
  });

  it('shows an empty state without steps', () => {
    expect(render(makeState({ roadmap: [] })).root.querySelector('[data-testid="roadmap-empty"]')).not.toBeNull();
  });

  describe('deadline and optional zone', () => {
    const withDeadline = makeState({
      parts,
      roadmap: [
        ...roadmap,
        { id: 'r9', label: 'Courses', weeks: 'Weeks 6-9', items: ['Lessons'], dependsOnDecisions: [], dependsOnParts: ['pay'], startWeek: 6, endWeek: 9 },
      ],
      deadline: { label: 'Launch', weeks: 5, source: 'text' },
      features: [
        { id: 'courses', label: 'Courses', description: 'x', partIds: ['pay'], roadmapItemIds: ['r9'], included: false, recommended: false, source: 'blueprint' },
      ],
    });

    it('writes the deadline as text outside the scroll area and marks it in the chart', () => {
      const { root } = render(withDeadline);
      const text = root.querySelector('[data-testid="roadmap-deadline-text"]') as HTMLElement;
      expect(text.textContent).toContain('Deadline: week 5 (estimate)');
      expect(text.closest('.chart-scroll')).toBeNull();
      const marker = root.querySelector('[data-testid="roadmap-deadline-marker"]') as HTMLElement;
      expect(marker.closest('.chart-scroll')).not.toBeNull();
      expect(marker.textContent).toContain('Deadline: week 5 (estimate)');
    });

    it('hatches the zone after the deadline, from the week after it', () => {
      const { root } = render(withDeadline);
      const zone = root.querySelector('[data-testid="roadmap-optional-zone"]') as HTMLElement;
      expect(zone.style.gridColumn).toBe('7 / -1');
    });

    it('keeps the step of a feature that is off, marked optional, and sums up its end week', () => {
      const { root } = render(withDeadline);
      const row = root.querySelector('[data-testid="roadmap-r9"]') as HTMLElement;
      expect(row.hasAttribute('data-optional')).toBe(true);
      expect(row.textContent).toContain('Courses (optional, off)');
      expect(root.querySelector('[data-testid="roadmap-optional-summary"]')?.textContent).toContain(
        'the optional feature is turned on, the plan ends in week 9, 4 weeks past the deadline (estimate)',
      );
    });

    it('draws no marker without a deadline', () => {
      const { root } = render();
      expect(root.querySelector('[data-testid="roadmap-deadline-marker"]')).toBeNull();
      expect(root.querySelector('[data-testid="roadmap-deadline-text"]')).toBeNull();
    });
  });

  describe('build path', () => {
    const items: ProjectRoadmapItem[] = [
      { ...roadmap[0], id: 'a', label: 'For all', dependsOnDecisions: [], dependsOnParts: [] },
      { ...roadmap[0], id: 'b', label: 'Only A', paths: ['supabase'], dependsOnDecisions: [], dependsOnParts: [] },
      { ...roadmap[0], id: 'c', label: 'Only B', paths: ['convex'], dependsOnDecisions: [], dependsOnParts: [] },
    ];

    it('shows only the steps of the chosen path, with the path name', () => {
      const { root } = render(makeState({ parts, roadmap: items, decisions: [buildPath] }));
      expect(root.querySelector('[data-testid="roadmap-a"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="roadmap-b"]')).toBeNull();
      expect(root.querySelector('[data-testid="roadmap-c"]')?.textContent).toContain('only on Platform B');
      expect(root.querySelector('[data-testid="roadmap-path-note"]')).toBeNull();
    });

    it('shows every step and says so while the path is not chosen', () => {
      const { root } = render(
        makeState({ parts, roadmap: items, decisions: [{ ...buildPath, status: 'open', answer: undefined }] }),
      );
      expect(root.querySelectorAll('[data-testid^="roadmap-"][data-testid$="a"], [data-testid="roadmap-b"], [data-testid="roadmap-c"]').length).toBe(3);
      expect(root.querySelector('[data-testid="roadmap-path-note"]')?.textContent).toContain('Depends on how you build it');
    });
  });

  it('renders one row button per step (styled with a min-height of 1.75rem)', () => {
    const { root } = render();
    expect(root.querySelectorAll('button.row-button').length).toBe(2);
    const css = readFileSync(join(__dirname, 'roadmap.component.css'), 'utf8');
    const rule = /(^|\})\s*\.row-button\s*\{([^}]*)\}/.exec(css)?.[2] ?? '';
    expect(rule).toMatch(/min-height\s*:\s*1\.75rem/);
  });

  it('keeps the week numbers on a solid cell and the week column narrow enough for 20 weeks', () => {
    const css = readFileSync(join(__dirname, 'roadmap.component.css'), 'utf8');
    const axis = /\.axis-week\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(axis).toMatch(/background\s*:\s*var\(--sec-surface\)/);
    expect(/--week\s*:\s*1\.5rem/.test(css)).toBe(true);
  });
});
