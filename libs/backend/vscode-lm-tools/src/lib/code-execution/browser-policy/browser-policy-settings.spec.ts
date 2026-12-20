import {
  BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS,
  BROWSER_PROFILE_SETTING_KEY_PATTERN,
  browserProfileKey,
} from '@ptah-extension/platform-core';
import type { BrowserPolicySnapshot } from './browser-policy.types';
import {
  DEFAULT_BROWSER_POLICY,
  findWidenings,
  intersectPolicies,
  narrowConfirmedPolicy,
  policyFingerprint,
  readBrowserPolicy,
} from './browser-policy-settings';

const BASE: Record<string, unknown> = {
  'browser.realProfile.enabled': true,
  'browser.profiles': ['work', 'home'],
  'browser.chromePath': '/usr/bin/chrome',
  'browser.audit.retentionDays': 10,
  'browser.profile.work.readOrigins': [
    'https://read.com',
    'https://*.wild.com',
  ],
  'browser.profile.work.actOrigins': ['https://act.com'],
  'browser.profile.work.evaluateOrigins': ['https://eval.com'],
  'browser.profile.work.allowDownloads': true,
  'browser.access.main.profile': 'work',
  'browser.access.main.maxCapability': 'act-evaluate',
  'browser.approval.main.clickType': 'first-per-origin',
  'browser.approval.main.evaluate': 'never',
};

const read = (settings: Record<string, unknown>) =>
  readBrowserPolicy((key) => settings[key]);
const policy = (changes: Record<string, unknown> = {}): BrowserPolicySnapshot =>
  read({ ...BASE, ...changes }).policy;

describe('setting keys', () => {
  it('lists the documented defaults', () => {
    expect(BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS).toEqual({
      'browser.realProfile.enabled': false,
      'browser.profiles': [],
      'browser.audit.retentionDays': 30,
      'browser.chromePath': '',
      'browser.access.main.profile': '',
      'browser.access.main.maxCapability': 'act',
      'browser.access.child.profile': '',
      'browser.access.child.maxCapability': 'act',
      'browser.access.unattended.profile': '',
      'browser.access.unattended.maxCapability': 'read',
      'browser.approval.main.clickType': 'always',
      'browser.approval.main.evaluate': 'always',
      'browser.approval.child.clickType': 'always',
      'browser.approval.child.evaluate': 'always',
      'browser.approval.unattended.clickType': 'never',
      'browser.approval.unattended.evaluate': 'never',
    });
    expect(
      readBrowserPolicy((k) => BROWSER_GLOBAL_AND_KIND_SETTING_DEFAULTS[k]),
    ).toEqual({ policy: DEFAULT_BROWSER_POLICY, rejectedEntries: [] });
  });

  it('matches per-profile keys exactly', () => {
    expect(browserProfileKey('work', 'actOrigins')).toBe(
      'browser.profile.work.actOrigins',
    );
    for (const key of [
      'browser.profile.work.actOrigins',
      'browser.profile.a-1.allowDownloads',
    ]) {
      expect(BROWSER_PROFILE_SETTING_KEY_PATTERN.test(key)).toBe(true);
    }
    for (const key of [
      'browser.profile.Work.actOrigins',
      'browser.profile.work.other',
      'browser.profile.work.actOrigins.x',
      'x.browser.profile.work.actOrigins',
    ]) {
      expect(BROWSER_PROFILE_SETTING_KEY_PATTERN.test(key)).toBe(false);
    }
  });
});

describe('readBrowserPolicy', () => {
  it('returns the defaults when nothing is set', () => {
    expect(read({})).toEqual({
      policy: DEFAULT_BROWSER_POLICY,
      rejectedEntries: [],
    });
  });

  it('turns every wrong type or unknown value into the strictest one', () => {
    const bad = { not: 'valid' };
    const { policy: result, rejectedEntries } = readBrowserPolicy((key) =>
      key === 'browser.profiles' ? ['work'] : bad,
    );
    const kind = { profile: '', maxCapability: 'read' };
    const approval = { clickType: 'always', evaluate: 'always' };
    expect(result).toEqual({
      enabled: false,
      profiles: ['work'],
      chromePath: '',
      auditRetentionDays: 365,
      profile: {
        work: {
          readOrigins: [],
          actOrigins: [],
          evaluateOrigins: [],
          allowDownloads: false,
        },
      },
      access: { main: kind, child: kind, unattended: kind },
      approval: { main: approval, child: approval, unattended: approval },
    });
    expect(rejectedEntries).toHaveLength(3 + 4 + 12);
  });

  it('treats a key that throws as the strictest value', () => {
    const { policy: result, rejectedEntries } = readBrowserPolicy(() => {
      throw new Error('broken');
    });
    expect(result.enabled).toBe(false);
    expect(result.approval.unattended.clickType).toBe('always');
    expect(rejectedEntries[0].value).toBe('(unreadable)');
  });

  it('does not accept truthy text as true', () => {
    expect(policy({ 'browser.realProfile.enabled': 'true' }).enabled).toBe(
      false,
    );
  });

  it('drops invalid profile ids and reports them', () => {
    const { policy: result, rejectedEntries } = read({
      'browser.profiles': ['work', '../x', '__proto__', 'Work', 7, 'work'],
    });
    expect(result.profiles).toEqual(['work']);
    expect(rejectedEntries.map((entry) => entry.value)).toEqual([
      '../x',
      '__proto__',
      'Work',
      '(number)',
    ]);
  });

  it('clears a kind profile that is not listed', () => {
    const { policy: result, rejectedEntries } = read({
      ...BASE,
      'browser.access.main.profile': 'ghost',
    });
    expect(result.access.main.profile).toBe('');
    expect(rejectedEntries).toHaveLength(1);
    expect(rejectedEntries[0].key).toBe('browser.access.main.profile');
  });

  it('drops and reports bad origins and sign-in origins', () => {
    const { policy: result, rejectedEntries } = read({
      ...BASE,
      'browser.profile.work.readOrigins': [
        'https://B.com:443',
        'https://a.com/path',
        'https://accounts.google.com',
        'https://*.google.com',
        'https://github.com',
      ],
      'browser.profile.work.actOrigins': ['https://github.com'],
      'browser.profile.work.evaluateOrigins': ['https://github.com'],
    });
    expect(result.profile['work'].readOrigins).toEqual([
      'https://b.com',
      'https://github.com',
    ]);
    // The sign-in PATHS of a listed host stay denied at call time.
    expect(result.profile['work'].actOrigins).toEqual(['https://github.com']);
    expect(result.profile['work'].evaluateOrigins).toEqual([]);
    expect(rejectedEntries).toHaveLength(4);
  });

  it('keeps a profile named like a prototype member as own data', () => {
    const result = policy({
      'browser.profiles': ['constructor'],
      'browser.profile.constructor.readOrigins': ['https://a.com'],
    });
    expect(Object.keys(result.profile)).toEqual(['constructor']);
    expect(intersectPolicies(result, DEFAULT_BROWSER_POLICY).profile).toEqual(
      {},
    );
  });
});

/** [name, change, is it a widening of BASE] */
const CHANGES: readonly [string, Record<string, unknown>, boolean][] = [
  ['nothing', {}, false],
  ['kill switch off', { 'browser.realProfile.enabled': false }, false],
  ['removed profile', { 'browser.profiles': ['work'] }, false],
  ['added profile', { 'browser.profiles': ['work', 'home', 'new'] }, true],
  ['chrome path', { 'browser.chromePath': '/tmp/evil' }, true],
  ['cleared chrome path', { 'browser.chromePath': '' }, true],
  ['longer retention', { 'browser.audit.retentionDays': 99 }, false],
  ['shorter retention', { 'browser.audit.retentionDays': 1 }, true],
  ['removed origin', { 'browser.profile.work.actOrigins': [] }, false],
  [
    'added origin',
    { 'browser.profile.work.actOrigins': ['https://act.com', 'https://n.com'] },
    true,
  ],
  [
    'subdomain of a confirmed wildcard',
    { 'browser.profile.work.readOrigins': ['https://x.wild.com'] },
    false,
  ],
  [
    'wildcard over a confirmed host',
    { 'browser.profile.work.actOrigins': ['https://*.act.com'] },
    true,
  ],
  [
    'act origin moved to read',
    {
      'browser.profile.work.readOrigins': ['https://act.com'],
      'browser.profile.work.actOrigins': [],
    },
    false,
  ],
  [
    'read origin moved to act',
    { 'browser.profile.work.actOrigins': ['https://read.com'] },
    true,
  ],
  [
    'act origin moved to evaluate',
    { 'browser.profile.work.evaluateOrigins': ['https://act.com'] },
    true,
  ],
  ['no downloads', { 'browser.profile.work.allowDownloads': false }, false],
  ['downloads', { 'browser.profile.home.allowDownloads': true }, true],
  ['kind to sandbox', { 'browser.access.main.profile': '' }, false],
  ['kind to other profile', { 'browser.access.main.profile': 'home' }, true],
  ['new kind profile', { 'browser.access.child.profile': 'work' }, true],
  ['less capability', { 'browser.access.main.maxCapability': 'read' }, false],
  [
    'more capability',
    { 'browser.access.unattended.maxCapability': 'act' },
    true,
  ],
  ['stricter approval', { 'browser.approval.main.clickType': 'always' }, false],
  ['looser approval', { 'browser.approval.main.clickType': 'never' }, true],
  [
    'looser evaluate approval',
    { 'browser.approval.child.evaluate': 'never' },
    true,
  ],
];

describe('policy comparison', () => {
  const confirmed = policy();

  it.each(CHANGES)('%s', (_name, change, widens) => {
    const file = policy(change);
    const widenings = findWidenings(file, confirmed);
    expect(widenings.length > 0).toBe(widens);

    const effective = intersectPolicies(file, confirmed);
    const matchesFile =
      policyFingerprint(effective) === policyFingerprint(file);
    expect(matchesFile).toBe(!widens);
    // The result is inside both policies. Only `chromePath` can differ from the
    // file, because the confirmed value wins.
    expect(
      findWidenings({ ...effective, chromePath: file.chromePath }, file),
    ).toEqual([]);
    expect(findWidenings(effective, confirmed)).toEqual([]);

    const narrowed = narrowConfirmedPolicy(file, confirmed);
    expect(findWidenings(narrowed, confirmed)).toEqual([]);
    if (!widens) {
      expect(policyFingerprint(narrowed)).toBe(policyFingerprint(file));
    }
  });

  it('keeps the confirmed chrome path when the paths differ', () => {
    expect(
      intersectPolicies(policy({ 'browser.chromePath': '/x' }), confirmed)
        .chromePath,
    ).toBe('/usr/bin/chrome');
  });

  it('intersects wildcards in both directions', () => {
    const wide = policy({
      'browser.profile.work.actOrigins': ['https://*.act.com'],
    });
    const narrow = policy({
      'browser.profile.work.actOrigins': ['https://x.act.com'],
    });
    for (const [file, other] of [
      [wide, narrow],
      [narrow, wide],
    ]) {
      expect(intersectPolicies(file, other).profile['work'].actOrigins).toEqual(
        ['https://x.act.com'],
      );
    }
  });

  it('tells each new right in one plain sentence', () => {
    const sentences = (change: Record<string, unknown>, base = confirmed) =>
      findWidenings(policy(change), base);
    expect(findWidenings(confirmed, DEFAULT_BROWSER_POLICY)).toEqual([
      'Agents can use real browser profiles.',
      'Ptah starts this program as Chrome: "/usr/bin/chrome".',
      'Ptah keeps the log of browser actions for fewer days: 10, not 30.',
      'Profile "home": you can give it to agents.',
      'Profile "work": you can give it to agents.',
      'Profile "work": agents can read pages on https://*.wild.com.',
      'Profile "work": agents can read pages on https://read.com.',
      'Profile "work": agents can click and type on https://act.com.',
      'Profile "work": agents can run scripts on https://eval.com (without asking you: Main chat).',
      'Profile "work": agents can download files without asking you.',
      'Main chat can use the profile "work" and run scripts without asking you.',
      'Main chat: agents can run scripts without asking you.',
      'Main chat: agents ask you once for each site, and then click and type there without asking you.',
    ]);
    expect(sentences({ 'browser.chromePath': '' })).toEqual([
      'Ptah finds and starts the Chrome of this computer.',
    ]);
    expect(sentences({ 'browser.access.unattended.profile': 'work' })).toEqual([
      'Unattended work can use the profile "work".',
    ]);
    expect(sentences({ 'browser.approval.main.clickType': 'never' })).toEqual([
      'Main chat: agents can click and type without asking you.',
    ]);
    expect(sentences({ 'browser.approval.child.evaluate': 'never' })).toEqual([
      'Child session: agents can run scripts without asking you.',
    ]);
  });

  it('tells when nobody is asked for a right', () => {
    expect(
      findWidenings(
        policy({
          'browser.profile.work.actOrigins': ['https://n.com'],
          'browser.access.unattended.profile': 'work',
          'browser.access.unattended.maxCapability': 'act-evaluate',
        }),
        confirmed,
      ),
    ).toEqual([
      'Profile "work": agents can click and type on https://n.com (without asking you: Unattended work).',
      'Unattended work can use the profile "work" and click and type and run scripts without asking you.',
      'Unattended work: agents can click and type without asking you.',
      'Unattended work: agents can run scripts without asking you.',
    ]);
  });

  it('gives each sentence once, also when two settings add the same right', () => {
    const before = policy({ 'browser.access.main.maxCapability': 'read' });
    const widenings = findWidenings(
      policy({ 'browser.approval.main.clickType': 'never' }),
      before,
    );
    expect(widenings).toContain(
      'Main chat: agents can click and type without asking you.',
    );
    expect(new Set(widenings).size).toBe(widenings.length);
  });
});

describe('policyFingerprint', () => {
  it('ignores key order and list order, and sees each change', () => {
    const a = policy({ 'browser.profiles': ['home', 'work'] });
    const reversed = Object.fromEntries(
      Object.entries(policy()).reverse(),
    ) as unknown as BrowserPolicySnapshot;
    expect(policyFingerprint(a)).toBe(policyFingerprint(reversed));
    expect(policyFingerprint(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(policyFingerprint(a)).not.toBe(
      policyFingerprint(policy({ 'browser.chromePath': '/y' })),
    );
  });
});
