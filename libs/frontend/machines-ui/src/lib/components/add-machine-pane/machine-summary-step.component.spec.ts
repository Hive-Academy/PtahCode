import { TestBed } from '@angular/core/testing';
import {
  resolveMachineSecurityProfile,
  type MachineSecurityProfile,
} from '@ptah-extension/shared';
import type {
  MachineSecurityViewModel,
  RemoteMachine,
} from '../../services/machines-store';
import { MachineSummaryStepComponent } from './machine-summary-step.component';

const FINGERPRINT = 'SHA256:' + 'A'.repeat(43);
const REMOTE: MachineSecurityProfile = { preset: 'remote-vps', overrides: {} };
const SUMMARY: RemoteMachine = {
  machineId: 'accepted-machine',
  alias: 'worker-alias',
  displayName: 'Worker',
  state: 'reconnecting',
  security: {
    revision: 3,
    profile: REMOTE,
    profileState: 'configured',
    pairing: 'paired',
    trust: 'verified',
    fingerprint: FINGERPRINT,
    tunnel: 'not-hardened',
    credentialStorage: 'keyring',
    keyring: 'available',
  },
};
const SECURITY: MachineSecurityViewModel = {
  machine: SUMMARY,
  revision: 3,
  profile: REMOTE,
  effectiveProfile: resolveMachineSecurityProfile(REMOTE),
  hostTrust: 'verified',
  fingerprint: FINGERPRINT,
  tunnelKey: 'not-hardened',
  cleanupOperationId: null,
  credentialStorage: { protection: 'keyring', keyring: 'available' },
  connectivity: 'reconnecting',
  pairing: 'paired',
  currentGrant: [
    { workspaceId: 'ws_000000000001', name: 'Main', path: '/srv/main' },
  ],
};

async function render(security: MachineSecurityViewModel | null = SECURITY) {
  const fixture = TestBed.createComponent(MachineSummaryStepComponent);
  const root: HTMLElement = fixture.nativeElement;
  const openInMachines = jest.fn();
  fixture.componentInstance.openInMachines.subscribe(openInMachines);
  fixture.componentRef.setInput('summary', SUMMARY);
  const setSecurity = async (value: MachineSecurityViewModel | null) => {
    fixture.componentRef.setInput('security', value);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await setSecurity(security);
  const row = (label: string) =>
    Array.from(root.querySelectorAll('dt'))
      .find((term) => term.textContent?.trim() === label)
      ?.nextElementSibling?.textContent?.trim();
  const open = () => {
    const button = root.querySelector('button');
    if (!button) throw new Error('Missing Open in Machines action');
    expect(button.textContent?.trim()).toBe('Open in Machines');
    button.click();
  };
  return { root, row, open, openInMachines, setSecurity };
}

describe('MachineSummaryStepComponent', () => {
  it('opens only the accepted machine and ignores a snapshot belonging to a different row', async () => {
    const view = await render({
      ...SECURITY,
      machine: { ...SUMMARY, machineId: 'other-machine' },
      connectivity: 'connected',
    });
    expect(view.row('Connectivity')).toBe('Reconnecting');
    expect(view.row('Current workspace grant')).toBe(
      'Current grant unavailable.',
    );
    view.open();
    expect(view.openInMachines).toHaveBeenCalledTimes(1);
    expect(view.openInMachines).toHaveBeenCalledWith('accepted-machine');
  });

  it('shows independent observed states and the actual grant with the Remote advisory', async () => {
    const view = await render();
    expect(view.row('Connectivity')).toBe('Reconnecting');
    expect(view.row('Host trust')).toContain('Verified');
    expect(view.row('Host trust')).toContain(FINGERPRINT);
    expect(view.row('Tunnel key')).toBe('Not hardened');
    expect(view.row('Credential storage')).toBe('OS keyring');
    expect(view.row('Current workspace grant')).toContain(
      'Main ws_000000000001',
    );
    expect(view.root.querySelector('ptah-alert')?.textContent).toContain(
      'Use Fix in Machines',
    );

    await view.setSecurity({
      ...SECURITY,
      hostTrust: 'changed',
      tunnelKey: 'verified',
      credentialStorage: { protection: 'plaintext', keyring: 'unavailable' },
      connectivity: 'blocked',
      currentGrant: [],
    });
    expect(view.row('Connectivity')).toBe('Blocked');
    expect(view.row('Host trust')).toContain('Host key changed');
    expect(view.row('Tunnel key')).toBe('Verified tunnel-only key');
    expect(view.row('Credential storage')).toBe('Plaintext fallback');
    expect(view.row('Current workspace grant')).toBe(
      'No workspaces in the current grant.',
    );
    expect(view.root.textContent).not.toContain('Use Fix in Machines');
  });

  it('distinguishes the code window and current connection from future policy settings', async () => {
    const profile: MachineSecurityProfile = {
      preset: 'strict',
      overrides: { tunnelKey: 'offered', workspaceScope: 'all-allowed' },
    };
    const view = await render({
      ...SECURITY,
      profile,
      effectiveProfile: resolveMachineSecurityProfile(profile),
    });
    expect(view.row('Security profile')).toBe('Custom (based on Strict)');
    expect(view.row('Pairing code window')).toContain(
      'The pairing code expires after 10 minutes.',
    );
    expect(view.row('Pairing code window')).toContain(
      'Issued grants have no automatic expiry.',
    );
    expect(view.row('SSH host key')).toMatch(
      /Match a pasted fingerprint\s+Current connection/,
    );
    expect(view.row('SSH tunnel key')).toMatch(/Offered\s+Current connection/);
    expect(view.row('Token storage')).toMatch(
      /OS keyring required\s+Current connection/,
    );
    expect(view.row('Workspace scope')).toMatch(
      /Allow explicit All\s+Future enrollment/,
    );
    expect(view.row('Workspace access mode')).toMatch(
      /Read-only\s+Saved — enforced in a later update/,
    );
    expect(view.row('Token lifetime')).toMatch(
      /5-minute access, 7-day refresh\s+Saved — enforced in a later update/,
    );
    expect(view.row('Audit retention')).toMatch(
      /90 days\s+Saved — enforced in a later update/,
    );
    expect(view.root.textContent).toContain(
      'The current grant still allows read/write access.',
    );
    expect(view.root.textContent).toContain(
      'Changed policy: tunnel key is no longer required',
    );
  });
});
