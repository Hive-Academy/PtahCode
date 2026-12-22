import { TestBed } from '@angular/core/testing';
import {
  ProjectSearchComponent,
  type ProjectSearchSelection,
} from './project-search.component';
import { depthTestState } from './depth-test-data';

function render() {
  const fixture = TestBed.createComponent(ProjectSearchComponent);
  fixture.componentRef.setInput('state', depthTestState);
  fixture.detectChanges();
  const selected: ProjectSearchSelection[] = [];
  fixture.componentInstance.selected.subscribe((s) => selected.push(s));
  const root = fixture.nativeElement as HTMLElement;
  const field = root.querySelector('input') as HTMLInputElement;
  const type = (value: string) => {
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  return { fixture, root, field, type, selected };
}

const headings = (root: HTMLElement) =>
  [...root.querySelectorAll('h3')].map((h) => h.textContent?.trim());

describe('ProjectSearchComponent', () => {
  it('has one field with an accessible label and no results at first', () => {
    const { root, field } = render();
    const label = root.querySelector(`label[for="${field.id}"]`);
    expect(label?.textContent?.trim().length).toBeGreaterThan(0);
    expect(root.querySelector('[data-testid="search-results"]')).toBeNull();
  });

  it('groups results by kind', () => {
    const { root, type } = render();
    type('database');
    const groups = headings(root);
    expect(groups).toContain('Words');
    expect(groups.length).toBeGreaterThan(1);
    expect(
      root.querySelector('[data-testid="search-status"]')?.textContent,
    ).toMatch(/matches?$/);
  });

  it('finds a decision and reports the choice', () => {
    const { root, type, selected, fixture } = render();
    type('how do you want to build');
    const hit = root.querySelector(
      'button[data-kind="decision"]',
    ) as HTMLButtonElement;
    expect(hit.getAttribute('data-id')).toBe('build-path');
    hit.click();
    fixture.detectChanges();
    expect(selected).toEqual([{ kind: 'decision', id: 'build-path' }]);
    expect(root.querySelector('[data-testid="search-results"]')).toBeNull();
  });

  it('says "No match" when nothing fits', () => {
    const { root, type } = render();
    type('zzzqqq');
    expect(
      root.querySelector('[data-testid="search-empty"]')?.textContent,
    ).toContain('No match');
    expect(
      root.querySelector('[data-testid="search-status"]')?.textContent,
    ).toBe('No match');
  });

  it('clears with Escape', () => {
    const { root, type, field, fixture } = render();
    type('database');
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(field.value).toBe('');
    expect(root.querySelector('[data-testid="search-results"]')).toBeNull();
  });
});
