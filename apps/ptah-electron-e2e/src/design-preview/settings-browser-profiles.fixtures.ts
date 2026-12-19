import type {
  BrowserPolicyView,
  BrowserProfileStateResult,
  BrowserProfileStateView,
  PermissionRequest,
} from '@ptah-extension/shared';

// Invented data only: reserved example domains and a demo path.
const OFF: BrowserPolicyView = {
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
};

const CONFIGURED: BrowserPolicyView = {
  ...OFF,
  enabled: true,
  profiles: ['shop', 'work'],
  profile: {
    shop: {
      readOrigins: [],
      actOrigins: [],
      evaluateOrigins: [],
      allowDownloads: false,
    },
    work: {
      readOrigins: ['https://docs.example.com', 'https://*.example.org'],
      actOrigins: ['https://tickets.example.com'],
      evaluateOrigins: [],
      allowDownloads: true,
    },
  },
  access: { ...OFF.access, main: { profile: 'work', maxCapability: 'act' } },
};

function result(
  policy: BrowserPolicyView,
  patch: Partial<BrowserProfileStateView> = {},
): BrowserProfileStateResult {
  return {
    success: true,
    state: {
      policy,
      effective: policy,
      fingerprint: 'demo',
      pendingWidenings: [],
      rejectedEntries: [],
      canConfirm: true,
      windows: {},
      auditLogDir: '/home/dev/.config/ptah/logs',
      ...patch,
    },
  };
}

// The same sentences as `findWidenings` in browser-policy-settings.ts.
export const RIGHTS = [
  'Profile "work": agents can click and type on https://docs.example.com.',
  'Profile "work": agents can run scripts on https://tickets.example.com.',
  'Main chat: agents ask you once for each site, and then click and type there without asking you.',
];

export const states = {
  off: result(OFF),
  configured: result(CONFIGURED, {
    windows: { work: 'agent-session', shop: 'sign-in-window' },
  }),
  pending: result(CONFIGURED, { effective: OFF, pendingWidenings: RIGHTS }),
} as const;

/** A script that does not fit, with a right-to-left override and a zero-width space in its first lines. */
const LONG_SCRIPT = [
  'The agent of a main chat (session 4f1c2a) asks to use your browser profile "work" once.',
  'Run JavaScript on https://tickets.example.com:',
  "const rows = [...document.querySelectorAll('tr')];",
  "const label = 'open\u202E'; // order of the text",
  "const id = 'a\u200Bb';",
  ...Array.from(
    { length: 120 },
    (_, index) => `rows[${index}]?.setAttribute('data-row', '${index}');`,
  ),
  "return rows.map((row) => row.textContent?.trim()).join('\\n');",
].join('\n');

export function scriptRequest(tabId: string): PermissionRequest {
  return {
    id: '0b7a9e52-6f0c-4c3e-9f3e-2f4f1c5d7a10',
    toolName: 'ptah_browser_evaluate',
    toolInput: { origin: 'https://tickets.example.com', summary: LONG_SCRIPT },
    timestamp: Date.now(),
    description: LONG_SCRIPT,
    timeoutAt: 0,
    tabId,
    canAlwaysAllow: false,
  };
}
