import { TestBed } from '@angular/core/testing';
import { JourneysComponent } from './journeys.component';
import { makePart, makeState, viewOf } from './section-test-data';

const parts = [
  makePart({ id: 'web', name: 'Web app', glyph: 'W', color: 'c1' }),
  makePart({ id: 'pay', name: 'Billing', glyph: 'B', color: 'c4', class: 'adopt' }),
];
const journeys = [
  {
    id: 'j1',
    label: 'A member joins',
    steps: [
      { label: 'Find a community', partId: 'web' },
      { label: 'Choose a plan and pay', partId: 'pay' },
      { label: 'Read the welcome note' },
      { label: 'Ask the removed part', partId: 'gone' },
    ],
  },
];

describe('JourneysComponent', () => {
  function render(state = makeState({ parts, journeys, decisions: [] })) {
    const fixture = TestBed.createComponent(JourneysComponent);
    fixture.componentRef.setInput('view', viewOf(state));
    fixture.detectChanges();
    return fixture;
  }
  const root = (f: { nativeElement: HTMLElement }) => f.nativeElement;

  it('shows each journey as an ordered path of numbered steps', () => {
    const fixture = render();
    const steps = root(fixture).querySelectorAll('.path > li');
    expect(steps).toHaveLength(4);
    expect(steps[0].textContent).toContain('Step 1');
    expect(steps[0].textContent).toContain('Find a community');
    expect(root(fixture).querySelector('h3')?.textContent).toContain('A member joins');
  });

  it('links a step to its part: glyph, part name and a request to show it on the map', () => {
    const fixture = render();
    const seen: string[] = [];
    fixture.componentInstance.partRequested.subscribe((id) => seen.push(id));
    const buttons = root(fixture).querySelectorAll<HTMLButtonElement>('button[data-step-part]');
    expect(buttons).toHaveLength(2);
    expect(buttons[1].querySelector('.dot')?.textContent?.trim()).toBe('B');
    expect(buttons[1].textContent).toContain('Billing');
    expect(buttons[1].getAttribute('aria-label')).toContain('Choose a plan and pay');
    buttons[1].click();
    expect(seen).toEqual(['pay']);
  });

  it('keeps a step plain when it names no part or a part that is gone', () => {
    const fixture = render();
    expect(root(fixture).querySelectorAll('.step-plain')).toHaveLength(2);
    expect(root(fixture).querySelectorAll('.step-plain button')).toHaveLength(0);
  });

  it('says so when there are no journeys', () => {
    const fixture = render(makeState({ decisions: [] }));
    expect(root(fixture).querySelector('[data-testid="journeys-empty"]')).not.toBeNull();
  });
});
