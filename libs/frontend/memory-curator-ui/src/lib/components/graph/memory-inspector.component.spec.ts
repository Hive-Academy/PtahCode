import { TestBed } from '@angular/core/testing';
import type { MemoryGraphNodeWire } from '@ptah-extension/shared';
import {
  MemoryInspectorComponent,
  type ConnectedMemory,
} from './memory-inspector.component';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_HEADING_FOCUS_STYLE,
} from './memory-graph-view.helpers';

const node = (id = 'a', subject = 'Subject'): MemoryGraphNodeWire => ({
  id,
  subject,
  preview: '<b>text</b>',
  tier: 'core',
  kind: 'fact',
  salience: 0.8,
  hits: 2,
  pinned: false,
  sessionId: 'session',
  workspaceRoot: null,
  createdAt: 1,
  lastUsedAt: 2,
});

describe('MemoryInspectorComponent', () => {
  it('shows one memory as text, loading, and emits actions', () => {
    const fixture = TestBed.createComponent(MemoryInspectorComponent);
    fixture.componentRef.setInput('nodes', [node()]);
    fixture.componentRef.setInput('detailLoading', true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Loading full memory');
    expect(root.textContent).toContain('session');
    expect(root.querySelector('b')).toBeNull();
    expect(root.textContent).not.toContain('Open source session');
    const heading = root.querySelector('#memory-inspector-heading');
    expect(heading?.getAttribute('tabindex')).toBe('-1');
    const ids: string[] = [];
    fixture.componentInstance.pin.subscribe((id) => ids.push(id));
    fixture.componentInstance.forget.subscribe((id) => ids.push(id));
    (
      root.querySelector(
        '[data-testid="memory-entry-pin"]',
      ) as HTMLButtonElement
    ).click();
    (
      root.querySelector(
        '[data-testid="memory-entry-forget"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      root.querySelector('ptah-inline-confirm button') as HTMLButtonElement
    ).click();
    expect(ids).toEqual(['a', 'a']);
  });

  it('shows multiple selected subjects', () => {
    const fixture = TestBed.createComponent(MemoryInspectorComponent);
    fixture.componentRef.setInput('nodes', [
      node('a', 'Subject'),
      node('b', 'Second'),
    ]);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      '2 memories selected',
    );
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Second',
    );
  });

  it('pages connected neighbors by 20 with Show more', () => {
    const fixture = TestBed.createComponent(MemoryInspectorComponent);
    const connected: ConnectedMemory[] = Array.from({ length: 25 }, (_, i) => ({
      node: node(`n${i}`, `Neighbor ${i}`),
      kind: i % 2 === 0 ? 'semantic' : 'subject',
      weight: 0.9 - i * 0.01,
    }));
    fixture.componentRef.setInput('nodes', [node()]);
    fixture.componentRef.setInput('connected', connected);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Connected (25)');
    expect(
      root.querySelectorAll('section[aria-label="Connected memories"] li'),
    ).toHaveLength(20);
    const showMore = [...root.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Show more',
    );
    expect(showMore).toBeTruthy();
    showMore?.click();
    fixture.detectChanges();
    expect(
      root.querySelectorAll('section[aria-label="Connected memories"] li'),
    ).toHaveLength(25);
    expect(
      [...root.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Show more',
      ),
    ).toBeUndefined();
  });

  it('moves focus to heading on focusHeading()', () => {
    const fixture = TestBed.createComponent(MemoryInspectorComponent);
    fixture.componentRef.setInput('nodes', [node()]);
    fixture.detectChanges();
    fixture.componentInstance.focusHeading();
    expect(document.activeElement?.id).toBe('memory-inspector-heading');
  });

  it('sets dialog role in sheet mode, includes subject and link kind in Connected aria-label, and restores link focus after render', async () => {
    TestBed.overrideComponent(MemoryInspectorComponent, {
      set: { styles: [GRAPH_BUTTON_TEXT_SM_STYLE, GRAPH_HEADING_FOCUS_STYLE] },
    });
    const fixture = TestBed.createComponent(MemoryInspectorComponent);
    const connected: ConnectedMemory[] = Array.from({ length: 22 }, (_, i) => ({
      node: node(`n${i}`, `Neighbor ${i}`),
      kind: i === 21 ? 'session' : 'semantic',
      weight: 0.9 - i * 0.01,
    }));
    fixture.componentRef.setInput('sheet', true);
    fixture.componentRef.setInput('nodes', [node('a', 'Alpha')]);
    fixture.componentRef.setInput('connected', connected);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const aside = root.querySelector('[data-testid="memory-inspector"]');
    expect(aside?.getAttribute('role')).toBe('dialog');
    expect(aside?.getAttribute('aria-modal')).toBe('true');

    const firstConn = root.querySelector(
      'section[aria-label="Connected memories"] button[data-node-id="n0"]',
    ) as HTMLButtonElement;
    expect(firstConn.getAttribute('aria-label')).toContain('Neighbor 0');
    expect(firstConn.getAttribute('aria-label')).toContain('semantic');

    const followed: unknown[] = [];
    fixture.componentInstance.followLink.subscribe((ev) => followed.push(ev));
    firstConn.click();
    expect(followed).toEqual([
      { id: 'n0', kind: 'semantic', visibleCount: 20 },
    ]);

    // Simulate restoring an entry whose link was beyond the initial 20 page size
    fixture.componentRef.setInput('nodes', [node('b', 'Beta')]);
    fixture.componentRef.setInput('connected', []);
    fixture.detectChanges();

    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollCalls: { el: Element; opts: unknown }[] = [];
    HTMLElement.prototype.scrollIntoView = function (
      this: HTMLElement,
      opts?: boolean | ScrollIntoViewOptions,
    ) {
      scrollCalls.push({ el: this, opts });
    };
    try {
      fixture.componentRef.setInput('nodes', [node('a', 'Alpha')]);
      fixture.componentRef.setInput('connected', connected);
      fixture.componentRef.setInput('restoreLinkFocus', {
        nodeId: 'n21',
        kind: 'session',
        visibleCount: 40,
        seq: 1,
      });
      fixture.detectChanges();
      await Promise.resolve();
      fixture.detectChanges();

      const restoredBtn = root.querySelector(
        'button[data-node-id="n21"][data-link-kind="session"]',
      ) as HTMLElement;
      expect(restoredBtn).toBeTruthy();
      expect(document.activeElement).toBe(restoredBtn);
      expect(scrollCalls).toContainEqual({
        el: restoredBtn,
        opts: { block: 'nearest', inline: 'nearest' },
      });
      expect(getComputedStyle(restoredBtn).fontSize).toBe('0.875rem');
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }

    const pinBtn = root.querySelector(
      '[data-testid="memory-entry-pin"]',
    ) as HTMLElement;
    const forgetBtn = root.querySelector(
      '[data-testid="memory-entry-forget"]',
    ) as HTMLElement;
    expect(getComputedStyle(pinBtn).fontSize).toBe('0.875rem');
    expect(getComputedStyle(forgetBtn).fontSize).toBe('0.875rem');

    const heading = root.querySelector(
      '#memory-inspector-heading',
    ) as HTMLElement;
    expect(heading.className).toContain('focus-visible:outline-ptah-focus');
    expect(heading.className).not.toContain('outline-none');
  });

  it('shows marker words and the group name of the selected memory', () => {
    const fixture = TestBed.createComponent(MemoryInspectorComponent);
    fixture.componentRef.setInput('nodes', [node()]);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const part = (name: string) =>
      root.querySelector(`[data-testid="memory-inspector-${name}"]`);
    expect(part('markers')).toBeNull();
    expect(part('group')).toBeNull();

    fixture.componentRef.setInput('markers', ['near-duplicate', 'old']);
    fixture.componentRef.setInput('groupName', 'Garden plans');
    fixture.detectChanges();
    expect(part('markers')?.textContent).toContain('Near duplicate');
    expect(part('markers')?.textContent).toContain('Not used for 90 days');
    expect(part('markers')?.textContent).toContain(
      'Among the loaded memories only.',
    );
    expect(part('group')?.textContent?.trim()).toBe('Garden plans');
    expect(root.textContent).not.toMatch(/contradict|conflict/i);
  });

  it('offers focus steps for one memory and disables them for more', () => {
    const fixture = TestBed.createComponent(MemoryInspectorComponent);
    fixture.componentRef.setInput('nodes', []);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const buttons = () => [
      ...root.querySelectorAll<HTMLButtonElement>('button[data-focus-steps]'),
    ];
    expect(buttons()).toHaveLength(0);

    fixture.componentRef.setInput('nodes', [node()]);
    fixture.componentRef.setInput('focusSteps', 2);
    fixture.detectChanges();
    expect(buttons().map((b) => b.textContent?.trim())).toEqual([
      'Off',
      '1',
      '2',
      '3',
    ]);
    expect(buttons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
      'true',
      'false',
    ]);
    expect(buttons()[1].getAttribute('aria-label')).toBe('Focus within 1 step');
    expect(root.textContent).toContain(
      'within 2 steps of the selected one. The others are dimmed.',
    );
    const steps: number[] = [];
    fixture.componentInstance.focusStepsChange.subscribe((n) => steps.push(n));
    buttons()[3].click();
    buttons()[0].click();
    expect(steps).toEqual([3, 0]);

    fixture.componentRef.setInput('nodes', [node('a'), node('b')]);
    fixture.detectChanges();
    expect(buttons()).toHaveLength(4);
    expect(buttons().every((b) => b.disabled)).toBe(true);
    expect(root.textContent).toContain('Select one memory to use focus.');
  });
});
