import { TestBed } from '@angular/core/testing';
import {
  resolveMachineSecurityProfile,
  type MachineSecurityProfile,
} from '@ptah-extension/shared';
import type { MachineSecurityEditorViewModel } from '../../services/machines-store';
import {
  MachineSettingsEditorComponent,
  type MachineSettingsHostKey,
  type MachineSettingsReset,
} from './machine-settings-editor.component';

const LAN: MachineSecurityProfile = { preset: 'trusted-lan', overrides: {} };
const REMOTE: MachineSecurityProfile = { preset: 'remote-vps', overrides: {} };
const STRICT: MachineSecurityProfile = { preset: 'strict', overrides: {} };
const FINGERPRINT = 'SHA256:' + 'A'.repeat(43);
const OBSERVATION = {
  status: 'observed',
  host: 'horus',
  port: 22,
  observationId: 'obs',
  fingerprint: FINGERPRINT,
} as const;

function render(
  mode: 'add' | 'change-profile',
  draft: MachineSecurityProfile | null,
  saved: MachineSecurityProfile | null = null,
) {
  const fixture = TestBed.createComponent(MachineSettingsEditorComponent);
  const root: HTMLElement = fixture.nativeElement;
  const component = fixture.componentInstance;
  const setEditor = (
    profile: MachineSecurityProfile | null,
    applyResult: MachineSecurityEditorViewModel['applyResult'] = null,
  ) => {
    const editor: MachineSecurityEditorViewModel = {
      saved,
      draft: profile,
      effective: profile && resolveMachineSecurityProfile(profile),
      changed: !!profile && profile !== saved,
      applyResult,
    };
    fixture.componentRef.setInput('editor', editor);
    fixture.detectChanges();
  };
  const setHostKey = (
    changes: Partial<MachineSettingsHostKey['state']> = {},
    options: Partial<Omit<MachineSettingsHostKey, 'state'>> = {},
  ) => {
    const hostKey: MachineSettingsHostKey = {
      required: true,
      reading: false,
      canApply: false,
      ...options,
      state: {
        expectedFingerprint: '',
        observation: null,
        confirmation: null,
        stale: false,
        editorMatch: 'unchecked',
        editorConfirmed: false,
        ...changes,
      },
    };
    fixture.componentRef.setInput('hostKey', hostKey);
    fixture.detectChanges();
  };
  fixture.componentRef.setInput('mode', mode);
  setEditor(draft);
  const button = (label: string) => {
    const match = [...root.querySelectorAll('button')].find(
      (element) => element.textContent?.trim() === label,
    );
    if (!match) throw new Error(`Missing button ${label}`);
    return match;
  };
  const select = (field: string) => {
    const match = root.querySelector<HTMLSelectElement>(
      `select[id$="-${field}"]`,
    );
    if (!match) throw new Error(`Missing setting ${field}`);
    return match;
  };
  return { fixture, root, component, setEditor, setHostKey, button, select };
}

function selectValue(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

describe(MachineSettingsEditorComponent.name, () => {
  it('serves Add step 2 with explicit profile selection, required actions and Continue', () => {
    const { root, component, setEditor, button } = render('add', null);
    const onApply = jest.fn();
    const onChange = jest.fn((profile: MachineSecurityProfile) =>
      setEditor(profile),
    );
    component.profileChange.subscribe(onChange);
    component.apply.subscribe(onApply);

    expect(root.querySelectorAll('input[type="radio"]')).toHaveLength(3);
    expect(root.querySelector('[data-ptah-badge]')?.textContent).toContain(
      'Recommended',
    );
    expect(button('Continue').disabled).toBe(true);
    root.querySelector<HTMLInputElement>('input[value="strict"]')?.click();
    expect(onChange).toHaveBeenCalledWith(STRICT);
    expect(root.querySelector('input:checked')?.getAttribute('value')).toBe(
      'strict',
    );
    expect(root.textContent).toContain(
      'Install and verify a tunnel-only key. It is required for connection.',
    );
    expect(root.textContent).toContain(
      'Paste the expected fingerprint and verify that it matches.',
    );
    expect(root.textContent).toContain(
      'Use an available OS keyring to protect the credential.',
    );
    button('Continue').click();
    expect(onApply).toHaveBeenCalledWith(STRICT);
  });

  it('keeps explicit equal values across presets and emits per-field and all resets', () => {
    const start: MachineSecurityProfile = {
      ...REMOTE,
      overrides: { hostKey: 'confirm', tunnelKey: 'offered' },
    };
    const { root, component, setEditor, button, select } = render('add', start);
    const onReset = jest.fn((event: MachineSettingsReset) =>
      setEditor(event.profile),
    );
    const onChange = jest.fn((profile: MachineSecurityProfile) =>
      setEditor(profile),
    );
    component.profileChange.subscribe(onChange);
    component.resetRequested.subscribe(onReset);

    expect(select('hostKey').value).toBe('confirm');
    root.querySelector<HTMLInputElement>('input[value="strict"]')?.click();
    expect(onChange).toHaveBeenLastCalledWith({
      ...STRICT,
      overrides: start.overrides,
    });
    expect(root.textContent).toContain('Custom (based on Strict)');
    expect(root.textContent).toContain('Weaker than preset');
    expect(root.textContent).toContain(
      'Changed policy: tunnel key is no longer required',
    );
    root.querySelector<HTMLInputElement>('input[value="remote-vps"]')?.click();
    expect(onChange).toHaveBeenLastCalledWith(start);
    expect(select('hostKey').value).toBe('confirm');

    root
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Reset SSH host key to preset"]',
      )
      ?.click();
    expect(onReset).toHaveBeenLastCalledWith({
      field: 'hostKey',
      profile: { ...REMOTE, overrides: { tunnelKey: 'offered' } },
    });
    expect(select('hostKey').value).toBe('');

    selectValue(select('hostKey'), 'confirm');
    expect(onChange).toHaveBeenLastCalledWith(start);
    button('Reset all overrides to preset').click();
    expect(onReset).toHaveBeenLastCalledWith({ field: 'all', profile: REMOTE });
  });

  it('associates host and invalid selection errors with their field and keeps Cancel available', () => {
    const { fixture, root, component, button, select } = render('add', REMOTE);
    const onCancel = jest.fn();
    const onChange = jest.fn();
    component.cancelRequested.subscribe(onCancel);
    component.profileChange.subscribe(onChange);

    fixture.componentRef.setInput('fieldErrors', {
      tokenStorage: 'Choose a supported credential store.',
    });
    fixture.detectChanges();
    const storage = select('tokenStorage');
    const errorId = storage.getAttribute('aria-describedby');
    expect(storage.getAttribute('aria-invalid')).toBe('true');
    expect(root.querySelector(`[id="${errorId}"]`)?.textContent).toContain(
      'Choose a supported credential store.',
    );
    expect(button('Continue').disabled).toBe(true);

    const input = select('hostKey');
    const invalidOption = new Option('Unknown', 'invalid');
    input.add(invalidOption);
    selectValue(input, 'invalid');
    fixture.detectChanges();
    expect(onChange).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(root.textContent).toContain('Choose a valid setting.');
    button('Cancel').click();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('shows saved-to-draft changes, current-connection and exact later-enforcement labels in Change profile', () => {
    const { root, setEditor, setHostKey, button, component } = render(
      'change-profile',
      LAN,
      LAN,
    );
    const onApply = jest.fn();
    const onConfirm = jest.fn();
    component.apply.subscribe(onApply);
    component.confirmFingerprint.subscribe(onConfirm);
    expect(button('Apply profile').disabled).toBe(true);
    expect(root.textContent).toContain('No changes to apply.');

    setEditor(REMOTE);
    setHostKey();
    const text = root.textContent ?? '';
    expect(text).toContain(
      'Saved Show fingerprint, pin on first connection → Draft Confirm fingerprint, then pin',
    );
    expect(text).toContain('Compare and confirm the fingerprint.');
    expect(text).toContain(
      'Ptah revalidates the connection requirements and reconnects before showing Connected.',
    );
    const laterRows = [
      ...root.querySelectorAll('[data-ptah-description-row]'),
    ].filter((row) =>
      row.textContent?.includes('Saved — enforced in a later update'),
    );
    expect(
      laterRows.map((row) => row.querySelector('dt')?.textContent?.trim()),
    ).toEqual([
      'Workspace access mode',
      'Remote permission ceiling',
      'Token lifetime',
      'Audit retention',
    ]);
    const currentRows = [
      ...root.querySelectorAll('[data-ptah-description-row]'),
    ].filter((row) => row.textContent?.includes('Current connection'));
    expect(
      currentRows.map((row) => row.querySelector('dt')?.textContent?.trim()),
    ).toEqual(['SSH host key', 'SSH tunnel key', 'Token storage']);
    setHostKey({ observation: OBSERVATION });
    button('Confirm fingerprint').click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(button('Apply profile').disabled).toBe(true);
    setHostKey(
      { observation: OBSERVATION, editorConfirmed: true },
      { canApply: true },
    );
    button('Apply profile').click();
    expect(onApply).toHaveBeenCalledWith(REMOTE);
  });

  it('exposes verification events and displays mismatch distinctly from stale proof', () => {
    const { root, component, setEditor, setHostKey, button } = render(
      'change-profile',
      STRICT,
      REMOTE,
    );
    const onRead = jest.fn();
    const onCheck = jest.fn();
    const onText = jest.fn();
    component.readHostKey.subscribe(onRead);
    component.checkFingerprint.subscribe(onCheck);
    component.expectedFingerprintChange.subscribe(onText);

    setHostKey();
    const fingerprint =
      root.querySelector<HTMLInputElement>('input[type="text"]');
    expect(fingerprint).not.toBeNull();
    if (!fingerprint) throw new Error('Missing fingerprint input');
    fingerprint.value = FINGERPRINT;
    fingerprint.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onText).toHaveBeenCalledWith(FINGERPRINT);
    button('Read host key').click();
    expect(onRead).toHaveBeenCalledTimes(1);

    setHostKey({
      observation: OBSERVATION,
      expectedFingerprint: FINGERPRINT,
    });
    expect(root.textContent).toContain(FINGERPRINT);
    button('Check fingerprint').click();
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(button('Apply profile').disabled).toBe(true);

    setHostKey({ stale: true });
    setEditor(STRICT, { status: 'fingerprint-mismatch' });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'host reported a fingerprint mismatch',
    );
    expect(root.textContent).not.toContain('machine settings are stale');
    expect(button('Apply profile').disabled).toBe(true);

    setEditor(STRICT, { status: 'stale' });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'machine settings are stale',
    );
    expect(root.textContent).not.toContain(
      'host reported a fingerprint mismatch',
    );
    expect(button('Apply profile').disabled).toBe(true);
  });
});
