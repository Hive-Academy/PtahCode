import { maskHomeDirectory, sanitizeMemoryFiles } from './redact-memory-paths';

describe('maskHomeDirectory', () => {
  it('replaces every occurrence of the home directory with ~', () => {
    expect(
      maskHomeDirectory('/home/user/a and /home/user/b', '/home/user'),
    ).toBe('~/a and ~/b');
  });

  it('leaves content unchanged when the home directory is empty', () => {
    expect(maskHomeDirectory('/home/user/a', '')).toBe('/home/user/a');
  });

  it('leaves content unchanged when the home directory is just the filesystem root (TASK_2026_2561 review)', () => {
    // A bare "/" would otherwise turn every path separator into "~".
    expect(maskHomeDirectory('/home/user/a and /etc/hosts', '/')).toBe(
      '/home/user/a and /etc/hosts',
    );
  });

  it('leaves content unchanged when the home directory is relative', () => {
    expect(maskHomeDirectory('relative/a/b', 'relative')).toBe(
      'relative/a/b',
    );
  });
});

describe('sanitizeMemoryFiles', () => {
  const root = '/ws/project';

  it('keeps a relative path unchanged', () => {
    expect(sanitizeMemoryFiles(['src/app.ts'], root)).toEqual(['src/app.ts']);
  });

  it('drops a relative path that traverses out of the project (TASK_2026_2561 review)', () => {
    expect(sanitizeMemoryFiles(['../../other-project/.env'], root)).toEqual(
      [],
    );
    expect(sanitizeMemoryFiles(['..'], root)).toEqual([]);
  });

  it('relativizes an absolute path inside the project root', () => {
    expect(sanitizeMemoryFiles([`${root}/src/app.ts`], root)).toEqual([
      'src/app.ts',
    ]);
  });

  it('drops an absolute path outside the project root', () => {
    expect(sanitizeMemoryFiles(['/home/user/.ssh/id_rsa'], root)).toEqual([]);
  });

  it('drops every absolute path when root is unknown', () => {
    expect(sanitizeMemoryFiles(['/home/user/.ssh/id_rsa'], null)).toEqual([]);
  });
});
