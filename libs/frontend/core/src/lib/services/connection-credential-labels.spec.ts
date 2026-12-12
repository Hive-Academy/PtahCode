import {
  credentialLabels,
  type CredentialKeyState,
  type CredentialLabelDetails,
} from './connection-credential-labels';

const SENTINEL_KEY = 'sentinel-key-do-not-leak';
const IDS = ['antigravity-cli', 'gemini-api', 'openai-codex', 'codex-api'];

describe('credentialLabels', () => {
  it('returns the Antigravity CLI sign-in wording', () => {
    expect(credentialLabels('antigravity-cli')).toEqual({
      name: 'Antigravity',
      badge: 'CLI',
      cardSubtitle: 'CLI sign-in · Antigravity CLI',
      pickerOption: 'Antigravity · CLI sign-in',
      usedBy: 'Antigravity (CLI sign-in)',
      route: 'Antigravity · CLI sign-in',
      drawerHeading: 'Antigravity',
      drawerSubtitle: 'CLI sign-in · Antigravity CLI',
      authMode: 'CLI sign-in',
      overviewCredential: 'Managed by the Antigravity CLI',
      billing: 'Billed to your Antigravity plan',
      dashboardTitle: 'Antigravity',
    });
  });

  it('returns the Gemini API key wording', () => {
    expect(credentialLabels('gemini-api', { keyState: 'stored' })).toEqual({
      name: 'Gemini API',
      badge: 'API key',
      cardSubtitle: 'API key · pay-as-you-go',
      pickerOption: 'Gemini API · API key',
      usedBy: 'Gemini API (API key)',
      route: 'Gemini API · API key',
      drawerHeading: 'Gemini API',
      drawerSubtitle: 'API key · Stored locally',
      authMode: 'Gemini API key',
      overviewCredential: null,
      billing:
        "Billing: API key · pay-as-you-go. Google bills this key's usage.",
      dashboardTitle: 'Gemini API · API key · pay-as-you-go',
    });
  });

  it('returns the ChatGPT sign-in wording', () => {
    expect(credentialLabels('openai-codex')).toEqual({
      name: 'OpenAI Codex',
      badge: 'ChatGPT',
      cardSubtitle: 'ChatGPT sign-in · plan',
      pickerOption: 'OpenAI Codex · ChatGPT sign-in',
      usedBy: 'OpenAI Codex (ChatGPT)',
      route: 'OpenAI Codex · ChatGPT',
      drawerHeading: 'OpenAI Codex',
      drawerSubtitle: 'ChatGPT sign-in',
      authMode: 'ChatGPT sign-in',
      overviewCredential: 'Signed in with ChatGPT',
      billing: 'Billed to your ChatGPT plan',
      dashboardTitle: 'OpenAI Codex',
    });
  });

  it('returns the Codex API key wording', () => {
    expect(credentialLabels('codex-api', { keyState: 'stored' })).toEqual({
      name: 'Codex API',
      badge: 'API key',
      cardSubtitle: 'API key · pay-as-you-go',
      pickerOption: 'Codex API · API key',
      usedBy: 'Codex API (API key)',
      route: 'Codex API · API key',
      drawerHeading: 'Codex API',
      drawerSubtitle: 'API key · Stored locally',
      authMode: 'OpenAI API key',
      overviewCredential: null,
      billing:
        "Billing: API key · pay-as-you-go. OpenAI bills this key's usage.",
      dashboardTitle: 'Codex API · API key · pay-as-you-go',
    });
  });

  it('adds the ChatGPT account to the sign-in wording', () => {
    const labels = credentialLabels('openai-codex', {
      account: ' user@example.test ',
    });

    expect(labels?.drawerSubtitle).toBe('ChatGPT sign-in · user@example.test');
    expect(labels?.overviewCredential).toBe(
      'Signed in with ChatGPT · user@example.test',
    );
  });

  it.each<[string, CredentialKeyState, string | null]>([
    ['gemini-api', 'none', 'API key · No key stored'],
    ['gemini-api', 'unreadable', 'API key · Stored key unreadable'],
    ['gemini-api', 'not-active', null],
    ['codex-api', 'not-active', 'API key · Not active'],
    [
      'codex-api',
      'active-unsaved',
      'API key · Active in Codex, not saved in Ptah',
    ],
  ])('gives %s the %s drawer subtitle', (id, keyState, expected) => {
    expect(credentialLabels(id, { keyState })?.drawerSubtitle).toBe(expected);
  });

  it('does not claim a key state that the caller did not supply', () => {
    expect(credentialLabels('gemini-api')?.drawerSubtitle).toBeNull();
    expect(credentialLabels('codex-api')?.drawerSubtitle).toBeNull();
  });

  it.each(['anthropic', 'claude-cli', 'openrouter', 'toString', ''])(
    'returns null for %j',
    (id) => {
      expect(credentialLabels(id)).toBeNull();
    },
  );

  it.each(IDS)('never copies a key into the %s wording', (id) => {
    const details = {
      keyState: 'stored',
      apiKey: SENTINEL_KEY,
    } as CredentialLabelDetails;

    expect(JSON.stringify(credentialLabels(id, details))).not.toContain(
      SENTINEL_KEY,
    );
  });

  it.each(['antigravity-cli', 'gemini-api', 'codex-api'])(
    'does not show a ChatGPT account on %s',
    (id) => {
      expect(
        JSON.stringify(credentialLabels(id, { account: SENTINEL_KEY })),
      ).not.toContain(SENTINEL_KEY);
    },
  );
});
