import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {
  MachineSecurityOverridesSchema,
  MachineSecuritySettingsSchema,
  resetMachineSecurityOverride,
  resolveMachineSecurityProfile,
  type MachineSecurityField,
  type MachineSecurityPreset,
  type MachineSecurityProfile,
  type MachineSecuritySettings,
} from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDescriptionItemComponent,
  PtahDescriptionListComponent,
  PtahDisclosureComponent,
  PtahFieldComponent,
  PtahFormActionsComponent,
  PtahInputDirective,
  PtahSelectDirective,
  PtahSettingRowComponent,
} from '@ptah-extension/ui';
import type {
  MachineSecurityEditorViewModel,
  MachineSecurityFlowViewModel,
  MachineSecurityViewModel,
} from '../../services/machines-store';
import { CopyCommandComponent } from '../copy-command/copy-command.component';

export interface MachineSettingsReset {
  readonly field: MachineSecurityField | 'all';
  readonly profile: MachineSecurityProfile;
}

export interface MachineSettingsHostKey {
  readonly state: MachineSecurityFlowViewModel['hostKey'];
  readonly required: boolean;
  readonly reading: boolean;
  readonly canApply: boolean;
}

type SettingsErrors = Readonly<Partial<Record<MachineSecurityField, string>>>;

const PRESETS = [
  {
    id: 'trusted-lan',
    label: 'Trusted LAN',
    description:
      'For a network you control. Pins the host key on first connection.',
  },
  {
    id: 'remote-vps',
    label: 'Remote / VPS',
    description:
      'For machines reached over the internet or through a bastion. Confirm the host key before trusting it.',
  },
  {
    id: 'strict',
    label: 'Strict',
    description:
      'Supply the expected fingerprint and verify a tunnel-only key. Saves a read-only access preference.',
  },
] as const;

const FIELD_LABELS = {
  hostKey: 'SSH host key',
  tunnelKey: 'SSH tunnel key',
  tokenStorage: 'Token storage',
  workspaceScope: 'Workspace scope (future enrollment)',
  workspaceAccess: 'Workspace access mode',
  permissionCeiling: 'Remote permission ceiling',
  tokenLifetime: 'Token lifetime',
  auditRetention: 'Audit retention',
} as const satisfies Record<MachineSecurityField, string>;

const VALUE_LABELS: {
  [K in MachineSecurityField]: Record<MachineSecuritySettings[K], string>;
} = {
  hostKey: {
    'auto-pin': 'Show fingerprint, pin on first connection',
    confirm: 'Confirm fingerprint, then pin',
    paste: 'Match a pasted fingerprint, then pin',
  },
  tunnelKey: {
    optional: 'Tunnel-only key optional',
    offered: 'Tunnel-only key offered',
    required: 'Verified tunnel-only key required',
  },
  tokenStorage: {
    'keyring-preferred': 'OS keyring preferred',
    'keyring-required': 'OS keyring required',
  },
  workspaceScope: {
    'all-allowed': 'All allowed workspaces (explicit list)',
    selected: 'Selected workspaces',
  },
  workspaceAccess: {
    'read-write': 'Read-write',
    'read-only': 'Read-only',
  },
  permissionCeiling: { yolo: 'YOLO', 'auto-edit': 'Auto-edit', ask: 'Ask' },
  tokenLifetime: {
    'no-expiry': 'No expiry',
    '90-days': '90 days',
    '5-min-30-days': '5-minute access, 30-day refresh',
    '5-min-7-days': '5-minute access, 7-day refresh',
  },
  auditRetention: { off: 'Off', '30-days': '30 days', '90-days': '90 days' },
};

const CONNECTION_FIELDS: ReadonlySet<MachineSecurityField> = new Set([
  'hostKey',
  'tunnelKey',
  'tokenStorage',
]);
const LATER_FIELDS: ReadonlySet<MachineSecurityField> = new Set([
  'workspaceAccess',
  'permissionCeiling',
  'tokenLifetime',
  'auditRetention',
]);
const FIELDS = Object.keys(FIELD_LABELS) as MachineSecurityField[];

function valueLabel<Field extends MachineSecurityField>(
  field: Field,
  value: MachineSecuritySettings[Field],
): string {
  return VALUE_LABELS[field][value];
}

function profileLabel(
  profile: MachineSecurityProfile,
  custom: boolean,
): string {
  const preset = PRESETS.find(({ id }) => id === profile.preset)?.label;
  return custom ? `Custom (based on ${preset})` : (preset ?? profile.preset);
}

let nextEditorId = 0;

@Component({
  selector: 'ptah-machine-settings-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CopyCommandComponent,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDescriptionItemComponent,
    PtahDescriptionListComponent,
    PtahDisclosureComponent,
    PtahFieldComponent,
    PtahFormActionsComponent,
    PtahInputDirective,
    PtahSelectDirective,
    PtahSettingRowComponent,
  ],
  host: { class: 'flex min-w-0 flex-col gap-ptah-field' },
  template: `
    <fieldset class="flex flex-col gap-ptah-controls" [disabled]="busy()">
      <legend class="sr-only">Security profile</legend>
      @for (preset of presets; track preset.id) {
        <label
          class="flex cursor-pointer items-start gap-ptah-controls rounded-md border p-3"
          [class.border-primary]="editor().draft?.preset === preset.id"
          [class.bg-base-300]="editor().draft?.preset === preset.id"
          [class.border-base-300]="editor().draft?.preset !== preset.id"
          [class.bg-base-100]="editor().draft?.preset !== preset.id"
        >
          <input
            type="radio"
            class="radio radio-sm mt-1 shrink-0"
            [name]="id + '-profile'"
            [value]="preset.id"
            [checked]="editor().draft?.preset === preset.id"
            (change)="choosePreset(preset.id)"
          />
          <span class="flex min-w-0 flex-col gap-1">
            <span
              class="flex flex-wrap items-center gap-ptah-controls font-semibold"
            >
              {{ preset.label }}
              @if (preset.id === recommendedPreset()) {
                <span ptahBadge>Recommended</span>
              }
            </span>
            <span class="text-sm text-base-content-muted">{{
              preset.description
            }}</span>
          </span>
        </label>
      }
    </fieldset>

    @if (label(); as profile) {
      <p class="text-sm" role="status">
        {{
          mode() === 'add' ? 'This machine will be saved as' : 'Draft profile'
        }}
        <strong>{{ profile }}</strong>
        @if (savedLabel(); as saved) {
          <span class="text-base-content-muted"> (saved as {{ saved }})</span>
        }
      </p>

      @if (editor().effective?.overriddenFields.length) {
        <p class="text-sm text-base-content-muted">
          Your overrides stay when you change the preset. Reset an override to
          follow the preset.
        </p>
      }

      <section
        class="rounded-box border border-surface-border bg-base-200 p-3"
        [attr.aria-labelledby]="id + '-settings'"
      >
        <h3 class="mb-2 font-semibold" [id]="id + '-settings'">
          Effective settings
        </h3>
        <ptah-description-list density="compact">
          @for (row of rows(); track row.field) {
            <div ptahDescriptionItem [term]="row.label" [value]="row.diff">
              @if (row.connection) {
                <span ptahBadge>Current connection</span>
              }
              @if (row.later) {
                <span ptahBadge>Saved — enforced in a later update</span>
              }
              @if (row.explicit) {
                <span ptahBadge [tone]="row.weaker ? 'warn' : 'info'">{{
                  row.weaker ? 'Weaker than preset' : 'Overridden'
                }}</span>
              }
              @if (row.changed || row.overrideChanged) {
                <span ptahBadge>Changes on apply</span>
              }
            </div>
          }
        </ptah-description-list>
      </section>

      <ptah-disclosure label="Advanced: override settings">
        @for (row of rows(); track row.field) {
          <ptah-setting-row
            #setting
            [label]="row.label"
            [controlId]="id + '-' + row.field"
            [hint]="
              row.weaker
                ? 'Weaker than the preset (' + row.baseline + ').'
                : null
            "
          >
            <select
              ptahSelect
              class="max-w-full"
              [id]="id + '-' + row.field"
              [disabled]="busy()"
              [attr.aria-invalid]="errors()[row.field] ? 'true' : null"
              [attr.aria-describedby]="
                describedBy(row.field, row.weaker ? setting.hintId() : null)
              "
              (change)="changeOverride(row.field, $event)"
            >
              <option value="" [selected]="!row.explicit">
                Follow preset ({{ row.baseline }})
              </option>
              @for (option of row.options; track option.value) {
                <option
                  [value]="option.value"
                  [selected]="row.explicit && row.value === option.value"
                >
                  {{ option.label }}
                </option>
              }
            </select>
            @if (row.explicit) {
              <button
                ptahButton
                type="button"
                variant="ghost"
                size="xs"
                [disabled]="busy()"
                [attr.aria-label]="'Reset ' + row.label + ' to preset'"
                (click)="resetOverrides(row.field)"
              >
                Reset to preset
              </button>
            }
            @if (errors()[row.field]; as error) {
              <p
                class="w-full text-sm text-state-err"
                role="alert"
                [id]="id + '-' + row.field + '-error'"
              >
                {{ error }}
              </p>
            }
          </ptah-setting-row>
        }
        @if (editor().effective?.overriddenFields.length) {
          <button
            ptahButton
            type="button"
            variant="ghost"
            [disabled]="busy()"
            (click)="resetOverrides('all')"
          >
            Reset all overrides to preset
          </button>
        }
      </ptah-disclosure>

      @if (editor().effective?.custom) {
        <ptah-alert tone="warning" [title]="profile">
          Weaker than the preset for {{ weakerSettings() }}. Reset those
          overrides to restore the preset protections.
        </ptah-alert>
      }
      @if (tunnelGateWeakened()) {
        <ptah-alert
          tone="warning"
          title="Changed policy: tunnel key is no longer required"
        >
          The draft allows connections without a verified tunnel-only key.
        </ptah-alert>
      }

      <section
        class="rounded-box border border-surface-border bg-base-200 p-3 text-sm"
        [attr.aria-labelledby]="id + '-actions'"
      >
        <h3 class="mb-2 font-semibold" [id]="id + '-actions'">
          What this needs
        </h3>
        @if (requirements().length) {
          <ol class="list-decimal space-y-1 ps-5">
            @for (requirement of requirements(); track requirement) {
              <li>{{ requirement }}</li>
            }
          </ol>
        } @else {
          <p>No additional actions are required for these settings.</p>
        }
        @if (connectionChanged()) {
          <p class="mt-2">
            Ptah revalidates the connection requirements and reconnects before
            showing Connected.
          </p>
        }
        @if (mode() === 'change-profile') {
          <p class="mt-2 text-base-content-muted">
            The current workspace grant stays the same.
          </p>
        }
      </section>

      @if (applyNotice(); as notice) {
        <ptah-alert tone="error" live="assertive">{{ notice }}</ptah-alert>
      }

      @if (mode() === 'change-profile' && hostKey(); as proof) {
        @if (proof.required) {
          <section
            class="flex min-w-0 flex-col gap-ptah-controls"
            [attr.aria-labelledby]="id + '-host-key'"
          >
            <h3 class="font-semibold" [id]="id + '-host-key'">
              Verify the SSH host key
            </h3>
            @if (policy() === 'paste') {
              <ptah-field
                label="Expected SHA-256 fingerprint"
                appearance="stacked"
                hint="Paste the fingerprint from a trusted source, read the key, then check for a match."
              >
                <input
                  ptahInput
                  type="text"
                  [value]="proof.state.expectedFingerprint"
                  [disabled]="busy()"
                  autocomplete="off"
                  spellcheck="false"
                  (input)="fingerprintChanged($event)"
                />
              </ptah-field>
            }
            @if (proof.state.observation; as observation) {
              @if (observation.status === 'observed') {
                <ptah-description-list density="compact">
                  <div
                    ptahDescriptionItem
                    term="Resolved SSH host"
                    [value]="observation.host + ' · port ' + observation.port"
                  ></div>
                  <div
                    ptahDescriptionItem
                    term="Observed fingerprint (SHA-256)"
                  >
                    <ptah-copy-command
                      class="min-w-0 max-w-full"
                      [command]="observation.fingerprint"
                      label="Copy fingerprint"
                    />
                  </div>
                </ptah-description-list>
                @if (policy() === 'confirm') {
                  <p class="text-sm">
                    Compare this fingerprint with a trusted source before
                    confirming.
                  </p>
                }
              }
            }
            @if (proof.state.editorMatch === 'mismatch') {
              <ptah-alert tone="error" live="assertive"
                >The pasted fingerprint does not match the observed
                key.</ptah-alert
              >
            } @else if (
              proof.state.editorMatch === 'match' || proof.state.editorConfirmed
            ) {
              <p role="status" class="text-sm">
                {{
                  proof.state.editorConfirmed
                    ? 'Fingerprint confirmed.'
                    : 'Fingerprint matches.'
                }}
              </p>
            } @else if (proof.state.observation?.status === 'failed') {
              <ptah-alert tone="error" live="assertive">
                {{
                  proof.state.observation?.reason === 'stale'
                    ? 'The host-key check is stale. Read the key again.'
                    : 'The host key could not be read. Try again.'
                }}
              </ptah-alert>
            } @else if (proof.state.stale && !proof.reading && !applyNotice()) {
              <ptah-alert tone="warning" live="polite" [compact]="true">
                The host-key check is stale. Read the key again.
              </ptah-alert>
            }
            <div class="flex flex-wrap gap-ptah-controls">
              <button
                ptahButton
                type="button"
                variant="secondary"
                [disabled]="busy()"
                (click)="readHostKey.emit()"
              >
                {{
                  proof.reading || proof.state.observation || proof.state.stale
                    ? 'Re-read host key'
                    : 'Read host key'
                }}
              </button>
              @if (proof.reading) {
                <span role="status" class="self-center text-sm"
                  >Reading host key…</span
                >
              }
              @if (proof.state.observation?.status === 'observed') {
                @if (policy() === 'paste') {
                  <button
                    ptahButton
                    type="button"
                    [disabled]="
                      busy() || !proof.state.expectedFingerprint.trim()
                    "
                    (click)="checkFingerprint.emit()"
                  >
                    Check fingerprint
                  </button>
                } @else if (policy() === 'confirm') {
                  <button
                    ptahButton
                    type="button"
                    [disabled]="busy() || proof.state.editorConfirmed"
                    (click)="confirmFingerprint.emit()"
                  >
                    Confirm fingerprint
                  </button>
                }
              }
            </div>
          </section>
        }
      }
    }

    @if (error(); as message) {
      <ptah-alert tone="error" live="assertive">{{ message }}</ptah-alert>
    }

    <ptah-form-actions
      [saving]="busy()"
      [dirty]="mode() === 'change-profile' && editor().changed"
      [flush]="true"
    >
      @if (mode() === 'change-profile' && !editor().changed) {
        <span start class="text-sm text-base-content-muted"
          >No changes to apply.</span
        >
      }
      <button
        ptahButton
        type="button"
        variant="ghost"
        [disabled]="busy()"
        (click)="cancelRequested.emit()"
      >
        Cancel
      </button>
      <button
        ptahButton
        type="button"
        variant="primary"
        [disabled]="!canApply()"
        (click)="submit()"
      >
        {{ mode() === 'add' ? 'Continue' : 'Apply profile' }}
      </button>
    </ptah-form-actions>
  `,
})
export class MachineSettingsEditorComponent {
  public readonly mode = input.required<'add' | 'change-profile'>();
  public readonly editor = input.required<MachineSecurityEditorViewModel>();
  public readonly machineSecurity = input<MachineSecurityViewModel | null>(null);
  public readonly hostKey = input<MachineSettingsHostKey | null>(null);
  public readonly recommendedPreset = input<MachineSecurityPreset>('remote-vps');
  public readonly busy = input(false);
  public readonly fieldErrors = input<SettingsErrors>({});
  public readonly error = input<string | null>(null);

  public readonly profileChange = output<MachineSecurityProfile>();
  public readonly apply = output<MachineSecurityProfile>();
  public readonly cancelRequested = output<void>();
  public readonly resetRequested = output<MachineSettingsReset>();
  public readonly expectedFingerprintChange = output<string>();
  public readonly readHostKey = output<void>();
  public readonly checkFingerprint = output<void>();
  public readonly confirmFingerprint = output<void>();

  protected readonly id = `machine-settings-${++nextEditorId}`;
  protected readonly presets = PRESETS;
  private readonly invalidSelections = signal<SettingsErrors>({});
  private readonly savedEffective = computed(() => {
    const saved = this.editor().saved;
    return saved && resolveMachineSecurityProfile(saved);
  });

  protected readonly errors = computed(() => ({
    ...this.fieldErrors(),
    ...this.invalidSelections(),
  }));
  protected readonly policy = computed(
    () => this.editor().effective?.effective.hostKey,
  );
  protected readonly label = computed(() => {
    const { draft, effective } = this.editor();
    return draft && effective ? profileLabel(draft, effective.custom) : null;
  });
  protected readonly savedLabel = computed(() => {
    const saved = this.editor().saved;
    return saved
      ? profileLabel(saved, this.savedEffective()?.custom ?? false)
      : null;
  });
  protected readonly rows = computed(() => {
    const { draft, effective, saved: savedProfile } = this.editor();
    if (!draft || !effective) return [];
    const saved = this.savedEffective()?.effective;
    const baseline = resolveMachineSecurityProfile({
      preset: draft.preset,
      overrides: {},
    }).effective;
    return FIELDS.map((field) => {
      const value = effective.effective[field];
      const current = valueLabel(field, value);
      const changed = saved !== undefined && saved[field] !== value;
      return {
        field,
        label: FIELD_LABELS[field],
        baseline: valueLabel(field, baseline[field]),
        diff: changed
          ? `Saved ${valueLabel(field, saved[field])} → Draft ${current}`
          : current,
        value,
        changed,
        overrideChanged:
          !!savedProfile &&
          savedProfile.overrides[field] !== draft.overrides[field],
        explicit: effective.overriddenFields.includes(field),
        weaker: effective.weakerFields.includes(field),
        connection: CONNECTION_FIELDS.has(field),
        later: LATER_FIELDS.has(field),
        options: MachineSecuritySettingsSchema.shape[field].options.map(
          (option) => ({
            value: option,
            label: valueLabel(field, option),
          }),
        ),
      };
    });
  });
  protected readonly weakerSettings = computed(() =>
    this.rows()
      .filter(({ weaker }) => weaker)
      .map(({ label }) => label)
      .join(', '),
  );
  protected readonly connectionChanged = computed(
    () =>
      this.mode() === 'change-profile' &&
      this.rows().some(({ connection, changed }) => connection && changed),
  );
  protected readonly tunnelGateWeakened = computed(() => {
    const { draft, effective } = this.editor();
    return (
      effective?.effective.tunnelKey !== 'required' &&
      (draft?.preset === 'strict' ||
        this.savedEffective()?.effective.tunnelKey === 'required')
    );
  });
  protected readonly requirements = computed(() => {
    const effective = this.editor().effective?.effective;
    if (!effective) return [];
    const security = this.machineSecurity();
    const adding = this.mode() === 'add';
    const actions: string[] = [];
    const proof = this.hostKey();
    if (adding || (proof?.required && !proof.canApply)) {
      switch (effective.hostKey) {
        case 'paste':
          actions.push(
            'SSH host key — Paste the expected fingerprint and verify that it matches.',
          );
          break;
        case 'confirm':
          actions.push('SSH host key — Compare and confirm the fingerprint.');
          break;
        case 'auto-pin':
          actions.push(
            adding
              ? 'SSH host key — Review the fingerprint. Ptah pins the key on first connection.'
              : 'SSH host key — Read the key before applying the profile.',
          );
          break;
      }
    } else if (security?.hostTrust === 'changed' && !proof?.required) {
      actions.push(
        'SSH host key — Re-verify the changed key before reconnecting.',
      );
    } else if (security?.hostTrust === 'unverified' && !proof?.required) {
      actions.push('SSH host key — Establish trust before connecting.');
    }
    if (
      security?.cleanupOperationId ||
      security?.tunnelKey === 'cleanup-pending'
    ) {
      actions.push('SSH tunnel key — Finish the pending cleanup.');
    } else if (security?.tunnelKey !== 'verified') {
      if (effective.tunnelKey === 'required') {
        actions.push(
          'SSH tunnel key — Install and verify a tunnel-only key. It is required for connection.',
        );
      } else if (effective.tunnelKey === 'offered') {
        actions.push(
          'SSH tunnel key — Install and verify a tunnel-only key to clear Not hardened.',
        );
      }
    }
    if (
      effective.tokenStorage === 'keyring-required' &&
      (security?.credentialStorage?.protection !== 'keyring' ||
        security.credentialStorage.keyring === 'unavailable')
    ) {
      actions.push(
        'Token storage — Use an available OS keyring to protect the credential.',
      );
    } else if (adding && effective.tokenStorage === 'keyring-preferred') {
      actions.push(
        'Token storage — Check keyring availability and review any plaintext fallback.',
      );
    } else if (security?.credentialStorage?.protection === 'plaintext') {
      actions.push(
        'Token storage — The current credential is stored in plaintext.',
      );
    }
    if (adding) {
      actions.push(
        effective.workspaceScope === 'all-allowed'
          ? 'Workspaces — Review the explicit list of all allowed workspaces before pairing.'
          : 'Workspaces — Select the workspaces to grant before pairing.',
      );
    }
    return actions;
  });

  protected readonly applyNotice = computed(() => {
    switch (this.editor().applyResult?.status) {
      case 'fingerprint-mismatch':
        return 'The host reported a fingerprint mismatch. Read the host key again before applying.';
      case 'stale':
        return 'The host-key check or machine settings are stale. Read the host key again before applying.';
      case 'trust-required':
        return 'The host requires verified SSH trust before applying these settings.';
      case 'cleanup-pending':
        return 'Finish the pending tunnel-key cleanup before applying these settings.';
      default:
        return null;
    }
  });
  protected readonly canApply = computed(
    () =>
      !this.busy() &&
      !!this.editor().draft &&
      !Object.values(this.errors()).some(Boolean) &&
      (this.mode() === 'add' ||
        (this.editor().changed && this.hostKey()?.canApply === true)),
  );

  protected choosePreset(preset: MachineSecurityPreset): void {
    if (this.busy()) return;
    this.invalidSelections.set({});
    this.profileChange.emit({
      preset,
      overrides: this.editor().draft?.overrides ?? {},
    });
  }

  protected changeOverride(field: MachineSecurityField, event: Event): void {
    const draft = this.editor().draft;
    if (!draft || this.busy() || !(event.target instanceof HTMLSelectElement))
      return;
    const { value } = event.target;
    if (value === '') {
      this.resetOverrides(field);
      return;
    }
    const overrides = MachineSecurityOverridesSchema.safeParse({
      ...draft.overrides,
      [field]: value,
    });
    this.setSelectionError(
      field,
      overrides.success ? undefined : 'Choose a valid setting.',
    );
    if (overrides.success)
      this.profileChange.emit({ ...draft, overrides: overrides.data });
  }

  protected resetOverrides(field: MachineSettingsReset['field']): void {
    const draft = this.editor().draft;
    if (!draft || this.busy()) return;
    const profile =
      field === 'all'
        ? { ...draft, overrides: {} }
        : resetMachineSecurityOverride(draft, field);
    if (field === 'all') this.invalidSelections.set({});
    else this.setSelectionError(field, undefined);
    this.resetRequested.emit({ field, profile });
  }

  private setSelectionError(
    field: MachineSecurityField,
    message: string | undefined,
  ): void {
    if (message !== undefined) {
      this.invalidSelections.update((errors) => ({
        ...errors,
        [field]: message,
      }));
    } else {
      this.invalidSelections.update(
        ({ [field]: _cleared, ...errors }) => errors,
      );
    }
  }

  protected describedBy(
    field: MachineSecurityField,
    hint: string | null,
  ): string | null {
    return (
      [hint, this.errors()[field] ? `${this.id}-${field}-error` : null]
        .filter(Boolean)
        .join(' ') || null
    );
  }

  protected fingerprintChanged(event: Event): void {
    if (!this.busy() && event.target instanceof HTMLInputElement) {
      this.expectedFingerprintChange.emit(event.target.value);
    }
  }

  protected submit(): void {
    const profile = this.editor().draft;
    if (profile && this.canApply()) this.apply.emit(profile);
  }
}
