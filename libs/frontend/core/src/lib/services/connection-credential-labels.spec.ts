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
      name: 'Antigravity (subscription)',
      badge: 'CLI',
      cardSubtitle: 'CLI sign-in',
      pickerOption: 'Antigravity (subscription)',
      usedBy: 'Antigravity (subscription)',
      route: 'Antigravity (subscription)',
      drawerHeading: 'Antigravity (subscription)',
      drawerSubtitle: 'Antigravity CLI',
      authMode: 'CLI sign-in',
      overviewCredential: 'Managed by the Antigravity CLI',
      billing: 'Billed to your Antigravity plan',
      dashboardTitle: 'Antigravity (subscription)',
    });
  });

  it('returns the Gemini API key wording', () => {
    expect(credentialLabels('gemini-api', { keyState: 'stored' })).toEqual({
      name: 'Antigravity (API)',
      badge: 'API key',
      cardSubtitle: 'API key · pay-as-you-go',
      pickerOption: 'Antigravity (API)',
      usedBy: 'Antigravity (API)',
      route: 'Antigravity (API)',
      drawerHeading: 'Antigravity (API)',
      drawerSubtitle: 'Key saved on this machine',
      authMode: 'Gemini API key',
      overviewCredential: null,
      billing:
        "Pay-as-you-go: Google bills this key's usage to its API account.",
      dashboardTitle: 'Antigravity (API)',
    });
  });

  it('returns the ChatGPT sign-in wording', () => {
    expect(credentialLabels('openai-codex')).toEqual({
      name: 'Codex (subscription)',
      badge: 'ChatGPT',
      cardSubtitle: 'ChatGPT sign-in',
      pickerOption: 'Codex (subscription)',
      usedBy: 'Codex (subscription)',
      route: 'Codex (subscription)',
      drawerHeading: 'Codex (subscription)',
      drawerSubtitle: null,
      authMode: 'ChatGPT sign-in',
      overviewCredential: null,
      billing: 'Billed to your ChatGPT plan',
      dashboardTitle: 'Codex (subscription)',
    });
  });

  it('returns the Codex API key wording', () => {
    expect(credentialLabels('codex-api', { keyState: 'stored' })).toEqual({
      name: 'Codex (API)',
      badge: 'API key',
      cardSubtitle: 'API key · pay-as-you-go',
      pickerOption: 'Codex (API)',
      usedBy: 'Codex (API)',
      route: 'Codex (API)',
      drawerHeading: 'Codex (API)',
      drawerSubtitle: 'Key saved on this machine',
      authMode: 'OpenAI API key',
      overviewCredential: null,
      billing:
        "OpenAI bills this key's usage.",
      dashboardTitle: 'Codex (API)',
    });
  });

  it('uses the trimmed ChatGPT account as the drawer subtitle', () => {
    const labels = credentialLabels('openai-codex', {
      account: ' user@example.test ',
    });

    expect(labels?.drawerSubtitle).toBe('user@example.test');
    expect(labels?.overviewCredential).toBe(
      'Signed in as user@example.test',
    );
  });

  it.each<[string, CredentialKeyState]>([
    ['gemini-api', 'stored'],
    ['codex-api', 'stored'],
  ])('gives %s the %s drawer subtitle', (id, keyState) => {
    expect(credentialLabels(id, { keyState })?.drawerSubtitle).toBe(
      'Key saved on this machine',
    );
  });

  // The four states below are named by the resolved native state copy, so a
  // label-table fallback for them is forbidden. Pin that it stays gone.
  it.each<[string, CredentialKeyState]>([
    ['gemini-api', 'none'],
    ['gemini-api', 'unreadable'],
    ['gemini-api', 'not-active'],
    ['gemini-api', 'active-unsaved'],
    ['codex-api', 'none'],
    ['codex-api', 'unreadable'],
    ['codex-api', 'not-active'],
    ['codex-api', 'active-unsaved'],
  ])('gives %s no %s drawer subtitle', (id, keyState) => {
    expect(credentialLabels(id, { keyState })?.drawerSubtitle).toBeNull();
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
