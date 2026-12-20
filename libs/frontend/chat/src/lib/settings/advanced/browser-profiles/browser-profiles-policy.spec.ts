import {
  parseSite,
  profileIdError,
  rebasePolicy,
  retentionError,
  samePolicy,
  withProfile,
  withoutProfile,
} from './browser-profiles-policy';
import { policyFixture, workPolicyFixture } from './browser-profiles.testing';

describe('browser profile policy', () => {
  it.each(['work', 'a', '0-work', 'a'.repeat(32)])(
    'accepts the profile id %s',
    (id) => {
      expect(profileIdError(id, [])).toBeNull();
    },
  );

  it.each(['', 'Work', '-work', 'my work', '../x', 'a'.repeat(33)])(
    'refuses the profile id "%s"',
    (id) => {
      expect(profileIdError(id, [])).toContain('1 to 32 characters');
    },
  );

  it('refuses a profile id that is in the list', () => {
    expect(profileIdError('work', ['work'])).toBe(
      'This profile is already in the list.',
    );
  });

  it.each([
    ['https://example.com', 'https://example.com'],
    [' HTTPS://Example.com:443/ ', 'https://example.com'],
    ['https://*.example.com', 'https://*.example.com'],
    ['http://localhost:4200', 'http://localhost:4200'],
  ])('accepts the site %s', (input, site) => {
    expect(parseSite(input)).toBe(site);
  });

  it.each([
    '',
    '*',
    'example.com',
    'https://',
    'https://*',
    'https://*.com',
    'https://*.1.2.3.4',
    'https://example.com/path',
    'https://a.*.example.com',
    'https://user@example.com',
    'javascript:alert(1)',
  ])('refuses the site "%s"', (input) => {
    expect(parseSite(input)).toBeNull();
  });

  it.each([0, 366, 1.5, Number.NaN])('refuses %s days', (days) => {
    expect(retentionError(days)).toContain('1 to 365');
  });

  it('gives the temporary browser to a session kind when its profile is removed', () => {
    const policy = workPolicyFixture({
      access: {
        ...policyFixture().access,
        main: { profile: 'work', maxCapability: 'act' },
      },
    });
    const next = withoutProfile(policy, 'work');
    expect(next.profiles).toEqual([]);
    expect(next.profile).toEqual({});
    expect(next.access.main.profile).toBe('');
  });

  it('does not count the order of a list as a change', () => {
    expect(
      samePolicy(
        policyFixture({ profiles: ['a', 'b'] }),
        policyFixture({ profiles: ['b', 'a'] }),
      ),
    ).toBe(true);
  });

  it('puts only the edits of the user on top of a newer policy', () => {
    const base = workPolicyFixture();
    const mine = withProfile({ ...base, auditRetentionDays: 90 }, 'shop');
    const newer = workPolicyFixture({
      enabled: false,
      profile: {
        work: {
          readOrigins: ['https://example.org'],
          actOrigins: [],
          evaluateOrigins: [],
          allowDownloads: false,
        },
      },
    });
    const result = rebasePolicy(base, mine, newer);
    expect(result.enabled).toBe(false);
    expect(result.auditRetentionDays).toBe(90);
    expect(result.profiles).toEqual(['work', 'shop']);
    expect(result.profile['work'].readOrigins).toEqual(['https://example.org']);
  });
});
