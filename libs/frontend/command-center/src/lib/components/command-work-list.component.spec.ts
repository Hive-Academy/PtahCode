import { TestBed } from '@angular/core/testing';
import type { CommandWorkNode } from '../model/command-center.store';
import { stateLabel } from './command-state-icon';
import { CommandWorkListComponent } from './command-work-list.component';

const nodes: CommandWorkNode[] = Array.from({ length: 30 }, (_, index) => ({
  id: `node:${index}`,
  kind: index ? 'child' : 'root',
  parentId: index ? 'node:0' : null,
  label: `Work ${index}`,
  providerId: index === 29 ? 'unlisted-provider' : 'codex',
  state: index === 29 ? 'unknown' : 'queued',
}));

describe('CommandWorkListComponent', () => {
  function setup() {
    TestBed.configureTestingModule({ imports: [CommandWorkListComponent] });
    const fixture = TestBed.createComponent(CommandWorkListComponent);
    fixture.componentRef.setInput('projection', { nodes, edges: [] });
    fixture.componentRef.setInput('now', Date.now());
    fixture.detectChanges();
    return fixture;
  }

  it('lists 29 delegated nodes with identity, compact state and an end icon', () => {
    const fixture = setup();
    expect(fixture.nativeElement.querySelectorAll('li').length).toBe(29);
    expect(fixture.nativeElement.querySelector('h2').textContent).toContain('Delegated work');
    expect(
      fixture.nativeElement.querySelector('[data-test="work-count"]').textContent.trim(),
    ).toBe('29');
    expect(fixture.nativeElement.textContent).not.toContain('Work 0');
    expect(fixture.nativeElement.textContent).toContain('Work 29');
    expect(fixture.nativeElement.textContent).toMatch(
      /Unlisted Provider · Unknown/,
    );
    expect(fixture.nativeElement.textContent).not.toContain('Provider:');
    expect(
      fixture.nativeElement.querySelectorAll(
        'li [ptahListRow] [data-test="work-state-icon"]',
      ),
    ).toHaveLength(29);
  });

  it('shows clock-driven freshness, scene overflow counts and the selected bar', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], { ...nodes[1], updatedAt: 820_000 }],
      edges: [],
    });
    fixture.componentRef.setInput('now', 1_000_000);
    fixture.componentRef.setInput('overflowCompleted', 2);
    fixture.componentRef.setInput('overflowOther', 3);
    fixture.componentRef.setInput('selectedId', nodes[1].id);
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector(
      'li [ptahListRow]',
    ) as HTMLElement;
    expect(row.textContent).toContain('Codex · Queued · 3m ago');
    // The shared row draws the selected bar (gold inline-start border) and tint.
    expect(row.getAttribute('aria-current')).toBe('page');
    expect(row.className).toContain('border-l-[var(--ptah-gold)]');
    expect(row.className).toContain('bg-[var(--surface-2)]');
    expect(row.className).not.toMatch(/ring-|outline-warning/);
    expect(fixture.nativeElement.textContent).toMatch(
      /Off canvas:\s*2 completed\s*·\s*3 other/,
    );
    fixture.componentRef.setInput('now', 1_060_000);
    fixture.detectChanges();
    expect(row.textContent).toContain('4m ago');
  });

  it('omits invalid freshness and zero overflow', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], { ...nodes[1], updatedAt: Number.NaN }],
      edges: [],
    });
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('li [ptahListRow]') as HTMLElement;
    expect(row.textContent).toContain('Codex · Queued');
    expect(row.textContent).not.toContain('ago');
    expect(fixture.nativeElement.textContent).not.toContain('Off canvas');
  });

  it('selects using arrow keys and Enter', () => {
    const fixture = setup();
    const selection = jest.fn();
    fixture.componentInstance.selection.subscribe(selection);
    const buttons = fixture.nativeElement.querySelectorAll(
      'ul [role="button"]',
    ) as NodeListOf<HTMLElement>;
    buttons[0].focus();
    buttons[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    expect(document.activeElement).toBe(buttons[1]);
    buttons[1].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(selection).toHaveBeenCalledWith('node:2');
    buttons[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true }),
    );
    expect(selection).toHaveBeenLastCalledWith('node:1');
  });

  it('focuses a delegated row from its full projection index', () => {
    const fixture = setup();
    fixture.componentInstance.focusRow(2);
    const buttons = fixture.nativeElement.querySelectorAll(
      'ul [role="button"]',
    ) as NodeListOf<HTMLElement>;
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons[1].className).toContain('focus-visible:outline');
  });

  it('announces a changed state through the one polite live region', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: nodes.map((node) =>
        node.id === 'node:1' ? { ...node, state: 'running' as const } : node,
      ),
      edges: [],
    });
    fixture.detectChanges();
    const live = fixture.nativeElement.querySelectorAll(
      '[aria-live="polite"]',
    ) as NodeListOf<HTMLElement>;
    expect(live.length).toBe(1);
    expect(live[0].textContent).toContain('Work 1: running');
  });

  it('renders an unknown provider with a monogram tile', () => {
    const fixture = setup();
    expect(fixture.componentInstance.knownProvider('pi')).toBe(true);
    expect(fixture.componentInstance.knownProvider('ptah-cli')).toBe(true);
    expect(
      fixture.nativeElement.querySelectorAll('ptah-monogram-tile').length,
    ).toBe(1);
  });

  it('keeps a row keyboard reachable after the projection shrinks', () => {
    const fixture = setup();
    fixture.componentInstance.activeId.set('node:29');
    fixture.componentRef.setInput('projection', {
      nodes: nodes.slice(0, 3),
      edges: [],
    });
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll(
      'ul [role="button"]',
    ) as NodeListOf<HTMLElement>;
    expect(buttons.length).toBe(2);
    expect(buttons[0].getAttribute('tabindex')).toBe('0');
    buttons[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
    );
    fixture.detectChanges();
    expect(buttons[1].getAttribute('tabindex')).toBe('0');
  });

  it('keeps the active node as the tab stop when projection rows reorder', () => {
    const fixture = setup();
    fixture.componentInstance.focusRow(2);
    fixture.detectChanges();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], nodes[2], nodes[1], ...nodes.slice(3)],
      edges: [],
    });
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('ul [role="button"]') as NodeListOf<HTMLElement>;
    expect(buttons[0].textContent).toContain('Work 2');
    expect(buttons[0].getAttribute('tabindex')).toBe('0');
    expect(buttons[1].getAttribute('tabindex')).toBe('-1');
    fixture.componentInstance.focusRow(2);
    expect(document.activeElement).toBe(buttons[1]);
  });

  it('shows the prototype empty state for a root-only projection', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: nodes.slice(0, 1),
      edges: [],
    });
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-test="work-count"]').textContent.trim(),
    ).toBe('0');
    expect(fixture.nativeElement.textContent).toContain(
      'No delegated work yet.',
    );
    expect(fixture.nativeElement.textContent).toContain(
      'review the release plan',
    );
    // One empty-state pattern across the rail tabs (DQ-02).
    const empty = fixture.nativeElement.querySelector('[data-test="work-empty"]') as HTMLElement;
    expect(empty.querySelector('ptah-state-panel')).not.toBeNull();
    expect(empty.querySelector('ptah-state-panel [data-density="compact"] [data-testid="state-panel-icon"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('ul')).toBeNull();
    // The count is the shared count badge (DQ-04).
    const count = fixture.nativeElement.querySelector('[data-test="work-count"]') as HTMLElement;
    expect(count.hasAttribute('data-ptah-badge')).toBe(true);
    expect(count.hasAttribute('data-count')).toBe(true);
  });

  it('omits an unknown provider from secondary text', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], { ...nodes[1], providerId: null, state: 'completed' }],
      edges: [],
    });
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector(
      'li [ptahListRow]',
    ) as HTMLElement;
    expect(row.textContent).toContain('Completed');
    expect(row.querySelector('[data-test="work-state-icon"]')).not.toBeNull();
    expect(row.textContent).not.toContain('Unknown');
  });

  it('shows each state word with its own icon', () => {
    const fixture = setup();
    const states = [
      'completed',
      'failed',
      'cancelled',
      'awaiting input',
      'running',
      'starting',
      'queued',
      'idle',
      'unknown',
    ] as const;
    const icons = new Map<string, string>();
    for (const state of states) {
      fixture.componentRef.setInput('projection', {
        nodes: [nodes[0], { ...nodes[1], state }],
        edges: [],
      });
      fixture.detectChanges();
      const row = fixture.nativeElement.querySelector(
        'li [ptahListRow]',
      ) as HTMLElement;
      expect(row.textContent).toContain(stateLabel(state));
      expect(row.className).not.toContain('border-l-state-');
      const icon = row.querySelector(
        '[data-test="work-state-icon"] svg',
      ) as SVGElement;
      expect(icon).not.toBeNull();
      expect(
        icon.getAttribute('aria-hidden') ??
          icon.parentElement?.getAttribute('aria-hidden'),
      ).toBe('true');
      icons.set(state, icon.innerHTML);
    }
    expect(
      new Set(
        [
          'completed',
          'failed',
          'cancelled',
          'awaiting input',
          'running',
          'queued',
        ].map((state) => icons.get(state)),
      ).size,
    ).toBe(6);
    expect(icons.get('starting')).toBe(icons.get('running'));
    expect(icons.get('idle')).toBe(icons.get('queued'));
    expect(icons.get('unknown')).toBe(icons.get('queued'));
  });

  it('stops the running icon spin in reduced motion', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], { ...nodes[1], state: 'running' }],
      edges: [],
    });
    fixture.detectChanges();
    const icon = fixture.nativeElement.querySelector(
      '[data-test="work-state-icon"]',
    ) as HTMLElement;
    expect(icon.classList.contains('animate-spin')).toBe(true);
    fixture.componentRef.setInput('reducedMotion', true);
    fixture.detectChanges();
    expect(icon.classList.contains('animate-spin')).toBe(false);
  });

  it('nests child-owned work and grandchildren while preserving projection-index focus', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [
        nodes[0],
        { ...nodes[1], id: 'child:one', kind: 'child', parentId: nodes[0].id },
        { ...nodes[2], id: 'child:two', kind: 'child', parentId: nodes[0].id },
        { ...nodes[3], id: 'lane:one', kind: 'agent', parentId: 'child:one' },
        { ...nodes[4], id: 'grandchild', kind: 'agent', parentId: 'lane:one' },
      ],
      edges: [],
    });
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('ul [role="button"]') as NodeListOf<HTMLElement>;
    expect(Array.from(buttons, (button) => button.textContent?.trim())).toEqual([
      expect.stringContaining('Work 1'),
      expect.stringContaining('Work 3'),
      expect.stringContaining('Work 4'),
      expect.stringContaining('Work 2'),
    ]);
    expect(buttons[0].style.paddingInlineStart).toBe('12px');
    expect(buttons[1].style.paddingInlineStart).toBe('24px');
    expect(buttons[2].style.paddingInlineStart).toBe('36px');
    fixture.componentInstance.focusRow(2);
    expect(document.activeElement).toBe(buttons[3]);
  });

  it('promotes an orphaned node to a top-level row', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], { ...nodes[1], parentId: 'missing-parent' }],
      edges: [],
    });
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('ul [role="button"]') as NodeListOf<HTMLElement>;
    expect(buttons).toHaveLength(1);
    expect(buttons[0].style.paddingInlineStart).toBe('12px');
  });

  it('renders both sides of a mutual parent cycle exactly once', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [
        nodes[0],
        { ...nodes[1], parentId: nodes[2].id },
        { ...nodes[2], parentId: nodes[1].id },
      ],
      edges: [],
    });
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('ul [role="button"]') as NodeListOf<HTMLElement>;
    expect(buttons).toHaveLength(2);
    expect(Array.from(buttons, (button) => button.textContent?.trim())).toEqual([
      expect.stringContaining('Work 1'),
      expect.stringContaining('Work 2'),
    ]);
  });

  it('caps a deep descendant chain at three indentation levels', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], ...nodes.slice(1, 6).map((node, index) => ({
        ...node,
        parentId: index === 0 ? nodes[0].id : nodes[index].id,
      }))],
      edges: [],
    });
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('ul [role="button"]') as NodeListOf<HTMLElement>;
    expect(Array.from(buttons, (button) => button.style.paddingInlineStart)).toEqual([
      '12px', '24px', '36px', '48px', '48px',
    ]);
  });

  it('shows the child kind glyph and full-opacity unknown child text', () => {
    const fixture = setup();
    fixture.componentRef.setInput('projection', {
      nodes: [nodes[0], { ...nodes[1], kind: 'child', label: 'Child session', providerId: null, state: 'unknown' }],
      edges: [],
    });
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('ul [role="button"]') as HTMLElement;
    expect(row.querySelector('[data-test="child-kind-icon"] svg')).not.toBeNull();
    expect(row.textContent).toContain('Child session');
    expect(row.textContent).toContain('Unknown');
    expect(row.className).not.toMatch(/(^|\s)opacity-/);
  });

  it('wraps the flat keyboard index in both directions', () => {
    const fixture = setup();
    const buttons = fixture.nativeElement.querySelectorAll('ul [role="button"]') as NodeListOf<HTMLElement>;
    buttons[0].focus();
    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement).toBe(buttons[28]);
    buttons[28].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(buttons[0]);
  });

  it('renders one flat list with no frame, own scroller, fade or scroll cue', () => {
    const fixture = setup();
    const host = fixture.nativeElement as HTMLElement;
    const section = host.querySelector('section') as HTMLElement;
    const list = host.querySelector('ul') as HTMLUListElement;
    expect(section.getAttribute('aria-label')).toBe('Delegated work');
    expect(host.querySelectorAll('ul')).toHaveLength(1);
    expect(list.parentElement).toBe(section);
    expect(section.querySelector('ptah-section-header h2')?.textContent).toContain('Delegated work');
    for (const el of [section, list]) {
      expect(el.className).not.toMatch(
        /(^|\s)(border|rounded-xl|bg-base-200|overflow-y-auto|overflow-auto)(\s|$)/,
      );
    }
    expect(host.querySelector('[data-test="work-list-fade"]')).toBeNull();
    expect(host.querySelector('[data-test="work-list-scroll-cue"]')).toBeNull();
    expect(host.textContent).not.toContain('Scroll list');
    const row = host.querySelector('ul [role="button"]') as HTMLElement;
    expect(row.hasAttribute('ptahListRow')).toBe(true);
    expect(row.classList.contains('min-h-11')).toBe(true);
    expect(row.className).toContain('border-l-transparent');
    expect(row.getAttribute('aria-current')).toBeNull();
  });
});
