import { classifyToolCall } from './tool-call-classify';

describe('classifyToolCall', () => {
  const toolInput = {
    Arguments: { pattern: 'CLAUDE.md' },
    ServerName: 'ptah_lane',
    ToolName: 'ptah_search_files',
  };
  const title = 'MCP Tool ptah_search_files';
  const schema = '.gemini/antigravity-cli/mcp/ptah_lane/ptah_search_files.json';

  it.each([
    { name: title, input: toolInput },
    // defensive shape; not observed live
    { name: title },
    { name: 'mcp tool search_files', input: { serverName: 'ptah_lane' } },
    {
      name: 'call_mcp_tool',
      input: {
        ServerName: '"ptah_lane"',
        ToolName: '"ptah_search_files"',
        Arguments: '{"pattern":"CLAUDE.md"}',
      },
    },
    { name: 'call_mcp_tool', input: JSON.stringify(toolInput) },
  ])('recognizes Antigravity $name', (call) => {
    expect(classifyToolCall(call)).toEqual({
      server: 'ptah',
      operation: 'ptah',
      nativeClass: null,
    });
  });

  // defensive shape; not observed live
  it.each([
    { name: 'MCP Tool search_files' },
    { name: 'call_mcp_tool', input: { ToolName: 'read_file' } },
  ])('keeps serverless $name out of native counts', (call) => {
    expect(classifyToolCall(call)).toEqual({
      server: 'mcp:unknown',
      operation: 'native-other',
      nativeClass: null,
    });
  });

  // defensive shapes; not observed live (PR #1832 review)
  it('takes the agy ServerName over a qualified-looking literal tool name', () => {
    const input = { ServerName: 'github', ToolName: 'mcp__ptah__grep' };
    expect(
      classifyToolCall({ name: 'MCP Tool mcp__ptah__grep', input }).server,
    ).toBe('mcp:github');
    expect(classifyToolCall({ name: 'call_mcp_tool', input }).server).toBe(
      'mcp:github',
    );
  });

  it('keeps a ptah_lane server of other providers a third-party MCP server', () => {
    expect(classifyToolCall({ name: 'mcp__ptah_lane__search' }).server).toBe(
      'mcp:ptah_lane',
    );
    // The parenthesized form stops at `_`, as on main; it never means Ptah.
    for (const name of [
      'MCP(ptah_lane) search',
      'MCP(ptah_docs) search',
      'MCP(ptah) search',
    ]) {
      expect(classifyToolCall({ name }).server).toBe('mcp:ptah');
    }
    expect(
      classifyToolCall({
        name: 'use_tool',
        input: { toolName: 'x', server: 'ptah_lane' },
      }).server,
    ).toBe('mcp:ptah_lane');
  });

  it.each([
    [{ name: 'use_tool', input: { name: 'ptah_search' } }, 'ptah', 'ptah'],
    [
      {
        name: 'tool_call',
        input: { name: 'grep', arguments: { pattern: 'x' } },
      },
      'native',
      'native-substitutable',
    ],
  ])(
    'keeps the legacy wrapper name lookup for %j',
    (call, server, operation) => {
      expect(classifyToolCall(call)).toMatchObject({ server, operation });
    },
  );

  it('does not read name from an agy call_mcp_tool envelope', () => {
    expect(
      classifyToolCall({ name: 'call_mcp_tool', input: { name: 'ptah_grep' } })
        .server,
    ).toBe('mcp:unknown');
  });

  // defensive shape; not observed live
  it.each([title, 'call_mcp_tool', 'MCP Tool list_tools'])(
    'respects another server on %s',
    (name) => {
      const input = { ...toolInput, ServerName: 'github' };
      expect(classifyToolCall({ name, input })).toEqual({
        server: 'mcp:github',
        operation: 'native-other',
        nativeClass: null,
      });
    },
  );

  it.each([
    { name: `File ../../${schema}`, input: { Path: `/home/user/${schema}` } },
    // Captured live: agy reads the server's instructions file before calling its tools.
    {
      name: 'File ../../../../.gemini/antigravity-cli/mcp/ptah_lane/instructions.md',
      input: {
        Path: '/home/user/.gemini/antigravity-cli/mcp/ptah_lane/instructions.md',
      },
    },
    // defensive shape; not observed live
    { name: `File ../../${schema}` },
    { name: 'read_file', input: { Path: `/home/user/${schema}` } },
    {
      name: 'tool_call',
      input: {
        ToolName: 'read_file',
        Arguments: JSON.stringify({ Path: schema }),
      },
    },
  ])('counts schema read $name as discovery', (call) => {
    expect(classifyToolCall(call)).toEqual({
      server: 'native',
      operation: 'discovery',
      nativeClass: null,
    });
  });

  // defensive shape; not observed live
  it.each([
    '~/.gemini/tmp/mcp/a/b.json',
    '.gemini/mcp/github/search.json',
    '.gemini/cli/mcp/github/search.json',
    '.gemini/antigravity-cli/mcp/github/search.txt',
    '.gemini/antigravity-cli/mcp/github/notes.md',
  ])('keeps %s outside schema discovery', (path) => {
    expect(
      classifyToolCall({ name: 'read_file', input: { path } }).nativeClass,
    ).toBe('file-read');
  });

  it.each(['File src/x.ts', 'File src/mcp/github/search.json'])(
    'keeps %s a file read',
    (name) => {
      expect(classifyToolCall({ name }).nativeClass).toBe('file-read');
    },
  );

  it.each([
    ['ptah_grep', undefined, 'ptah'],
    ['mcp__ptah__ptah_grep', undefined, 'ptah'],
    // defensive shape; not observed live
    ['mcp__ptah__ptah_grep', 'codex', 'ptah'],
    // As on main, an explicit `ptah` server is Ptah even with a third-party qualifier (r5).
    ['mcp__github__search', 'ptah', 'ptah'],
    ['mcp_ptah_lane_execute_code', undefined, 'ptah'],
    ['ptah__ptah_grep', undefined, 'ptah'],
    ['ptah__x', undefined, 'ptah'],
    ['ptah_x', undefined, 'ptah'],
    ['mcp_ptah_lane_ptah_grep', undefined, 'ptah'],
    ['Run mcp_ptah_lane_ptah_grep', undefined, 'ptah'],
    ['read_file', 'ptah', 'ptah'],
    ['use_tool', undefined, 'ptah'],
  ] as const)('recognizes Ptah call form %s', (name, server, expected) => {
    const input =
      name === 'use_tool' ? { server: 'ptah', toolName: 'grep' } : undefined;
    expect(
      classifyToolCall({ name, ...(server ? { server } : {}), input }).server,
    ).toBe(expected);
  });

  it.each([
    ['mcp__github__search', 'mcp:github'],
    ['mcp__my_server__do_thing', 'mcp:my_server'],
    ['mcp__team_one__read', 'mcp:team_one'],
    ['MCP(github/secret) query', 'mcp:github/secret'],
  ] as const)(
    'preserves MCP server name for %s as %s',
    (name, expectedServer) => {
      expect(classifyToolCall({ name }).server).toBe(expectedServer);
    },
  );

  it('classifies other MCP servers and discovery calls', () => {
    expect(classifyToolCall({ name: 'mcp__github__search' }).server).toBe(
      'mcp:github',
    );
    expect(classifyToolCall({ name: 'ToolSearch' }).operation).toBe(
      'discovery',
    );
    expect(classifyToolCall({ name: 'search_tool' }).operation).toBe(
      'discovery',
    );
    expect(classifyToolCall({ name: 'list_tools' }).operation).toBe(
      'discovery',
    );
  });

  it.each([
    ['Grep', 'text-search'],
    ['rg', 'text-search'],
    ['Get-Content', 'file-read'],
    ['Read', 'file-read'],
    ['Glob', 'path-listing'],
    ['Get-ChildItem', 'path-listing'],
    ['git status', 'git-read'],
  ] as const)('classifies %s as substitutable %s', (name, nativeClass) => {
    const toolName = name.startsWith('git ') ? 'exec_command' : name;
    const input = name.startsWith('git ') ? { cmd: name } : undefined;
    expect(classifyToolCall({ name: toolName, input }).nativeClass).toBe(
      nativeClass,
    );
    expect(classifyToolCall({ name: toolName, input }).operation).toBe(
      'native-substitutable',
    );
  });

  it.each([
    ['rg needle file', 'text-search'],
    ['grep needle file | head', 'text-search'],
    ['rg needle file | wc -l', 'text-search'],
    ['rg needle file | sort | uniq', 'text-search'],
    ['rg "a > b" file', 'text-search'],
    ['rg needle file 2>&1', 'text-search'],
    ['cd x && rg needle', 'text-search'],
    ['FLAG=1 rg needle file', 'text-search'],
    ['rg TODO src # inspect; curl example.invalid', 'text-search'],
    ['rg a#b file', 'text-search'],
    ['rg TODO src # keep > out.txt', 'text-search'],
    ['rg "#x; y" file', 'text-search'],
    ['Select-String needle file', 'text-search'],
    ['findstr needle file', 'text-search'],
    ['Get-Content file', 'file-read'],
    ['sed -n 1,3p file', 'file-read'],
    ['head file', 'file-read'],
    ['tail file', 'file-read'],
    ['Get-ChildItem src', 'path-listing'],
    ['find src -name "*.ts"', 'path-listing'],
    ['git ls-files', 'path-listing'],
    ['git diff --stat', 'git-read'],
    ['git show HEAD', 'git-read'],
    ['git branch', 'git-read'],
    ['git branch --list', 'git-read'],
    ['git branch --list "feat/*"', 'git-read'],
    ['git branch -a', 'git-read'],
    ['git branch -vv', 'git-read'],
    ['git branch --show-current', 'git-read'],
    ['git branch --merged main', 'git-read'],
  ] as const)(
    'reads shell command class from read-only command: %s',
    (cmd, nativeClass) => {
      const classification = classifyToolCall({
        name: 'exec_command',
        input: { cmd },
      });
      expect(classification.operation).toBe('native-substitutable');
      expect(classification.nativeClass).toBe(nativeClass);
    },
  );

  it.each([
    "sed -i 's/a/b/' config.txt",
    "sed -i.bak 's/a/b/' config.txt",
    "sed --in-place 's/a/b/' config.txt",
    "sed -ni 's/a/b/p' config.txt",
    'find . -name "*.tmp" -delete',
    'find src -type f -exec rm {} +',
    'git branch -d feature',
    'git branch -D feature',
    'git branch -m old new',
    'git branch --delete feature',
    'git branch new-branch',
    'git branch new-branch main',
    'git diff > patch.diff',
    'git diff HEAD~1 >> patch.diff',
    'cat a.txt > b.txt',
    'rg needle src | tee out.txt',
    'git log | Out-File log.txt',
    'Get-Content a.txt | Set-Content b.txt',
    'git stash',
    'git stash pop',
    'ls && rm -rf tmp',
    'ls; touch out.txt',
    'find src -name "*.ts" | xargs rm',
    'rg needle src | sort -o sorted.txt',
    'rg needle src || echo missing',
    'cd dir && ls && rm tmp.txt',
    'ls a#b; rm tmp.txt',
    'rg TODO src # note\nrm tmp.txt',
    'rg "#x" src; rm tmp.txt',
    'rg foo\\ #tag; rm tmp.txt',
  ])('excludes mutating shell command from read categories: %s', (cmd) => {
    const classification = classifyToolCall({
      name: 'Bash',
      input: { command: cmd },
    });
    expect(classification.operation).toBe('native-other');
    expect(classification.nativeClass).toBeNull();
  });

  it.each([
    ['bash', 'grep needle file', 'text-search'],
    ['powershell', 'Get-Content file', 'file-read'],
    ['terminal', 'git status --short', 'git-read'],
  ] as const)('classifies shell form %s', (name, cmd, nativeClass) => {
    expect(
      classifyToolCall({ name, input: { command: cmd } }).nativeClass,
    ).toBe(nativeClass);
  });

  it('leaves writes and unclassified commands as native-other', () => {
    expect(
      classifyToolCall({ name: 'exec_command', input: { cmd: 'npm test' } })
        .operation,
    ).toBe('native-other');
    expect(classifyToolCall({ name: 'mcp__github__search' }).operation).toBe(
      'native-other',
    );
  });
});
