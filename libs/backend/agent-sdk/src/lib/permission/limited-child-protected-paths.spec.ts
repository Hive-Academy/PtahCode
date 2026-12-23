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
  ])('protects %s', (relative) => {
    expect(isProtectedSettingsPath(relative)).toBe(true);
  });

  it.each(['src/a.ts', 'docs/claude.md', 'src/.github/x.md', 'mcp.json.ts', 'README.md'])(
    'leaves %s free',
    (relative) => {
      expect(isProtectedSettingsPath(relative)).toBe(false);
    },
  );
});
