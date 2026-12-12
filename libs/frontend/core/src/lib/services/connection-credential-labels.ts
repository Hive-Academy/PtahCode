/**
 * Credential wording for the four native connections (TASK_2026_2443, design §7).
 * The provider id is the only source of the wording, never billing metadata.
 * The functions are pure and take no secret.
 */

/** Stored-key facts that select an API connection's drawer subtitle. */
export type CredentialKeyState =
  'stored' | 'none' | 'unreadable' | 'not-active' | 'active-unsaved';

/** Non-secret state and account details for the wording that depends on them. */
export interface CredentialLabelDetails {
  /** ChatGPT account label. Only `openai-codex` shows it. */
  readonly account?: string;
  /** Only the API connections read it. */
  readonly keyState?: CredentialKeyState;
}

export interface CredentialLabels {
  readonly name: string;
  readonly badge: string;
  readonly cardSubtitle: string;
  readonly pickerOption: string;
  readonly usedBy: string;
  readonly route: string;
  readonly drawerHeading: string;
  /** `null` when the key state is unknown or does not apply to the connection. */
  readonly drawerSubtitle: string | null;
  readonly authMode: string;
  /** `null` for API connections: the connection state supplies the text (§6). */
  readonly overviewCredential: string | null;
  readonly billing: string;
  readonly dashboardTitle: string;
}

type StaticLabels = Omit<
  CredentialLabels,
  'drawerSubtitle' | 'overviewCredential'
> & {
  readonly drawerSubtitle: (details: CredentialLabelDetails) => string | null;
  readonly overviewCredential: (
    details: CredentialLabelDetails,
  ) => string | null;
};

const API_KEY_SUBTITLES: Partial<Record<CredentialKeyState, string>> = {
  stored: 'API key · Stored locally',
  none: 'API key · No key stored',
  unreadable: 'API key · Stored key unreadable',
};

const CODEX_API_KEY_SUBTITLES: Partial<Record<CredentialKeyState, string>> = {
  ...API_KEY_SUBTITLES,
  'not-active': 'API key · Not active',
  'active-unsaved': 'API key · Active in Codex, not saved in Ptah',
};

function withAccount(text: string, account: string | undefined): string {
  const label = account?.trim();
  return label ? `${text} · ${label}` : text;
}

const LABELS: Readonly<Record<string, StaticLabels>> = {
  'antigravity-cli': {
    name: 'Antigravity',
    badge: 'CLI',
    cardSubtitle: 'CLI sign-in · Antigravity CLI',
    pickerOption: 'Antigravity · CLI sign-in',
    usedBy: 'Antigravity (CLI sign-in)',
    route: 'Antigravity · CLI sign-in',
    drawerHeading: 'Antigravity',
    drawerSubtitle: () => 'CLI sign-in · Antigravity CLI',
    authMode: 'CLI sign-in',
    overviewCredential: () => 'Managed by the Antigravity CLI',
    billing: 'Billed to your Antigravity plan',
    dashboardTitle: 'Antigravity',
  },
  'gemini-api': {
    name: 'Gemini API',
    badge: 'API key',
    cardSubtitle: 'API key · pay-as-you-go',
    pickerOption: 'Gemini API · API key',
    usedBy: 'Gemini API (API key)',
    route: 'Gemini API · API key',
    drawerHeading: 'Gemini API',
    drawerSubtitle: ({ keyState }) =>
      (keyState && API_KEY_SUBTITLES[keyState]) ?? null,
    authMode: 'Gemini API key',
    overviewCredential: () => null,
    billing: "Billing: API key · pay-as-you-go. Google bills this key's usage.",
    dashboardTitle: 'Gemini API · API key · pay-as-you-go',
  },
  'openai-codex': {
    name: 'OpenAI Codex',
    badge: 'ChatGPT',
    cardSubtitle: 'ChatGPT sign-in · plan',
    pickerOption: 'OpenAI Codex · ChatGPT sign-in',
    usedBy: 'OpenAI Codex (ChatGPT)',
    route: 'OpenAI Codex · ChatGPT',
    drawerHeading: 'OpenAI Codex',
    drawerSubtitle: ({ account }) => withAccount('ChatGPT sign-in', account),
    authMode: 'ChatGPT sign-in',
    overviewCredential: ({ account }) =>
      withAccount('Signed in with ChatGPT', account),
    billing: 'Billed to your ChatGPT plan',
    dashboardTitle: 'OpenAI Codex',
  },
  'codex-api': {
    name: 'Codex API',
    badge: 'API key',
    cardSubtitle: 'API key · pay-as-you-go',
    pickerOption: 'Codex API · API key',
    usedBy: 'Codex API (API key)',
    route: 'Codex API · API key',
    drawerHeading: 'Codex API',
    drawerSubtitle: ({ keyState }) =>
      (keyState && CODEX_API_KEY_SUBTITLES[keyState]) ?? null,
    authMode: 'OpenAI API key',
    overviewCredential: () => null,
    billing: "Billing: API key · pay-as-you-go. OpenAI bills this key's usage.",
    dashboardTitle: 'Codex API · API key · pay-as-you-go',
  },
};

/** Wording for a native connection, or `null` for every other provider id. */
export function credentialLabels(
  providerId: string,
  details: CredentialLabelDetails = {},
): CredentialLabels | null {
  if (!Object.hasOwn(LABELS, providerId)) return null;
  const labels = LABELS[providerId];
  return {
    ...labels,
    drawerSubtitle: labels.drawerSubtitle(details),
    overviewCredential: labels.overviewCredential(details),
  };
}
