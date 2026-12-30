/**
 * The Setup Hub knowledge base selector (batch B8).
 *
 * What this suite pins:
 *   - No open folder and no base each say so, instead of offering a control
 *     that cannot work (U11 Option A).
 *   - Turning a base on is impossible until the U8 disclosure is ticked, and
 *     the disclosure sentence says passages reach the chat model.
 *   - Changing the base clears the acknowledgement, because a different base is
 *     a different thing to agree to.
 *   - The decision state reads "Not set" as its own state, not as `open`, and
 *     choosing one records it.
 */
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { KnowledgeStateService } from '@ptah-extension/memory-curator-ui/services';
import type {
  KnowledgeDecisionStateWire,
  KnowledgeReleaseBranchWire,
} from '@ptah-extension/shared';

import {
  KNOWLEDGE_DISCLOSURE_SENTENCE,
  KnowledgeBaseSelectorComponent,
} from './knowledge-base-selector.component';

const baseEntry = (id: string, name = `Base ${id}`) => ({
  id,
  name,
  description: null,
  sourceCount: 1,
  documentCount: 4,
  chunkCount: 40,
  conceptCount: 3,
  lastPreparedAt: null,
  createdAt: 1,
});

function makeStateStub() {
  return {
    bases: signal<readonly ReturnType<typeof baseEntry>[]>([]),
    hasWorkspace: signal(true),
    workspaceRoot: signal<string | null>('/tmp/fixture/project'),
    boundBaseId: signal<string | null>(null),
    bindingEnabled: signal(false),
    decisionBranch: signal<KnowledgeReleaseBranchWire | null>(null),
    decisionAreas: signal<readonly string[]>([
      'tenancy-model',
      'authentication',
      'billing-model',
    ]),
    states: signal<readonly KnowledgeDecisionStateWire[]>([]),
    error: signal<string | null>(null),
    refreshBases: jest.fn().mockResolvedValue(undefined),
    refreshBinding: jest.fn().mockResolvedValue(undefined),
    refreshDecisionStates: jest.fn().mockResolvedValue(undefined),
    setBinding: jest.fn().mockResolvedValue(undefined),
    setDecisionBranch: jest.fn().mockResolvedValue(undefined),
    setDecisionState: jest.fn().mockResolvedValue(undefined),
    decisionStateFor(area: string): KnowledgeDecisionStateWire | null {
      return this.states().find((state) => state.area === area) ?? null;
    },
  };
}

function decisionState(
  overrides: Partial<KnowledgeDecisionStateWire> = {},
): KnowledgeDecisionStateWire {
  return {
    area: 'authentication',
    branch: 'open',
    choice: null,
    className: null,
    updatedAt: 1,
    ...overrides,
  };
}

describe('KnowledgeBaseSelectorComponent', () => {
  let state: ReturnType<typeof makeStateStub>;
  let fixture: ComponentFixture<KnowledgeBaseSelectorComponent>;

  function render(): HTMLElement {
    fixture = TestBed.createComponent(KnowledgeBaseSelectorComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function query<T extends Element = HTMLElement>(testId: string): T | null {
    return (fixture.nativeElement as HTMLElement).querySelector<T>(
      `[data-testid="${testId}"]`,
    );
  }

  beforeEach(() => {
    state = makeStateStub();
    TestBed.configureTestingModule({
      imports: [KnowledgeBaseSelectorComponent],
      providers: [
        provideRouter([]),
        { provide: KnowledgeStateService, useValue: state },
      ],
    });
  });

  it('reads the bases and the binding on init', () => {
    render();

    expect(state.refreshBases).toHaveBeenCalledTimes(1);
    expect(state.refreshBinding).toHaveBeenCalledTimes(1);
  });

  it('asks for a folder before offering the control', () => {
    state.hasWorkspace.set(false);
    state.bases.set([baseEntry('b1')]);
    render();

    expect(query('knowledge-needs-workspace')?.textContent).toContain(
      'turned on per project',
    );
    expect(query('knowledge-turn-on')).toBeNull();
  });

  it('points at the Knowledge library when there is no base', () => {
    state.bases.set([]);
    render();

    expect(query('knowledge-no-bases')?.textContent).toContain('Knowledge tab');
    expect(query('knowledge-base-select')).toBeNull();
    // The link out is always there: it is how the user makes a base at all.
    const link = query('knowledge-open-library');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('/thoth/knowledge/library');
  });

  it('states that matching passages reach the chat model', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const text = (query('knowledge-disclosure')?.textContent ?? '').trim();
    expect(text).toContain('sent to your chat model');
    expect(text).toBe(KNOWLEDGE_DISCLOSURE_SENTENCE);
    // And it says what stays local, so the sentence is not only a warning.
    expect(text).toContain('on this machine');
  });

  it('cannot turn a base on until the disclosure is acknowledged', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const button = query<HTMLButtonElement>('knowledge-turn-on');
    expect(button?.disabled).toBe(true);
    button?.click();
    expect(state.setBinding).not.toHaveBeenCalled();

    const checkbox = query<HTMLInputElement>('knowledge-acknowledge');
    if (checkbox === null) throw new Error('acknowledgement missing');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(query<HTMLButtonElement>('knowledge-turn-on')?.disabled).toBe(false);
    query<HTMLButtonElement>('knowledge-turn-on')?.click();
    expect(state.setBinding).toHaveBeenCalledWith('b1', true, true);
  });

  it('clears the acknowledgement when the base changes', () => {
    state.bases.set([baseEntry('b1'), baseEntry('b2')]);
    render();
    const checkbox = query<HTMLInputElement>('knowledge-acknowledge');
    if (checkbox === null) throw new Error('acknowledgement missing');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const select = query<HTMLSelectElement>('knowledge-base-select');
    if (select === null) throw new Error('base select missing');
    select.value = 'b2';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(query<HTMLButtonElement>('knowledge-turn-on')?.disabled).toBe(true);
  });

  it('forgets the pick and the acknowledgement when the project changes', () => {
    state.bases.set([baseEntry('b1'), baseEntry('b2')]);
    render();
    const select = query<HTMLSelectElement>('knowledge-base-select');
    if (select === null) throw new Error('base select missing');
    select.value = 'b2';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const checkbox = query<HTMLInputElement>('knowledge-acknowledge');
    if (checkbox === null) throw new Error('acknowledgement missing');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(query<HTMLButtonElement>('knowledge-turn-on')?.disabled).toBe(false);

    state.workspaceRoot.set('/tmp/fixture/other');
    fixture.detectChanges();

    expect(query<HTMLSelectElement>('knowledge-base-select')?.value).toBe('b1');
    expect(query<HTMLInputElement>('knowledge-acknowledge')?.checked).toBe(
      false,
    );
    expect(query<HTMLButtonElement>('knowledge-turn-on')?.disabled).toBe(true);
  });

  it('shows the on state and turns the base off', () => {
    state.bases.set([baseEntry('b1')]);
    state.boundBaseId.set('b1');
    state.bindingEnabled.set(true);
    render();

    expect(query('knowledge-on')?.textContent).toContain(
      'name the document or file',
    );
    expect(query('knowledge-acknowledge')).toBeNull();

    query<HTMLButtonElement>('knowledge-turn-off')?.click();

    expect(state.setBinding).toHaveBeenCalledWith('b1', false);
  });

  it('shows the on state only for the base that is actually on', () => {
    state.bases.set([baseEntry('b1'), baseEntry('b2')]);
    state.boundBaseId.set('b1');
    state.bindingEnabled.set(true);
    render();
    const select = query<HTMLSelectElement>('knowledge-base-select');
    if (select === null) throw new Error('base select missing');

    select.value = 'b2';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(query('knowledge-on')).toBeNull();
    expect(query('knowledge-turn-on')).not.toBeNull();
  });

  it('offers one row per decision area, not one for the whole project', () => {
    // Per AREA because "we picked Postgres for storage" says nothing about
    // authentication, and the gate is asked per area.
    state.bases.set([baseEntry('b1')]);
    render();

    expect(state.refreshDecisionStates).toHaveBeenCalledTimes(1);
    for (const area of ['tenancy-model', 'authentication', 'billing-model']) {
      expect(query('knowledge-decision-select-' + area)).not.toBeNull();
    }
  });

  it('reads an unset area as its own state, not as the narrowest choice', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const select = query<HTMLSelectElement>(
      'knowledge-decision-select-authentication',
    );
    expect(select?.value).toBe('');
    expect(
      query('knowledge-decision-detail-authentication')?.textContent,
    ).toContain('Not set, so Ptah releases only guidance');
  });

  it('shows the branch already stored, not the first option', () => {
    // Regression. A value binding on the select is applied BEFORE the control
    // flow renders its options, so the select fell back to "Not set" for an
    // area the user had already set — the stored decision was invisible and
    // re-saving it was the only way to see it. Caught by the Electron visual
    // check, pinned here.
    state.bases.set([baseEntry('b1')]);
    state.states.set([
      decisionState({ branch: 'product-accepted', choice: 'Auth0' }),
    ]);
    render();

    const select = query<HTMLSelectElement>(
      'knowledge-decision-select-authentication',
    );
    expect(select?.value).toBe('product-accepted');
    // And an area with nothing stored still reads as not set.
    expect(
      query<HTMLSelectElement>('knowledge-decision-select-billing-model')
        ?.value,
    ).toBe('');
  });

  it('records the chosen state against its own area', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const select = query<HTMLSelectElement>(
      'knowledge-decision-select-authentication',
    );
    if (select === null) throw new Error('decision select missing');
    select.value = 'product-accepted';
    select.dispatchEvent(new Event('change'));

    expect(state.setDecisionState).toHaveBeenCalledWith({
      area: 'authentication',
      branch: 'product-accepted',
      choice: '',
    });
  });

  it('clears an area back to not set rather than to open', () => {
    // Cleared hands the area back to the decision record; `open` is the user
    // saying the question is still open. The gate releases the same bindings
    // either way and the search reports a different provenance for each.
    state.bases.set([baseEntry('b1')]);
    state.states.set([decisionState({ branch: 'proposed' })]);
    render();

    const select = query<HTMLSelectElement>(
      'knowledge-decision-select-authentication',
    );
    if (select === null) throw new Error('decision select missing');
    select.value = '';
    select.dispatchEvent(new Event('change'));

    expect(state.setDecisionState).toHaveBeenCalledWith({
      area: 'authentication',
      branch: null,
    });
  });

  it('asks for the product once an area is product-accepted', () => {
    // THE POINT OF THE CONTROL: the gate licenses vendors from the product,
    // so a branch with no name behind it releases nothing a plain `open`
    // would not have released.
    state.bases.set([baseEntry('b1')]);
    state.states.set([
      decisionState({ branch: 'product-accepted', choice: 'Auth0' }),
    ]);
    render();

    const name = query<HTMLInputElement>(
      'knowledge-decision-name-authentication',
    );
    expect(name?.value).toBe('Auth0');
    // And not on an area that cannot use one.
    expect(query('knowledge-decision-name-billing-model')).toBeNull();
  });

  it('sends the product the user typed with its branch', () => {
    state.bases.set([baseEntry('b1')]);
    state.states.set([decisionState({ branch: 'product-accepted' })]);
    render();

    const name = query<HTMLInputElement>(
      'knowledge-decision-name-authentication',
    );
    if (name === null) throw new Error('name input missing');
    name.value = 'Okta';
    name.dispatchEvent(new Event('change'));

    expect(state.setDecisionState).toHaveBeenCalledWith({
      area: 'authentication',
      branch: 'product-accepted',
      choice: 'Okta',
    });
  });

  it('sends a class name as a class, never as a product', () => {
    state.bases.set([baseEntry('b1')]);
    state.states.set([decisionState({ branch: 'class-accepted' })]);
    render();

    const name = query<HTMLInputElement>(
      'knowledge-decision-name-authentication',
    );
    if (name === null) throw new Error('name input missing');
    name.value = 'managed auth';
    name.dispatchEvent(new Event('change'));

    expect(state.setDecisionState).toHaveBeenCalledWith({
      area: 'authentication',
      branch: 'class-accepted',
      className: 'managed auth',
    });
  });

  it('saves no name against an area with no branch set', () => {
    // A name on "not set" would write a row the gate reads as a decision the
    // user has not made.
    state.bases.set([baseEntry('b1')]);
    render();

    expect(query('knowledge-decision-name-authentication')).toBeNull();
    expect(state.setDecisionState).not.toHaveBeenCalled();
  });

  it('offers the four decision states in the order they widen', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const values = Array.from(
      query<HTMLSelectElement>('knowledge-decision-select-authentication')
        ?.options ?? [],
    ).map((option) => option.value);
    expect(values).toEqual([
      '',
      'open',
      'proposed',
      'class-accepted',
      'product-accepted',
    ]);
  });

  it('explains the state each area is in, separately', () => {
    state.bases.set([baseEntry('b1')]);
    state.states.set([decisionState({ branch: 'class-accepted' })]);
    render();

    expect(
      query('knowledge-decision-detail-authentication')?.textContent,
    ).toContain('a kind of tool, not a named product');
    // The other areas are untouched by it.
    expect(
      query('knowledge-decision-detail-billing-model')?.textContent,
    ).toContain('Not set');
  });

  it('shows a failure from the host', () => {
    state.error.set('The project setting was not changed.');
    render();

    expect(query('knowledge-selector-error')?.textContent).toContain(
      'was not changed',
    );
  });
});
