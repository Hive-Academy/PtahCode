import {
  ONBOARDING_QUERY,
  isOnboardingIdentityValue,
  onboardingGenerationBinding,
  onboardingHarnessTarget,
  onboardingReadyTarget,
  parseOnboardingReadyArea,
  parseOnboardingReadyOpen,
  resolveReadyLink,
} from './onboarding-routes';

describe('onboarding routes', () => {
  describe('resolveReadyLink', () => {
    const accounts = { destination: 'settings', tab: 'providers', drawer: 'claude-accounts' };
    const providers = { destination: 'settings', tab: 'providers' };
    const cli = { destination: 'cli' };
    it.each([
      [{}, cli],
      [{ area: 'unknown' }, cli],
      [{ open: 'unknown' }, cli],
      [{ area: 'cli' }, cli],
      [{ area: 'cli', open: 'claude-accounts' }, cli],
      [{ open: 'claude-accounts', area: 'cli' }, cli],
      [{ area: 'providers' }, providers],
      [{ area: 'providers', open: 'unknown' }, providers],
      [{ open: 'claude-accounts' }, accounts],
      [{ area: 'unknown', open: 'claude-accounts' }, accounts],
      [{ area: 'providers', open: 'claude-accounts' }, accounts],
      [{ open: 'claude-accounts', area: 'providers' }, accounts],
      [{ area: ['providers'], open: ['claude-accounts'] }, cli],
    ] as const)('resolves %j', (query, expected) => {
      expect(resolveReadyLink(query)).toEqual(expected);
    });
  });

  describe('isOnboardingIdentityValue', () => {
    it.each([
      ['a plain id', 'tab-1'],
      ['a uuid', '3f2b5c1e-7a4d-4c8e-9b1f-2d6a0e5c7b9a'],
      ['the longest allowed value', 'x'.repeat(256)],
    ])('accepts %s', (_label, value) => {
      expect(isOnboardingIdentityValue(value)).toBe(true);
    });

    it.each([
      ['the empty string', ''],
      ['a value over 256 characters', 'x'.repeat(257)],
      ['a slash', 'a/b'],
      ['a backslash', 'a\\b'],
      ['a colon', 'a:b'],
      ['a repeated query key (array)', ['a', 'b']],
      ['a number', 3],
      ['undefined', undefined],
      ['null', null],
    ])('rejects %s', (_label, value) => {
      expect(isOnboardingIdentityValue(value)).toBe(false);
    });
  });

  describe('onboardingHarnessTarget', () => {
    it.each([
      ['new-project', ['new-project']],
      ['configure-harness', ['team-builder']],
    ] as const)('maps %s to flat launcher route %j', (mode, subPath) => {
      expect(onboardingHarnessTarget(mode)).toEqual({
        subPath,
        queryParams: {},
      });
    });

    it.each([
      ['new-project', 'workspace', ['new-project']],
      ['new-project', 'review', ['new-project']],
      ['configure-harness', 'workspace', ['team-builder']],
      ['configure-harness', 'review', ['team-builder']],
    ] as const)(
      'never appends removed child route %s / %s, returning %j',
      (mode, step, subPath) => {
        expect(onboardingHarnessTarget(mode, 'tab-9', step)).toEqual({
          subPath,
          queryParams: {},
        });
      },
    );
  });

  describe('onboardingGenerationBinding', () => {
    const tab = { [ONBOARDING_QUERY.tab]: 'tab-1' };

    it.each([
      [['onboarding', 'analyze', 'skills'], 'setup-agent-generation'],
      [['onboarding', 'analyze', 'generate'], 'setup-agent-generation'],
      [['onboarding', 'analyze', 'guidance'], 'setup-project-prompt'],
      [['onboarding', 'guidance'], 'setup-project-prompt'],
    ] as const)('binds %j to %s', (segments, workflow) => {
      expect(onboardingGenerationBinding(segments, tab)).toEqual({
        tabId: 'tab-1',
        workflow,
      });
    });

    it.each([
      ['Home', ['onboarding']],
      ['Analyze workspace', ['onboarding', 'analyze']],
      ['the team builder redirect', ['onboarding', 'analyze', 'agents']],
      ['AI team builder', ['onboarding', 'team-builder']],
      ['Done', ['onboarding', 'analyze', 'done']],
      ['an unknown analyze step', ['onboarding', 'analyze', 'nope']],
      ['an extra segment', ['onboarding', 'analyze', 'agents', 'x']],
      ['a harness page', ['onboarding', 'new-project', 'workspace']],
      ['another surface', ['settings', 'guidance']],
      ['the legacy generation URL', ['setup-wizard', 'generation']],
      ['no segments', []],
    ])('returns null for %s', (_label, segments) => {
      expect(onboardingGenerationBinding(segments, tab)).toBeNull();
    });

    it.each([
      ['no tab', {}],
      ['an empty tab', { tab: '' }],
      ['a tab with a colon', { tab: 'a:b' }],
      ['a tab with a slash', { tab: 'a/b' }],
      ['a repeated tab key', { tab: ['a', 'b'] }],
    ])('returns null for %s', (_label, queryParams) => {
      expect(
        onboardingGenerationBinding(['onboarding', 'guidance'], queryParams),
      ).toBeNull();
    });
  });

  describe('onboardingReadyTarget', () => {
    it('defaults to the Claude Code check with an empty query', () => {
      expect(onboardingReadyTarget()).toEqual({
        subPath: ['ready'],
        queryParams: {},
      });
      expect(onboardingReadyTarget('claude')).toEqual({
        subPath: ['ready'],
        queryParams: {},
      });
    });

    it('sends settings without area or open to an empty query', () => {
      expect(onboardingReadyTarget('settings')).toEqual({
        subPath: ['ready', 'settings'],
        queryParams: {},
      });
    });

    it.each(['providers', 'cli'] as const)('carries area %s', (area) => {
      expect(onboardingReadyTarget('settings', area)).toEqual({
        subPath: ['ready', 'settings'],
        queryParams: { area },
      });
    });

    it('carries open with area for the named-account link', () => {
      expect(
        onboardingReadyTarget('settings', 'providers', 'claude-accounts'),
      ).toEqual({
        subPath: ['ready', 'settings'],
        queryParams: { area: 'providers', open: 'claude-accounts' },
      });
    });

    it('carries open alone when no area is given', () => {
      expect(
        onboardingReadyTarget('settings', undefined, 'claude-accounts'),
      ).toEqual({
        subPath: ['ready', 'settings'],
        queryParams: { open: 'claude-accounts' },
      });
    });
  });

  describe('parseOnboardingReadyArea', () => {
    it.each(['providers', 'cli'] as const)('reads %s', (area) => {
      expect(parseOnboardingReadyArea(area)).toBe(area);
    });

    it.each([
      ['an unknown area', 'billing'],
      ['undefined', undefined],
      ['an array', ['cli']],
      ['a number', 1],
    ])('reads %s as providers', (_label, value) => {
      expect(parseOnboardingReadyArea(value)).toBe('providers');
    });
  });

  describe('parseOnboardingReadyOpen', () => {
    it('reads claude-accounts', () => {
      expect(parseOnboardingReadyOpen('claude-accounts')).toBe(
        'claude-accounts',
      );
    });

    it.each([
      ['an unknown drawer', 'codex-accounts'],
      ['undefined', undefined],
      ['an array', ['claude-accounts']],
      ['the empty string', ''],
    ])('reads %s as null', (_label, value) => {
      expect(parseOnboardingReadyOpen(value)).toBeNull();
    });
  });
});
