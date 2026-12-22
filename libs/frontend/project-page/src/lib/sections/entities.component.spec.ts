import { TestBed } from '@angular/core/testing';
import { emptyOutboxRecord } from '../state/apply-outbox';
import { EntitiesComponent } from './entities.component';
import { makePart, makeState, viewOf } from './section-test-data';

const parts = [
  makePart({ id: 'id', name: 'Identity and access', glyph: 'I', color: 'c1', class: 'adopt' }),
  makePart({ id: 'com', name: 'Community', glyph: 'C', color: 'c2' }),
];
const entities = [
  { id: 'e-account', name: 'Account with a very long name that must wrap and never be cut off', ownerPartId: 'id', relatesTo: ['e-member'], note: 'One person.' },
  { id: 'e-member', name: 'Membership', ownerPartId: 'com', relatesTo: [] },
  { id: 'e-community', name: 'Community', ownerPartId: 'com', relatesTo: ['e-member', 'e-none'] },
  { id: 'e-orphan', name: 'Orphan', ownerPartId: 'gone', relatesTo: [] },
];

describe('EntitiesComponent', () => {
  function render(state = makeState({ parts, entities, decisions: [] }), record = emptyOutboxRecord()) {
    const fixture = TestBed.createComponent(EntitiesComponent);
    fixture.componentRef.setInput('view', viewOf(state, record));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('groups the records under their owner part, in the order of the parts', () => {
    const root = render();
    const owners = [...root.querySelectorAll('.owner')].map((o) => o.getAttribute('data-testid'));
    expect(owners).toEqual(['owner-id', 'owner-com', 'owner-unowned']);
    expect(root.querySelector('[data-testid="owner-com"]')?.querySelectorAll('.record')).toHaveLength(2);
    expect(root.querySelector('[data-testid="owner-id"]')?.textContent).toContain('Adopt');
  });

  it('shows the whole record name (it wraps, no truncation) and the notes as text', () => {
    const root = render();
    const record = root.querySelector('[data-testid="record-e-account"]') as HTMLElement;
    expect(record.textContent).toContain('must wrap and never be cut off');
    expect(record.textContent).toContain('One person.');
    expect(record.textContent).toContain('Points to: Membership');
    expect(root.querySelector('.truncate')).toBeNull();
  });

  it('lists only the records it knows in "Points to", and names a missing owner', () => {
    const root = render();
    expect(root.querySelector('[data-testid="record-e-community"]')?.textContent).toContain('Points to: Membership');
    expect(root.querySelector('[data-testid="record-e-community"]')?.textContent).not.toContain('e-none');
    expect(root.querySelector('[data-testid="owner-unowned"]')?.textContent).toContain('Owner not named');
  });

  it('lists the records of a part whose removal waits to be sent without that owner', () => {
    const state = makeState({ parts, entities, decisions: [] });
    const root = render(state, {
      ...emptyOutboxRecord(state.stateId),
      entries: [{ id: 'e', kind: 'part-removal', targetId: 'com', value: 'remove', text: 'x', phase: 'drafted', createdAt: 1 }],
    });
    expect(root.querySelector('[data-testid="owner-com"]')).toBeNull();
    expect(root.querySelector('[data-testid="owner-unowned"]')?.textContent).toContain('Membership');
  });

  it('says so when there are no records', () => {
    expect(render(makeState({ decisions: [] })).querySelector('[data-testid="entities-empty"]')).not.toBeNull();
  });
});
