import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { FloatingUIService } from '@ptah-extension/ui';
import { GitBranch } from 'lucide-angular';
import type { CommandWorkNode } from '../model/command-center.store';
import { CommandCenterStore } from '../model/command-center.store';
import {
  COMMAND_OVERLAY_CLOSE_DELAY_MS,
  COMMAND_OVERLAY_OPEN_DELAY_MS,
  CommandOverlayComponent,
} from './command-overlay.component';

const nodes: CommandWorkNode[] = [
  {
    id: 'a',
    kind: 'root',
    parentId: null,
    label: 'Alpha',
    providerId: 'codex',
    state: 'running',
  },
  {
    id: 'b',
    kind: 'child',
    parentId: 'a',
    label: 'Beta',
    providerId: 'unknown',
    state: 'queued',
  },
];

describe('CommandOverlayComponent', () => {
  // The Jest transform strips external styles. Exercise the production rules.
  const css = readFileSync(join(__dirname, 'command-overlay.component.css'), 'utf8');
  const position = jest.fn().mockResolvedValue(undefined);
  const cleanup = jest.fn();

  function setup() {
    TestBed.configureTestingModule({
      imports: [CommandOverlayComponent],
      providers: [CommandCenterStore],
    });
    TestBed.overrideComponent(CommandOverlayComponent, {
      set: {
        styles: [css],
        providers: [
          { provide: FloatingUIService, useValue: { position, cleanup } },
        ],
      },
    });
    const fixture = TestBed.createComponent(CommandOverlayComponent);
    TestBed.inject(CommandCenterStore).setProjection('a', nodes, []);
    fixture.componentRef.setInput('projection', { nodes, edges: [] });
    fixture.componentRef.setInput('now', Date.now());
    fixture.detectChanges();
    const labels = fixture.nativeElement.querySelectorAll(
      '[data-node-id]',
    ) as NodeListOf<HTMLButtonElement>;
    return { fixture, labels, component: fixture.componentInstance };
  }

  function advance(ms: number): void {
    jest.advanceTimersByTime(ms);
  }

  beforeEach(() => {
    jest.useFakeTimers();
    position.mockClear();
    cleanup.mockClear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('hides plates without a placed scene label, including a previously placed plate', () => {
    const { fixture, labels } = setup();
    fixture.componentRef.setInput('visibleLabelIds', ['a', 'b']);
    fixture.detectChanges();
    expect(labels[1].style.visibility).toBe('');
    fixture.componentRef.setInput('visibleLabelIds', ['a']);
    fixture.detectChanges();
    expect(labels[0].style.visibility).toBe('');
    expect(labels[1].style.visibility).toBe('hidden');
  });

  it('clips unpositioned plates below the measured scene header', () => {
    const { fixture, labels } = setup();
    fixture.componentRef.setInput('reservedTop', 144);
    fixture.detectChanges();
    expect(labels[0].parentElement?.style.clipPath).toBe('inset(144px 0 0)');
    expect(labels[0].style.transform).toBe('');
  });

  it('shows a semantic context ring on the root plate only when verified', () => {
    const { fixture, labels } = setup();
    expect(
      fixture.nativeElement.querySelectorAll('ptah-context-ring'),
    ).toHaveLength(0);
    fixture.componentRef.setInput('rootContextPercent', 62);
    fixture.componentRef.setInput('rootContextTone', 'normal');
    fixture.detectChanges();
    expect(
      labels[0].querySelector('ptah-context-ring ptah-ring span')?.className,
    ).toContain('h-6');
    expect(
      labels[0]
        .querySelector('ptah-context-ring circle[pathLength]')
        ?.classList.contains('text-state-done'),
    ).toBe(true);
    expect(labels[0].textContent).toContain('Context 62%');
    expect(labels[0].getAttribute('aria-label')).toContain('Context 62%');
    expect(labels[1].querySelector('ptah-context-ring')).toBeNull();
    fixture.componentRef.setInput('rootContextPercent', 70);
    fixture.componentRef.setInput('rootContextTone', 'warning');
    fixture.detectChanges();
    expect(
      labels[0]
        .querySelector('ptah-context-ring circle[pathLength]')
        ?.classList.contains('text-state-need'),
    ).toBe(true);
    expect(labels[0].textContent).toContain('Context 70%');
    fixture.componentRef.setInput('rootContextPercent', null);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('ptah-context-ring')).toBeNull();
    expect(labels[0].textContent).toContain('Context unknown');
  });

  it('keeps state edges and selection visible and uses the shared detail body', () => {
    const { fixture, component, labels } = setup();
    expect(labels[0].classList.contains('border-l-state-run')).toBe(true);
    expect(labels[1].classList.contains('border-l-state-idle')).toBe(true);
    fixture.componentRef.setInput('selectedId', 'a');
    fixture.componentRef.setInput('projection', {
      nodes: [
        { ...nodes[0], task: '<b>Review</b>\nLater', updatedAt: 820_000 },
        { ...nodes[1], state: 'completed' },
      ],
      edges: [],
    });
    fixture.componentRef.setInput('now', 1_000_000);
    fixture.detectChanges();
    expect(labels[0].classList.contains('ring-warning')).toBe(true);
    expect(labels[0].classList.contains('outline')).toBe(true);
    component.pin('a');
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector(
      '#command-node-card',
    ) as HTMLElement;
    expect(card.querySelector('ptah-command-node-detail')).not.toBeNull();
    expect(card.textContent).toContain('<b>Review</b>');
    expect(card.querySelector('b')).toBeNull();
    expect(card.textContent).toContain('Updated 3m ago');
    expect(labels[0].getAttribute('aria-controls')).toBe('command-node-card');
  });

  it.each([true, false])(
    'a hidden priority plate emits focusWorkListRow with its id, with and without a pin (pinned=%s)',
    (pinned) => {
      const { fixture, component, labels } = setup();
      const focus = jest.fn();
      component.focusWorkListRow.subscribe(focus);
      fixture.componentRef.setInput('projection', {
        nodes: [nodes[0], { ...nodes[1], state: 'failed' }],
        edges: [],
      });
      fixture.componentRef.setInput('visibleLabelIds', ['a', 'b']);
      fixture.detectChanges();
      if (pinned) component.pin('b');
      fixture.detectChanges();
      jest.spyOn(labels[1], 'matches').mockReturnValue(false);
      labels[1].focus();
      fixture.componentRef.setInput('visibleLabelIds', ['a']);
      fixture.detectChanges();
      expect(component.pinnedNodeId()).toBeNull();
      expect(focus).toHaveBeenCalledTimes(1);
      expect(focus).toHaveBeenCalledWith('b');
    },
  );

  it.each([true, false])('unrelated focus emits nothing (pinned=%s)', (pinned) => {
    const { fixture, component, labels } = setup();
    const focus = jest.fn();
    component.focusWorkListRow.subscribe(focus);
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    try {
      fixture.componentRef.setInput('visibleLabelIds', ['a', 'b']);
      fixture.detectChanges();
      if (pinned) component.pin('b');
      fixture.detectChanges();
      labels[1].focus();
      outside.focus();
      fixture.componentRef.setInput('visibleLabelIds', ['a']);
      fixture.detectChanges();
      expect(component.pinnedNodeId()).toBeNull();
      expect(focus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('keeps focus across 13 to 14 nodes and hands off once on removal', () => {
    const { fixture, component, labels } = setup();
    const focus = jest.fn();
    component.focusWorkListRow.subscribe(focus);
    const project = (count: number) => {
      const extra = Array.from({ length: count - 2 }, (_, i) => ({
        ...nodes[1], id: String(i), label: String(i),
      }));
      fixture.componentRef.setInput('projection', { nodes: [...nodes, ...extra], edges: [] });
      fixture.detectChanges();
    };
    project(13);
    labels[1].focus();
    project(14);
    expect(document.activeElement).toBe(labels[1]);
    expect(focus).not.toHaveBeenCalled();
    fixture.componentRef.setInput('projection', { nodes: [nodes[0]], edges: [] });
    fixture.detectChanges();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith('b');
  });

  it('compact priority plate renders and its accessible name ends with the state and voice word', () => {
    const { fixture, labels } = setup();
    TestBed.inject(CommandCenterStore).setVoiceOutputState('speaking');
    fixture.componentRef.setInput('rootContextPercent', 62);
    fixture.detectChanges();
    expect(labels[0].querySelector('.plate-voice')?.textContent).toBe('speaking');
    expect(labels[0].getAttribute('aria-label')).toMatch(/running, speaking$/);
    fixture.componentRef.setInput('compactLabelIds', ['a']);
    fixture.detectChanges();
    expect(getComputedStyle(labels[0]).width).toBe('44px');
    expect(getComputedStyle(labels[0].querySelector('.plate-title') as HTMLElement).display).toBe('none');
    expect(labels[0].querySelector('.plate-context lucide-angular')).not.toBeNull();
    expect(labels[0].getAttribute('aria-label')).toBe('Alpha, Codex, Context 62%, running, speaking');
    expect(labels[1].classList.contains('plate-compact')).toBe(false);
    expect(labels[1].getAttribute('aria-label')).not.toContain('speaking');
  });

  it('measures full candidates rounded up and restores hidden and compact plates', () => {
    const { fixture, labels, component } = setup();
    fixture.componentRef.setInput('compactLabelIds', ['a']);
    fixture.detectChanges();
    labels[1].style.display = 'none';
    for (const plate of labels) {
      jest.spyOn(plate, 'getBoundingClientRect').mockImplementation(() => {
        const full = !plate.classList.contains('plate-compact') && plate.style.display !== 'none';
        return { width: full ? 130.1 : 44, height: full ? 47.2 : 44 } as DOMRect;
      });
    }
    expect(component.getOverlayLabels().map(({ width, height }) => [width, height]))
      .toEqual([[131, 48], [131, 48]]);
    expect(labels[0].classList.contains('plate-compact')).toBe(true);
    expect(labels[1].style.display).toBe('none');
  });

  it('keeps Implementation visible without canvas and shortens longer titles only visually', () => {
    const { fixture, labels } = setup();
    const longTitle = 'Implementation coordination';
    fixture.componentRef.setInput('projection', {
      nodes: [
        { ...nodes[0], label: 'Implementation' },
        { ...nodes[1], label: 'Implementation   coordination' },
      ],
      edges: [],
    });
    fixture.detectChanges();

    expect(labels[0].querySelector('.truncate')?.textContent).toBe('Implementation');
    expect(labels[1].querySelector('.truncate')?.textContent).toContain('…');
    expect(labels[1].textContent).not.toContain(longTitle);
    expect(labels[1].getAttribute('aria-label')).toContain(longTitle);
  });

  it('AC-T3 fits a stable chip beside truncated text and preserves the full normalized name', () => {
    const { fixture, labels } = setup();
    const pair = nodes.map((node, i) => ({
      ...node, kind: 'child', label: (i ? 'Cafe\u0301' : 'Café') + '   WWWWWWWWW123456',
    }));
    fixture.componentRef.setInput('projection', { nodes: pair, edges: [] });
    fixture.detectChanges();
    const names = Array.from(labels, (plate) => {
      const row = plate.querySelector('.plate-label') as HTMLElement;
      const title = row.querySelector('.truncate') as HTMLElement;
      const chip = row.querySelector('.plate-chip') as HTMLElement;
      expect(getComputedStyle(row).maxWidth).toBe('104px');
      expect(getComputedStyle(chip).maxWidth).toBe('72px');
      expect(chip.textContent?.length).toBeLessThanOrEqual(10);
      expect(title.classList.contains('min-w-0')).toBe(true);
      for (const element of [title, row]) {
        if (element.clientWidth) expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
      }
      expect(plate.getAttribute('aria-label')).toContain(`Café WWWWWWWWW123456 (${chip.textContent})`);
      return row.textContent;
    });
    expect(new Set(names).size).toBe(2);
    fixture.componentRef.setInput('projection', { nodes: pair.reverse(), edges: [] });
    fixture.detectChanges();
    expect(Array.from(labels, (plate) => plate.querySelector('.plate-label')?.textContent)).toEqual(names);
  });

  it('emits plate hover and only focus-visible IDs, clearing both on departure', () => {
    const { component, labels } = setup();
    const hover = jest.fn();
    const focus = jest.fn();
    component.plateHover.subscribe(hover);
    component.plateFocus.subscribe(focus);
    labels[1].dispatchEvent(new Event('pointerenter'));
    labels[1].dispatchEvent(new Event('pointerleave'));
    expect(hover.mock.calls).toEqual([['b'], [null]]);
    const matches = jest.spyOn(labels[1], 'matches').mockReturnValue(false);
    labels[1].focus();
    expect(focus).not.toHaveBeenCalledWith('b');
    labels[1].blur();
    matches.mockReturnValue(true);
    labels[1].focus();
    expect(matches).toHaveBeenCalledWith(':focus-visible');
    expect(focus).toHaveBeenLastCalledWith('b');
    labels[1].blur();
    expect(focus).toHaveBeenLastCalledWith(null);
  });

  it('retains the pin over the interactive card and same selection, then clears it on a neighbour click', () => {
    const { fixture, component, labels } = setup();
    labels[0].click();
    fixture.componentRef.setInput('selectedId', 'a');
    fixture.detectChanges();
    labels[0].dispatchEvent(new Event('pointerleave'));
    const card = fixture.nativeElement.querySelector('#command-node-card') as HTMLElement;
    expect(card.classList.contains('pointer-events-auto')).toBe(true);
    card.dispatchEvent(new Event('pointerenter'));
    card.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    component.selectFromCanvas('a');
    advance(COMMAND_OVERLAY_CLOSE_DELAY_MS);
    expect(component.pinnedNodeId()).toBe('a');
    expect(labels[0].getAttribute('aria-expanded')).toBe('true');
    component.selectFromCanvas('b');
    expect(component.pinnedNodeId()).toBeNull();
    expect(component.activeNodeId()).toBeNull();
    fixture.componentRef.setInput('selectedId', TestBed.inject(CommandCenterStore).selectedId());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#command-node-card')).toBeNull();
    expect(labels[0].getAttribute('aria-expanded')).toBe('false');
    expect(labels[0].getAttribute('aria-pressed')).toBe('false');
    expect(labels[1].getAttribute('aria-expanded')).toBe('false');
    expect(labels[1].getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps a pin whose plate was never laid out', () => {
    const { fixture, component } = setup();
    const focus = jest.fn();
    component.focusWorkListRow.subscribe(focus);
    fixture.componentRef.setInput('visibleLabelIds', ['a']);
    fixture.detectChanges();
    component.pin('b');
    fixture.detectChanges();
    expect(component.pinnedNodeId()).toBe('b');
    expect(focus).not.toHaveBeenCalled();
  });

  it('uses the base-content focus ring on scene labels', () => {
    const { labels } = setup();
    expect(labels[0].className).toContain('focus-visible:outline-base-content');
  });

  it('opens at 150 ms and cancels an early leave', () => {
    const { component, fixture } = setup();
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS - 1);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('#command-node-card'),
    ).toBeNull();
    advance(1);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('#command-node-card'),
    ).not.toBeNull();
    component.onLabelEnter('b');
    component.onLabelLeave('b');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    expect(component.activeNodeId()).toBe('a');
  });

  it('keeps a dense moved or hidden label open while the scene hover stays on its node', () => {
    const { component, fixture, labels } = setup();
    fixture.componentRef.setInput('hoveredNodeId', 'a');
    fixture.detectChanges();
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('#command-node-card');
    labels[0].style.transform = 'translate3d(200px,20px,0)';
    labels[0].style.display = 'none';
    component.onLabelLeave('a');
    advance(COMMAND_OVERLAY_CLOSE_DELAY_MS + 1);
    fixture.detectChanges();
    expect(component.activeNodeId()).toBe('a');
    expect(fixture.nativeElement.querySelector('#command-node-card')).toBe(
      card,
    );
  });

  it('closes after 200 ms and cancels closing on trigger re-entry', () => {
    const { component, fixture } = setup();
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    component.onLabelLeave('a');
    advance(COMMAND_OVERLAY_CLOSE_DELAY_MS - 1);
    expect(component.activeNodeId()).toBe('a');
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_CLOSE_DELAY_MS);
    expect(component.activeNodeId()).toBe('a');
    component.onLabelLeave('a');
    advance(COMMAND_OVERLAY_CLOSE_DELAY_MS);
    expect(component.activeNodeId()).toBeNull();
  });

  it('leaves only plates interactive during hover and lets the neighbor pin', () => {
    const { fixture, component, labels } = setup();
    labels[0].dispatchEvent(new Event('pointerenter'));
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const card = host.querySelector('[role="tooltip"]');
    expect(card?.classList.contains('pointer-events-none')).toBe(true);
    expect(host.querySelectorAll('.fixed')).toHaveLength(1);
    expect(Array.from(host.querySelectorAll('.pointer-events-auto'))).toEqual(
      Array.from(labels),
    );
    labels[1].dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    fixture.detectChanges();
    expect(host.querySelector('#command-node-card')).toBeNull();
    labels[1].click();
    fixture.detectChanges();
    expect(component.pinnedNodeId()).toBe('b');
    expect(TestBed.inject(CommandCenterStore).selectedId()).toBe('b');
  });

  it('suppresses pointerdown previews through focus until the pointer leaves', () => {
    const { component, labels } = setup();
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS - 1);
    labels[0].dispatchEvent(new MouseEvent('pointerdown'));
    labels[0].focus();
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    expect(component.activeNodeId()).toBeNull();
    component.onLabelLeave('a');
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    expect(component.activeNodeId()).toBe('a');
    document.body.dispatchEvent(new Event('pointerdown'));
    expect(component.activeNodeId()).toBeNull();
  });

  it.each([false, true])(
    'reuses the preview on click (already positioned: %s)',
    async (placed) => {
      const { fixture, labels, component } = setup();
      component.onLabelEnter('a');
      advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
      fixture.detectChanges();
      const card = fixture.nativeElement.querySelector(
        '#command-node-card',
      ) as HTMLElement;
      if (placed) await jest.advanceTimersByTimeAsync(32);
      labels[0].dispatchEvent(new MouseEvent('pointerdown', { button: 0 }));
      fixture.detectChanges();
      labels[0].click();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('#command-node-card')).toBe(
        card,
      );
      expect(card.getAttribute('role')).toBe('region');
      expect(card.classList.contains('invisible')).toBe(true);
      expect(card.style.visibility).toBe(placed ? 'visible' : '');
      await jest.advanceTimersByTimeAsync(32);
      expect(card.style.visibility).toBe('visible');
    },
  );

  it('hides a fresh pin until placement', async () => {
    const { fixture, labels } = setup();
    labels[0].click();
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector(
      '#command-node-card',
    ) as HTMLElement;
    expect(card.classList.contains('invisible')).toBe(true);
    expect(card.style.visibility).toBe('');
    await jest.advanceTimersByTimeAsync(32);
    expect(card.style.visibility).toBe('visible');
  });

  it.each([
    { button: 2, isPrimary: true },
    { button: 1, isPrimary: true },
    { button: 0, isPrimary: false },
  ])(
    'ignores pointerdown with button $button and isPrimary $isPrimary',
    ({ button, isPrimary }) => {
      const { component, labels } = setup();
      const down = new MouseEvent('pointerdown', { button });
      Object.defineProperty(down, 'isPrimary', { value: isPrimary });
      labels[0].dispatchEvent(down);
      labels[0].focus();
      advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
      expect(component.activeNodeId()).toBe('a');
    },
  );

  it.each([
    { isComposing: true, keyCode: 0, prevented: false },
    { isComposing: false, keyCode: 229, prevented: false },
    { isComposing: false, keyCode: 0, prevented: true },
  ])('ignores guarded Escape %j', ({ isComposing, keyCode, prevented }) => {
    const { component } = setup();
    component.pin('a');
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
      isComposing,
      keyCode,
    });
    if (prevented) escape.preventDefault();
    const prevent = jest.spyOn(escape, 'preventDefault');
    document.dispatchEvent(escape);
    expect(prevent).not.toHaveBeenCalled();
    expect(component.pinnedNodeId()).toBe('a');
  });

  it('consumes Escape only while there is something to dismiss', () => {
    const { component } = setup();
    const add = jest.spyOn(document, 'addEventListener');
    component.onLabelEnter('a');
    const handler = add.mock.calls.find(([type]) => type === 'keydown')?.[1];
    add.mockRestore();
    const pending = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    });
    document.dispatchEvent(pending);
    expect(pending.defaultPrevented).toBe(true);
    const idle = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    });
    // Replay the captured listener to exercise the idle guard even after teardown.
    if (typeof handler !== 'function')
      throw new Error('Missing Escape handler');
    handler(idle);
    expect(idle.defaultPrevented).toBe(false);
  });

  it('leaves Escape in a text field to the field while only a preview is open', () => {
    const { component } = setup();
    component.onLabelEnter('a');
    const field = document.createElement('textarea');
    document.body.appendChild(field);
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
      bubbles: true,
    });
    field.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    field.remove();
  });

  it('describes a focused plate and supports Enter and Escape from the plate', () => {
    const { fixture, labels, component } = setup();
    labels[0].focus();
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    expect(labels[0].getAttribute('aria-describedby')).toBe(
      'command-node-card',
    );
    expect(
      fixture.nativeElement.querySelector('[role="tooltip"]'),
    ).not.toBeNull();
    labels[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    fixture.detectChanges();
    expect(component.pinnedNodeId()).toBe('a');
    labels[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(document.activeElement).toBe(labels[0]);
    expect(component.activeNodeId()).toBeNull();
  });

  it('handles Escape outside both previews and pins without moving outside focus', () => {
    const { fixture, component } = setup();
    const outside = document.body.appendChild(document.createElement('button'));
    try {
      outside.focus();
      component.onLabelEnter('a');
      advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
      fixture.detectChanges();
      expect(component.activeNodeId()).toBe('a');
      outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(component.activeNodeId()).toBeNull();
      component.pin('b');
      fixture.detectChanges();
      outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(component.pinnedNodeId()).toBeNull();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('keeps details interactive, allows re-pinning and dismisses on background pointerdown', () => {
    const { fixture, labels, component } = setup();
    labels[0].click();
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('[role="region"]');
    expect(card.classList.contains('pointer-events-auto')).toBe(true);
    expect(card.getAttribute('aria-label')).toBe('Alpha details');
    const close = card.querySelector('[aria-label="Close node details"]');
    close.dispatchEvent(new Event('pointerdown'));
    expect(component.pinnedNodeId()).toBe('a');
    close.focus();
    close.click();
    fixture.detectChanges();
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    expect(component.activeNodeId()).toBeNull();
    expect(document.activeElement).toBe(labels[0]);
    labels[0].click();
    labels[1].dispatchEvent(new MouseEvent('pointerdown'));
    expect(component.pinnedNodeId()).toBe('a');
    labels[1].click();
    fixture.detectChanges();
    expect(component.pinnedNodeId()).toBe('b');
    fixture.nativeElement.dispatchEvent(new Event('pointerdown'));
    expect(component.pinnedNodeId()).toBeNull();
  });

  it('pins by click and Enter, survives hover leave, and unpins on close, Escape, selection, and destroy', () => {
    const { component, fixture, labels } = setup();
    labels[0].click();
    fixture.detectChanges();
    component.onLabelLeave('a');
    advance(COMMAND_OVERLAY_CLOSE_DELAY_MS + 1);
    expect(component.pinnedNodeId()).toBe('a');
    fixture.nativeElement
      .querySelector('[aria-label="Close node details"]')
      .click();
    fixture.detectChanges();
    labels[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    fixture.detectChanges();
    const close = fixture.nativeElement.querySelector(
      '[aria-label="Close node details"]',
    ) as HTMLButtonElement;
    close.focus();
    close.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(component.pinnedNodeId()).toBeNull();
    expect(document.activeElement).toBe(labels[0]);
    component.pin('a');
    TestBed.inject(CommandCenterStore).select('b');
    fixture.detectChanges();
    expect(component.pinnedNodeId()).toBeNull();
    component.pin('b');
    fixture.destroy();
    expect(cleanup).toHaveBeenCalled();
  });

  it('selects from a plate by click, Enter and Space through the page store', () => {
    const { fixture, labels } = setup();
    const store = TestBed.inject(CommandCenterStore);
    labels[0].click();
    expect(store.selectedId()).toBe('a');
    labels[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(store.selectedId()).toBe('b');
    labels[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true }),
    );
    expect(store.selectedId()).toBe('a');
    fixture.componentRef.setInput('selectedId', 'a');
    fixture.detectChanges();
    expect(labels[0].getAttribute('aria-pressed')).toBe('true');
    expect(labels[0].classList.contains('border-warning')).toBe(true);
  });

  it('shows the root role and the child provider fallback at full opacity', () => {
    const { component, fixture, labels } = setup();
    expect(labels[0].textContent).toMatch(/Codex\s*·\s*running/);
    expect(labels[0].textContent).toContain('HEAD OF ENGINEERING');
    expect(labels[1].textContent).toMatch(/Provider unknown\s*·\s*queued/);
    expect(labels[1].textContent).toContain('queued');
    expect(
      labels[1].querySelector('lucide-angular.plate-child-icon'),
    ).not.toBeNull();
    expect(component.kindIcon(nodes[1])).toBe(GitBranch);
    expect(labels[1].classList.contains('plate-child')).toBe(true);
    expect(
      labels[1].querySelector('.plate-meta')?.classList.contains('opacity-50'),
    ).toBe(false);
    component.pin('b');
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector(
      '#command-node-card',
    ) as HTMLElement;
    expect(card.textContent).not.toContain('Provider: Unknown');
  });

  it('shows the exact unknown child wording and preserves a raw provider id', () => {
    const { fixture, labels } = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [
        nodes[0],
        {
          ...nodes[1],
          label: 'Child session',
          providerId: null,
          state: 'unknown',
        },
      ],
      edges: [],
    });
    fixture.detectChanges();
    expect(labels[1].getAttribute('aria-label')).toBe(
      'Child session, Provider unknown, unknown',
    );
    expect(labels[1].querySelector('.truncate')?.textContent).toContain(
      'Child session',
    );
    expect(
      labels[1]
        .querySelector('.plate-meta')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toContain('Provider unknown · unknown');
    expect(labels[1].querySelector('ptah-monogram-tile')).not.toBeNull();
    fixture.componentRef.setInput('projection', {
      nodes: [
        nodes[0],
        { ...nodes[1], providerId: 'vendor-x', state: 'running' },
      ],
      edges: [],
    });
    fixture.detectChanges();
    expect(labels[1].textContent).toMatch(/vendor-x\s*·\s*running/);
    expect(labels[1].textContent).not.toContain('Vendor X');
  });

  it('uses one card, replaces its node, and exposes fallback focus for a hidden trigger', () => {
    const { component, fixture, labels } = setup();
    const fallback = jest.fn();
    component.focusWorkListRow.subscribe(fallback);
    component.pin('a');
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('#command-node-card');
    component.pin('b');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelectorAll('#command-node-card'),
    ).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('#command-node-card')).toBe(
      card,
    );
    expect(card.textContent).toContain('Beta');
    // The reused card stays hidden until the positioner places it for node b.
    expect(card.style.visibility).toBe('hidden');
    labels[1].style.display = 'none';
    (card.querySelector('button') as HTMLButtonElement).focus();
    component.closePinned();
    expect(fallback).toHaveBeenCalledWith('b');
  });

  it('passes edge middleware and coalesces two anchor moves into one frame', async () => {
    const { component, fixture, labels } = setup();
    const rect = jest
      .spyOn(labels[0], 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(1000, 800, 44, 44));
    component.pin('a');
    fixture.detectChanges();
    advance(16);
    expect(position).toHaveBeenCalledWith(labels[0], expect.any(HTMLElement), {
      offset: 8,
      flip: true,
      shift: true,
    });
    const count = position.mock.calls.length;
    rect.mockReturnValue(new DOMRect(980, 790, 44, 44));
    labels[0].style.transform = 'translate3d(300px,20px,0)';
    labels[0].style.transform = 'translate3d(320px,30px,0)';
    await jest.advanceTimersByTimeAsync(32);
    expect(position.mock.calls.length).toBe(count + 1);
  });

  it('moves the hover card away from a neighboring plate', async () => {
    const { component, fixture, labels } = setup();
    jest
      .spyOn(labels[0], 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(100, 100, 44, 44));
    jest
      .spyOn(labels[1], 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(100, 145, 150, 60));
    position.mockImplementationOnce(
      (_anchor: HTMLElement, card: HTMLElement) => {
        card.style.left = '100px';
        card.style.top = '145px';
        return Promise.resolve();
      },
    );
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector(
      '#command-node-card',
    ) as HTMLElement;
    jest
      .spyOn(card, 'getBoundingClientRect')
      .mockImplementation(
        () =>
          new DOMRect(
            Number.parseFloat(card.style.left) || 100,
            Number.parseFloat(card.style.top) || 145,
            256,
            100,
          ),
      );
    await jest.advanceTimersByTimeAsync(16);
    expect(card.style.top).toBe('8px');
    // A subsequent FloatingUI auto-update can put the card back over the plate.
    card.style.top = '145px';
    await jest.advanceTimersByTimeAsync(16);
    expect(card.style.top).toBe('8px');
    expect(card.style.visibility).toBe('visible');
  });

  it('reveals a crowded preview on pin at the least obstructed corner', async () => {
    const { fixture, labels, component } = setup();
    jest
      .spyOn(labels[0], 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(300, 300, 44, 44));
    jest
      .spyOn(labels[1], 'getBoundingClientRect')
      .mockReturnValue(
        new DOMRect(0, 0, window.innerWidth - 80, window.innerHeight - 60),
      );
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector(
      '#command-node-card',
    ) as HTMLElement;
    jest
      .spyOn(card, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(300, 350, 256, 100));
    await jest.advanceTimersByTimeAsync(32);
    expect(card.style.visibility).toBe('hidden');
    labels[0].click();
    fixture.detectChanges();
    await jest.advanceTimersByTimeAsync(32);
    expect(card.style.visibility).toBe('visible');
    expect(card.style.left).toBe(`${window.innerWidth - 256 - 8}px`);
    expect(card.style.top).toBe(`${window.innerHeight - 100 - 8}px`);
  });

  it('removes card motion classes when reduced motion is set', () => {
    const { component, fixture } = setup();
    fixture.componentRef.setInput('reducedMotion', true);
    component.pin('a');
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector(
      '#command-node-card',
    ) as HTMLElement;
    expect(card.classList.contains('transition-opacity')).toBe(false);
    expect(card.getAttribute('role')).toBe('region');
    expect(
      fixture.nativeElement.querySelector(
        '.plate-context lucide-angular.animate-spin',
      ),
    ).toBeNull();
  });

  it('releases a pin when its node leaves the projection', () => {
    const { component, fixture } = setup();
    component.pin('b');
    fixture.detectChanges();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0]],
      edges: [],
    });
    fixture.detectChanges();
    expect(component.pinnedNodeId()).toBeNull();
    expect(component.activeNodeId()).toBeNull();
    expect(cleanup).toHaveBeenCalled();
  });

  it('closes a hover preview with Escape until its hover ends', () => {
    const { component, fixture, labels } = setup();
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    expect(component.activeNodeId()).toBe('a');
    labels[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    expect(component.activeNodeId()).toBeNull();
    component.onLabelLeave('a');
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    expect(component.activeNodeId()).toBe('a');
  });

  it('cancels a pending hover preview when Escape is pressed during the open delay', () => {
    const { component, fixture, labels } = setup();
    component.onLabelEnter('a');
    labels[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    fixture.detectChanges();
    expect(component.activeNodeId()).toBeNull();
    component.onLabelLeave('a');
    component.onLabelEnter('a');
    advance(COMMAND_OVERLAY_OPEN_DELAY_MS);
    expect(component.activeNodeId()).toBe('a');
  });

  it('keeps the provider mark outside the truncated label', () => {
    const { fixture, labels } = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], { ...nodes[1], providerId: 'codex' }],
      edges: [],
    });
    fixture.detectChanges();
    const mark = labels[1].querySelector('ptah-provider-mark');
    const label = labels[1].querySelector('.truncate');
    expect(mark).not.toBeNull();
    expect(label?.textContent).toContain('Beta');
    expect(label?.contains(mark)).toBe(false);
    expect(label?.classList.contains('min-w-0')).toBe(true);
    expect(labels[0].querySelector('ptah-provider-mark')).toBeNull();
  });

  it('links an expanded plate to its pinned card', () => {
    const { component, fixture, labels } = setup();
    component.pin('a');
    fixture.detectChanges();
    expect(labels[0].getAttribute('aria-expanded')).toBe('true');
    expect(labels[0].getAttribute('aria-controls')).toBe('command-node-card');
    expect(
      fixture.nativeElement.querySelector('#command-node-card'),
    ).not.toBeNull();
  });
});
