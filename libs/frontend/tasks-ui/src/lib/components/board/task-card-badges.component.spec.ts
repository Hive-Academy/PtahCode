import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { TaskSpecSummary } from '@ptah-extension/shared';
import { TaskCardBadgesComponent } from './task-card-badges.component';

describe('TaskCardBadgesComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [TaskCardBadgesComponent] });
  });

  function render(inputs: {
    type?: TaskSpecSummary['type'];
    estimate?: TaskSpecSummary['estimate'];
    executor?: TaskSpecSummary['executor'];
    duplicates?: readonly string[];
  }): HTMLElement {
    const fixture = TestBed.createComponent(TaskCardBadgesComponent);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const q = (root: HTMLElement, id: string) =>
    root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it('is the meta row itself, so the card keeps one block for it', () => {
    const root = render({ type: 'FEATURE' });
    expect(root.getAttribute('data-testid')).toBe('task-card-meta');
    expect(root.classList.contains('flex')).toBe(true);
  });

  it('renders only the type badge when nothing else is declared', () => {
    const root = render({ type: 'FEATURE' });
    expect(q(root, 'task-card-type')?.textContent?.trim()).toBe('FEATURE');
    expect(q(root, 'task-card-estimate')).toBeNull();
    expect(q(root, 'task-card-executor')).toBeNull();
    expect(q(root, 'task-card-duplicate')).toBeNull();
  });

  it('uses the first code point for the executor initial, not half a pair', () => {
    const root = render({ executor: '\u{1F916}bot' });
    expect(q(root, 'task-card-executor-initial')?.textContent).toBe(
      '\u{1F916}',
    );
  });

  it('hides the avatar for a blank executor name', () => {
    const root = render({ executor: '   ' });
    expect(q(root, 'task-card-executor')).not.toBeNull();
    expect(q(root, 'task-card-executor-initial')).toBeNull();
  });

  it('names the duplicates in the marker title', () => {
    const root = render({ duplicates: ['TASK_2026_1', 'TASK_2026_2'] });
    expect(q(root, 'task-card-duplicate')?.getAttribute('title')).toBe(
      'Duplicates: TASK_2026_1, TASK_2026_2',
    );
  });

  it('projects content at the end of the row', () => {
    @Component({
      standalone: true,
      imports: [TaskCardBadgesComponent],
      template: `<ptah-task-card-badges type="BUGFIX"
        ><span data-testid="projected">3d ago</span></ptah-task-card-badges
      >`,
    })
    class HostComponent {}

    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const row = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="task-card-meta"]',
    );
    expect(row?.lastElementChild?.getAttribute('data-testid')).toBe(
      'projected',
    );
  });
});
