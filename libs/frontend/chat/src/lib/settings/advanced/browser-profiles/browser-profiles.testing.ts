import type {
  BrowserPolicyView,
  BrowserProfileStateView,
} from '@ptah-extension/shared';

/** The defaults of the host: real profiles are off and nothing is allowed. */
export function policyFixture(
  patch: Partial<BrowserPolicyView> = {},
): BrowserPolicyView {
  return {
    enabled: false,
    profiles: [],
    chromePath: '',
    auditRetentionDays: 30,
    profile: {},
    access: {
      main: { profile: '', maxCapability: 'act' },
      child: { profile: '', maxCapability: 'act' },
      unattended: { profile: '', maxCapability: 'read' },
    },
    approval: {
      main: { clickType: 'always', evaluate: 'always' },
      child: { clickType: 'always', evaluate: 'always' },
      unattended: { clickType: 'never', evaluate: 'never' },
    },
    ...patch,
  };
}

/** Real profiles are on, and the main chat can read one site in the profile `work`. */
export function workPolicyFixture(
  patch: Partial<BrowserPolicyView> = {},
): BrowserPolicyView {
  return policyFixture({
    enabled: true,
    profiles: ['work'],
    profile: {
      work: {
        readOrigins: ['https://example.com'],
        actOrigins: [],
        evaluateOrigins: [],
        allowDownloads: false,
      },
    },
    ...patch,
  });
}

export function stateFixture(
  policy: BrowserPolicyView,
  patch: Partial<BrowserProfileStateView> = {},
): BrowserProfileStateView {
  return {
    policy,
    effective: policy,
    fingerprint: 'f1',
    pendingWidenings: [],
    rejectedEntries: [],
    canConfirm: true,
    windows: {},
    auditLogDir: '/home/dev/.config/ptah/logs',
    ...patch,
  };
}
