/**
 * OutputStyleVisualReportsToggleComponent specs: the On, Off, Blocked, Not ready and Busy states, the Failed line,
 * the fixed texts and the switch's accessible name and description.
 */

import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  OutputStyleVisualReportsToggleComponent,
  VISUAL_REPORTS_BLOCKED_REASON,
} from './output-style-visual-reports-toggle.component';

const DESCRIPTION =
  'Shows results as visual blocks and report pages in your chat. Works with any style. Applies to new and resumed chats.';

describe('OutputStyleVisualReportsToggleComponent', () => {
  let fixture: ComponentFixture<OutputStyleVisualReportsToggleComponent>;
  let emitted: boolean[];

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const box = (): HTMLInputElement =>
    root().querySelector<HTMLInputElement>(
      '[data-testid="output-style-visual-reports-toggle"]',
    ) as HTMLInputElement;
  const label = (): HTMLElement =>
    root().querySelector<HTMLElement>(
      '#output-style-visual-reports-label',
    ) as HTMLElement;
  const byTestId = (id: string): HTMLElement | null =>
    root().querySelector<HTMLElement>(`[data-testid="${id}"]`);

  function render(inputs: {
    enabled: boolean;
    blocked?: boolean;
    saving?: boolean;
    failed?: boolean;
    ready?: boolean;
  }): void {
    fixture.componentRef.setInput('enabled', inputs.enabled);
    fixture.componentRef.setInput('blocked', inputs.blocked ?? false);
    fixture.componentRef.setInput('ready', inputs.ready ?? true);
    fixture.componentRef.setInput('saving', inputs.saving ?? false);
    fixture.componentRef.setInput('failed', inputs.failed ?? false);
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [OutputStyleVisualReportsToggleComponent],
    });
    fixture = TestBed.createComponent(OutputStyleVisualReportsToggleComponent);
    emitted = [];
    fixture.componentInstance.toggled.subscribe((value) => emitted.push(value));
    document.body.appendChild(fixture.nativeElement);
  });

  afterEach(() => {
    fixture.nativeElement.remove();
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  it('On: the switch is checked and a click asks for off', () => {
    render({ enabled: true });

    expect(box().checked).toBe(true);
    expect(box().disabled).toBe(false);

    box().click();

    expect(emitted).toEqual([false]);
    // Controlled: the box shows the bound value until the parent moves it.
    expect(box().checked).toBe(true);
  });

  it('Off: the switch is unchecked and a click asks for on', () => {
    render({ enabled: false });

    expect(box().checked).toBe(false);

    box().click();

    expect(emitted).toEqual([true]);
    expect(box().checked).toBe(false);
  });

  it('a click on the label text asks for the other value, one time per click', () => {
    render({ enabled: false });
    expect(label().textContent?.trim()).toBe('Visual reports');

    label().click();

    expect(emitted).toEqual([true]);
    expect(box().checked).toBe(false);

    render({ enabled: true });
    label().click();

    expect(emitted).toEqual([true, false]);
    expect(box().checked).toBe(true);
  });

  it.each([
    ['blocked', { enabled: true, blocked: true }],
    ['not ready', { enabled: false, ready: false }],
    ['busy', { enabled: false, saving: true }],
  ])('a click on the label text emits nothing while %s', (_state, inputs) => {
    render(inputs);

    label().click();

    expect(emitted).toEqual([]);
    expect(box().checked).toBe(false);
  });

  it('Off after a rollback: the box follows the bound value back', () => {
    render({ enabled: false });
    box().click();
    render({ enabled: true });
    expect(box().checked).toBe(true);

    render({ enabled: false, failed: true });

    expect(box().checked).toBe(false);
  });

  it('Blocked: disabled, shown off, with the reason; a click emits nothing', () => {
    render({ enabled: true, blocked: true });

    expect(box().disabled).toBe(true);
    expect(box().checked).toBe(false);
    expect(
      byTestId('output-style-visual-reports-blocked')?.textContent?.trim(),
    ).toBe(
      "Off while the 'Visual Reports' style is selected. It has the same rules.",
    );
    expect(VISUAL_REPORTS_BLOCKED_REASON).toBe(
      "Off while the 'Visual Reports' style is selected. It has the same rules.",
    );

    box().click();
    box().dispatchEvent(new Event('change'));

    expect(emitted).toEqual([]);
  });

  it('Blocked keeps the stored value: it shows again once unblocked', () => {
    render({ enabled: true, blocked: true });
    render({ enabled: true, blocked: false });

    expect(box().checked).toBe(true);
    expect(byTestId('output-style-visual-reports-blocked')).toBeNull();
  });

  it('Not ready: disabled with no reason line, label and description stay; a click emits nothing', () => {
    render({ enabled: false, ready: false });

    expect(box().disabled).toBe(true);
    expect(byTestId('output-style-visual-reports-blocked')).toBeNull();
    expect(box().getAttribute('aria-describedby')).toBe(
      'output-style-visual-reports-description',
    );
    expect(
      byTestId('output-style-visual-reports-description')?.textContent?.trim(),
    ).toBe(DESCRIPTION);
    expect(
      root().querySelector(`#${box().getAttribute('aria-labelledby')}`)
        ?.textContent,
    ).toContain('Visual reports');

    box().click();
    box().dispatchEvent(new Event('change'));

    expect(emitted).toEqual([]);

    render({ enabled: true, ready: true });

    expect(box().disabled).toBe(false);
    expect(box().checked).toBe(true);
  });

  it('Busy: aria-disabled, still focusable, and a click emits nothing', () => {
    render({ enabled: false, saving: true });

    expect(box().getAttribute('aria-disabled')).toBe('true');
    expect(box().disabled).toBe(false);
    box().focus();
    expect(document.activeElement).toBe(box());

    box().click();

    expect(emitted).toEqual([]);
    expect(box().checked).toBe(false);
  });

  it('Failed: an inline alert line, shown only while failed', () => {
    render({ enabled: false });
    expect(byTestId('output-style-visual-reports-error')).toBeNull();

    render({ enabled: false, failed: true });

    const error = byTestId('output-style-visual-reports-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.textContent?.trim()).toBe(
      'Could not change the Visual reports setting.',
    );
  });

  it('names the switch by its label and describes it, adding the reason while blocked', () => {
    render({ enabled: true });

    expect(box().getAttribute('role')).toBe('switch');
    const name = root().querySelector(
      `#${box().getAttribute('aria-labelledby')}`,
    );
    expect(name?.textContent?.trim()).toBe('Visual reports');
    expect(box().getAttribute('aria-describedby')).toBe(
      'output-style-visual-reports-description',
    );
    expect(
      byTestId('output-style-visual-reports-description')?.textContent?.trim(),
    ).toBe(DESCRIPTION);

    render({ enabled: true, blocked: true });

    const ids = box().getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids).toEqual([
      'output-style-visual-reports-description',
      'output-style-visual-reports-blocked',
    ]);
    for (const id of ids) expect(root().querySelector(`#${id}`)).not.toBeNull();
  });

  it('wraps at narrow widths: a two-column grid with no truncation and no fixed width', () => {
    render({ enabled: true });

    const row = byTestId('output-style-visual-reports-row');
    expect(row?.className).toContain('grid-cols-[auto_minmax(0,1fr)]');
    expect(root().querySelector('.truncate')).toBeNull();
    expect(
      byTestId('output-style-visual-reports-description')?.className,
    ).toContain('min-w-0');
  });
});
