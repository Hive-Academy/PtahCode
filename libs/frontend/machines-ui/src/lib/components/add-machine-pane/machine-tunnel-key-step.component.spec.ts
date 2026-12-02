import { Clipboard } from '@angular/cdk/clipboard';
import { TestBed } from '@angular/core/testing';
import type { MachineSecuritySettings } from '@ptah-extension/shared';
import type {
  MachineSecurityFlowViewModel,
  MachineSecurityFocusIntent,
} from '../../services/machines-store';
import { MachineTunnelKeyStepComponent } from './machine-tunnel-key-step.component';

type TunnelState = MachineSecurityFlowViewModel['tunnel'];

const INITIAL: TunnelState = { installed: null, cleanup: null, skipped: false };
const CHECKS = {
  workerForward: true,
  shellDenied: true,
  commandDenied: true,
  subsystemDenied: true,
  reverseForwardDenied: true,
  otherDestinationDenied: true,
} as const;
const VERIFIED = {
  status: 'verified',
  operationId: 'install-1',
  checks: CHECKS,
} as const;

function render(
  policy: MachineSecuritySettings['tunnelKey'],
  initial = INITIAL,
) {
  const copy = jest.fn(() => true);
  TestBed.configureTestingModule({
    providers: [{ provide: Clipboard, useValue: { copy } }],
  });
  const fixture = TestBed.createComponent(MachineTunnelKeyStepComponent);
  const root: HTMLElement = fixture.nativeElement;
  const component = fixture.componentInstance;
  fixture.componentRef.setInput('policy', policy);
  const setState = (state: TunnelState) => {
    fixture.componentRef.setInput('state', state);
    fixture.detectChanges();
  };
  const button = (label: string) =>
    Array.from(root.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label,
    );
  const click = (label: string) => {
    const target = button(label);
    if (!target) throw new Error('Missing button ' + label);
    target.click();
  };
  const install = jest.fn();
  const cleanup = jest.fn();
  const finishLater = jest.fn();
  const skip = jest.fn();
  const proceed = jest.fn();
  const back = jest.fn();
  component.installRequested.subscribe(install);
  component.cleanupRequested.subscribe(cleanup);
  component.finishLaterRequested.subscribe(finishLater);
  component.skipRequested.subscribe(skip);
  component.continueRequested.subscribe(proceed);
  component.backRequested.subscribe(back);
  setState(initial);
  return {
    fixture,
    root,
    setState,
    button,
    click,
    install,
    cleanup,
    finishLater,
    skip,
    proceed,
    back,
    copy,
  };
}

describe('MachineTunnelKeyStepComponent', () => {
  it('shows all six stable probe rows and verifies only a successful six-probe result', () => {
    const view = render('required');
    const rows = () =>
      Array.from(view.root.querySelectorAll('[data-check-id]'));
    expect(rows().map((row) => row.getAttribute('data-check-id'))).toEqual(
      Object.keys(CHECKS),
    );
    expect(
      rows().every((row) => row.textContent?.includes('No probe result')),
    ).toBe(true);
    view.click('Continue');
    expect(view.proceed).not.toHaveBeenCalled();
    view.click('Install tunnel key');
    expect(view.install).toHaveBeenCalledTimes(1);

    view.setState({
      ...INITIAL,
      installed: {
        ...VERIFIED,
        checks: { ...CHECKS, otherDestinationDenied: false },
      },
    });
    expect(rows()[5].textContent).toContain('Fail');
    expect(view.root.textContent).not.toContain('Tunnel key verified.');
    expect(view.button('Continue')?.disabled).toBe(true);

    view.setState({ ...INITIAL, installed: VERIFIED });
    expect(rows().every((row) => row.textContent?.includes('Pass'))).toBe(true);
    expect(view.root.textContent).toContain('Tunnel key verified.');
    view.click('Continue');
    expect(view.proceed).toHaveBeenCalledTimes(1);
  });

  it('uses actual rollback and effective policy to distinguish advisory and required failures', () => {
    const removed = { status: 'removed' } as const;
    const view = render('offered', {
      ...INITIAL,
      installed: {
        status: 'failed',
        reason: 'verification-failed',
        checks: CHECKS,
        cleanup: removed,
      },
      cleanup: removed,
    });
    expect(view.root.textContent).toContain('Tunnel rollback confirmed.');
    expect(view.root.textContent).not.toContain('Tunnel key verified.');
    view.click('Skip tunnel key');
    expect(view.skip).toHaveBeenCalledTimes(1);
    expect(view.button('Continue')?.disabled).toBe(true);
    view.setState({ ...INITIAL, skipped: true });
    expect(view.root.textContent).toContain('Skipped — Not hardened');
    expect(view.button('Continue')?.disabled).toBe(false);

    view.fixture.componentRef.setInput('policy', 'required');
    view.fixture.detectChanges();
    expect(view.root.textContent).toContain(
      'A verified tunnel key is required',
    );
    expect(view.root.textContent).not.toContain('Skipped — Not hardened');
    expect(view.button('Skip tunnel key')).toBeUndefined();
    expect(view.button('Continue')?.disabled).toBe(true);
  });

  it('retains an already verified saved tunnel without inventing new probe results', () => {
    const view = render('required');
    view.fixture.componentRef.setInput('savedTunnel', 'verified');
    view.fixture.detectChanges();
    expect(view.root.textContent).toContain(
      'The existing verified tunnel key is kept.',
    );
    expect(view.root.querySelector('[data-check-id]')?.textContent).toContain(
      'No probe result',
    );
    expect(view.button('Install tunnel key')).toBeUndefined();
    view.click('Continue');
    view.click('Back');
    expect(view.proceed).toHaveBeenCalledTimes(1);
    expect(view.back).toHaveBeenCalledTimes(1);
  });

  it('offers cleanup and Finish later while blocking bypass until confirmed cleanup', () => {
    const cleanup = { status: 'pending', operationId: 'cleanup-1' } as const;
    const view = render('offered', {
      ...INITIAL,
      installed: { status: 'failed', reason: 'rollback-failed', cleanup },
      cleanup,
    });
    expect(view.root.textContent).toContain(
      'Pairing is blocked until Ptah confirms cleanup.',
    );
    expect(view.button('Continue')).toBeUndefined();
    expect(view.button('Skip tunnel key')).toBeUndefined();
    view.click('Back');
    expect(view.back).not.toHaveBeenCalled();
    view.click('Retry cleanup');
    view.click('Finish later in Machines');
    expect(view.cleanup).toHaveBeenCalledWith('cleanup-1');
    expect(view.finishLater).toHaveBeenCalledTimes(1);

    view.fixture.componentRef.setInput('operation', 'cleanup');
    view.fixture.detectChanges();
    expect(view.root.textContent).toContain('Retrying tunnel cleanup…');
    view.click('Finish later in Machines');
    expect(view.finishLater).toHaveBeenCalledTimes(1);

    view.fixture.componentRef.setInput('operation', null);
    view.setState({ ...INITIAL, cleanup: { status: 'removed' } });
    expect(view.button('Finish later in Machines')).toBeUndefined();
    expect(view.button('Skip tunnel key')?.disabled).toBe(false);
  });

  it('passes through the exact host password-required command and keeps retry available', () => {
    const cleanup = { status: 'pending', operationId: 'install-1' } as const;
    const terminalCommand =
      "sudo /opt/Ptah/resources/bin/ptah-tunnel-key install <<'PTAH_TUNNEL_KEY'\n" +
      '{"operationId":"install-1","tag":"test-tag","publicKey":"ssh-ed25519 fixture"}\nPTAH_TUNNEL_KEY';
    const view = render('required', {
      ...INITIAL,
      installed: {
        status: 'failed',
        reason: 'sudo-password-required',
        cleanup,
        terminalCommand,
      },
    });
    expect(view.root.textContent).toContain(
      "Enter the sudo password in the machine's terminal.",
    );
    expect(view.root.querySelector('ptah-copy-command code')?.textContent).toBe(
      terminalCommand,
    );
    view.click('Copy');
    expect(view.copy).toHaveBeenCalledWith(terminalCommand);
    view.click('Retry install');
    expect(view.install).toHaveBeenCalledWith('install-1');
    expect(view.button('Continue')).toBeUndefined();
    expect(view.button('Retry cleanup')?.disabled).toBe(false);
  });

  it('renders typed unsupported outcomes without displaying an unrelated command', () => {
    const view = render('required', {
      ...INITIAL,
      installed: {
        status: 'failed',
        reason: 'unsupported-sshd-layout',
        cleanup: { status: 'not-needed' },
        terminalCommand: 'unexpected host text',
      },
    });
    expect(view.root.textContent).toContain(
      'SSH server layout does not support the dedicated tunnel account',
    );
    expect(view.root.textContent).not.toContain('unexpected host text');
  });

  it('focuses only the current Retry install or Retry cleanup intent', async () => {
    const removed = { status: 'removed' } as const;
    const view = render('offered', {
      ...INITIAL,
      installed: {
        status: 'failed',
        reason: 'verification-failed',
        cleanup: removed,
      },
    });
    const componentRef = view.fixture.componentRef;
    const installIntent: MachineSecurityFocusIntent = {
      generation: 2,
      machineId: null,
      operationId: 3,
      target: 'retry-install',
    };
    const cleanupIntent: MachineSecurityFocusIntent = {
      ...installIntent,
      operationId: 4,
      target: 'retry-cleanup',
    };
    const consume = jest.fn(
      (intent: MachineSecurityFocusIntent) =>
        intent === installIntent || intent === cleanupIntent,
    );
    componentRef.setInput('consumeFocus', consume);
    componentRef.setInput('focusIntent', installIntent);
    view.fixture.detectChanges();
    await view.fixture.whenStable();
    expect(document.activeElement).toBe(view.button('Retry install'));

    const pending = { status: 'pending', operationId: 'cleanup-4' } as const;
    view.setState({ ...INITIAL, cleanup: pending });
    componentRef.setInput('focusIntent', { ...cleanupIntent, generation: 1 });
    view.fixture.detectChanges();
    await view.fixture.whenStable();
    expect(document.activeElement).not.toBe(view.button('Retry cleanup'));
    componentRef.setInput('focusIntent', cleanupIntent);
    view.fixture.detectChanges();
    await view.fixture.whenStable();
    expect(document.activeElement).toBe(view.button('Retry cleanup'));
  });
});
