import { VSCodeService } from '@ptah-extension/core';
import { By } from '@angular/platform-browser';
import { PtahRichSelectComponent } from '@ptah-extension/ui';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { CliAdapterManifest } from '@ptah-extension/shared';
import { CliLaneDefaultCellComponent } from './cli-lane-default-cell.component';

const supported = { state: 'supported' as const };
const unsupported = {
  state: 'unsupported' as const,
  reason: 'Native enforcement is unverified.',
};
const manifest: CliAdapterManifest = {
  messaging: {
    steer: supported,
    interrupt: supported,
    continuation: supported,
    resume: supported,
  },
  roleChannel: 'task-prompt',
  permissionModes: {
    plan: { ...supported, networkModes: ['deny'] },
    ask: { ...unsupported, networkModes: [] },
    'auto-edit': { ...supported, networkModes: ['deny', 'allow'] },
    yolo: { ...supported, networkModes: ['allow'] },
  },
  networkModes: { deny: supported, allow: supported },
  mcp: supported,
  limitReader: { state: 'no-reliable-source' },
};
const cursorManifest: CliAdapterManifest = {
  ...manifest,
  permissionModes: {
    plan: {
      ...unsupported,
      reason: 'Plan has no local proof.',
      networkModes: [],
    },
    ask: { ...unsupported, reason: 'Ask has no binding.', networkModes: [] },
    'auto-edit': {
      ...unsupported,
      reason: 'Scoped edit has no binding.',
      networkModes: [],
    },
    yolo: { ...supported, networkModes: ['allow'] },
  },
};

describe('CliLaneDefaultCellComponent', () => {
  afterEach(() => {
    document
      .querySelectorAll('.cdk-overlay-container')
      .forEach((node) => node.replaceChildren());
  });

  async function confirmation(
    fixture: ComponentFixture<CliLaneDefaultCellComponent>,
  ): Promise<HTMLElement> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const dialog = document.querySelector<HTMLElement>('.cdk-dialog-container');
    if (!dialog) throw new Error('Expected the full-access confirmation');
    return dialog;
  }
  function setup(
    cli: 'codex' | 'ptah-cli' | 'cursor' = 'codex',
    value?: { permission?: 'plan' | 'yolo'; network?: 'allow' | 'deny' },
  ) {
    const fixture = TestBed.createComponent(CliLaneDefaultCellComponent);
    fixture.componentRef.setInput('cli', cli);
    fixture.componentRef.setInput('name', cli);
    fixture.componentRef.setInput('manifest', manifest);
    fixture.componentRef.setInput('saved', value);
    fixture.detectChanges();
    return fixture;
  }

  function combobox(
    fixture: ReturnType<typeof setup>,
    name: string,
  ): PtahRichSelectComponent<string> {
    const control = fixture.debugElement
      .queryAll(By.directive(PtahRichSelectComponent))
      .map(
        (element) =>
          element.componentInstance as PtahRichSelectComponent<string>,
      )
      .find((component) => component.label() === name);
    if (!control) throw new Error(`No combobox named "${name}"`);
    return control;
  }

  it('disables remote full-access escalation without emitting a write, preserving the saved value', () => {
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
      .mockReturnValue(true);
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    const selected = jest.fn();
    fixture.componentInstance.selected.subscribe(selected);
    expect(
      fixture.componentInstance
        .permissionOptions()
        .find((option) => option.value === 'yolo'),
    ).toMatchObject({ disabled: true });
    expect(fixture.componentInstance.permissionLabel()).toBe('Plan only');
    fixture.componentInstance['choosePermission']('yolo');
    expect(selected).not.toHaveBeenCalled();
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
    fixture.componentInstance['choosePermission']('auto-edit');
    expect(selected).toHaveBeenCalledTimes(1);
  });

  it('filters unsupported options and restricts network by selected permission', () => {
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    expect(
      Array.from(
        combobox(fixture, 'codex permission default').options(),
        (option) => option.value,
      ),
    ).toEqual(['plan', 'auto-edit', 'yolo']);
    expect(
      Array.from(
        combobox(fixture, 'codex network default').options(),
        (option) => option.value,
      ),
    ).toEqual(['deny']);
  });

  it('uses human labels in compact, wide and card controls without changing values', () => {
    const fixture = setup('codex', {
      permission: 'auto-edit',
      network: 'allow',
    });
    for (const layout of ['compact', 'wide', 'card']) {
      fixture.componentRef.setInput('layout', layout);
      fixture.detectChanges();
      expect(combobox(fixture, 'codex permission default').options()).toEqual([
        { value: 'plan', label: 'Plan only' },
        { value: 'auto-edit', label: 'Auto edit' },
        { value: 'yolo', label: 'Yolo' },
      ]);
      expect(combobox(fixture, 'codex network default').options()).toEqual([
        { value: 'deny', label: 'Blocked' },
        { value: 'allow', label: 'Allowed' },
      ]);
      expect(combobox(fixture, 'codex permission default').value()).toBe(
        'auto-edit',
      );
      expect(combobox(fixture, 'codex network default').value()).toBe('allow');
    }
  });

  it('keeps compact cells label-free and names each designed select', () => {
    const fixture = setup('codex', {
      permission: 'auto-edit',
      network: 'allow',
    });
    fixture.componentRef.setInput('showCaption', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('ptah-field')).toBeNull();
    expect(fixture.nativeElement.querySelector('select')).toBeNull();
    expect(combobox(fixture, 'codex permission default').value()).toBe(
      'auto-edit',
    );
    expect(combobox(fixture, 'codex network default').value()).toBe('allow');
  });

  it('sets the layout as a host attribute, not as class bindings', () => {
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    fixture.componentRef.setInput('layout', 'card');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.getAttribute('data-layout')).toBe('card');
    expect(
      host.querySelector(
        '.card-layout, .compact, .wide, .gap-2, .gap-3, .grid-cols-2',
      ),
    ).toBeNull();
    expect(
      [...host.querySelectorAll('label')].map((label) =>
        label.textContent?.trim(),
      ),
    ).toEqual(['Permission', 'Network']);
    expect(
      [...host.querySelectorAll('[role="combobox"]')].map((select) =>
        select.getAttribute('aria-label'),
      ),
    ).toEqual(['codex permission default', 'codex network default']);
    expect(host.querySelectorAll('ptah-field')).toHaveLength(2);
    expect(
      [...host.querySelectorAll('[data-ptah-field]')].map((field) =>
        field.getAttribute('data-size'),
      ),
    ).toEqual(['sm', 'sm']);
  });

  it('keeps unavailable Network in its compact field with the reason as its description', async () => {
    const fixture = setup('codex');
    fixture.componentRef.setInput('layout', 'card');
    fixture.componentRef.setInput('manifest', {
      ...manifest,
      permissionModes: {
        ...manifest.permissionModes,
        plan: {
          ...manifest.permissionModes.plan,
          state: 'unsupported',
          reason: 'Grok exposes no native read-only plan flag.',
        },
      },
      networkModes: {
        deny: {
          ...unsupported,
          reason: 'Grok exposes no native read-only plan flag.',
        },
        allow: {
          ...unsupported,
          reason: 'Grok exposes no native read-only plan flag.',
        },
      },
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const fields = host.querySelectorAll('ptah-field');
    expect(
      fields[1].querySelector('button[ptahFieldTrigger]')?.textContent?.trim(),
    ).toBe('Unavailable');
    const trigger = fields[1].querySelector<HTMLButtonElement>(
      'button[aria-label="More about Network"]',
    );
    expect(trigger).not.toBeNull();
    trigger?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    const descriptionId = fields[1]
      .querySelector('button[ptahFieldTrigger]')
      ?.getAttribute('aria-describedby');
    expect(descriptionId).toBeTruthy();
    expect(
      fields[1].querySelector(`[id="${descriptionId}"]`)?.textContent?.trim(),
    ).toBe('Grok exposes no native read-only plan flag.');
    expect(fields[1].querySelector('.ptah-field__message')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent?.trim()).toBe(
      'Grok exposes no native read-only plan flag.',
    );
    for (const label of host.querySelectorAll<HTMLLabelElement>('label[for]')) {
      const control = host.querySelector<HTMLElement>(
        `[id="${label.htmlFor}"]`,
      );
      expect(control).not.toBeNull();
      expect(control?.id).toBe(label.htmlFor);
    }
    expect(host.querySelector('.defaults-warning')).toBeNull();
  });

  it('keeps a long manifest reason intact in the Network info popover', async () => {
    const fixture = setup('codex');
    const reason =
      'Native enforcement is unverified. This adapter cannot enforce a network boundary for this permission mode, so choose another verified mode before starting a lane.';
    fixture.componentRef.setInput('layout', 'card');
    fixture.componentRef.setInput('manifest', {
      ...manifest,
      permissionModes: { ask: { ...unsupported, reason, networkModes: [] } },
      networkModes: {
        deny: { ...unsupported, reason },
        allow: { ...unsupported, reason },
      },
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="More about Network"]',
    );
    expect(trigger).not.toBeNull();
    trigger?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    expect(
      document
        .querySelector('[role="dialog"][aria-label="More about Network"]')
        ?.textContent?.trim(),
    ).toBe(reason);
    fixture.destroy();
  });

  it('ties unavailable Permission and Network labels to disabled controls', () => {
    const fixture = setup('codex');
    fixture.componentRef.setInput('layout', 'card');
    fixture.componentRef.setInput('manifest', {
      ...manifest,
      permissionModes: {},
      networkModes: {},
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const labels = host.querySelectorAll<HTMLLabelElement>('label[for]');
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      const control = host.querySelector<HTMLButtonElement>(
        `button[id="${label.htmlFor}"]`,
      );
      expect(control).not.toBeNull();
      expect(control?.disabled).toBe(true);
      expect(control?.textContent?.trim()).toBe('Unavailable');
    }
  });

  it('shows the saved choice when the manifest and the saved row arrive together', () => {
    // Reload path: options render in the same pass as the value. A bound
    // select value with no matching option yet fell back to the first
    // option ("plan" / "deny"), so a saved auto-edit looked like Plan.
    const fixture = TestBed.createComponent(CliLaneDefaultCellComponent);
    fixture.componentRef.setInput('cli', 'codex');
    fixture.componentRef.setInput('name', 'Codex');
    fixture.componentRef.setInput('manifest', manifest);
    fixture.componentRef.setInput('saved', {
      permission: 'auto-edit',
      network: 'allow',
    });
    fixture.detectChanges();
    expect(combobox(fixture, 'Codex permission default').value()).toBe(
      'auto-edit',
    );
    expect(combobox(fixture, 'Codex network default').value()).toBe('allow');
  });

  it('shows reasons and shared Ptah scope', () => {
    const fixture = setup('ptah-cli');
    expect(fixture.nativeElement.textContent).toContain(
      'Shared by all Ptah CLI providers',
    );
    expect(fixture.nativeElement.textContent).toContain('built-in');
    fixture.componentRef.setInput('manifest', {
      ...manifest,
      permissionModes: { ask: { ...unsupported, networkModes: [] } },
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unavailable');
    expect(fixture.nativeElement.textContent).toContain(
      'Native enforcement is unverified.',
    );
    expect(fixture.nativeElement.querySelector('[tabindex="0"]')).toBeTruthy();
  });

  it('shows the reason as visible wrapping text, not hidden text, when showReason is set (lane detail)', () => {
    const fixture = setup();
    fixture.componentRef.setInput('manifest', undefined);
    fixture.componentRef.setInput('field', 'permission');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.sr-only')?.textContent).toBe(
      'No verified mode is available.',
    );
    fixture.componentRef.setInput('showReason', true);
    fixture.detectChanges();
    expect(host.querySelector('.sr-only')).toBeNull();
    expect(host.querySelector('.defaults-reason')?.textContent?.trim()).toBe(
      '— No verified mode is available.',
    );
  });

  it('explains Cursor permission modes that cannot be selected', () => {
    const fixture = setup('cursor');
    fixture.componentRef.setInput('layout', 'wide');
    fixture.componentRef.setInput('manifest', cursorManifest);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'plan unavailable: Plan has no local proof.',
    );
    expect(fixture.nativeElement.textContent).toContain(
      'ask unavailable: Ask has no binding.',
    );
    expect(fixture.nativeElement.textContent).toContain(
      'auto-edit unavailable: Scoped edit has no binding.',
    );
    // Its only verified mode is the built-in default, so the cell shows yolo, not "Select mode".
    expect(fixture.nativeElement.textContent).not.toContain(
      'Unsupported combination',
    );
    expect(combobox(fixture, 'cursor permission default').value()).toBe('yolo');
  });

  it('saves Cursor yolo without a full-access dialog when yolo is already the built-in default', async () => {
    const fixture = setup('cursor');
    fixture.componentRef.setInput('layout', 'wide');
    fixture.componentRef.setInput('manifest', cursorManifest);
    fixture.detectChanges();
    const selected = jest.fn();
    fixture.componentInstance.selected.subscribe(selected);
    expect(combobox(fixture, 'cursor permission default').value()).toBe('yolo');
    (
      fixture.componentInstance as unknown as {
        choosePermission(value: unknown): void;
      }
    ).choosePermission('yolo');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
    expect(selected).toHaveBeenCalledWith({
      permission: 'yolo',
      network: 'allow',
    });
  });

  it('shows the built-in yolo default with network allowed when nothing is saved', () => {
    const fixture = setup('codex');
    expect(combobox(fixture, 'codex permission default').value()).toBe('yolo');
    expect(combobox(fixture, 'codex network default').value()).toBe('allow');
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('requires confirmation for full auto and cancel preserves the saved choice', async () => {
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    const selected = jest.fn();
    fixture.componentInstance.selected.subscribe(selected);
    const select = combobox(fixture, 'codex permission default');
    select.value.set('yolo');
    fixture.detectChanges();
    expect(selected).not.toHaveBeenCalled();
    expect(select.value()).toBe('plan');
    const dialog = await confirmation(fixture);
    expect(dialog.textContent).toContain('Confirm full access');
    dialog.querySelector<HTMLButtonElement>('button')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
    expect(selected).not.toHaveBeenCalled();
  });

  const resetControl = (fixture: ReturnType<typeof setup>) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label^="Reset to default"]',
    );

  it('confirms a reset that raises a saved plan to the built-in full-access default', async () => {
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    const reset = jest.fn();
    fixture.componentInstance.resetRequested.subscribe(reset);
    resetControl(fixture)?.click();
    const dialog = await confirmation(fixture);
    expect(reset).not.toHaveBeenCalled();
    Array.from(dialog.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Confirm')
      ?.click();
    fixture.detectChanges();
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('resets a saved yolo default to the built-in yolo default without confirmation', async () => {
    const fixture = setup('codex', { permission: 'yolo', network: 'allow' });
    const reset = jest.fn();
    fixture.componentInstance.resetRequested.subscribe(reset);
    expect(fixture.nativeElement.textContent).toContain('Saved default');
    const resetButton = resetControl(fixture);
    // Icon-only: the value is in the accessible name and the tooltip, not in visible text.
    expect(resetButton?.getAttribute('aria-label')).toBe(
      'Reset to default (Auto \u2014 full access)',
    );
    expect(resetButton?.textContent?.trim()).toBe('');
    expect(resetButton?.querySelector('lucide-angular')).not.toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain(
      'More default actions',
    );
    resetButton?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('shows no reset without a saved default', () => {
    const fixture = setup('codex');
    expect(resetControl(fixture)).toBeNull();
    fixture.componentRef.setInput('resetVisibility', 'always');
    fixture.detectChanges();
    expect(resetControl(fixture)).toBeNull();
  });

  it('resetVisibility "auto" (default) hides the compact reset when the caption is off', () => {
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    expect(fixture.componentInstance.resetVisibility()).toBe('auto');
    fixture.componentRef.setInput('showCaption', false);
    fixture.detectChanges();
    expect(resetControl(fixture)).toBeNull();
  });

  it('resetVisibility "always" shows the compact reset without a caption and it emits', () => {
    const fixture = setup('ptah-cli', { permission: 'yolo' });
    fixture.componentRef.setInput('showCaption', false);
    fixture.componentRef.setInput('resetVisibility', 'always');
    fixture.detectChanges();
    const reset = jest.fn();
    fixture.componentInstance.resetRequested.subscribe(reset);
    expect(fixture.nativeElement.textContent).not.toContain('Saved default');
    const resetButton = resetControl(fixture);
    expect(resetButton?.getAttribute('aria-label')).toBe(
      'Reset to default (Auto \u2014 full access)',
    );
    resetButton?.click();
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('disables the reset with the cell and then emits nothing', () => {
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    const reset = jest.fn();
    fixture.componentInstance.resetRequested.subscribe(reset);
    expect(resetControl(fixture)?.disabled).toBe(true);
    fixture.componentInstance.requestReset();
    expect(reset).not.toHaveBeenCalled();
  });

  it('the reset layout shows the icon-only reset when the caller projects no control', () => {
    const fixture = setup('codex', { permission: 'yolo', network: 'allow' });
    fixture.componentRef.setInput('layout', 'reset');
    fixture.detectChanges();
    const reset = jest.fn();
    fixture.componentInstance.resetRequested.subscribe(reset);
    const resetButton = resetControl(fixture);
    expect(resetButton?.textContent?.trim()).toBe('');
    expect(
      fixture.nativeElement.querySelectorAll(
        'button[aria-label^="Reset to default"]',
      ),
    ).toHaveLength(1);
    resetButton?.click();
    expect(reset).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('saved', undefined);
    fixture.detectChanges();
    expect(resetControl(fixture)).toBeNull();
  });

  it('the wide layout keeps its "More default actions" menu', () => {
    const fixture = setup('codex', { permission: 'plan', network: 'deny' });
    fixture.componentRef.setInput('layout', 'wide');
    fixture.detectChanges();
    expect(resetControl(fixture)).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('More default actions');
  });

  it.each([false, true])(
    'emits the confirmed full-auto choice on desktop or capable device (remote: %s)',
    async (remote) => {
      jest
        .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
        .mockReturnValue(remote);
      jest
        .spyOn(TestBed.inject(VSCodeService), 'remoteCapabilities', 'get')
        .mockReturnValue({
          v: 2,
          permissionCeiling: 'yolo',
          alwaysAllow: true,
          unavailable: [],
        });
      const fixture = setup('codex', { permission: 'plan', network: 'deny' });
      const selected = jest.fn();
      fixture.componentInstance.selected.subscribe(selected);
      const select = combobox(fixture, 'codex permission default');
      select.value.set('yolo');
      const dialog = await confirmation(fixture);
      const confirm = Array.from(dialog.querySelectorAll('button')).find(
        (button) => button.textContent?.trim() === 'Confirm',
      );
      confirm?.click();
      fixture.detectChanges();
      expect(selected).toHaveBeenCalledWith({
        permission: 'yolo',
        network: 'allow',
      });
    },
  );

  it('shows unsupported saved pairs from the shared resolver', () => {
    const fixture = setup('codex', { permission: 'plan', network: 'allow' });
    expect(fixture.nativeElement.textContent).toContain(
      'Unsupported combination',
    );
  });

  it('shows an unsupported saved pair in the card layout when no network choice remains', () => {
    const fixture = setup('codex', { permission: 'plan', network: 'allow' });
    fixture.componentRef.setInput('layout', 'card');
    fixture.componentRef.setInput('manifest', {
      ...manifest,
      permissionModes: { ask: { ...unsupported, networkModes: [] } },
    });
    fixture.detectChanges();
    const warning = fixture.nativeElement.querySelector('.defaults-warning');
    expect(warning?.textContent).toContain(
      'Saved CLI lane default has no supported permission/network pair.',
    );
  });

  it('opens Permission, Network and Reset from one Defaults action', async () => {
    const fixture = setup('ptah-cli', { permission: 'yolo', network: 'allow' });
    fixture.componentRef.setInput('layout', 'defaults');
    fixture.componentRef.setInput('showCaption', false);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const action = host.querySelector<HTMLButtonElement>(
      '[data-testid="lanes-defaults-action"]',
    );
    expect(action?.textContent?.trim()).toBe('Defaults');
    expect(host.querySelector('[role="combobox"]')).toBeNull();
    expect(host.querySelector('button[aria-label^="Reset"]')).toBeNull();
    action?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const panel = document.querySelector('.cdk-overlay-pane');
    expect(panel?.textContent).toContain('Permission');
    expect(panel?.textContent).toContain('Network');
    const reset = panel?.querySelector<HTMLButtonElement>(
      'button[aria-label^="Reset"]',
    );
    expect(reset?.textContent?.trim()).toBe('Reset');
    expect(host.querySelector('[role="combobox"]')).toBeNull();
  });

  it('blocks remote reset and explicit full-access escalation when saved Codex row holds only network: allow', () => {
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
      .mockReturnValue(true);
    const fixture = setup('codex', { network: 'allow' });
    const resetRequested = jest.fn();
    const selected = jest.fn();
    fixture.componentInstance.resetRequested.subscribe(resetRequested);
    fixture.componentInstance.selected.subscribe(selected);

    expect(fixture.componentInstance.remoteResetBlocked()).toBe(true);
    expect(
      fixture.componentInstance
        .permissionOptions()
        .find((option) => option.value === 'yolo'),
    ).toMatchObject({ disabled: true });
    fixture.componentInstance.requestReset();
    fixture.componentInstance['choosePermission']('yolo');
    expect(resetRequested).not.toHaveBeenCalled();
    expect(selected).not.toHaveBeenCalled();
  });
});
