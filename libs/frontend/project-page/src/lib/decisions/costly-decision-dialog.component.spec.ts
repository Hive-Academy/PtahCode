import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { ProjectDecision } from '@ptah-extension/shared';
import { CostlyDecisionDialogComponent } from './costly-decision-dialog.component';

const DECISION = {
  id: 'store',
  title: 'Where is the data kept?',
  explain: 'Moving the data later means a migration.',
  expensive: true,
  affects: [],
  options: [
    {
      id: 'sql',
      label: 'SQL database',
      recommended: true,
      description: 'Tables.',
      costNow: 'one day',
      costLater: 'weeks',
    },
    {
      id: 'doc',
      label: 'Document store',
      description: 'Documents.',
      costNow: 'one day',
      costLater: 'weeks',
    },
  ],
  status: 'open',
  source: 'agent',
} as ProjectDecision;

@Component({
  imports: [CostlyDecisionDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button id="opener" type="button" (click)="show($event)">Decide now</button>
    <ptah-costly-decision-dialog
      [decision]="decision()"
      [isOpen]="open()"
      [opener]="opener()"
      [initialOptionId]="initial()"
      (saved)="onSaved($event)"
      (later)="onLater()"
    />
  `,
})
class HostComponent {
  public readonly decision = signal<ProjectDecision>(DECISION);
  public readonly open = signal(false);
  public readonly opener = signal<HTMLElement | null>(null);
  public readonly initial = signal<string | null>(null);
  public readonly savedWith: string[] = [];
  public laterCount = 0;

  public show(event: Event): void {
    this.opener.set(event.currentTarget as HTMLElement);
    this.open.set(true);
  }

  public onSaved(optionId: string): void {
    this.savedWith.push(optionId);
    this.open.set(false);
  }

  public onLater(): void {
    this.laterCount++;
    this.open.set(false);
  }
}

describe('CostlyDecisionDialogComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  const container = (): HTMLElement | null =>
    document.querySelector('.cdk-dialog-container');
  const backdrop = (): HTMLElement =>
    document.querySelector('.cdk-overlay-backdrop') as HTMLElement;
  const button = (text: string): HTMLButtonElement | undefined =>
    Array.from(container()?.querySelectorAll('button') ?? []).find((b) =>
      (b.textContent ?? '').includes(text),
    );

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function openDialog(): Promise<HTMLButtonElement> {
    const opener = fixture.nativeElement.querySelector(
      '#opener',
    ) as HTMLButtonElement;
    opener.focus();
    opener.click();
    await settle();
    return opener;
  }

  beforeEach(() => {
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    host.open.set(false);
    fixture.detectChanges();
    fixture.destroy();
  });

  it('opens as a named dialog with the explanation, the note and the options', async () => {
    await openDialog();
    const dialog = container() as HTMLElement;
    expect(dialog.getAttribute('role')).toBe('dialog');
    const labelledBy = dialog.getAttribute('aria-labelledby') as string;
    expect(document.getElementById(labelledBy)?.textContent).toContain(
      'Where is the data kept?',
    );
    const text = dialog.textContent ?? '';
    expect(text).toContain('Moving the data later means a migration.');
    expect(text).toContain('There is no timer');
    expect(text).toContain('Ptah suggests this');
    expect(text).toContain('Cost later (estimate):');
    expect(dialog.querySelectorAll('input[type="radio"]')).toHaveLength(2);
  });

  it('shows an error and saves nothing when no option is chosen', async () => {
    await openDialog();
    expect(button('Save answer')?.getAttribute('aria-disabled')).toBe('true');
    button('Save answer')?.click();
    await settle();
    const alert = container()?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Pick one option');
    expect(host.savedWith).toEqual([]);
    expect(container()).not.toBeNull();
  });

  it('clears the error when an option is picked, then saves that option', async () => {
    await openDialog();
    button('Save answer')?.click();
    await settle();
    (
      container()?.querySelectorAll(
        'input[type="radio"]',
      )[1] as HTMLInputElement
    ).click();
    await settle();
    expect(container()?.querySelector('[role="alert"]')).toBeNull();
    expect(button('Save answer')?.getAttribute('aria-disabled')).toBeNull();
    button('Save answer')?.click();
    await settle();
    expect(host.savedWith).toEqual(['doc']);
    expect(host.laterCount).toBe(0);
    expect(container()).toBeNull();
  });

  it('means Decide later when Escape is pressed, never Save', async () => {
    await openDialog();
    (
      container()?.querySelectorAll(
        'input[type="radio"]',
      )[0] as HTMLInputElement
    ).click();
    await settle();
    document
      .querySelector('[data-testid="native-modal-dialog"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    await settle();
    expect(host.laterCount).toBe(1);
    expect(host.savedWith).toEqual([]);
    expect(container()).toBeNull();
  });

  it('means Decide later when the backdrop is clicked, never Save', async () => {
    await openDialog();
    (
      container()?.querySelectorAll(
        'input[type="radio"]',
      )[0] as HTMLInputElement
    ).click();
    backdrop().click();
    await settle();
    expect(host.laterCount).toBe(1);
    expect(host.savedWith).toEqual([]);
  });

  it('means Decide later for the Decide later button', async () => {
    await openDialog();
    button('Decide later')?.click();
    await settle();
    expect(host.laterCount).toBe(1);
    expect(host.savedWith).toEqual([]);
  });

  it('gives focus back to the opener when it closes', async () => {
    const opener = await openDialog();
    button('Decide later')?.click();
    await settle();
    expect(container()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('starts empty when it opens again', async () => {
    await openDialog();
    (
      container()?.querySelectorAll(
        'input[type="radio"]',
      )[0] as HTMLInputElement
    ).click();
    button('Decide later')?.click();
    await settle();
    await openDialog();
    const checked = container()?.querySelectorAll(
      'input[type="radio"]:checked',
    );
    expect(checked).toHaveLength(0);
    expect(container()?.querySelector('[role="alert"]')).toBeNull();
  });

  it('starts with the option the user already clicked, and still needs Save answer', async () => {
    host.initial.set('doc');
    await openDialog();
    const radios = Array.from(
      container()?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ??
        [],
    );
    expect(radios.map((r) => r.checked)).toEqual([false, true]);
    expect(host.savedWith).toEqual([]);
    button('Save answer')?.click();
    await settle();
    expect(host.savedWith).toEqual(['doc']);
  });

  describe('a refresh while the dialog is open', () => {
    const checkedIds = (): string[] =>
      Array.from(
        container()?.querySelectorAll<HTMLInputElement>(
          'input[type="radio"]',
        ) ?? [],
      )
        .map((radio, index) => (radio.checked ? ['sql', 'doc'][index] : ''))
        .filter(Boolean);

    async function pick(index: number): Promise<void> {
      (
        container()?.querySelectorAll('input[type="radio"]')[
          index
        ] as HTMLInputElement
      ).click();
      await settle();
    }

    it('keeps the user choice when the decision gets a new object with the same id', async () => {
      host.initial.set('sql');
      await openDialog();
      await pick(1);
      host.decision.set({ ...DECISION, options: [...DECISION.options] });
      await settle();
      expect(checkedIds()).toEqual(['doc']);
      button('Save answer')?.click();
      await settle();
      expect(host.savedWith).toEqual(['doc']);
    });

    it('starts again when another decision replaces it', async () => {
      host.initial.set('sql');
      await openDialog();
      await pick(1);
      host.decision.set({ ...DECISION, id: 'other' });
      await settle();
      expect(checkedIds()).toEqual(['sql']);
    });

    it('clears the choice when the refresh removes that option', async () => {
      await openDialog();
      await pick(1);
      host.decision.set({
        ...DECISION,
        options: DECISION.options.filter((option) => option.id !== 'doc'),
      });
      await settle();
      expect(checkedIds()).toEqual([]);
      button('Save answer')?.click();
      await settle();
      expect(host.savedWith).toEqual([]);
    });
  });
});
