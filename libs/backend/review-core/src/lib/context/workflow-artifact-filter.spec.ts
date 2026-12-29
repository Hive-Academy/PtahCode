import {
  createPathGlobMatcher,
  filterDiffByExcludedPaths,
  partitionWorkflowArtifactPaths,
  pathGlobToRegExp,
  pathMatchesGlob,
} from './workflow-artifact-filter';

describe('workflow artifact filter', () => {
  describe('glob matching', () => {
    it.each([
      ['.ptah/specs/TASK_1/task.md', '.ptah/specs/**', true],
      ['.ptah/specs/TASK_1/reports/deep/report.md', '.ptah/specs/**', true],
      [
        '.ptah/analysis/ptahcode/03-quality-audit.md',
        '.ptah/analysis/**',
        true,
      ],
      ['.ptah/specs.md', '.ptah/specs/**', false],
      ['.ptah/specs-other/a.md', '.ptah/specs/**', false],
      ['libs/backend/a.ts', '.ptah/specs/**', false],
      ['libs/backend/a.ts', 'libs/**/src/*.ts', false],
      ['libs/backend/src/a.ts', 'libs/**/src/*.ts', true],
      ['libs/backend/deep/src/a.ts', 'libs/**/src/*.ts', true],
      ['libs/backend/src/a.tsx', 'libs/**/src/*.ts', false],
      ['README.md', '**/*.md', true],
      ['docs/guide/a.md', '**/*.md', true],
      ['docs/guide/a.md', '*.md', false],
      ['ab.ts', 'a?.ts', true],
      ['a.ts', 'a?.ts', false],
      ['abc.ts', 'a?.ts', false],
      ['a.ts', 'a.ts', true],
      ['aXts', 'a.ts', false],
    ])('%s against %s is %s', (path, glob, expected) => {
      expect(pathMatchesGlob(path, glob)).toBe(expected);
      expect(pathGlobToRegExp(glob).test(path)).toBe(expected);
    });

    it('keeps literal characters escaped', () => {
      expect(pathMatchesGlob('file(1).md', 'file(1).md')).toBe(true);
      expect(pathMatchesGlob('file1.md', 'file(1).md')).toBe(false);
      expect(pathMatchesGlob('a+b.md', 'a+b.md')).toBe(true);
    });
  });

  describe('partitioning', () => {
    it('splits workflow artifacts from reviewable paths', () => {
      expect(
        partitionWorkflowArtifactPaths(
          [
            '.ptah/specs/TASK_1/task.md',
            'libs/backend/a.ts',
            '.ptah/analysis/x.md',
          ],
          ['.ptah/specs/**', '.ptah/analysis/**'],
        ),
      ).toEqual({
        keptPaths: ['libs/backend/a.ts'],
        excludedPaths: ['.ptah/specs/TASK_1/task.md', '.ptah/analysis/x.md'],
      });
    });

    it('excludes nothing when the configured list is empty', () => {
      expect(
        partitionWorkflowArtifactPaths(['.ptah/specs/TASK_1/task.md'], []),
      ).toEqual({
        keptPaths: ['.ptah/specs/TASK_1/task.md'],
        excludedPaths: [],
      });
    });

    it('bounds broad patterns to workflow directories', () => {
      const matches = createPathGlobMatcher(['**']);
      for (const path of [
        'libs/backend/a.ts',
        'README.md',
        '.ptah/config.json',
        '.ptah/specs-other/a.md',
        '.ptah/specs/../../libs/a.ts',
      ])
        expect(matches(path)).toBe(false);
      expect(matches('.ptah/specs/task/a.md')).toBe(true);
      expect(matches('.ptah/analysis/a.md')).toBe(true);
    });

    it('compiles one matcher for a list', () => {
      const matches = createPathGlobMatcher(['.ptah/specs/**', 'docs/*.md']);
      expect(matches('.ptah/specs/a/b.md')).toBe(true);
      expect(matches('docs/a.md')).toBe(false);
      expect(matches('docs/a/b.md')).toBe(false);
      expect(createPathGlobMatcher([])('.ptah/specs/a.md')).toBe(false);
    });
  });

  describe('diff filtering', () => {
    const patch = [
      'diff --git a/.ptah/specs/TASK_1/task.md b/.ptah/specs/TASK_1/task.md',
      'index 111..222 100644',
      '--- a/.ptah/specs/TASK_1/task.md',
      '+++ b/.ptah/specs/TASK_1/task.md',
      '@@ -1 +1 @@',
      '-old notes',
      '+new notes',
      'diff --git a/libs/backend/a.ts b/libs/backend/a.ts',
      'index 333..444 100644',
      '--- a/libs/backend/a.ts',
      '+++ b/libs/backend/a.ts',
      '@@ -1 +1 @@',
      '+export const a = 1;',
    ].join('\n');

    it('drops a whole excluded section and keeps the others', () => {
      const filtered = filterDiffByExcludedPaths(
        patch,
        new Set(['.ptah/specs/TASK_1/task.md']),
      );
      expect(filtered).not.toContain('.ptah/specs');
      expect(filtered).not.toContain('new notes');
      expect(filtered).toContain(
        'diff --git a/libs/backend/a.ts b/libs/backend/a.ts',
      );
      expect(filtered).toContain('+export const a = 1;');
    });

    it('retains unknown sections after an excluded section', () => {
      const unknown = 'diff --git "a/src/a.ts" "b/src/a.ts"\n+code';
      expect(
        filterDiffByExcludedPaths(
          patch + '\n' + unknown,
          new Set(['.ptah/specs/TASK_1/task.md']),
        ),
      ).toContain(unknown);
    });

    it('retains source renamed into an excluded directory', () => {
      const rename =
        'diff --git a/src/a.ts b/.ptah/specs/a.ts\nrename from src/a.ts';
      expect(
        filterDiffByExcludedPaths(rename, new Set(['.ptah/specs/a.ts'])),
      ).toBe(rename);
    });

    it('returns the patch unchanged when nothing is excluded', () => {
      expect(filterDiffByExcludedPaths(patch, new Set())).toBe(patch);
    });
  });
});
