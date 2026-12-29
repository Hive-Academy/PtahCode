import { TestBed } from '@angular/core/testing';
import {
  GraphLegendComponent,
  type GraphLegendColor,
} from './graph-legend.component';

describe('GraphLegendComponent', () => {
  it('renders honest color swatches and solid edge indicators without unrendered claims', () => {
    const fixture = TestBed.createComponent(GraphLegendComponent);
    fixture.componentRef.setInput('colorBy', 'kind');
    fixture.componentRef.setInput('colors', [
      { label: 'fact', color: '#5b8def' },
      { label: 'preference', color: '#ab7ee8' },
    ]);
    fixture.componentRef.setInput('edgeColors', {
      semantic: '#69b3ec',
      subject: '#f4b255',
      session: '#b7bcc6',
    });
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.textContent).toContain('Kind:');
    expect(root.textContent).toContain('Fact');
    expect(root.textContent).toContain('Preference');
    expect(root.textContent).toContain('Similar meaning');
    expect(root.textContent).toContain('Same subject');
    expect(root.textContent).toContain('Same session');
    expect(root.textContent).toContain('Core tier (larger)');
    expect(root.querySelector('.size-3\\.5')).toBeTruthy();
    expect(root.querySelector('.border-dashed')).toBeNull();
    expect(root.querySelector('.border-dotted')).toBeNull();
    expect(
      root.querySelector('[data-testid="memory-graph-legend-toggle"]'),
    ).toBeNull();
  });

  it('caps high-cardinality session and cluster legends at 8 entries with a keyboard-reachable N more toggle', () => {
    const fixture = TestBed.createComponent(GraphLegendComponent);
    const items: GraphLegendColor[] = Array.from({ length: 12 }, (_, i) => ({
      label: `session-${i + 1}`,
      color: '#5b8def',
    }));
    fixture.componentRef.setInput('colorBy', 'session');
    fixture.componentRef.setInput('colors', items);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const toggle = root.querySelector(
      '[data-testid="memory-graph-legend-toggle"]',
    ) as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.textContent?.trim()).toBe('4 more');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(root.textContent).toContain('Session-1');
    expect(root.textContent).toContain('Session-8');
    expect(root.textContent).not.toContain('Session-9');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent?.trim()).toBe('Show less');
    expect(root.textContent).toContain('Session-9');
    expect(root.textContent).toContain('Session-12');

    // Switching to another high-cardinality mode resets expansion
    fixture.componentRef.setInput('colorBy', 'cluster');
    fixture.detectChanges();
    expect(
      root
        .querySelector('[data-testid="memory-graph-legend-toggle"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('lists the groups with their colors, except when the colors already are the groups', () => {
    const fixture = TestBed.createComponent(GraphLegendComponent);
    fixture.componentRef.setInput('colorBy', 'kind');
    fixture.componentRef.setInput('colors', []);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const rows = () =>
      root.querySelectorAll<HTMLElement>(
        '[data-testid="memory-graph-legend-group"]',
      );
    expect(rows()).toHaveLength(0);
    expect(root.textContent).not.toContain('Groups:');

    fixture.componentRef.setInput('groups', [
      {
        id: 'g1',
        label: 'Garden',
        count: 2,
        nodeIds: ['a', 'b'],
        other: false,
      },
      { id: 'other', label: 'Other', count: 1, nodeIds: ['c'], other: true },
    ]);
    fixture.componentRef.setInput(
      'groupPalette',
      Array.from({ length: 8 }, (_, i) => `rgb(${i}, 0, 0)`),
    );
    fixture.detectChanges();
    expect([...rows()].map((row) => row.textContent?.trim())).toEqual([
      'Garden',
      'Other',
    ]);
    expect(rows()[1].querySelector('span')?.style.borderColor).toBe(
      'rgb(7, 0, 0)',
    );

    fixture.componentRef.setInput('colorBy', 'cluster');
    fixture.detectChanges();
    expect(rows()).toHaveLength(0);
  });
});
