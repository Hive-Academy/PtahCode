import { TestBed } from '@angular/core/testing';
import { emptyOutboxRecord } from '../state/apply-outbox';
import { FeaturesComponent } from './features.component';
import { makePart, makeState, viewOf } from './section-test-data';

const features = [
  { id: 'courses', label: 'Courses', description: 'Lessons. Adds about 4 weeks (estimate).', partIds: ['com', 'gone'], roadmapItemIds: [], included: false, recommended: false, source: 'blueprint' as const },
  { id: 'chat', label: 'Chat', description: 'Talk.', partIds: [], roadmapItemIds: [], included: true, recommended: true, source: 'blueprint' as const },
];

describe('FeaturesComponent', () => {
  function render(
    state = makeState({ parts: [makePart({ id: 'com', name: 'Community' })], features, decisions: [] }),
    record = emptyOutboxRecord(),
  ) {
    const fixture = TestBed.createComponent(FeaturesComponent);
    fixture.componentRef.setInput('view', viewOf(state, record));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('lists each feature with its state as a word, and what it adds', () => {
    const root = render();
    const courses = root.querySelector('[data-testid="feature-courses"]') as HTMLElement;
    expect(courses.querySelector('[data-testid="feature-state"]')?.textContent?.trim()).toBe('Off');
    expect(courses.textContent).toContain('Adds: Community');
    expect(courses.textContent).not.toContain('gone');
    const chat = root.querySelector('[data-testid="feature-chat"]') as HTMLElement;
    expect(chat.querySelector('[data-testid="feature-state"]')?.textContent?.trim()).toBe('On');
    expect(chat.textContent).toContain('Recommended');
  });

  it('does not name a part whose removal waits to be sent under "Adds:"', () => {
    const state = makeState({ parts: [makePart({ id: 'com', name: 'Community' })], features, decisions: [] });
    const root = render(state, {
      ...emptyOutboxRecord(state.stateId),
      entries: [{ id: 'e', kind: 'part-removal', targetId: 'com', value: 'remove', text: 'x', phase: 'drafted', createdAt: 1 }],
    });
    expect(root.querySelector('[data-testid="feature-courses"]')?.textContent).not.toContain('Community');
  });

  it('is display only: no switch, and it says to ask in the chat box', () => {
    const root = render();
    expect(root.querySelectorAll('input, button:not(.frame-toggle)')).toHaveLength(0);
    expect(root.querySelector('[data-testid="features-note"]')?.textContent).toContain('ask Ptah in the chat box');
  });

  it('says so when there are no features', () => {
    expect(render(makeState({ decisions: [] })).querySelector('[data-testid="features-empty"]')).not.toBeNull();
  });
});
