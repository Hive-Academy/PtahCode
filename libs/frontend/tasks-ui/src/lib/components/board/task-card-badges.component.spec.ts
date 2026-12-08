import { TestBed } from '@angular/core/testing';
import type {
  TaskMergedEvidence,
  TaskSpecSummary,
} from '@ptah-extension/shared';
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
    mergedEvidence?: TaskMergedEvidence | null;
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

  describe('merged (git) badge', () => {
    const evidence: TaskMergedEvidence = {
      sha: 'abc1234def5678',
      date: '2026-12-01',
      subject: 'feat: x',
      prNumber: 12,
    };

    it('is hidden without merged evidence', () => {
      expect(q(render({ type: 'FEATURE' }), 'task-card-merged')).toBeNull();
      expect(
        q(render({ mergedEvidence: null }), 'task-card-merged'),
      ).toBeNull();
    });

    it('renders an ok outline badge after the duplicate marker', () => {
      const root = render({
        duplicates: ['TASK_2026_1'],
        mergedEvidence: evidence,
      });
      const badge = q(root, 'task-card-merged');
      expect(badge?.textContent?.trim()).toBe('merged (git)');
      expect(badge?.getAttribute('data-tone')).toBe('ok');
      expect(badge?.getAttribute('data-appearance')).toBe('outline');
      const duplicate = q(root, 'task-card-duplicate');
      expect(
        duplicate &&
          badge &&
          duplicate.compareDocumentPosition(badge) &
            Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('names the short commit in its title and accessible name', () => {
      const badge = q(render({ mergedEvidence: evidence }), 'task-card-merged');
      const text =
        'Shown as Done because commit abc1234 on the default branch cites this task. task.md is unchanged.';
      expect(badge?.getAttribute('title')).toBe(text);
      expect(badge?.getAttribute('aria-label')).toBe(text);
    });
  });
});
