import { z } from 'zod';

export const MachineSecurityPresetSchema = z.enum([
  'trusted-lan',
  'remote-vps',
  'strict',
]);

export const MachineSecuritySettingsSchema = z.strictObject({
  hostKey: z.enum(['auto-pin', 'confirm', 'paste']),
  tunnelKey: z.enum(['optional', 'offered', 'required']),
  workspaceScope: z.enum(['all-allowed', 'selected']),
  workspaceAccess: z.enum(['read-write', 'read-only']),
  permissionCeiling: z.enum(['yolo', 'auto-edit', 'ask']),
  tokenLifetime: z.enum([
    'no-expiry',
    '90-days',
    '5-min-30-days',
    '5-min-7-days',
  ]),
  tokenStorage: z.enum(['keyring-preferred', 'keyring-required']),
  auditRetention: z.enum(['off', '30-days', '90-days']),
});

export const MachineSecurityOverridesSchema =
  MachineSecuritySettingsSchema.partial();

export const MachineSecurityProfileSchema = z.strictObject({
  preset: MachineSecurityPresetSchema,
  overrides: MachineSecurityOverridesSchema,
});

export type MachineSecurityPreset = z.infer<typeof MachineSecurityPresetSchema>;
export type MachineSecuritySettings = z.infer<
  typeof MachineSecuritySettingsSchema
>;
export type MachineSecurityOverrides = z.infer<
  typeof MachineSecurityOverridesSchema
>;
export type MachineSecurityProfile = z.infer<
  typeof MachineSecurityProfileSchema
>;
export type MachineSecurityField = keyof MachineSecuritySettings;

const defaults: Readonly<
  Record<MachineSecurityPreset, MachineSecuritySettings>
> = {
  'trusted-lan': {
    hostKey: 'auto-pin',
    tunnelKey: 'optional',
    workspaceScope: 'all-allowed',
    workspaceAccess: 'read-write',
    permissionCeiling: 'yolo',
    tokenLifetime: 'no-expiry',
    tokenStorage: 'keyring-preferred',
    auditRetention: 'off',
  },
  'remote-vps': {
    hostKey: 'confirm',
    tunnelKey: 'offered',
    workspaceScope: 'selected',
    workspaceAccess: 'read-write',
    permissionCeiling: 'auto-edit',
    tokenLifetime: '5-min-30-days',
    tokenStorage: 'keyring-required',
    auditRetention: '30-days',
  },
  strict: {
    hostKey: 'paste',
    tunnelKey: 'required',
    workspaceScope: 'selected',
    workspaceAccess: 'read-only',
    permissionCeiling: 'ask',
    tokenLifetime: '5-min-7-days',
    tokenStorage: 'keyring-required',
    auditRetention: '90-days',
  },
};

const fields = MachineSecuritySettingsSchema.keyof().options;

export const ResolvedMachineSecurityProfileSchema = z.strictObject({
  effective: MachineSecuritySettingsSchema,
  overriddenFields: z.array(MachineSecuritySettingsSchema.keyof()),
  weakerFields: z.array(MachineSecuritySettingsSchema.keyof()),
  custom: z.boolean(),
});

export type ResolvedMachineSecurityProfile = z.infer<
  typeof ResolvedMachineSecurityProfileSchema
>;

/** Throws a ZodError with field paths when the saved profile is invalid. */
export function resolveMachineSecurityProfile(
  input: unknown,
): ResolvedMachineSecurityProfile {
  const { preset, overrides } = MachineSecurityProfileSchema.parse(input);
  const baseline = defaults[preset];
  const effective: MachineSecuritySettings = { ...baseline };
  const explicit: Partial<MachineSecuritySettings> = overrides;
  const overriddenFields = fields.filter(
    (field) => overrides[field] !== undefined,
  );

  function applyOverride<Field extends MachineSecurityField>(
    field: Field,
  ): void {
    const value = explicit[field];
    if (value !== undefined) {
      effective[field] = value;
    }
  }

  overriddenFields.forEach(applyOverride);
  // Each enum is ordered from the least to the most protective value.
  const weakerFields = overriddenFields.filter((field) => {
    const order: readonly string[] =
      MachineSecuritySettingsSchema.shape[field].options;
    return order.indexOf(effective[field]) < order.indexOf(baseline[field]);
  });

  return {
    effective,
    overriddenFields,
    weakerFields,
    custom: weakerFields.length > 0,
  };
}

export function resetMachineSecurityOverride(
  profile: MachineSecurityProfile,
  field: MachineSecurityField,
): MachineSecurityProfile {
  const overrides = { ...profile.overrides };
  delete overrides[field];
  return { ...profile, overrides };
}
