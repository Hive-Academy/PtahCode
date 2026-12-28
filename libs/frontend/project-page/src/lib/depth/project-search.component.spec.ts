import { TestBed } from '@angular/core/testing';
import type { ProjectState } from '@ptah-extension/shared';
import {
  applyOutbox,
  emptyOutboxRecord,
  type OutboxRecord,
} from '../state/apply-outbox';
import {
  ProjectSearchComponent,
  type ProjectSearchSelection,
} from './project-search.component';
import { depthTestState } from './depth-test-data';

function render(
  state: ProjectState = depthTestState,
  record: OutboxRecord = emptyOutboxRecord(state.stateId),
) {
  const fixture = TestBed.createComponent(ProjectSearchComponent);
  fixture.componentRef.setInput('view', applyOutbox(state, record));
  fixture.detectChanges();
  document.body.appendChild(fixture.nativeElement);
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
  afterEach(() => document.body.replaceChildren());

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

  it('closes with Escape from a focused result and returns focus to the field', () => {
    const { root, type, field, fixture } = render();
    type('database');
    const result = root.querySelector(
      '[data-testid="search-results"] button',
    ) as HTMLButtonElement;
    result.focus();
    result.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(field.value).toBe('');
    expect(root.querySelector('[data-testid="search-results"]')).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('closes the result list when focus leaves the search, but keeps it open while moving inside', () => {
    const { root, type, field, fixture } = render();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    field.focus();
    type('database');
    const result = root.querySelector(
      '[data-testid="search-results"] button',
    ) as HTMLButtonElement;
    result.focus();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="search-results"]')).not.toBeNull();

    outside.focus();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="search-results"]')).toBeNull();

    field.focus();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="search-results"]')).not.toBeNull();
  });

  it('gives two instances distinct field ids matching their labels', () => {
    const first = render();
    const second = render();
    expect(first.field.id).toBeTruthy();
    expect(second.field.id).toBeTruthy();
    expect(first.field.id).not.toBe(second.field.id);
    expect(
      first.root.querySelector(`label[for="${first.field.id}"]`),
    ).not.toBeNull();
    expect(
      second.root.querySelector(`label[for="${second.field.id}"]`),
    ).not.toBeNull();
  });

  it('shows the same status words as the page view (on hold and unconfirmed costly)', () => {
    const state: ProjectState = {
      ...depthTestState,
      decisions: [
        { ...depthTestState.decisions[0], status: 'decided', answer: 'supabase' },
        depthTestState.decisions[1],
      ],
    };
    const record: OutboxRecord = {
      ...emptyOutboxRecord(state.stateId),
      deferred: ['tenancy'],
    };
    const { root, type } = render(state, record);
    type('how do you want to build');
    const buildHit = root.querySelector(
      'button[data-kind="decision"][data-id="build-path"]',
    );
    expect(buildHit?.textContent).toContain(
      'Recorded by Ptah, not answered on the page',
    );
    expect(buildHit?.textContent).not.toContain('Decided');

    type('how are communities kept apart');
    const tenancyHit = root.querySelector(
      'button[data-kind="decision"][data-id="tenancy"]',
    );
    expect(tenancyHit?.textContent).toContain('On hold');
  });

  it('does not list parts the map treats as removed, while keeping optional-off parts', () => {
    const state: ProjectState = {
      ...depthTestState,
      parts: [
        { ...depthTestState.parts[0], included: false },
        { ...depthTestState.parts[1], included: false },
        ...depthTestState.parts.slice(2),
      ],
      features: [
        {
          id: 'opt',
          label: 'Community feature',
          description: 'Optional community.',
          partIds: [depthTestState.parts[1].id],
          roadmapItemIds: [],
          included: false,
          recommended: false,
          source: 'text',
        },
      ],
    };
    const { root, type } = render(state);
    type('identity');
    expect(
      root.querySelector('button[data-kind="part"][data-id="identity"]'),
    ).toBeNull();
    type('community');
    expect(
      root.querySelector('button[data-kind="part"][data-id="community"]'),
    ).not.toBeNull();
  });
});
