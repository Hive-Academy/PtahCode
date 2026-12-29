import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import matter from 'gray-matter';
import { YAML_FRONTMATTER_OPTIONS } from './yaml-frontmatter-options';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const probe = globalThis as { __frontmatterProbe?: number };

describe('YAML_FRONTMATTER_OPTIONS', () => {
  beforeEach(() => {
    probe.__frontmatterProbe = 0;
  });
  afterEach(() => {
    delete probe.__frontmatterProbe;
  });

  it('parses a YAML header', () => {
    const parsed = matter('---\nname: a\n---\nbody', YAML_FRONTMATTER_OPTIONS);
    expect(parsed.data).toEqual({ name: 'a' });
    expect(parsed.content).toBe('body');
  });

  it.each(['js', 'javascript', 'JS', 'JavaScript', ' js', '\tjavascript ', '\rjs'])(
    'refuses the header language %j',
    (language) => {
      const source = `---${language}\n{ name: (globalThis.__frontmatterProbe = 1) }\n---\nbody`;
      expect(() => matter(source, YAML_FRONTMATTER_OPTIONS)).toThrow();
      expect(probe.__frontmatterProbe).toBe(0);
    },
  );

  // This guard runs only when platform-core is affected. It is a second check,
  // not a replacement for a lint rule.
  it('is passed to every gray-matter parse call', () => {
    const files = execFileSync(
      'git',
      ['grep', '-lE', "['\"]gray-matter['\"]", '--', 'libs/**/*.ts', 'apps/**/*.ts', 'scripts/**/*.ts', 'scripts/*.ts'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
      .split('\n')
      .filter((file) => file !== '' && !file.endsWith('.spec.ts'));
    expect(files.length).toBeGreaterThan(0);

    const unsafe = files.flatMap((file) => {
      const code = fs
        .readFileSync(path.join(REPO_ROOT, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      const local = /const MATTER_OPTIONS = (\w+);/.exec(code)?.[1];
      return [...code.matchAll(/\bmatter\(([^;]*?)\)[;.]/g)]
        .filter(([, args]) => {
          const options = /,\s*(\w+),?\s*$/.exec(args)?.[1];
          return (options === 'MATTER_OPTIONS' ? local : options) !== 'YAML_FRONTMATTER_OPTIONS';
        })
        .map(([call]) => `${file}: ${call}`);
    });
    expect(unsafe).toEqual([]);
  });
});
