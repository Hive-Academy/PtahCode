import {
  BACKGROUND_ROLES_SHIPPED,
  BACKGROUND_ROLE_CELLS,
  BACKGROUND_ROLE_MATRIX,
  getBackgroundRoleCell,
  toBackgroundMatrixProviderId,
} from './background-role-matrix';
import {
  ANTHROPIC_PROVIDERS,
  PROVIDER_SESSION_PROVIDER_IDS,
  clearCustomProviderEntries,
  setCustomProviderEntries,
} from './provider-registry';

const CELLS = [
  'setup-tools',
  'setup-tools-off',
  'memory-curator',
  'enhancement',
  'intern',
  'voice-refiner',
] as const;
const NATIVE_IDS = [
  'openai-codex',
  'codex-api',
  ...PROVIDER_SESSION_PROVIDER_IDS,
] as const;
const REGISTRY_IDS = new Set([
  ...ANTHROPIC_PROVIDERS.map(({ id }) => id),
  ...PROVIDER_SESSION_PROVIDER_IDS,
]);

describe('Phase 1 background role matrix', () => {
  it('ships all policy cells across every background role', () => {
    expect(BACKGROUND_ROLES_SHIPPED).toBe(true);
    expect(Object.values(BACKGROUND_ROLE_CELLS).flat()).toEqual(CELLS);
    expect(Object.keys(BACKGROUND_ROLE_MATRIX).sort()).toEqual(
      [...CELLS].sort(),
    );
  });

  it.each(CELLS)('covers every built-in provider in %s', (roleCell) => {
    const providers = BACKGROUND_ROLE_MATRIX[roleCell];
    expect(Object.keys(providers).sort()).toEqual([...REGISTRY_IDS].sort());
    expect(Object.values(providers).map((cell) => cell?.status)).not.toContain(
      'approved-exception',
    );

    for (const providerId of NATIVE_IDS) {
      const cell = providers[providerId];
      expect(cell?.evidence).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^(P\d|Q\d|Capability decision \d)/),
        ]),
      );
      expect(['observed', 'inferred']).toContain(cell?.observation);
    }
  });

  it.each(CELLS)(
    'gives Codex API the same supported policy and disclosures as ChatGPT sign-in in %s',
    (role) => {
      const cell = getBackgroundRoleCell(role, 'codex-api');
      expect(cell?.status).toBe('supported');
      expect(cell).toEqual(getBackgroundRoleCell(role, 'openai-codex'));
    },
  );

  it.each(CELLS)(
    'gives Gemini API the Antigravity ACP policy in %s',
    (role) => {
      const cell = getBackgroundRoleCell(role, 'gemini-api');
      expect(cell).toEqual(getBackgroundRoleCell(role, 'antigravity-cli'));
      if (role === 'setup-tools') {
        expect(cell?.status).toBe('supported');
      }
    },
  );

  it.each(CELLS)(
    'keeps Codex ephemeral, Copilot unverified, and excluded providers deferred in %s',
    (roleCell) => {
      const providers = BACKGROUND_ROLE_MATRIX[roleCell];

      const toolsOff =
        roleCell === 'setup-tools-off' ||
        roleCell === 'memory-curator' ||
        roleCell === 'enhancement' ||
        roleCell === 'voice-refiner';
      expect(providers['openai-codex']?.disclosures).toEqual(
        toolsOff ? undefined : ['native-automatic-mode'],
      );
      expect(providers['copilot-cli']?.status).toBe('supported-unverified');
      for (const providerId of [
        'kimi-cli',
        'antigravity-cli',
        'gemini-api',
        'copilot-cli',
      ]) {
        expect(providers[providerId]?.disclosures).toEqual(
          expect.arrayContaining([
            'vendor-retains-history',
            toolsOff ? 'tools-off-reads-workspace' : 'native-automatic-mode',
          ]),
        );
      }
      for (const providerId of ['grok-cli', 'opencode-cli', 'ptah-pi']) {
        expect(providers[providerId]?.status).toBe('deferred');
      }
    },
  );

  it.each([
    'setup-tools-off',
    'memory-curator',
    'enhancement',
    'voice-refiner',
  ] as const)('records plan-mode workspace access for %s', (role) => {
    const cells = BACKGROUND_ROLE_MATRIX[role];
    for (const providerId of ['kimi-cli', 'antigravity-cli', 'gemini-api']) {
      expect(cells[providerId]).toMatchObject({
        status: 'supported-with-difference',
        differenceRef: 'tools-off-reads-workspace',
        disclosures: ['vendor-retains-history', 'tools-off-reads-workspace'],
      });
    }
    expect(cells['copilot-cli']?.disclosures).toEqual(
      expect.arrayContaining([
        'vendor-retains-history',
        'not-verified',
        'tools-off-reads-workspace',
      ]),
    );
  });

  it('resolves a registered custom provider through the SDK class', () => {
    const providerId = 'test-background-sdk';
    setCustomProviderEntries([
      {
        id: providerId,
        name: 'Test background SDK',
        lane: 'anthropic',
        authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
        baseUrl: 'https://example.test',
        keyPrefix: '',
        helpUrl: '',
      },
    ]);
    try {
      for (const roleCell of CELLS) {
        expect(getBackgroundRoleCell(roleCell, providerId)).toBe(
          BACKGROUND_ROLE_MATRIX[roleCell]['claude-cli'],
        );
      }
    } finally {
      clearCustomProviderEntries();
    }
    expect(getBackgroundRoleCell('setup-tools', providerId)).toBeUndefined();
    expect(getBackgroundRoleCell('setup-tools', 'constructor')).toBeUndefined();
  });

  it('keys direct Anthropic by the Claude picker id and leaves other ids unchanged', () => {
    for (const alias of ['anthropic', 'apiKey', 'claudeCli', 'claude-cli']) {
      expect(toBackgroundMatrixProviderId(alias)).toBe('claude-cli');
    }
    for (const providerId of [
      'openai-codex',
      'codex-api',
      'antigravity-cli',
      'gemini-api',
      'openrouter',
      'my-custom',
      '',
    ]) {
      expect(toBackgroundMatrixProviderId(providerId)).toBe(providerId);
    }
    for (const roleCell of CELLS) {
      expect(getBackgroundRoleCell(roleCell, 'anthropic')).toBeUndefined();
      expect(
        getBackgroundRoleCell(
          roleCell,
          toBackgroundMatrixProviderId('anthropic'),
        ),
      ).toBe(BACKGROUND_ROLE_MATRIX[roleCell]['claude-cli']);
    }
  });
});
