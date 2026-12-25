import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ProjectChoice,
  ProjectChoiceRowComponent,
} from './project-choice-row.component';

describe('ProjectChoiceRowComponent', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [ProjectChoiceRowComponent],
      providers: [provideZonelessChangeDetection()],
    }),
  );
  it.each<[ProjectChoice, string, string]>([
    ['folder', 'Open a folder', 'Code already on this computer'],
    ['clone', 'Clone from GitHub', 'Copy a repository here'],
    ['create', 'Create a repository', 'Start a new one on GitHub'],
  ])(
    'renders the approved %s action and emits intent',
    (choice, title, hint) => {
      const fixture = TestBed.createComponent(ProjectChoiceRowComponent);
      fixture.componentRef.setInput('choice', choice);
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      const button = element.querySelector('button');
      expect(button?.type).toBe('button');
      expect(button?.textContent).toContain(title);
      expect(button?.textContent).toContain(hint);
      const emitted = jest.fn();
      fixture.componentInstance.chosen.subscribe(emitted);
      button?.click();
      expect(emitted).toHaveBeenCalledWith(choice);
      fixture.componentRef.setInput('busy', true);
      fixture.detectChanges();
      button?.click();
      expect(emitted).toHaveBeenCalledTimes(1);
      expect(button?.disabled).toBe(false);
      expect(button?.getAttribute('aria-disabled')).toBe('true');
      // Actions, rather than a radio selection, match the approved Project choices.
      expect(element.querySelector('input[type="radio"]')).toBeNull();
    },
  );
  it('keeps two instances independently actionable', () => {
    const first = TestBed.createComponent(ProjectChoiceRowComponent);
    const second = TestBed.createComponent(ProjectChoiceRowComponent);
    first.componentRef.setInput('choice', 'folder');
    second.componentRef.setInput('choice', 'clone');
    first.detectChanges();
    second.detectChanges();
    expect(
      (first.nativeElement as HTMLElement).querySelector('button')?.textContent,
    ).not.toEqual(
      (second.nativeElement as HTMLElement).querySelector('button')
        ?.textContent,
    );
  });

  it('keeps the focus when it becomes busy and takes it back on request', () => {
    const fixture = TestBed.createComponent(ProjectChoiceRowComponent);
    fixture.componentRef.setInput('choice', 'clone');
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    document.body.append(element);
    try {
      fixture.componentInstance.focus();
      const button = element.querySelector('button');
      expect(document.activeElement).toBe(button);
      fixture.componentRef.setInput('busy', true);
      fixture.detectChanges();
      button?.focus();
      expect(document.activeElement).toBe(button);
      expect(button?.matches(':disabled')).toBe(false);
    } finally {
      element.remove();
    }
  });
});
