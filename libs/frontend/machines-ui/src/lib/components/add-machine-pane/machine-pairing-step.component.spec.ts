import { Clipboard } from '@angular/cdk/clipboard';
import { TestBed } from '@angular/core/testing';
import type {
  MachineSecurityFlowViewModel,
  MachineSecurityFocusIntent,
} from '../../services/machines-store';
import { MachinePairingStepComponent } from './machine-pairing-step.component';

type Storage = NonNullable<MachineSecurityFlowViewModel['storage']>;
type PairingResult = NonNullable<MachineSecurityFlowViewModel['pairing']>;

const ALLOWED: Storage = {
  keyring: 'available',
  credentialStorage: 'keyring',
  decision: 'allowed',
};
const PLAINTEXT: Storage = {
  keyring: 'unavailable',
  credentialStorage: 'plaintext',
  decision: 'acknowledgement-required',
};
const ISSUED_ID = '0123456789AB';
const REJECTED: Extract<PairingResult, { status: 'rejected-grant' }> = {
  status: 'rejected-grant',
  reason: 'workspace-mismatch',
  expectedWorkspaceIds: ['ws_0123456789ab'],
  grantedWorkspaceIds: ['ws_0123456789ab', 'ws_1123456789ab'],
  compensation: {
    remoteRevocation: { status: 'revoked' },
    localCleanup: 'not-needed',
  },
};

function render(storage: Storage | null = ALLOWED) {
  const copy = jest.fn<Promise<boolean> | boolean, [string]>(() => true);
  TestBed.configureTestingModule({
    providers: [{ provide: Clipboard, useValue: { copy } }],
  });
  const fixture = TestBed.createComponent(MachinePairingStepComponent);
  const root: HTMLElement = fixture.nativeElement;
  fixture.componentRef.setInput('selection', {
    mode: 'selected',
    workspaceIds: ['ws_0123456789ab', 'ws_1123456789ab'],
  });
  fixture.componentRef.setInput('cleanupPending', false);
  fixture.componentRef.setInput('storage', storage);
  fixture.componentRef.setInput('generation', 1);
  const enroll = jest.fn();
  const checkStorage = jest.fn();
  const back = jest.fn();
  const cancel = jest.fn();
  fixture.componentInstance.enrollRequested.subscribe(enroll);
  fixture.componentInstance.checkStorageRequested.subscribe(checkStorage);
  fixture.componentInstance.backRequested.subscribe(back);
  fixture.componentInstance.cancelRequested.subscribe(cancel);
  fixture.detectChanges();

  const set = (name: string, value: unknown) => {
    fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  };
  const button = (label: string) => {
    const match = Array.from(root.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label,
    );
    if (!match) throw new Error('Missing button ' + label);
    return match;
  };
  const click = (label: string) => {
    button(label).click();
    fixture.detectChanges();
  };
  const cells = () =>
    Array.from(
      root.querySelectorAll<HTMLInputElement>(
        'input[aria-label^="Character "]',
      ),
    );
  const key = (element: HTMLElement, name: string) => {
    element.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
      }),
    );
    fixture.detectChanges();
  };
  const paste = (value: string, index = 0) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: () => value },
    });
    cells()[index].dispatchEvent(event);
    fixture.detectChanges();
  };
  const setResult = (result: PairingResult) => set('result', result);
  return {
    fixture,
    root,
    set,
    setResult,
    copy,
    button,
    click,
    cells,
    key,
    paste,
    enroll,
    checkStorage,
    back,
    cancel,
  };
}

describe('MachinePairingStepComponent', () => {
  it('preserves incomplete feedback, focus, keyboard navigation, and paste normalization', () => {
    const view = render();
    view.click('Manual code');
    expect(view.cells()).toHaveLength(8);
    view.paste('ab');
    view.click('Pair and connect');
    expect(view.enroll).not.toHaveBeenCalled();
    expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
      'Enter all 8 characters',
    );
    expect(document.activeElement).toBe(view.cells()[2]);
    view.key(view.cells()[2], 'ArrowLeft');
    expect(document.activeElement).toBe(view.cells()[1]);
    view.key(view.cells()[1], 'ArrowRight');
    view.key(view.cells()[2], 'Backspace');
    expect(view.cells()[1].value).toBe('');

    view.paste('ab12-cd34', 4);
    expect(
      view
        .cells()
        .map((cell) => cell.value)
        .join(''),
    ).toBe('AB12CD34');
    expect(view.root.textContent).not.toContain('AB12CD34');
    view.click('Pair and connect');
    expect(view.enroll).toHaveBeenCalledWith({
      method: 'code',
      code: 'AB12CD34',
      acknowledgePlaintext: false,
    });
    expect(view.cells().every((cell) => cell.value === '')).toBe(true);
  });

  it('copies stable workspace IDs with --ttl 600 and announces only the actual clipboard result', async () => {
    const view = render();
    view.click('Manual code');
    const command =
      "/opt/Ptah/resources/bin/ptah-worker pair --workspace 'ws_0123456789ab' --workspace 'ws_1123456789ab' --ttl 600";
    expect(view.root.querySelector('ptah-copy-command code')?.textContent).toBe(
      command,
    );
    expect(view.root.textContent).toContain(
      'The code expires after 10 minutes.',
    );
    let complete: (value: boolean) => void = () => undefined;
    view.copy.mockReturnValueOnce(
      new Promise<boolean>((resolve) => (complete = resolve)),
    );
    view.click('Copy');
    expect(view.copy).toHaveBeenCalledWith(command);
    expect(view.root.textContent).not.toContain('Copied');
    complete(false);
    await Promise.resolve();
    view.fixture.detectChanges();
    expect(view.root.textContent).toContain('Copy failed');

    view.copy.mockReturnValue(true);
    view.click('Copy failed');
    await Promise.resolve();
    view.fixture.detectChanges();
    expect(view.root.textContent).toContain('Copied');

    view.set('selection', { mode: 'selected', workspaceIds: ['/srv/private'] });
    expect(view.root.textContent).not.toContain('/srv/private');
    expect(view.root.querySelector('ptah-copy-command')).toBeNull();
    expect(view.button('Pair and connect').disabled).toBe(true);
  });

  it('explains how to retry a rejected or overdue code without inferring the cause', () => {
    const view = render();
    view.click('Manual code');
    view.setResult({ status: 'code-rejected' });
    expect(view.root.textContent).toContain(
      'It may be wrong, expired or already used.',
    );
    expect(view.root.textContent).toContain('open a new one on the machine.');
    expect(view.button('Pair and connect').disabled).toBe(false);
  });

  it('marks every cell invalid and focuses the first once after manual pairing unlocks', () => {
    const view = render();
    view.click('Manual code');
    view.paste('ab12-cd34');
    view.click('Pair and connect');
    view.set('pairing', true);
    const first = view.cells()[0];
    const focus = jest.spyOn(first, 'focus');
    view.setResult({ status: 'code-rejected' });
    expect(focus).not.toHaveBeenCalled();

    view.set('pairing', false);
    expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
      'The code was not accepted.',
    );
    expect(
      view.cells().map((cell) => cell.getAttribute('aria-invalid')),
    ).toEqual(Array<string>(8).fill('true'));
    expect(document.activeElement).toBe(first);

    view.cells()[2].focus();
    view.set('busy', true);
    view.set('busy', false);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('clears invalid marking when a cell is edited by typing or pasting', () => {
    const view = render();
    view.click('Manual code');
    view.paste('ab12-cd34');
    view.click('Pair and connect');
    view.setResult({ status: 'code-rejected' });

    const cell = view.cells()[2];
    expect(cell.getAttribute('aria-invalid')).toBe('true');
    cell.value = 'A';
    cell.dispatchEvent(new Event('input', { bubbles: true }));
    view.fixture.detectChanges();
    expect(
      view.cells().every((input) => !input.hasAttribute('aria-invalid')),
    ).toBe(true);
    expect(document.activeElement).toBe(view.cells()[3]);

    view.paste('ab12-cd34');
    view.click('Pair and connect');
    view.setResult({ status: 'code-rejected' });
    expect(document.activeElement).toBe(view.cells()[0]);
    expect(cell.getAttribute('aria-invalid')).toBe('true');
    view.paste('b', 2);
    expect(
      view.cells().every((input) => !input.hasAttribute('aria-invalid')),
    ).toBe(true);
  });

  it('does not reapply invalid marking or focus from an earlier generation', () => {
    const view = render();
    view.click('Manual code');
    view.paste('ab12-cd34');
    view.click('Pair and connect');
    view.setResult({ status: 'code-rejected' });
    const first = view.cells()[0];
    expect(first.getAttribute('aria-invalid')).toBe('true');
    const focus = jest.spyOn(first, 'focus');

    view.set('generation', 2);
    expect(view.cells().every((cell) => !cell.hasAttribute('aria-invalid'))).toBe(
      true,
    );
    view.paste('ab12-cd34');
    view.click('Pair and connect');
    view.set('pairing', true);
    view.set('pairing', false);
    expect(view.cells().every((cell) => !cell.hasAttribute('aria-invalid'))).toBe(
      true,
    );
    expect(focus).not.toHaveBeenCalled();
  });

  it('leaves manual cells valid after SSH pairing returns a code rejection', () => {
    const view = render();
    view.click('Pair automatically via SSH');
    view.setResult({ status: 'code-rejected' });
    view.click('Manual code');
    expect(view.cells().every((cell) => !cell.hasAttribute('aria-invalid'))).toBe(
      true,
    );
    expect(document.activeElement).not.toBe(view.cells()[0]);
  });

  it('offers manual fallback when the operator is unavailable before or during SSH enrollment', () => {
    const view = render();
    view.click('Pair automatically via SSH');
    expect(view.enroll).toHaveBeenCalledWith({
      method: 'ssh',
      acknowledgePlaintext: false,
    });
    view.setResult({ status: 'operator-unavailable' });
    expect(view.root.textContent).toContain('Use the Manual code tab to pair.');
    expect(view.button('Pair automatically via SSH').disabled).toBe(true);
    view.key(view.button('Via SSH'), 'ArrowRight');
    expect(view.button('Manual code').getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(view.button('Pair and connect').disabled).toBe(false);
    view.set('operatorAvailable', false);
    expect(view.button('Via SSH').disabled).toBe(true);
    expect(view.button('Manual code').getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('locks mouse, keyboard, enrollment and navigation while pairing', () => {
    const view = render();
    view.set('pairing', true);
    view.click('Manual code');
    for (const key of ['ArrowRight', 'Home', 'End', 'Enter', ' ']) {
      view.key(view.button('Via SSH'), key);
    }
    view.click('Pair automatically via SSH');
    view.click('Back');
    view.click('Cancel');
    expect(view.button('Via SSH').getAttribute('aria-selected')).toBe('true');
    expect(view.button('Manual code').disabled).toBe(true);
    expect(view.enroll).not.toHaveBeenCalled();
    expect(view.back).not.toHaveBeenCalled();
    expect(view.cancel).not.toHaveBeenCalled();
    expect(view.root.textContent).toContain('Pairing with the worker');
    view.set('pairing', false);
    view.click('Manual code');
    expect(view.button('Manual code').getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('shows a rejected manual grant and reports remote and local cleanup independently', () => {
    const view = render();
    view.set('selection', {
      mode: 'selected',
      workspaceIds: ['ws_0123456789ab'],
    });
    view.click('Manual code');
    view.paste('ab12-cd34');
    view.click('Pair and connect');
    view.setResult(REJECTED);
    expect(view.root.textContent).toContain('Workspace scope differs.');
    expect(view.root.textContent).toContain('ws_0123456789ab, ws_1123456789ab');
    expect(view.root.textContent).toContain('Remote revoke succeeded.');
    expect(view.root.textContent).toContain('Local cleanup was not needed.');

    view.setResult({
      ...REJECTED,
      compensation: {
        remoteRevocation: { status: 'failed', tokenId: ISSUED_ID },
        localCleanup: 'removed',
      },
    });
    const cleanup = view.root.querySelector('[aria-label="Pairing cleanup"]');
    expect(cleanup?.textContent).toContain('Remote revoke failed.');
    expect(cleanup?.textContent).toContain('Local cleanup succeeded.');
    expect(cleanup?.textContent).toContain('Issued tokens have no expiry.');
    expect(cleanup?.querySelector('p code')?.textContent).toBe(ISSUED_ID);
    expect(cleanup?.querySelector('ptah-copy-command code')?.textContent).toBe(
      "/opt/Ptah/resources/bin/ptah-worker grants revoke '0123456789AB'",
    );
  });

  it('shows an unconfirmed revoke separately from local failure after a commit failure', () => {
    const view = render();
    view.setResult({
      status: 'commit-failed',
      compensation: {
        remoteRevocation: { status: 'unknown' },
        localCleanup: 'failed',
      },
    });
    expect(view.root.textContent).toContain('could not save the new pairing');
    expect(view.root.textContent).toContain(
      'The remote revoke outcome could not be confirmed.',
    );
    expect(view.root.textContent).toContain('Local credential cleanup failed.');
    expect(view.root.querySelector('ptah-copy-command')).toBeNull();
  });

  it('shows manual revoke guidance when an issued ID cannot be validated', () => {
    const view = render();
    const invalidId = 'unexpected-issued-id';
    view.setResult({
      status: 'commit-failed',
      compensation: {
        remoteRevocation: { status: 'failed', tokenId: invalidId },
        localCleanup: 'removed',
      },
    });

    const cleanup = view.root.querySelector('[aria-label="Pairing cleanup"]');
    expect(cleanup?.textContent).toContain(
      'On the machine, list the worker grants',
    );
    expect(cleanup?.textContent).not.toContain(invalidId);
    expect(cleanup?.querySelector('ptah-copy-command')).toBeNull();
  });

  it('requires explicit plaintext acknowledgement and resets it on a new preflight', () => {
    const view = render(PLAINTEXT);
    expect(view.root.textContent).toContain(
      'Credential will be stored in plaintext',
    );
    expect(view.button('Pair automatically via SSH').disabled).toBe(true);
    view.root
      .querySelector<HTMLInputElement>('input[type="checkbox"]')
      ?.click();
    view.fixture.detectChanges();
    view.click('Pair automatically via SSH');
    expect(view.enroll).toHaveBeenCalledWith({
      method: 'ssh',
      acknowledgePlaintext: true,
    });

    view.click('Check keyring again');
    expect(view.checkStorage).toHaveBeenCalledTimes(1);
    view.set('checkingStorage', true);
    expect(view.root.textContent).toContain('Checking credential storage');
    expect(view.root.querySelector('input[type="checkbox"]')).toBeNull();
    view.set('storage', { ...PLAINTEXT });
    view.set('checkingStorage', false);
    expect(
      view.root.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.checked,
    ).toBe(false);
    view.set('storage', { ...PLAINTEXT, decision: 'blocked' });
    expect(view.root.textContent).toContain(
      'Protected credential storage is required',
    );
    expect(view.button('Pair automatically via SSH').disabled).toBe(true);
    view.set('storage', ALLOWED);
    view.set('cleanupPending', true);
    expect(view.button('Pair automatically via SSH').disabled).toBe(true);
    expect(view.root.textContent).toContain('Finish cleanup in Machines');
  });

  it('moves focus to the keyring result only after the mount consumes the originating intent', async () => {
    const view = render(null);
    const intent: MachineSecurityFocusIntent = {
      generation: 1,
      machineId: 'machine-1',
      operationId: 2,
      target: 'storage-result',
    };
    const consume = jest.fn(
      (candidate: MachineSecurityFocusIntent) => candidate === intent,
    );
    const group = view.root.querySelector('[aria-label="Credential storage"]');
    view.set('consumeFocus', consume);
    view.set('checkingStorage', true);
    view.set('focusIntent', { ...intent, generation: 0 });
    view.set('storage', ALLOWED);
    expect(consume).not.toHaveBeenCalled();
    view.set('checkingStorage', false);
    await view.fixture.whenStable();
    expect(document.activeElement).not.toBe(group);
    view.set('focusIntent', intent);
    await view.fixture.whenStable();
    expect(document.activeElement).toBe(group);
  });
});
