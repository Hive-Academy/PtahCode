import { isProtectedSettingsPath } from './limited-child-path-args';

describe('isProtectedSettingsPath', () => {
  it.each([
    '.claude/settings.local.json',
    '.CLAUDE/settings.json',
    'packages/a/.claude/settings.json',
    '.mcp.json',
    '.MCP.JSON',
    '.git',
    '.git/hooks/pre-commit',
    '.codex/config.toml',
    'opencode.json',
    '.gitattributes',
    'sub\\.claude\\settings.json',
    '.husky/pre-commit',
    '.githooks/pre-push',
    '.vscode/settings.json',
    '.npmrc',
    'pkg/.NPMRC',
    '.git./config',
    '.git /config',
    '.git. ./hooks/x',
    'src\\.git.\\hooks/pre-commit',
    '.claude.\\settings.json',
    '.mcp.json.',
    'GIT~1/config',
    'HUSKY~1/pre-commit',
    'CLAUDE~1/settings.json',
    'CLAUDE~1.JSO',
    'OPENCO~1.JSO',
    'x/.git::$INDEX_ALLOCATION/config',
    '.git:stream',
    'src/a.ts:hidden',
    '.mcp.json/',
    '.npmrc\\',
    '.git/',
  ])('protects %s', (relative) => {
    expect(isProtectedSettingsPath(relative)).toBe(true);
  });

  it.each(['src/a.ts', 'docs/claude.md', 'src/.github/x.md', 'mcp.json.ts', 'README.md', 'PROGRA~1', 'my~1.txt', 'src/.', 'a/../b.ts'])(
    'leaves %s free',
    (relative) => {
      expect(isProtectedSettingsPath(relative)).toBe(false);
    },
  );
});
