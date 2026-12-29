import { TestBed } from '@angular/core/testing';
import {
  GraphMinimapComponent,
  type MinimapPoint,
  type MinimapViewport,
} from './graph-minimap.component';

describe('GraphMinimapComponent', () => {
  function render(
    positions: readonly MinimapPoint[],
    viewport: MinimapViewport | null = null,
  ): HTMLElement {
    const fixture = TestBed.createComponent(GraphMinimapComponent);
    fixture.componentRef.setInput('positions', positions);
    fixture.componentRef.setInput('viewport', viewport);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const dots = (host: HTMLElement): SVGPathElement =>
    host.querySelector('path[data-minimap-dots]') as SVGPathElement;

  it('draws every dot in one round-capped path, rounded to one decimal', () => {
    const host = render([
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 3, y: 7 },
      { id: 'c', x: 1, y: 1 / 3 },
    ]);
    expect(host.querySelectorAll('circle')).toHaveLength(0);
    const path = dots(host);
    expect(path.getAttribute('stroke-width')).toBe('3');
    expect(path.getAttribute('stroke-linecap')).toBe('round');
    expect(path.getAttribute('fill')).toBe('none');
    // Bounds 3 x 7: x scales by 100 / 3, y by 70 / 7 from the top (max y).
    expect(path.getAttribute('d')).toBe('M0 70h0M100 0h0M33.3 66.7h0');
  });

  it('leaves the path without a d attribute when there are no dots', () => {
    const host = render([]);
    expect(dots(host)).not.toBeNull();
    expect(dots(host).hasAttribute('d')).toBe(false);
    expect(host.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('includes the viewport in the bounds and draws it with graph y up', () => {
    // Sigma graph y grows up: the viewport's top edge is y + height.
    const host = render(
      [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 10, y: 10 },
      ],
      { x: 0, y: 5, width: 5, height: 5 },
    );
    const rect = host.querySelector('rect') as SVGRectElement;
    expect(Number(rect.getAttribute('x'))).toBe(0);
    expect(Number(rect.getAttribute('y'))).toBe(0);
    expect(Number(rect.getAttribute('width'))).toBe(50);
    expect(Number(rect.getAttribute('height'))).toBe(35);
    // The node at the top of the graph (y = 10) is at the top of the minimap.
    expect(dots(host).getAttribute('d')).toBe('M0 70h0M100 0h0');

    const wide = render([{ id: 'a', x: 2, y: 2 }], {
      x: -8,
      y: -8,
      width: 20,
      height: 20,
    });
    expect(dots(wide).getAttribute('d')).toBe('M50 35h0');
  });
});
