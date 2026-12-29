/**
 * CliMcpConfigScanner (issue #1503): reads each CLI's own MCP config, reports
 * source, transport and blockers, and never writes a byte.
 *
 * The whole suite runs on a temp home and workspace, so it never touches the
 * developer's real configs. The "no native write" expectation is the point of
 * the feature: it compares the files byte for byte after a scan and an import.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { MCP_IMPORT_BLOCKER_COPY } from '@ptah-extension/shared';

import { CliMcpConfigScanner } from './cli-mcp-config.scanner';
import type {
  CliMcpScanResult,
  ScannedCliMcpServer,
} from './cli-mcp-config.scanner';

const ENV = { PATH: '/usr/bin', SET_TOKEN: 'set-value' };

describe('CliMcpConfigScanner', () => {
  let root: string;
  let home: string;
  let workspace: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-mcp-scan-'));
    home = join(root, 'home');
    workspace = join(root, 'workspace');
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    // Windows: a handle (indexer, antivirus) can outlive the test for a few
    // ms, so a single rmSync races with ENOTEMPTY.
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  const writeJson = (path: string, value: unknown): void => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(value, null, 2));
  };

  const writeText = (path: string, value: string): void => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, value);
  };

  const scan = async (claudeConfigDirs: string[] = []) => {
    const scanner = new CliMcpConfigScanner({
      workspaceRoot: workspace,
      homeDir: home,
      env: ENV,
      claudeConfigDirs,
    });
    return scanner.scan();
  };

  const server = (
    result: CliMcpScanResult,
    key: string,
  ): ScannedCliMcpServer => {
    const found = result.servers.find((row) => row.serverKey === key);
    expect(found).toBeDefined();
    return found as ScannedCliMcpServer;
  };

  it('reads every provider config: source file, transport and key', async () => {
    writeJson(join(home, '.claude.json'), {
      mcpServers: {
        'claude-user': { command: 'npx', args: ['-y', 'claude-user'] },
      },
    });
    writeText(
      join(home, '.codex', 'config.toml'),
      '[mcp_servers.codex-one]\ncommand = "npx"\nargs = ["-y", "codex-one"]\n',
    );
    writeJson(join(home, '.gemini', 'config', 'mcp_config.json'), {
      mcpServers: {
        'agy-one': { serverUrl: 'https://agy.example.com/mcp' },
      },
    });
    writeJson(join(home, '.copilot', 'mcp-config.json'), {
      mcpServers: {
        'copilot-one': { type: 'sse', url: 'https://copilot.example.com/sse' },
      },
    });
    writeJson(join(home, '.cursor', 'mcp.json'), {
      mcpServers: {
        'cursor-one': { command: 'docker', args: ['run', 'cursor'] },
      },
    });

    const result = await scan();

    expect(server(result, 'claude-user').transport).toBe('stdio');
    expect(server(result, 'claude-user').configPath).toBe(
      join(home, '.claude.json'),
    );
    expect(server(result, 'codex-one').transport).toBe('stdio');
    expect(server(result, 'codex-one').configPath).toBe(
      join(home, '.codex', 'config.toml'),
    );
    expect(server(result, 'agy-one').transport).toBe('http');
    expect(server(result, 'copilot-one').transport).toBe('sse');
    expect(server(result, 'cursor-one').transport).toBe('stdio');
    expect(
      result.sources.find((source) => source.provider === 'antigravity'),
    ).toMatchObject({
      configPath: join(home, '.gemini', 'config', 'mcp_config.json'),
      status: 'ok',
      serverCount: 1,
    });
  });

  it('reads a named Claude config dir beside the default one', async () => {
    const named = join(root, 'named-account');
    writeJson(join(home, '.claude.json'), {
      mcpServers: { 'default-one': { command: 'npx' } },
    });
    writeJson(join(named, '.claude.json'), {
      mcpServers: { 'named-one': { command: 'npx' } },
    });

    const result = await scan([named]);

    expect(server(result, 'default-one').configPath).toBe(
      join(home, '.claude.json'),
    );
    expect(server(result, 'named-one').configPath).toBe(
      join(named, '.claude.json'),
    );
  });

  it('reads the CLAUDE_CONFIG_DIR of the environment as a named dir', async () => {
    const named = join(root, 'env-account');
    writeJson(join(named, '.claude.json'), {
      mcpServers: { 'env-one': { command: 'npx' } },
    });
    const scanner = new CliMcpConfigScanner({
      workspaceRoot: workspace,
      homeDir: home,
      env: { ...ENV, CLAUDE_CONFIG_DIR: named },
    });

    const result = await scanner.scan();

    expect(server(result, 'env-one').configPath).toBe(
      join(named, '.claude.json'),
    );
  });

  it('reports a variable with no value and no default as a blocker', async () => {
    writeJson(join(home, '.claude.json'), {
      mcpServers: {
        blocked: {
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer ${MISSING_TOKEN}' },
        },
        satisfied: {
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer ${SET_TOKEN}' },
        },
        defaulted: {
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer ${MISSING_TOKEN:-fallback}' },
        },
      },
    });

    const result = await scan();

    expect(server(result, 'blocked').blockers).toEqual([
      expect.objectContaining({
        code: 'unset-env',
        variables: ['MISSING_TOKEN'],
      }),
    ]);
    expect(server(result, 'satisfied').blockers).toEqual([]);
    expect(server(result, 'defaulted').blockers).toEqual([]);
  });

  it('reports an entry with no usable transport as a blocker', async () => {
    writeJson(join(home, '.claude.json'), {
      mcpServers: {
        empty: { type: 'http' },
        'no-command': { command: '' },
        'not-a-url': { url: 'ftp://example.com/x' },
      },
    });

    const result = await scan();

    expect(server(result, 'empty').blockers.map((b) => b.code)).toEqual([
      'unsupported-transport',
    ]);
    expect(server(result, 'no-command').blockers.map((b) => b.code)).toEqual([
      'unsupported-transport',
    ]);
    expect(server(result, 'not-a-url').blockers.map((b) => b.code)).toEqual([
      'unsupported-transport',
    ]);
  });

  it('reports an unreadable config in its own source and keeps the others', async () => {
    writeJson(join(home, '.claude.json'), {
      mcpServers: { 'claude-user': { command: 'npx' } },
    });
    writeText(join(home, '.copilot', 'mcp-config.json'), '{ not json');

    const result = await scan();

    expect(
      result.sources.find((source) => source.provider === 'copilot'),
    ).toMatchObject({ status: 'error', serverCount: 0 });
    expect(server(result, 'claude-user').serverKey).toBe('claude-user');
    // Missing files are a fact, not a failure.
    expect(
      result.sources.find((source) => source.provider === 'codex'),
    ).toMatchObject({ status: 'missing' });
  });

  it('reports a command that expands to nothing as unusable', async () => {
    writeJson(join(home, '.claude.json'), {
      mcpServers: {
        // The `:-` default satisfies the variable check but expands to ''.
        empty: { command: '${BIN:-}' },
      },
    });

    const result = await scan();

    expect(server(result, 'empty').blockers.map((b) => b.code)).toEqual([
      'unsupported-transport',
    ]);
  });

  it('does not write or change any native config file', async () => {
    writeJson(join(home, '.claude.json'), {
      mcpServers: {
        one: {
          command: 'npx',
          args: ['-y', 'one'],
          env: { TOKEN: 'literal-secret' },
        },
      },
    });
    writeText(
      join(home, '.codex', 'config.toml'),
      '# user comment\n[mcp_servers.codex-one]\ncommand = "npx"\n',
    );
    const claudePath = join(home, '.claude.json');
    const codexPath = join(home, '.codex', 'config.toml');
    const before = [readFileSync(claudePath), readFileSync(codexPath)];

    await scan();

    expect(readFileSync(claudePath)).toEqual(before[0]);
    expect(readFileSync(codexPath)).toEqual(before[1]);
    // Nothing appeared beside them either (no .bak, no rewritten temp).
    expect(existsSync(`${codexPath}.bak`)).toBe(false);
  });

  describe('ids', () => {
    const claude = (servers: Record<string, unknown>): void =>
      writeJson(join(home, '.claude.json'), { mcpServers: servers });

    it('keeps the id of an unchanged entry and changes it with any part of the definition', async () => {
      const base = {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'acme'],
        env: { A: '1' },
      };
      claude({ acme: base });
      const id = server(await scan(), 'acme').id;
      expect(server(await scan(), 'acme').id).toBe(id);

      for (const edited of [
        { ...base, command: 'bash' },
        { ...base, args: ['-y', 'acme@2'] },
        { ...base, env: { A: '2' } },
        { ...base, env: { B: '1' } },
      ]) {
        claude({ acme: edited });
        expect(server(await scan(), 'acme').id).not.toBe(id);
      }
    });

    it('covers the URL, transport and headers of a remote entry', async () => {
      const base = {
        type: 'http',
        url: 'https://a.example.com/mcp',
        headers: { Authorization: 'one' },
      };
      const ids = new Set<string>();
      for (const entry of [
        base,
        { ...base, type: 'sse' },
        { ...base, url: 'https://b.example.com/mcp' },
        { ...base, headers: { Authorization: 'two' } },
      ]) {
        claude({ acme: entry });
        ids.add(server(await scan(), 'acme').id);
      }
      expect(ids.size).toBe(4);
    });

    it('gives one key declared by two CLIs two ids', async () => {
      claude({ acme: { command: 'npx' } });
      writeJson(join(home, '.cursor', 'mcp.json'), {
        mcpServers: { acme: { command: 'npx' } },
      });

      const ids = (await scan()).servers.map((row) => row.id);

      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
    });
  });

  describe('entries the parsed config would change (#1503)', () => {
    const codes = (result: CliMcpScanResult, key: string): string[] =>
      server(result, key).blockers.map((blocker) => blocker.code);

    it('blocks a JSON entry its CLI has turned off', async () => {
      writeJson(join(home, '.cursor', 'mcp.json'), {
        mcpServers: {
          off: { command: 'npx', disabled: true },
          'not-enabled': { command: 'npx', enabled: false },
          on: { command: 'npx', disabled: false, enabled: true },
        },
      });

      const result = await scan();

      expect(server(result, 'off').blockers).toEqual([
        { code: 'disabled', message: MCP_IMPORT_BLOCKER_COPY.disabled },
      ]);
      expect(codes(result, 'not-enabled')).toEqual(['disabled']);
      expect(codes(result, 'on')).toEqual([]);
    });

    it('blocks a server Claude Code lists as disabled for the open folder only', async () => {
      writeJson(join(home, '.claude.json'), {
        mcpServers: { user: { command: 'npx' }, other: { command: 'npx' } },
        projects: {
          [workspace]: {
            mcpServers: { local: { command: 'npx' } },
            disabledMcpServers: ['user', 'local'],
          },
          [join(root, 'elsewhere')]: { disabledMcpServers: ['other'] },
        },
      });

      const result = await scan();

      expect(codes(result, 'user')).toEqual(['disabled']);
      expect(codes(result, 'local')).toEqual(['disabled']);
      expect(codes(result, 'other')).toEqual([]);
    });

    it.each([
      ['a working directory', { command: 'npx', cwd: '/srv' }],
      ['an env file', { command: 'npx', envFile: '.env' }],
      ['a tool filter', { command: 'npx', disabledTools: ['delete'] }],
      ['a Copilot tool list', { command: 'npx', tools: ['read'] }],
      ['a non-string argument', { command: 'npx', args: ['--port', 80] }],
      ['a non-string env value', { command: 'npx', env: { PORT: 80 } }],
      ['a command array', { command: ['npx', 'acme'] }],
      ['an unknown transport', { type: 'ws', url: 'https://a.example.com' }],
    ])('blocks a JSON entry with %s', async (_name, entry) => {
      writeJson(join(home, '.copilot', 'mcp-config.json'), {
        mcpServers: { acme: entry },
      });

      expect(codes(await scan(), 'acme')).toContain('unsupported-setting');
    });

    it('accepts settings that do not change what the server is', async () => {
      writeJson(join(home, '.copilot', 'mcp-config.json'), {
        mcpServers: {
          acme: {
            type: 'local',
            command: 'npx',
            args: [],
            tools: ['*'],
            timeout: 5,
            cwd: '',
          },
        },
      });

      expect(codes(await scan(), 'acme')).toEqual([]);
    });

    it('reads multi-line args, inline env and a bearer variable from Codex', async () => {
      writeText(
        join(home, '.codex', 'config.toml'),
        [
          '[mcp_servers.local]',
          'command = "npx"',
          'args = [',
          '  "-y", # the package',
          '  "acme",',
          ']',
          'env = { TOKEN = "value" }',
          '[mcp_servers.remote]',
          'url = "https://a.example.com/mcp"',
          'bearer_token_env_var = "SET_TOKEN"',
          '[mcp_servers.unset]',
          'url = "https://b.example.com/mcp"',
          'bearer_token_env_var = "MISSING_TOKEN"',
        ].join('\n'),
      );

      const result = await scan();

      expect(server(result, 'local').config).toEqual({
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'acme'],
        env: { TOKEN: 'value' },
      });
      expect(server(result, 'local').blockers).toEqual([]);
      expect(server(result, 'remote').config).toMatchObject({
        headers: { Authorization: 'Bearer ${SET_TOKEN}' },
      });
      expect(server(result, 'remote').blockers).toEqual([]);
      expect(server(result, 'unset').blockers).toEqual([
        expect.objectContaining({
          code: 'unset-env',
          variables: ['MISSING_TOKEN'],
        }),
      ]);
    });

    it('blocks a disabled Codex entry and one it cannot read in full', async () => {
      writeText(
        join(home, '.codex', 'config.toml'),
        [
          '[mcp_servers.off]',
          'command = "npx"',
          'enabled = false',
          '[mcp_servers.cwd]',
          'command = "npx"',
          'cwd = "/srv"',
        ].join('\n'),
      );

      const result = await scan();

      expect(codes(result, 'off')).toEqual(['disabled']);
      expect(server(result, 'cwd').blockers).toEqual([
        {
          code: 'unsupported-setting',
          message: MCP_IMPORT_BLOCKER_COPY['unsupported-setting'],
        },
      ]);
    });
  });
});
