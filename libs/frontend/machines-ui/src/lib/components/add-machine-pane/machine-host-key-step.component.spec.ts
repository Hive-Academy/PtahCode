import { TestBed } from '@angular/core/testing';
import type { MachineSecuritySettings } from '@ptah-extension/shared';
import type { MachineSecurityFlowViewModel } from '../../services/machines-store';
import { MachineHostKeyStepComponent } from './machine-host-key-step.component';

type HostKeyState = MachineSecurityFlowViewModel['hostKey'];

const FINGERPRINT = 'SHA256:' + 'A'.repeat(43);
const DIFFERENT_FINGERPRINT = 'SHA256:' + 'B'.repeat(43);
const OBSERVATION = {
  status: 'observed',
  observationId: 'host-key-1',
  host: '2001:db8::1',
  port: 222,
  fingerprint: FINGERPRINT,
} as const;
const STATE: HostKeyState = {
  expectedFingerprint: '',
  observation: OBSERVATION,
  confirmation: null,
  stale: false,
  editorMatch: 'unchecked',
};

function render(policy: MachineSecuritySettings['hostKey'], initial = STATE) {
  const fixture = TestBed.createComponent(MachineHostKeyStepComponent);
  const root: HTMLElement = fixture.nativeElement;
  fixture.componentRef.setInput('alias', 'worker-alias');
  fixture.componentRef.setInput('policy', policy);
  const setState = (state: HostKeyState) => {
    fixture.componentRef.setInput('state', state);
    fixture.detectChanges();
  };
  const button = (label: string) => {
    const match = Array.from(root.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label,
    );
    if (!match) throw new Error('Missing button ' + label);
    return match;
  };
  const click = (label: string) => button(label).click();
  const edit = (value: string) => {
    const field = root.querySelector('input');
    if (!field) throw new Error('Missing fingerprint input');
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const continueRequested = jest.fn();
  const confirmHostKey = jest.fn();
  const readHostKey = jest.fn();
  const expectedFingerprintChange = jest.fn();
  fixture.componentInstance.continueRequested.subscribe(continueRequested);
  fixture.componentInstance.confirmHostKey.subscribe(confirmHostKey);
  fixture.componentInstance.readHostKey.subscribe(readHostKey);
  fixture.componentInstance.expectedFingerprintChange.subscribe(
    expectedFingerprintChange,
  );
  setState(initial);
  return {
    fixture,
    root,
    setState,
    button,
    click,
    edit,
    continueRequested,
    confirmHostKey,
    readHostKey,
    expectedFingerprintChange,
  };
}

describe('MachineHostKeyStepComponent', () => {
  it('shows the resolved endpoint and requires explicit Remote confirmation before continuing', () => {
    const view = render('confirm');
    expect(view.root.textContent).toContain('worker-alias');
    expect(view.root.textContent).toContain('[2001:db8::1]:222');
    expect(view.root.querySelector('ptah-copy-command')?.textContent).toContain(
      FINGERPRINT,
    );
    expect(view.root.querySelector('input')).toBeNull();
    view.click('Continue');
    expect(view.continueRequested).not.toHaveBeenCalled();

    view.click('The fingerprint matches — pin it');
    expect(view.confirmHostKey).toHaveBeenCalledTimes(1);
    expect(view.button('Continue').disabled).toBe(true);
    view.setState({
      ...STATE,
      confirmation: { status: 'verified', fingerprint: FINGERPRINT },
    });
    view.click('Continue');
    expect(view.continueRequested).toHaveBeenCalledTimes(1);
  });

  it('shows the LAN fingerprint and waits for the host to accept the pin', () => {
    const view = render('auto-pin');
    expect(view.root.textContent).toContain('first successful connection');
    expect(view.root.textContent).toContain(FINGERPRINT);
    expect(view.root.querySelector('input')).toBeNull();
    view.click('Pin on first connection');
    expect(view.confirmHostKey).toHaveBeenCalledTimes(1);
    expect(view.button('Continue').disabled).toBe(true);
    view.setState({
      ...STATE,
      confirmation: {
        status: 'pending-first-connect',
        fingerprint: FINGERPRINT,
      },
    });
    expect(view.button('Continue').disabled).toBe(false);
  });

  it('passes Strict edits to the mount and keeps earlier proof retired after restoring the same text', () => {
    const view = render('paste');
    expect(view.button('Check fingerprint').disabled).toBe(true);
    expect(view.root.querySelector('label')?.textContent).toContain(
      'Expected fingerprint',
    );
    view.edit(' ' + FINGERPRINT + ' ');
    expect(view.expectedFingerprintChange).toHaveBeenLastCalledWith(
      ' ' + FINGERPRINT + ' ',
    );

    const checked: HostKeyState = {
      ...STATE,
      expectedFingerprint: FINGERPRINT,
      confirmation: { status: 'verified', fingerprint: FINGERPRINT },
    };
    view.setState({ ...STATE, expectedFingerprint: FINGERPRINT });
    view.click('Check fingerprint');
    expect(view.confirmHostKey).toHaveBeenCalledTimes(1);
    view.setState(checked);
    expect(view.button('Continue').disabled).toBe(false);

    view.edit(DIFFERENT_FINGERPRINT);
    view.setState({
      ...checked,
      expectedFingerprint: DIFFERENT_FINGERPRINT,
      stale: true,
      confirmation: null,
    });
    view.edit(FINGERPRINT);
    view.setState({ ...checked, stale: true, confirmation: null });
    expect(view.root.textContent).toContain('Host-key check is stale');
    expect(view.root.textContent).not.toContain('Fingerprint does not match');
    expect(view.button('Check fingerprint').disabled).toBe(true);
    expect(view.button('Continue').disabled).toBe(true);

    view.click('Read the key again');
    expect(view.readHostKey).toHaveBeenCalledTimes(1);
    view.fixture.componentRef.setInput('reading', true);
    view.setState({
      ...STATE,
      observation: null,
      expectedFingerprint: FINGERPRINT,
    });
    expect(view.button('Continue').disabled).toBe(true);
    view.fixture.componentRef.setInput('reading', false);
    view.setState({
      ...STATE,
      expectedFingerprint: FINGERPRINT,
      observation: { ...OBSERVATION, observationId: 'host-key-2' },
    });
    expect(view.button('Check fingerprint').disabled).toBe(false);
    expect(view.button('Continue').disabled).toBe(true);
  });

  it('shows a fresh mismatch and guards continuation when the active observation changes', () => {
    const view = render('paste', {
      ...STATE,
      expectedFingerprint: DIFFERENT_FINGERPRINT,
    });
    view.click('Check fingerprint');
    expect(view.confirmHostKey).toHaveBeenCalledTimes(1);
    view.setState({
      ...STATE,
      expectedFingerprint: DIFFERENT_FINGERPRINT,
      confirmation: { status: 'failed', reason: 'fingerprint-mismatch' },
    });
    expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
      'Fingerprint does not match',
    );
    expect(view.root.textContent).not.toContain('Host-key check is stale');
    expect(view.root.querySelector('input')?.getAttribute('aria-invalid')).toBe(
      'true',
    );
    view.setState({
      ...STATE,
      expectedFingerprint: DIFFERENT_FINGERPRINT,
      confirmation: { status: 'verified', fingerprint: DIFFERENT_FINGERPRINT },
    });
    expect(view.button('Continue').disabled).toBe(true);
  });

  it.each([
    ['ssh-unreachable', 'SSH host unreachable'],
    ['openssh-too-old', 'Update OpenSSH'],
  ] as const)('shows actionable copy for %s', (reason, message) => {
    const view = render('auto-pin', {
      ...STATE,
      observation: { status: 'failed', reason },
    });
    expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
      message,
    );
    expect(view.button('Continue').disabled).toBe(true);
    view.click('Read the key again');
    expect(view.readHostKey).toHaveBeenCalledTimes(1);
  });
});
