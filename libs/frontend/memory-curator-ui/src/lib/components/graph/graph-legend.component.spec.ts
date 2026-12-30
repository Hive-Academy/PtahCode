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
      mixed: '#f4f3f0',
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
    expect(root.textContent).toContain('session-1');
    expect(root.textContent).toContain('session-8');
    expect(root.textContent).not.toContain('session-9');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent?.trim()).toBe('Show less');
    expect(root.textContent).toContain('session-9');
    expect(root.textContent).toContain('session-12');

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

  it('explains mixed links with a dashed line only while the graph shows them', () => {
    const fixture = TestBed.createComponent(GraphLegendComponent);
    const root = fixture.nativeElement as HTMLElement;
    const row = () =>
      root.querySelector('[data-testid="memory-graph-legend-mixed"]');
    fixture.componentRef.setInput('colorBy', 'kind');
    fixture.componentRef.setInput('colors', []);
    fixture.detectChanges();
    expect(row()).toBeNull();

    fixture.componentRef.setInput('showMixedLinks', true);
    fixture.componentRef.setInput('edgeColors', {
      semantic: '#010000',
      subject: '#020000',
      session: '#030000',
      mixed: '#040000',
    });
    fixture.detectChanges();
    expect(row()?.textContent?.trim()).toBe('Mixed links');
    const line = row()?.querySelector<HTMLElement>('.border-dashed');
    expect(line?.style.borderColor).toBe('rgb(4, 0, 0)');
  });

  it('keeps session and cluster labels as they are and capitalizes only kind and tier labels', () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      const fixture = TestBed.createComponent(GraphLegendComponent);
      const root = fixture.nativeElement as HTMLElement;
      const labels = (): (string | undefined)[] =>
        [...root.querySelectorAll('[style*="background-color"]')].map(
          (swatch) => swatch.parentElement?.textContent?.trim(),
        );
      fixture.componentRef.setInput('colorBy', 'cluster');
      fixture.componentRef.setInput('colors', [
        { label: 'foo', color: '#112233' },
        { label: 'Foo', color: '#445566' },
      ]);
      fixture.detectChanges();
      expect(labels()).toEqual(['foo', 'Foo']);
      // NG0955 reports duplicate track keys.
      expect(warn).not.toHaveBeenCalled();

      fixture.componentRef.setInput('colorBy', 'session');
      fixture.componentRef.setInput('colors', [
        { label: 'ab12', color: '#112233' },
      ]);
      fixture.detectChanges();
      expect(labels()).toEqual(['ab12']);

      fixture.componentRef.setInput('colorBy', 'tier');
      fixture.componentRef.setInput('colors', [
        { label: 'core', color: '#112233' },
      ]);
      fixture.detectChanges();
      expect(labels()).toEqual(['Core']);
    } finally {
      warn.mockRestore();
    }
  });
});
