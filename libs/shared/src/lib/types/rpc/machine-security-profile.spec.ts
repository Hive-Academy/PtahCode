import { z } from 'zod';
import {
  resetMachineSecurityOverride,
  resolveMachineSecurityProfile,
  type MachineSecurityPreset,
  type MachineSecuritySettings,
} from './machine-security-profile';

describe('machine security profile', () => {
  it.each<[MachineSecurityPreset, MachineSecuritySettings]>([
    [
      'trusted-lan',
      {
        hostKey: 'auto-pin',
        tunnelKey: 'optional',
        workspaceScope: 'all-allowed',
        workspaceAccess: 'read-write',
        permissionCeiling: 'yolo',
        tokenLifetime: 'no-expiry',
        tokenStorage: 'keyring-preferred',
        auditRetention: 'off',
      },
    ],
    [
      'remote-vps',
      {
        hostKey: 'confirm',
        tunnelKey: 'offered',
        workspaceScope: 'selected',
        workspaceAccess: 'read-write',
        permissionCeiling: 'auto-edit',
        tokenLifetime: '5-min-30-days',
        tokenStorage: 'keyring-required',
        auditRetention: '30-days',
      },
    ],
    [
      'strict',
      {
        hostKey: 'paste',
        tunnelKey: 'required',
        workspaceScope: 'selected',
        workspaceAccess: 'read-only',
        permissionCeiling: 'ask',
        tokenLifetime: '5-min-7-days',
        tokenStorage: 'keyring-required',
        auditRetention: '90-days',
      },
    ],
  ])('resolves %s defaults', (preset, effective) => {
    expect(resolveMachineSecurityProfile({ preset, overrides: {} })).toEqual({
      effective,
      overriddenFields: [],
      weakerFields: [],
      custom: false,
    });
  });

  it('allows LAN lifetime and audit alternatives and resets each independently', () => {
    const profile = {
      preset: 'trusted-lan',
      overrides: { tokenLifetime: '90-days', auditRetention: '30-days' },
    } as const;
    expect(resolveMachineSecurityProfile(profile)).toMatchObject({
      effective: profile.overrides,
      overriddenFields: ['tokenLifetime', 'auditRetention'],
      weakerFields: [],
      custom: false,
    });
    expect(
      resolveMachineSecurityProfile(
        resetMachineSecurityOverride(profile, 'auditRetention'),
      ).effective,
    ).toMatchObject({ tokenLifetime: '90-days', auditRetention: 'off' });
    expect(
      resolveMachineSecurityProfile(
        resetMachineSecurityOverride(profile, 'tokenLifetime'),
      ).effective,
    ).toMatchObject({ tokenLifetime: 'no-expiry', auditRetention: '30-days' });
  });

  it('preserves explicit values equal to the preset across preset changes', () => {
    const overrides = {
      workspaceScope: 'all-allowed',
      workspaceAccess: 'read-write',
    } as const;
    expect(
      resolveMachineSecurityProfile({ preset: 'trusted-lan', overrides })
        .overriddenFields,
    ).toEqual(['workspaceScope', 'workspaceAccess']);
    const strict = { preset: 'strict', overrides } as const;
    expect(resolveMachineSecurityProfile(strict)).toMatchObject({
      effective: overrides,
      weakerFields: ['workspaceScope', 'workspaceAccess'],
      custom: true,
    });
    const reset = resetMachineSecurityOverride(strict, 'workspaceScope');
    expect(resolveMachineSecurityProfile(reset)).toMatchObject({
      effective: { workspaceScope: 'selected', workspaceAccess: 'read-write' },
      weakerFields: ['workspaceAccess'],
      custom: true,
    });
    expect(
      resolveMachineSecurityProfile(
        resetMachineSecurityOverride(reset, 'workspaceAccess'),
      ).custom,
    ).toBe(false);
  });

  it.each([
    'hostKey',
    'tunnelKey',
    'workspaceScope',
    'workspaceAccess',
    'permissionCeiling',
    'tokenLifetime',
    'tokenStorage',
    'auditRetention',
  ])('identifies an invalid %s override', (field) => {
    expect.hasAssertions();
    try {
      resolveMachineSecurityProfile({
        preset: 'strict',
        overrides: { [field]: 'invalid' },
      });
    } catch (error) {
      expect(error).toBeInstanceOf(z.ZodError);
      expect(error).toMatchObject({ issues: [{ path: ['overrides', field] }] });
    }
  });
});
