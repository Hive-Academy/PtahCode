import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { VoiceMicState } from '../state/voice-state.types';
import { NarrationDraft } from '../model/narration-draft';
import { VoiceDraftComposerComponent } from './voice-draft-composer.component';

describe('VoiceDraftComposerComponent (typing zone)', () => {
  let fixture: ComponentFixture<VoiceDraftComposerComponent>;
  let events: string[];
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(selector: string) =>
    el().querySelector(selector) as T | null;
  const textarea = () =>
    q<HTMLTextAreaElement>('textarea') as HTMLTextAreaElement;

  function snapshot(text: string, failedClip = false) {
    const draft = new NarrationDraft();
    if (text) draft.edit(text);
    if (failedClip) {
      const id = draft.reserveClip();
      draft.settleClip(id, { state: 'failed' });
    }
    return draft.snapshot();
  }

  function render(
    inputs: {
      text?: string;
      open?: boolean;
      micState?: VoiceMicState;
      followUp?: boolean;
      answersQuestion?: boolean;
      failedClip?: boolean;
    } = {},
  ): void {
    TestBed.configureTestingModule({ imports: [VoiceDraftComposerComponent] });
    fixture = TestBed.createComponent(VoiceDraftComposerComponent);
    events = [];
    const c = fixture.componentInstance;
    c.draftEdit.subscribe((text) => events.push(`edit:${text}`));
    for (const name of [
      'submitDraft',
      'openField',
      'closeField',
      'discard',
    ] as const)
      c[name].subscribe(() => events.push(name));
    c.retryClip.subscribe(() => events.push('retryClip'));
    fixture.componentRef.setInput(
      'draft',
      snapshot(inputs.text ?? '', inputs.failedClip),
    );
    fixture.componentRef.setInput('micState', inputs.micState ?? 'idle');
    fixture.componentRef.setInput('open', inputs.open ?? false);
    fixture.componentRef.setInput('followUp', inputs.followUp ?? false);
    fixture.componentRef.setInput(
      'answersQuestion',
      inputs.answersQuestion ?? false,
    );
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it('starts collapsed: the field is hidden and an empty draft shows no row', () => {
    render();
    expect(q('[data-testid="draft-composer"]')?.hidden).toBe(true);
    expect(q('[data-testid="draft-row"]')).toBeNull();
  });

  it('collapsed: the zone takes no space, with no display class to beat the hidden attribute (VR-01)', () => {
    render();
    const zone = q('[data-testid="draft-composer"]') as HTMLElement;
    expect(zone.classList.contains('flex')).toBe(false);
    expect(zone.classList.contains('hidden')).toBe(true);
    expect(getComputedStyle(zone).display).toBe('none');
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    expect(zone.classList.contains('flex')).toBe(true);
    expect(zone.classList.contains('hidden')).toBe(false);
    expect(getComputedStyle(zone).display).not.toBe('none');
    fixture.componentRef.setInput('open', false);
    fixture.detectChanges();
    expect(zone.classList.contains('flex')).toBe(false);
    expect(getComputedStyle(zone).display).toBe('none');
  });

  it('collapsed with text: Draft row with preview, Send, Edit and Discard', () => {
    render({ text: 'Compare the providers' });
    expect(q('[data-testid="draft-preview"]')?.textContent).toBe(
      'Compare the providers',
    );
    expect(q('[data-testid="draft-preview"]')?.getAttribute('dir')).toBe(
      'auto',
    );
    q('[data-testid="draft-row-send"]')?.click();
    q('[data-testid="draft-edit"]')?.click();
    q('[data-testid="draft-discard"]')?.click();
    expect(events).toEqual(['submitDraft', 'openField', 'discard']);
  });

  it('open: field and Send are the only filled button; the row hides', () => {
    render({ text: 'hi', open: true });
    expect(q('[data-testid="draft-composer"]')?.hidden).toBe(false);
    expect(q('[data-testid="draft-row"]')).toBeNull();
    expect(el().querySelectorAll('.btn-primary').length).toBe(1);
    expect(q('[data-testid="draft-send"]')?.textContent?.trim()).toBe('Send');
  });

  it('while work runs, the field reads as a follow-up and says work keeps running', () => {
    render({ text: 'more', open: true, followUp: true });
    expect(textarea().getAttribute('placeholder')).toBe(
      'Add a follow-up. It never interrupts the work.',
    );
    expect(q('[data-testid="draft-send"]')?.textContent?.trim()).toBe(
      'Send follow-up',
    );
    expect(q('[data-testid="draft-hint"]')?.textContent).toBe(
      'Sent as a follow-up. Your work keeps running.',
    );
  });

  it('marks a draft that answers a pending question', () => {
    render({ text: 'yes', open: true, answersQuestion: true });
    expect(q('[data-testid="draft-badge"]')?.textContent).toContain(
      "Answers Ptah's question",
    );
  });

  it('reports edits, sends on Enter, keeps Shift+Enter and IME composition', () => {
    render({ text: 'hello', open: true });
    textarea().value = 'hello there';
    textarea().dispatchEvent(new Event('input'));
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }),
    );
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }),
    );
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(events).toEqual(['edit:hello there', 'submitDraft']);
  });

  it('does not send an empty draft or while sending', () => {
    render({ open: true });
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(q<HTMLButtonElement>('[data-testid="draft-send"]')?.disabled).toBe(
      true,
    );
    fixture.destroy();
    TestBed.resetTestingModule();
    render({ text: 'x', open: true, micState: 'sending' });
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(textarea().readOnly).toBe(true);
    expect(events).toEqual([]);
  });

  it('Esc collapses when idle (consumed) but stays the page cancel while capturing', () => {
    render({ text: 'x', open: true });
    const outer = jest.fn();
    el().addEventListener('keydown', outer);
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(events).toEqual(['closeField']);
    expect(outer).not.toHaveBeenCalled();
    fixture.destroy();
    TestBed.resetTestingModule();
    render({ text: 'x', open: true, micState: 'narrating' });
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(events).toEqual([]);
  });

  it('hands-free listening: Esc collapses an empty field and cancels only with a draft', () => {
    render({ open: true, micState: 'hands-free-listening' });
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(events).toEqual(['closeField']);
    fixture.destroy();
    TestBed.resetTestingModule();
    render({ text: 'x', open: true, micState: 'hands-free-listening' });
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(events).toEqual([]);
  });

  it('Esc during IME composition (isComposing or keyCode 229) does not collapse', () => {
    render({ text: 'x', open: true });
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }),
    );
    const ime = new KeyboardEvent('keydown', { key: 'Escape' });
    Object.defineProperty(ime, 'keyCode', { value: 229 });
    textarea().dispatchEvent(ime);
    expect(events).toEqual([]);
  });

  it('keeps failed clips as Retry/Remove chips', () => {
    render({ text: 'x', failedClip: true });
    const chip = q('[data-testid="draft-failed-clip"]') as HTMLElement;
    expect(chip.getAttribute('role')).toBe('alert');
    (chip.querySelector('button') as HTMLButtonElement).click();
    expect(events).toEqual(['retryClip']);
  });

  it('focusDraft focuses the field', () => {
    render({ open: true });
    document.body.appendChild(el());
    fixture.componentInstance.focusDraft();
    expect(document.activeElement).toBe(textarea());
    el().remove();
  });
});
