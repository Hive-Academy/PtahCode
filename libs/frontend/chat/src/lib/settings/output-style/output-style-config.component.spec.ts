/**
 * OutputStyleConfigComponent specs (Gate V 50 fixes).
 *
 *   - Serious 2: a selection whose requested parity write failed toasts the failure, never only "Saved".
 *   - Moderate 4: returning from the editor clears only the editor's own failures.
 *   - Moderate 7: after a save the focus lands on the saved style's Edit button, or on "New style".
 *
 * The editor is replaced by a stub with the same selector, inputs and outputs: its own behaviour is
 * covered by `output-style-editor.component.spec.ts`, and the real one pulls in the markdown renderer.
 */

import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
  signal,
  type WritableSignal,
} from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ProvidersSettingsStateService,
  VSCodeService,
} from '@ptah-extension/core';
import type {
  ActiveOutputStyleState,
  InvalidOutputStyle,
  OutputStyleDetail,
  OutputStyleEntry,
} from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { AdvancedOverviewStore } from '../advanced/advanced-overview.store';
import { OutputStyleConfigComponent } from './output-style-config.component';
import { OutputStyleEditorComponent } from './output-style-editor.component';
import { OutputStyleListComponent } from './output-style-list.component';
import {
  OutputStyleStore,
  type OutputStyleFailedOperation,
} from './output-style.store';

@Component({
  selector: 'ptah-output-style-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
class EditorStubComponent {
  readonly isOpen = input(true);
  readonly draft = input<OutputStyleDetail | null>(null);
  readonly repair = input<InvalidOutputStyle | null>(null);
  readonly activeName = input<string | null>(null);
  readonly saved = output<string>();
  readonly cancelled = output<void>();
}

const BUILT_IN: OutputStyleEntry = {
  name: 'default',
  tier: 'builtin',
  description: 'No style.',
  keepCodingInstructions: true,
  editable: false,
  deletable: false,
  immutableReason: 'built-in',
};

const TERSE: OutputStyleEntry = {
  name: 'Terse',
  tier: 'user',
  description: 'Fewer words.',
  keepCodingInstructions: true,
  editable: true,
  deletable: true,
  fileName: 'terse.md',
};

describe('OutputStyleConfigComponent', () => {
  let fixture: ComponentFixture<OutputStyleConfigComponent>;
  let component: OutputStyleConfigComponent;
  let feedback: SettingsSaveFeedbackService;
  let parityWarning: ReturnType<typeof signal<string | null>>;
  let parityWrittenPath: ReturnType<typeof signal<string | null>>;
  let remove: jest.Mock;
  let load: jest.Mock;
  let activate: jest.Mock;
  let dismissError: jest.Mock;
  let copyToProjectTier: jest.Mock;
  let setVisualReports: jest.Mock;
  let visualReportsEnabled: WritableSignal<boolean>;
  let visualReportsBlocked: WritableSignal<boolean>;
  let visualReportsReady: WritableSignal<boolean>;

  beforeEach(async () => {
    parityWarning = signal<string | null>(null);
    parityWrittenPath = signal<string | null>(null);
    remove = jest.fn().mockResolvedValue(true);
    load = jest.fn().mockResolvedValue(null);
    activate = jest.fn().mockResolvedValue(true);
    dismissError = jest.fn();
    copyToProjectTier = jest.fn().mockResolvedValue(null);
    setVisualReports = jest.fn().mockResolvedValue(true);
    visualReportsEnabled = signal(true);
    visualReportsBlocked = signal(false);
    visualReportsReady = signal(true);
    const active = signal<ActiveOutputStyleState | null>({
      name: null,
      tier: null,
      missing: false,
    });

    TestBed.configureTestingModule({
      imports: [OutputStyleConfigComponent],
      providers: [
        {
          provide: OutputStyleStore,
          useValue: {
            styles: signal<readonly OutputStyleEntry[]>([BUILT_IN, TERSE]),
            invalid: signal<readonly InvalidOutputStyle[]>([]),
            active,
            activeName: signal<string | null>(null),
            loading: signal(false),
            saving: signal(false),
            failedOperation: signal<OutputStyleFailedOperation | null>(null),
            hasCollision: signal(false),
            collidingNames: signal<readonly string[]>([]),
            usingFallbackInjection: signal(false),
            parityWrittenPath,
            remove,
            load,
            parityWarning,
            refresh: jest.fn().mockResolvedValue(undefined),
            activate,
            copyToProjectTier,
            dismissError,
            dismissParityOutcome: jest.fn(),
            visualReportsEnabled,
            visualReportsBlocked,
            visualReportsReady,
            setVisualReports,
          },
        },
        {
          provide: ProvidersSettingsStateService,
          useValue: { commit: signal({ status: 'idle' }) },
        },
        {
          provide: VSCodeService,
          useValue: { isAvailableRemotely: () => true, isElectron: true },
        },
        SettingsSaveFeedbackService,
        AdvancedOverviewStore,
      ],
    });
    TestBed.overrideComponent(OutputStyleConfigComponent, {
      remove: { imports: [OutputStyleEditorComponent] },
      add: { imports: [EditorStubComponent] },
    });
    feedback = TestBed.inject(SettingsSaveFeedbackService);

    fixture = TestBed.createComponent(OutputStyleConfigComponent);
    component = fixture.componentInstance;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    feedback.dismiss();
    fixture.nativeElement.remove();
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  it('marks the Output Style section as a glass reading plane', () => {
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('[data-testid="output-style-card"]')
        ?.getAttribute('data-glass-surface'),
    ).toBe('content');
  });

  it('reports the active style and count, and clears while loading or after a load error', () => {
    const overview = TestBed.inject(AdvancedOverviewStore);
    const segment = () =>
      overview.segments().find((item) => item.id === 'output-style');
    expect(segment()).toMatchObject({
      value: 'default',
      meta: '2 styles',
      tone: 'ok',
    });
    component.store.active.set({ name: 'Terse', tier: 'user', missing: false });
    fixture.detectChanges();
    expect(segment()).toMatchObject({ value: 'Terse', tone: 'ok' });
    component.store.loading.set(true);
    fixture.detectChanges();
    expect(segment()?.tone).toBe('idle');
    component.store.loading.set(false);
    component.store.failedOperation.set('list');
    fixture.detectChanges();
    expect(segment()).toMatchObject({ value: 'Not loaded', tone: 'idle' });
  });

  describe('parity outcome in the toast (Serious 2)', () => {
    it('a selection saved with a failed parity write shows the failure, not "Saved"', async () => {
      activate.mockImplementation(async () => {
        parityWarning.set('.claude/settings.json could not be written.');
        return true;
      });

      await component.onActivate({
        name: 'Terse',
        parity: { enabled: true, tier: 'project' },
      });

      expect(feedback.toast()).toEqual({
        tone: 'alert',
        message:
          'Your style is active in Ptah, but the settings file for the command line could not be updated.',
        canUndo: false,
      });
    });

    it('a selection whose parity write succeeded toasts "Saved" without Undo', async () => {
      await component.onActivate({
        name: 'Terse',
        parity: { enabled: true, tier: 'project' },
      });

      expect(feedback.toast()).toEqual({
        tone: 'status',
        message: 'Saved output style.',
        canUndo: false,
      });
    });

    it('names the parity file the host wrote in the toast (E2)', async () => {
      activate.mockImplementation(async () => {
        parityWrittenPath.set('.claude/settings.local.json');
        return true;
      });

      await component.onActivate({
        name: 'Terse',
        parity: { enabled: true, tier: 'local' },
      });

      expect(feedback.toast()).toEqual({
        tone: 'status',
        message: 'Saved output style. Saved to .claude/settings.local.json.',
        canUndo: false,
      });
    });

    it('tells the list the parity tier only after the activation succeeded (N3)', async () => {
      const list = fixture.debugElement.query(
        By.directive(OutputStyleListComponent),
      ).componentInstance as OutputStyleListComponent;
      const parityActivated = jest.spyOn(list, 'parityActivated');

      activate.mockResolvedValueOnce(false);
      await component.onActivate({
        name: 'Terse',
        parity: { enabled: true, tier: 'local' },
      });
      activate.mockRejectedValueOnce(new Error('transport'));
      await component.onActivate({
        name: 'Terse',
        parity: { enabled: true, tier: 'local' },
      });
      expect(parityActivated).not.toHaveBeenCalled();

      await component.onActivate({
        name: 'Terse',
        parity: { enabled: true, tier: 'local' },
      });
      expect(parityActivated).toHaveBeenCalledWith('local');
    });
  });

  it("passes the list's copy request through with its overwrite flag (item 16)", async () => {
    await component.onCopyToProject({ name: 'Terse', overwrite: false });
    await component.onCopyToProject({ name: 'Terse', overwrite: true });

    expect(copyToProjectTier.mock.calls).toEqual([
      ['Terse', false],
      ['Terse', true],
    ]);
  });

  describe('write failures in the toast', () => {
    it('a failed delete', async () => {
      remove.mockResolvedValueOnce(false);
      await component.onRemove({ name: 'Terse', tier: 'user' });
      expect(feedback.toast()).toEqual({
        tone: 'alert',
        message: 'Could not delete the output style.',
        canUndo: false,
      });
    });

    it('a style that could not be opened for editing', async () => {
      await component.onEdit({ name: 'Terse', tier: 'user' });
      expect(feedback.toast()).toEqual({
        tone: 'alert',
        message: 'Could not open that output style.',
        canUndo: false,
      });
      expect(component.view()).toBe('list');
    });

    it('a failed copy to the project', async () => {
      copyToProjectTier.mockResolvedValueOnce({
        code: 'WRITE_FAILED',
        message: 'x',
      });
      await component.onCopyToProject({ name: 'Terse', overwrite: false });
      expect(feedback.toast()).toEqual({
        tone: 'alert',
        message: 'Could not copy the output style to the project.',
        canUndo: false,
      });
    });

    it('a successful delete or copy shows nothing', async () => {
      await component.onRemove({ name: 'Terse', tier: 'user' });
      await component.onCopyToProject({ name: 'Terse', overwrite: false });
      expect(feedback.toast()).toBeNull();
    });
  });

  describe('returning from the editor', () => {
    it('clears only the editor session failures (Moderate 4)', () => {
      component.onCreate();
      component.showList();

      expect(dismissError).toHaveBeenCalledWith(['save', 'open']);
      expect(component.view()).toBe('list');
    });

    it("after a save, focuses the saved style's Edit button (Moderate 7)", async () => {
      component.onCreate();
      fixture.detectChanges();

      component.onSaved('Terse');
      fixture.detectChanges();
      await fixture.whenStable();

      const edit = fixture.nativeElement.querySelector(
        '[data-testid="output-style-row-Terse"] [data-testid="output-style-edit-button"]',
      );
      expect(document.activeElement).toBe(edit);
    });

    it('"New style" opens the editor for a new draft; it is off while a save runs (A-19)', () => {
      const newStyle = fixture.nativeElement.querySelector(
        '[data-testid="output-style-new-button"]',
      ) as HTMLButtonElement;
      expect(
        newStyle.closest('[data-testid="form-section-aside"]'),
      ).not.toBeNull();
      expect(newStyle.getAttribute('aria-label')).toBe(
        'Create new output style',
      );
      expect(newStyle.textContent?.trim()).toBe('New style');

      newStyle.click();
      fixture.detectChanges();
      expect(component.view()).toBe('editor');
      expect(component.draft()).toBeNull();
      expect(component.repair()).toBeNull();

      component.showList();
      (
        TestBed.inject(OutputStyleStore)
          .saving as unknown as WritableSignal<boolean>
      ).set(true);
      fixture.detectChanges();
      expect(newStyle.disabled).toBe(true);
      newStyle.click();
      expect(component.view()).toBe('list');
    });

    it('labels the card with the form-section heading and shows the section icon (F7, F20)', () => {
      const card = fixture.nativeElement.querySelector(
        '[data-testid="output-style-card"]',
      ) as HTMLElement;
      const heading = card.querySelector('h2') as HTMLElement;
      expect(heading.textContent?.trim()).toBe('Output style');
      expect(card.getAttribute('aria-labelledby')).toBe(heading.id);
      expect(card.id).toBe('advanced-output-style');
      expect(card.querySelectorAll('h2')).toHaveLength(1);
      expect(
        card.querySelector('[data-testid="form-section-icon"]'),
      ).not.toBeNull();
      expect(
        card.querySelector('[data-testid="form-section-description"]')
          ?.textContent,
      ).toContain('One style is active at a time.');
    });

    it('after a save with no editable row of that name, focuses "New style"', async () => {
      component.onCreate();
      fixture.detectChanges();

      component.onSaved('Renamed elsewhere');
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.activeElement?.getAttribute('data-testid')).toBe(
        'output-style-new-button',
      );
    });
  });

  describe('Visual reports switch', () => {
    const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const box = (): HTMLInputElement | null =>
      root().querySelector<HTMLInputElement>(
        '[data-testid="output-style-visual-reports-toggle"]',
      );

    it('sits inside the form section, directly above the style list', () => {
      const row = root().querySelector(
        'ptah-output-style-visual-reports-toggle',
      );
      expect(row?.closest('ptah-form-section')).not.toBeNull();
      expect(row?.nextElementSibling?.tagName.toLowerCase()).toBe(
        'ptah-output-style-list',
      );
    });

    it('shows the stored value, and off while the Visual Reports style is selected', () => {
      expect(box()?.checked).toBe(true);
      visualReportsBlocked.set(true);
      fixture.detectChanges();
      expect(box()?.checked).toBe(false);
      expect(box()?.disabled).toBe(true);
      visualReportsBlocked.set(false);
      fixture.detectChanges();
      expect(box()?.checked).toBe(true);
    });

    it('a click writes the requested value through the store', () => {
      box()?.click();
      expect(setVisualReports).toHaveBeenCalledWith(false);
    });

    it('is disabled until the store is ready, and a click then writes nothing', () => {
      visualReportsReady.set(false);
      fixture.detectChanges();

      expect(box()?.disabled).toBe(true);
      expect(
        root().querySelector(
          '[data-testid="output-style-visual-reports-blocked"]',
        ),
      ).toBeNull();
      box()?.click();
      box()?.dispatchEvent(new Event('change'));
      expect(setVisualReports).not.toHaveBeenCalled();

      visualReportsReady.set(true);
      fixture.detectChanges();
      expect(box()?.disabled).toBe(false);
    });

    it('shows the inline error only for a failed switch write', () => {
      const error = () =>
        root().querySelector(
          '[data-testid="output-style-visual-reports-error"]',
        );
      component.store.failedOperation.set('activate');
      fixture.detectChanges();
      expect(error()).toBeNull();
      component.store.failedOperation.set('visualReports');
      fixture.detectChanges();
      expect(error()?.getAttribute('role')).toBe('alert');
    });
  });
});
