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
import type { KnowledgeReleaseBranchWire } from '@ptah-extension/shared';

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
    boundBaseId: signal<string | null>(null),
    bindingEnabled: signal(false),
    decisionBranch: signal<KnowledgeReleaseBranchWire | null>(null),
    error: signal<string | null>(null),
    refreshBases: jest.fn().mockResolvedValue(undefined),
    refreshBinding: jest.fn().mockResolvedValue(undefined),
    setBinding: jest.fn().mockResolvedValue(undefined),
    setDecisionBranch: jest.fn().mockResolvedValue(undefined),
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

    expect(query('knowledge-no-bases')?.textContent).toContain('Memory tab');
    expect(query('knowledge-base-select')).toBeNull();
    // The link out is always there: it is how the user makes a base at all.
    expect(query('knowledge-open-library')).not.toBeNull();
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

  it('reads an unset decision state as its own state, not as the narrowest choice', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const select = query<HTMLSelectElement>('knowledge-decision-select');
    expect(select?.value).toBe('');
    expect(query('knowledge-decision-detail')?.textContent).toContain(
      'Not set, so Ptah releases only guidance',
    );
  });

  it('records the chosen decision state', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const select = query<HTMLSelectElement>('knowledge-decision-select');
    if (select === null) throw new Error('decision select missing');
    select.value = 'product-accepted';
    select.dispatchEvent(new Event('change'));

    expect(state.setDecisionBranch).toHaveBeenCalledWith(
      'b1',
      'product-accepted',
    );
  });

  it('offers the four decision states in the order they widen', () => {
    state.bases.set([baseEntry('b1')]);
    render();

    const values = Array.from(
      query<HTMLSelectElement>('knowledge-decision-select')?.options ?? [],
    ).map((option) => option.value);
    expect(values).toEqual([
      '',
      'open',
      'proposed',
      'class-accepted',
      'product-accepted',
    ]);
  });

  it('explains the decision state the project is in', () => {
    state.bases.set([baseEntry('b1')]);
    state.decisionBranch.set('class-accepted');
    render();

    expect(query('knowledge-decision-detail')?.textContent).toContain(
      'a kind of tool, not a named product',
    );
  });

  it('shows a failure from the host', () => {
    state.error.set('The project setting was not changed.');
    render();

    expect(query('knowledge-selector-error')?.textContent).toContain(
      'was not changed',
    );
  });
});
