import { TestBed } from '@angular/core/testing';
import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
} from '@ptah-extension/shared';
import { GraphSummaryComponent } from './graph-summary.component';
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
});
