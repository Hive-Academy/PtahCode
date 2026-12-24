import {
  canonicalRepositoryTarget,
  parseRepositoryTarget,
  validateCreateTarget,
} from './repository-target';

describe('repository-target', () => {
  it('accepts owner/name and canonical github.com HTTPS addresses with optional .git or one trailing slash', () => {
    const expected = {
      owner: 'Octo_Cat-1',
      name: '.github-repo_1',
      httpsUrl: 'https://github.com/Octo_Cat-1/.github-repo_1',
      cloneUrl: 'https://github.com/Octo_Cat-1/.github-repo_1.git',
    };
    expect(parseRepositoryTarget('Octo_Cat-1/.github-repo_1')).toEqual(
      expected,
    );
    expect(parseRepositoryTarget('Octo_Cat-1/.github-repo_1.git')).toEqual(
      expected,
    );
    expect(parseRepositoryTarget('Octo_Cat-1/.github-repo_1/')).toEqual(
      expected,
    );
    expect(
      parseRepositoryTarget('https://github.com/Octo_Cat-1/.github-repo_1'),
    ).toEqual(expected);
    expect(
      parseRepositoryTarget(
        'https://GitHub.com/Octo_Cat-1/.github-repo_1.git',
      ),
    ).toEqual(expected);
    expect(
      parseRepositoryTarget('https://github.com/Octo_Cat-1/.github-repo_1/'),
    ).toEqual(expected);
  });

  it.each([
    ['port :443', 'https://github.com:443/owner/repo'],
    ['colon in path', 'https://github.com/owner/repo:foo'],
    ['ssh scp form', 'git@github.com:owner/repo.git'],
    ['http scheme', 'http://github.com/owner/repo'],
    ['ssh scheme', 'ssh://github.com/owner/repo'],
    ['another host', 'https://gitlab.com/owner/repo'],
    ['subdomain host', 'https://gist.github.com/owner/repo'],
    ['dot host', 'https://github.com./owner/repo'],
    ['credentials', 'https://user:pass@github.com/owner/repo'],
    ['user only', 'https://user@github.com/owner/repo'],
    ['query', 'https://github.com/owner/repo?tab=readme'],
    ['fragment', 'https://github.com/owner/repo#readme'],
    ['percent encoding', 'https://github.com/owner/%72epo'],
    ['backslash', 'https://github.com/owner\\repo'],
    ['control newline', 'owner/repo\n'],
    ['control nul', 'owner/repo\u0000'],
    ['dot segment single', 'https://github.com/owner/.'],
    ['dot segment double', 'https://github.com/owner/..'],
    ['dot segment before repo', 'https://github.com/./owner/repo'],
    ['dot segment in shorthand', '../repo'],
    ['leading hyphen owner', '-owner/repo'],
    ['leading hyphen owner url', 'https://github.com/-owner/repo'],
    ['leading hyphen name', 'owner/-repo'],
    ['double trailing slash', 'https://github.com/owner/repo//'],
    ['extra path segment', 'https://github.com/owner/repo/tree/main'],
    ['double .git suffix', 'https://github.com/owner/repo.git.git'],
  ])('rejects unsafe raw address (%s)', (_label, raw) => {
    expect(parseRepositoryTarget(raw)).toBeNull();
  });

  it('rejects Windows reserved names and trailing dot/space when platform is win32', () => {
    for (const reserved of [
      'CON',
      'prn',
      'aux.txt',
      'NUL.git',
      'COM1',
      'com9.json',
      'LPT1',
      'lpt9.tar',
      'repo.',
      'repo ',
    ]) {
      expect(
        parseRepositoryTarget(`owner/${reserved}`, { platform: 'win32' }),
      ).toBeNull();
      expect(
        canonicalRepositoryTarget('owner', reserved, 'win32'),
      ).toBeNull();
    }
    expect(
      parseRepositoryTarget('owner/CON10', { platform: 'win32' }),
    ).not.toBeNull();
  });

  it('rejects trailing .git, dots and bad segments for new repository creation and canonical validation', () => {
    expect(
      validateCreateTarget({
        owner: 'octo',
        name: 'my-repo.git',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, code: 'invalid-name' });
    expect(
      validateCreateTarget({
        owner: 'octo',
        name: '..',
        visibility: 'private',
      }),
    ).toEqual({ ok: false, code: 'invalid-name' });
    expect(canonicalRepositoryTarget('octo/bad', 'repo')).toBeNull();
    expect(canonicalRepositoryTarget('octo', 'repo/bad')).toBeNull();
    expect(
      validateCreateTarget({
        owner: 'octo',
        name: 'fresh-repo',
        description: 'bad\u0007desc',
        visibility: 'public',
      }),
    ).toEqual({ ok: false, code: 'invalid-target' });
    expect(
      validateCreateTarget({
        owner: 'octo',
        name: 'fresh-repo',
        description: 'clean',
        visibility: 'private',
      }),
    ).toMatchObject({
      ok: true,
      target: { owner: 'octo', name: 'fresh-repo' },
      visibility: 'private',
    });
  });
});
