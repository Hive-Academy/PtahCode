import { TestBed } from '@angular/core/testing';
import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';
import { GraphSummaryComponent } from './graph-summary.component';
import type { GroupAssignment } from './grouping/group.types';
import { MARKER_SCOPE_NOTE } from './grouping/insight-markers';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_HEADING_FOCUS_STYLE,
} from './memory-graph-view.helpers';

const makeNode = (
  id: string,
  kind: MemoryGraphNodeWire['kind'] = 'fact',
  tier: MemoryGraphNodeWire['tier'] = 'core',
): MemoryGraphNodeWire => ({
  id,
  subject: `Memory ${id}`,
  preview: '',
  tier,
  kind,
  salience: 0.7,
  hits: 1,
  pinned: false,
  sessionId: null,
  workspaceRoot: '/ws',
  createdAt: 1,
  lastUsedAt: 1,
});

describe('GraphSummaryComponent', () => {
  it('renders counts by kind, tier, links and top 10 most connected buttons', () => {
    const nodes = Array.from({ length: 12 }, (_, i) =>
      makeNode(
        `n${String(i).padStart(2, '0')}`,
        i === 0 ? 'preference' : 'fact',
        i < 3 ? 'core' : 'recall',
      ),
    );
    const edges: MemoryGraphEdgeWire[] = [];
    for (let i = 1; i < 12; i++) {
      edges.push({
        source: 'n00',
        target: `n${String(i).padStart(2, '0')}`,
        kind: 'semantic',
        weight: 0.8,
      });
    }
    edges.push({
      source: 'n01',
      target: 'n02',
      kind: 'subject',
      weight: 1,
    });

    TestBed.overrideComponent(GraphSummaryComponent, {
      set: { styles: [GRAPH_BUTTON_TEXT_SM_STYLE, GRAPH_HEADING_FOCUS_STYLE] },
    });
    const fixture = TestBed.createComponent(GraphSummaryComponent);
    fixture.componentRef.setInput('nodes', nodes);
    fixture.componentRef.setInput('edges', edges);
    fixture.componentRef.setInput('totalMatching', 2798);
    fixture.componentRef.setInput('capped', true);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const region = root.querySelector('[role="region"]');
    expect(region?.getAttribute('aria-labelledby')).toBe(
      'memory-graph-summary-heading',
    );
    expect(root.textContent).toContain('12 memories shown of 2,798.');
    expect(root.textContent).toContain('Similar meaning');
    expect(root.textContent).toContain('Same subject');

    const topItems = root.querySelectorAll('ol li button');
    expect(topItems).toHaveLength(10);
    expect(topItems[0].textContent).toContain('Memory n00 (11 links)');
    expect(getComputedStyle(topItems[0] as HTMLElement).fontSize).toBe(
      '0.875rem',
    );
    const heading = root.querySelector(
      '#memory-graph-summary-heading',
    ) as HTMLElement;
    expect(heading.className).toContain('focus-visible:outline-ptah-focus');
    expect(heading.className).not.toContain('outline-none');

    const selected: string[] = [];
    fixture.componentInstance.selectNode.subscribe((id) => selected.push(id));
    (topItems[0] as HTMLButtonElement).click();
    expect(selected).toEqual(['n00']);

    expect(fixture.componentInstance.focusNodeButton('n00')).toBe(true);
    expect(document.activeElement).toBe(topItems[0]);
  });

  it('shows Show up to 1,500 when canShowMax is true, emits once, and hides at maximum', () => {
    const fixture = TestBed.createComponent(GraphSummaryComponent);
    fixture.componentRef.setInput('nodes', [makeNode('n00')]);
    fixture.componentRef.setInput('edges', []);
    fixture.componentRef.setInput('totalMatching', 2798);
    fixture.componentRef.setInput('capped', true);
    fixture.componentRef.setInput('canShowMax', true);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const capBtn = root.querySelector(
      '[data-testid="memory-graph-capped"]',
    ) as HTMLButtonElement;
    expect(capBtn?.textContent?.trim()).toBe('Show up to 1,500');

    let clicks = 0;
    fixture.componentInstance.showMax.subscribe(() => {
      clicks++;
      fixture.componentRef.setInput('canShowMax', false);
    });
    capBtn.click();
    fixture.detectChanges();
    expect(clicks).toBe(1);
    expect(
      root.querySelector('[data-testid="memory-graph-capped"]'),
    ).toBeNull();
  });

  describe('groups and markers', () => {
    const assignment: GroupAssignment = {
      key: 'topic',
      groups: [
        {
          id: 'garden',
          label: 'Garden plans',
          count: 2,
          nodeIds: ['a', 'b'],
          other: false,
        },
        { id: 'other', label: 'Other', count: 1, nodeIds: ['c'], other: true },
      ],
      byNode: new Map([
        ['a', 'garden'],
        ['b', 'garden'],
        ['c', 'other'],
      ]),
      loaded: 3,
    };

    const setup = (inputs: Record<string, unknown>) => {
      const fixture = TestBed.createComponent(GraphSummaryComponent);
      const all = {
        nodes: ['a', 'b', 'c'].map((id) => makeNode(id)),
        edges: [],
        totalMatching: 3,
        ...inputs,
      };
      for (const [name, value] of Object.entries(all))
        fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const groups = () =>
        root.querySelector('[data-testid="memory-graph-summary-groups"]');
      const chip = (kind: string) =>
        root.querySelector<HTMLButtonElement>(
          `button[data-marker-kind="${kind}"]`,
        );
      return { fixture, root, groups, chip };
    };

    it('lists groups as text with a swatch and no buttons without collapse', () => {
      const palette = Array.from({ length: 8 }, (_, i) => `rgb(${i}, 0, 0)`);
      const { groups } = setup({
        grouping: true,
        groupAssignment: assignment,
        groupPalette: palette,
      });
      const row = groups()?.querySelector('[data-group-id="other"]');
      expect(row?.textContent).toContain('Other');
      expect(row?.textContent).toContain('1');
      expect(
        row?.querySelector<HTMLElement>('[aria-hidden="true"]')?.style
          .backgroundColor,
      ).toBe('rgb(7, 0, 0)');
      expect(groups()?.querySelector('button')).toBeNull();
      expect(groups()?.textContent).not.toContain('Groups cover');
    });

    it('opens a group while collapsed and closes the open one', () => {
      const { fixture, groups } = setup({
        grouping: true,
        groupAssignment: assignment,
        collapse: true,
      });
      const emitted: (string | null)[] = [];
      fixture.componentInstance.openGroup.subscribe((id) => emitted.push(id));
      const button = groups()?.querySelector(
        'button[data-group-id="garden"]',
      ) as HTMLButtonElement;
      expect(button.getAttribute('aria-pressed')).toBe('false');
      button.click();
      fixture.componentRef.setInput('openGroupId', 'garden');
      fixture.detectChanges();
      expect(button.getAttribute('aria-pressed')).toBe('true');
      button.click();
      expect(emitted).toEqual(['garden', null]);
    });

    it('says how many of the matching memories the groups cover', () => {
      const { groups } = setup({
        grouping: true,
        groupAssignment: assignment,
        totalMatching: 40,
      });
      expect(groups()?.textContent).toContain('Groups cover 3 of 40 memories');
    });

    it('shows the pending and failed states only while grouping is on', () => {
      const { fixture, groups } = setup({
        grouping: true,
        groupsPending: true,
      });
      expect(groups()?.textContent).toContain('Finding topics');
      fixture.componentRef.setInput('groupsPending', false);
      fixture.componentRef.setInput('groupsFailed', true);
      fixture.detectChanges();
      expect(groups()?.textContent).toContain('Grouping failed');
      fixture.componentRef.setInput('grouping', false);
      fixture.detectChanges();
      expect(groups()).toBeNull();
    });

    it('toggles marker chips with counts and the scope note', () => {
      const { fixture, root, chip } = setup({
        markerCounts: { 'near-duplicate': 2, isolated: 1, old: 0 },
        activeMarkers: new Set(['isolated']),
      });
      expect(chip('near-duplicate')?.textContent?.trim()).toBe(
        'Near duplicate (2)',
      );
      expect(chip('near-duplicate')?.getAttribute('aria-pressed')).toBe(
        'false',
      );
      expect(chip('isolated')?.getAttribute('aria-pressed')).toBe('true');
      expect(chip('old')?.disabled).toBe(true);
      expect(root.textContent).toContain(MARKER_SCOPE_NOTE);
      expect(root.textContent).not.toMatch(/contradict|conflict/i);
      const toggled: string[] = [];
      fixture.componentInstance.markerToggle.subscribe((kind) =>
        toggled.push(kind),
      );
      chip('near-duplicate')?.click();
      expect(toggled).toEqual(['near-duplicate']);
    });

    it('hides the near-duplicate chip without the similarity step', () => {
      const { chip } = setup({
        markerCounts: { 'near-duplicate': 0, isolated: 1, old: 1 },
        semanticAvailable: false,
      });
      expect(chip('near-duplicate')).toBeNull();
      expect(chip('isolated')).toBeTruthy();
      expect(chip('old')).toBeTruthy();
    });
  });
});
