import { Component, signal, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import {
  NativeTab,
  NativeTabGroupComponent,
} from './native-tab-group.component';

@Component({
  standalone: true,
  imports: [NativeTabGroupComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <ptah-native-tab-group
      [tabs]="tabs()"
      [busy]="busy()"
      [(activeId)]="activeId"
      [ariaLabel]="'Library sections'"
      (tabSelected)="onSelected($event)"
    >
      <p data-testid="panel-content">{{ activeId() }}</p>
    </ptah-native-tab-group>
  `,
})
class HostComponent {
  tabs = signal<readonly NativeTab[]>([
    { id: 'skill', label: 'Skills', count: 12 },
    { id: 'agent', label: 'Agents', count: 4 },
    { id: 'command', label: 'Commands', count: 0 },
  ]);
  activeId = signal<string | null>(null);
  busy = signal(false);
  selections: string[] = [];

  onSelected(id: string): void {
    this.selections.push(id);
  }
}

describe('NativeTabGroupComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  const tabs = (): HTMLButtonElement[] =>
    Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '[data-testid="native-tab"]',
      ),
    );

  const tablist = (): HTMLElement =>
    (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="native-tablist"]',
    ) as HTMLElement;

  /**
   * Keys are handled on the tab buttons (they are the focusable elements), so
   * the event is dispatched on whichever tab currently holds the roving
   * tabindex — exactly where a real keypress would land.
   */
  const press = (key: string): void => {
    const focused =
      tabs().find((t) => t.getAttribute('tabindex') === '0') ?? tabs()[0];
    focused.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HostComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('renders one tab per entry with the correct ARIA roles', () => {
    expect(tablist().getAttribute('role')).toBe('tablist');
    expect(tablist().getAttribute('aria-label')).toBe('Library sections');
    expect(tabs().length).toBe(3);
    expect(tabs().every((t) => t.getAttribute('role') === 'tab')).toBe(true);

    const panel = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="native-tabpanel"]',
    ) as HTMLElement;
    expect(panel.getAttribute('role')).toBe('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs()[0].id);
    expect(tabs()[0].getAttribute('aria-controls')).toBe(panel.id);
  });

  it('keeps the tabpanel out of the normal Tab sequence (APG tabs pattern)', () => {
    // tabindex="-1": focusable from script after an arrow-key tab switch, but
    // not a Tab stop itself, so Tab goes straight to the panel's own
    // focusable content instead of landing on the panel wrapper first.
    const panel = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="native-tabpanel"]',
    ) as HTMLElement;
    expect(panel.getAttribute('tabindex')).toBe('-1');
    expect(panel.tabIndex).toBe(-1);
  });

  it('falls back to the first enabled tab when activeId is null', () => {
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
    expect(tabs()[1].getAttribute('aria-selected')).toBe('false');
  });

  it('skips disabled tabs when resolving the fallback', () => {
    host.tabs.set([
      { id: 'skill', label: 'Skills', disabled: true },
      { id: 'agent', label: 'Agents' },
    ]);
    fixture.detectChanges();
    expect(tabs()[0].getAttribute('aria-selected')).toBe('false');
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    expect(tabs()[0].disabled).toBe(true);
  });

  it('renders a count badge for numeric counts including zero', () => {
    const badges = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '[data-testid="native-tab-count"]',
      ),
    );
    expect(badges.map((b) => b.textContent?.trim())).toEqual(['12', '4', '0']);
  });

  it('renders no badge when count is null or omitted', () => {
    host.tabs.set([
      { id: 'skill', label: 'Skills' },
      { id: 'agent', label: 'Agents', count: null },
    ]);
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '[data-testid="native-tab-count"]',
      ).length,
    ).toBe(0);
  });

  it('updates the two-way bound activeId and emits tabSelected on click', () => {
    tabs()[1].click();
    fixture.detectChanges();
    expect(host.activeId()).toBe('agent');
    expect(host.selections).toEqual(['agent']);
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="panel-content"]',
      )?.textContent,
    ).toBe('agent');
  });

  it('does not re-emit when the already-active tab is clicked', () => {
    tabs()[0].click();
    fixture.detectChanges();
    expect(host.selections).toEqual([]);
  });

  it('uses a roving tabindex so only the active tab is in the tab order', () => {
    expect(tabs().map((t) => t.getAttribute('tabindex'))).toEqual([
      '0',
      '-1',
      '-1',
    ]);
    tabs()[2].click();
    fixture.detectChanges();
    expect(tabs().map((t) => t.getAttribute('tabindex'))).toEqual([
      '-1',
      '-1',
      '0',
    ]);
  });

  it('moves selection with ArrowRight / ArrowLeft and wraps', () => {
    press('ArrowRight');
    expect(host.activeId()).toBe('agent');
    press('ArrowRight');
    expect(host.activeId()).toBe('command');
    press('ArrowRight');
    expect(host.activeId()).toBe('skill');
    press('ArrowLeft');
    expect(host.activeId()).toBe('command');
  });

  it('jumps to the first/last enabled tab with Home / End', () => {
    press('End');
    expect(host.activeId()).toBe('command');
    press('Home');
    expect(host.activeId()).toBe('skill');
  });

  it('skips disabled tabs during arrow navigation', () => {
    host.tabs.set([
      { id: 'skill', label: 'Skills' },
      { id: 'agent', label: 'Agents', disabled: true },
      { id: 'command', label: 'Commands' },
    ]);
    fixture.detectChanges();
    press('ArrowRight');
    expect(host.activeId()).toBe('command');
  });

  it('moves DOM focus along with arrow-key selection', () => {
    press('ArrowRight');
    expect(document.activeElement).toBe(tabs()[1]);
  });

  it('ignores unrelated keys', () => {
    press('a');
    expect(host.activeId()).toBeNull();
  });

  it('recovers when the bound activeId points at a tab that no longer exists', () => {
    host.activeId.set('agent');
    fixture.detectChanges();
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');

    host.tabs.set([{ id: 'skill', label: 'Skills' }]);
    fixture.detectChanges();
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
  });

  it('uses the tabpanel as the motion stage and follows visual tab order', () => {
    const panel = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="native-tabpanel"]',
    ) as HTMLElement;
    expect(panel.classList.contains('ptah-motion-stage')).toBe(true);
    expect(panel.dataset['motionDir']).toBe('forward');
    host.activeId.set('command');
    fixture.detectChanges();
    expect(panel.dataset['motionDir']).toBe('forward');
    host.activeId.set('skill');
    fixture.detectChanges();
    expect(panel.dataset['motionDir']).toBe('back');
  });

  it('keeps direction when tabs before the selection change or no tab is active', () => {
    const panel = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="native-tabpanel"]',
    ) as HTMLElement;
    host.activeId.set('command');
    fixture.detectChanges();
    host.activeId.set('agent');
    fixture.detectChanges();
    expect(panel.dataset['motionDir']).toBe('back');

    host.tabs.set([{ id: 'new', label: 'New' }, ...host.tabs()]);
    fixture.detectChanges();
    expect(panel.dataset['motionDir']).toBe('back');
    host.tabs.set(host.tabs().filter((tab) => tab.id !== 'new'));
    fixture.detectChanges();
    expect(panel.dataset['motionDir']).toBe('back');

    host.tabs.set([]);
    fixture.detectChanges();
    expect(panel.dataset['motionDir']).toBe('back');
    host.tabs.set([{ id: 'agent', label: 'Agents' }]);
    fixture.detectChanges();
    expect(panel.dataset['motionDir']).toBe('back');
  });

  it('keeps the active panel visible and blocks clicks until busy clears', () => {
    host.activeId.set('agent');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const panel = root.querySelector('[role="tabpanel"]');
    const content = panel?.querySelector('[data-testid="panel-content"]');
    const [first, active, last] = tabs();

    host.busy.set(true);
    fixture.detectChanges();

    expect(tabs()).toEqual([first, active, last]);
    expect(first.disabled).toBe(true);
    expect(first.getAttribute('aria-disabled')).toBe('true');
    expect(last.getAttribute('aria-disabled')).toBe('true');
    expect(active.disabled).toBe(false);
    expect(active.getAttribute('aria-disabled')).toBeNull();
    expect(active.getAttribute('aria-selected')).toBe('true');
    expect(active.tabIndex).toBe(0);

    first.click();
    last.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();

    expect(host.activeId()).toBe('agent');
    expect(host.selections).toEqual([]);
    expect(root.querySelector('[role="tabpanel"]')).toBe(panel);
    expect(panel?.getAttribute('aria-labelledby')).toBe(active.id);
    expect(panel?.querySelector('[data-testid="panel-content"]')).toBe(content);
    expect(content?.textContent).toBe('agent');

    host.busy.set(false);
    fixture.detectChanges();
    expect(first.disabled).toBe(false);
    expect(first.getAttribute('aria-disabled')).toBeNull();
    expect(host.activeId()).toBe('agent');

    first.click();
    fixture.detectChanges();
    expect(host.activeId()).toBe('skill');
    expect(host.selections).toEqual(['skill']);
  });

  it.each([
    ['ArrowLeft', 'skill'],
    ['ArrowRight', 'command'],
    ['ArrowUp', 'skill'],
    ['ArrowDown', 'command'],
    ['Home', 'skill'],
    ['End', 'command'],
  ])('blocks %s while busy and restores it after unlock', (key, target) => {
    host.activeId.set('agent');
    host.busy.set(true);
    fixture.detectChanges();
    const active = tabs()[1];
    active.focus();
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
    });

    active.dispatchEvent(event);
    fixture.detectChanges();

    expect(event.defaultPrevented).toBe(true);
    expect(host.activeId()).toBe('agent');
    expect(host.selections).toEqual([]);
    expect(document.activeElement).toBe(active);

    host.busy.set(false);
    fixture.detectChanges();
    press(key);
    expect(host.activeId()).toBe(target);
    expect(host.selections).toEqual([target]);
    expect(document.activeElement).toBe(
      tabs().find((tab) => tab.dataset['tabId'] === target),
    );
  });
});

@Component({
  standalone: true,
  imports: [NativeTabGroupComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <ptah-native-tab-group [tabs]="tabs()" [(activeId)]="activeId">
      @if (activeId() === 'skill') {
        <p data-testid="static-content">Static read-only text, nothing to focus.</p>
      } @else {
        <button type="button" data-testid="focusable-content">Focusable</button>
      }
    </ptah-native-tab-group>
  `,
})
class PanelContentHostComponent {
  tabs = signal<readonly NativeTab[]>([
    { id: 'skill', label: 'Skill' },
    { id: 'agent', label: 'Agent' },
  ]);
  activeId = signal<string | null>('skill');
}

// Defect 5 (review follow-up): the panel's own `tabindex` must stay a Tab stop
// (`0`) when its projected content has nothing focusable, and drop out of the
// Tab sequence (`-1`) when it does, re-checked whenever the active tab's
// content changes.
describe('NativeTabGroupComponent: panel tabindex tracks focusable content (Defect 5)', () => {
  let fixture: ComponentFixture<PanelContentHostComponent>;

  async function render(): Promise<HTMLElement> {
    await TestBed.configureTestingModule({
      imports: [PanelContentHostComponent],
    }).compileComponents();
    fixture = TestBed.createComponent(PanelContentHostComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="native-tabpanel"]',
    ) as HTMLElement;
  }

  it('is a Tab stop (tabindex 0) when the panel content has no focusable element', async () => {
    const panel = await render();
    expect(panel.querySelector('[data-testid="static-content"]')).not.toBeNull();
    expect(panel.getAttribute('tabindex')).toBe('0');
    expect(panel.tabIndex).toBe(0);
  });

  it('drops out of the Tab sequence (tabindex -1) when the panel content has a focusable element', async () => {
    const panel = await render();
    fixture.componentInstance.activeId.set('agent');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(panel.querySelector('[data-testid="focusable-content"]')).not.toBeNull();
    expect(panel.getAttribute('tabindex')).toBe('-1');
    expect(panel.tabIndex).toBe(-1);
  });

  it('switches from 0 back to -1 (and the reverse) as the active tab content changes', async () => {
    const panel = await render();
    expect(panel.getAttribute('tabindex')).toBe('0');

    fixture.componentInstance.activeId.set('agent');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(panel.getAttribute('tabindex')).toBe('-1');

    fixture.componentInstance.activeId.set('skill');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(panel.getAttribute('tabindex')).toBe('0');
  });

  // review follow-up: a focusable element that is actually hidden (e.g. a sibling
  // section toggled off within the same tab) must not count as a Tab target.
  it('stays a Tab stop (tabindex 0) when the only focusable descendant is hidden', async () => {
    const panel = await render();
    fixture.componentInstance.activeId.set('agent');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(panel.getAttribute('tabindex')).toBe('-1');
    const focusable = panel.querySelector(
      '[data-testid="focusable-content"]',
    ) as HTMLElement & { checkVisibility?: () => boolean };
    focusable.checkVisibility = () => false;
    // Mutate one of the observed attributes to wake the MutationObserver-driven
    // recompute without a tab switch, which would otherwise tear down and
    // recreate this element and lose the stub.
    focusable.classList.add('probed');
    await new Promise(resolve => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(panel.getAttribute('tabindex')).toBe('0');
  });

  // review follow-up: content that appears or changes within the SAME active tab
  // (no tab switch, e.g. a deferred block resolving) must also be re-checked.
  it('re-checks when content changes within the same active tab, without a tab switch', async () => {
    const panel = await render();
    expect(panel.getAttribute('tabindex')).toBe('0');
    const button = document.createElement('button');
    button.textContent = 'Appeared later';
    panel.appendChild(button);
    await new Promise(resolve => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(panel.getAttribute('tabindex')).toBe('-1');
    button.remove();
    await new Promise(resolve => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(panel.getAttribute('tabindex')).toBe('0');
  });
});
