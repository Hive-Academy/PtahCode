import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  CommandRailTabsComponent,
  type CommandRailTab,
} from './command-rail-tabs.component';

describe('CommandRailTabsComponent', () => {
  let fixture: ComponentFixture<CommandRailTabsComponent>;
  let emitted: CommandRailTab[];

  const tabs = (): HTMLButtonElement[] => [
    ...fixture.nativeElement.querySelectorAll('[role="tab"]'),
  ];
  const key = (target: HTMLElement, name: string): void => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true }),
    );
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [CommandRailTabsComponent] });
    fixture = TestBed.createComponent(CommandRailTabsComponent);
    emitted = [];
    fixture.componentInstance.activeChange.subscribe((tab) => {
      emitted.push(tab);
      fixture.componentRef.setInput('active', tab);
      fixture.detectChanges();
    });
    fixture.detectChanges();
  });

  it('renders a named tablist with Live selected and a roving tabindex', () => {
    const list = fixture.nativeElement.querySelector('[role="tablist"]');
    expect(list.getAttribute('aria-label')).toBeTruthy();
    expect(tabs().map((tab) => tab.textContent?.trim())).toEqual([
      'Live',
      'Work',
      'Stats',
      'Display',
    ]);
    expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ]);
    expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    // Only panels in the DOM are referenced: Live stays mounted, the rest render while active.
    expect(tabs().map((tab) => tab.getAttribute('aria-controls'))).toEqual([
      'command-rail-panel-live',
      null,
      null,
      null,
    ]);
    fixture.componentRef.setInput('active', 'work');
    fixture.detectChanges();
    expect(tabs().map((tab) => tab.getAttribute('aria-controls'))).toEqual([
      'command-rail-panel-live',
      'command-rail-panel-work',
      null,
      null,
    ]);
  });

  it('moves and activates with the arrow keys, Home and End', () => {
    key(tabs()[0], 'ArrowRight');
    expect(emitted).toEqual(['work']);
    expect(document.activeElement).toBe(tabs()[1]);
    key(tabs()[1], 'End');
    key(tabs()[3], 'ArrowRight');
    key(tabs()[0], 'ArrowLeft');
    key(tabs()[3], 'Home');
    expect(emitted).toEqual(['work', 'display', 'live', 'display', 'live']);
  });

  it('activates on click and ignores other keys', () => {
    tabs()[2].click();
    key(tabs()[2], 'a');
    expect(emitted).toEqual(['stats']);
  });

  it('badges the Display tab only when it has items', () => {
    expect(fixture.nativeElement.querySelector('.tab-badge')).toBeNull();
    fixture.componentRef.setInput('displayCount', 3);
    fixture.detectChanges();
    const badge = fixture.nativeElement.querySelector('.tab-badge');
    expect(badge.textContent.trim()).toBe('3');
    expect(badge.getAttribute('aria-hidden')).toBe('true');
    expect(tabs()[3].getAttribute('aria-label')).toBe('Display, 3 items');
    expect(tabs()[0].getAttribute('aria-label')).toBeNull();
  });

  it('names held-back display updates as new', () => {
    fixture.componentRef.setInput('displayCount', 2);
    fixture.componentRef.setInput('displayCountUnit', 'new');
    fixture.detectChanges();
    expect(tabs()[3].getAttribute('aria-label')).toBe('Display, 2 new');
  });

  it('tints the Live count warn while a request waits and counts Work agents', () => {
    const count = (key: string) =>
      fixture.nativeElement.querySelector(`[data-test="rail-tab-count-${key}"]`);
    expect(count('live')).toBeNull();
    expect(count('work')).toBeNull();
    fixture.componentRef.setInput('waitingCount', 1);
    fixture.componentRef.setInput('workCount', 4);
    fixture.detectChanges();
    expect(count('live').textContent.trim()).toBe('1');
    expect(count('live').getAttribute('data-tone')).toBe('warn');
    expect(count('live').hasAttribute('data-ptah-badge')).toBe(true);
    expect(count('work').textContent.trim()).toBe('4');
    expect(count('work').getAttribute('data-tone')).toBe('neutral');
    expect(tabs()[0].getAttribute('aria-label')).toBe(
      'Live, 1 request waiting for you',
    );
    expect(tabs()[1].getAttribute('aria-label')).toBe('Work, 4 agents');
    expect(tabs()[2].getAttribute('aria-label')).toBeNull();
  });

  it('leads every tab with a decorative icon', () => {
    for (const tab of tabs())
      expect(
        tab.querySelector('lucide-angular')?.getAttribute('aria-hidden'),
      ).toBe('true');
  });

  it('marks the selected tab with the underline, not the spilling glow (DQ-03)', () => {
    for (const tab of tabs()) {
      expect(tab.classList.contains('glass-glow')).toBe(false);
      expect(tab.classList.contains('text-ptah-label')).toBe(true);
      expect(tab.className).not.toContain('text-xs');
    }
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
  });

  it('never truncates a label: tabs keep their content width beside the badge (VR-02)', () => {
    for (const tab of tabs()) {
      expect(tab.classList).toContain('min-w-max');
      expect(tab.classList).not.toContain('min-w-0');
      const label = tab.querySelector('.tab-label') as HTMLElement;
      expect(label.classList).toContain('whitespace-nowrap');
      expect(label.classList).not.toContain('truncate');
    }
  });
});
