import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  McpServerConfig,
  Options,
} from '../types/sdk-types/claude-sdk.types';
import { compareClaudeVersions } from './claude-certified-launch';
import {
  CLAUDE_MCP_INITIALIZE_MIN_VERSION,
  MCP_HEADER_ENV_PREFIX,
  McpServersDeliveryRefusal,
  claudeSupportsMcpInitializeDelivery,
  secureMcpServersDelivery,
} from './mcp-servers-delivery';

const TOKEN = 'fixture-bearer-7f3c9a';
const OLD = '2.1.200';
const NEW = '2.1.333';

function ptahServers(): Record<string, McpServerConfig> {
  return {
    ptah: {
      type: 'http',
      url: 'http://localhost:51820/session/s1/workspace/w',
      headers: { Authorization: `Bearer ${TOKEN}` },
    },
  };
}

/** What the SDK would put after `--mcp-config` on the `'argv'` path. */
function argvJson(options: Options): string {
  return JSON.stringify({ mcpServers: options.mcpServers ?? {} });
}

describe('claudeSupportsMcpInitializeDelivery', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['not a version', false],
    ['2.1.261', false],
    ['2.1.328', false],
    [`${CLAUDE_MCP_INITIALIZE_MIN_VERSION}-beta.1`, false],
    [CLAUDE_MCP_INITIALIZE_MIN_VERSION, true],
    ['2.1.333', true],
    ['2.1.333 (Claude Code)', true],
    ['2.2.0', true],
    ['3.0.0', true],
  ])('%p -> %p', (version, expected) => {
    expect(claudeSupportsMcpInitializeDelivery(version)).toBe(expected);
  });

  it('never asks for more than the Claude Code bundled with the installed SDK', () => {
    const sdkEntry = require.resolve('@anthropic-ai/claude-agent-sdk');
    const pkg = JSON.parse(
      readFileSync(join(dirname(sdkEntry), 'package.json'), 'utf8'),
    ) as { claudeCodeVersion?: string };
    expect(typeof pkg.claudeCodeVersion).toBe('string');
    expect(
      compareClaudeVersions(
        CLAUDE_MCP_INITIALIZE_MIN_VERSION,
        pkg.claudeCodeVersion as string,
      ),
    ).toBeLessThanOrEqual(0);
  });
});

describe('secureMcpServersDelivery', () => {
  it('uses initialize for the SDK-bundled Claude Code', () => {
    const servers = ptahServers();
    const options: Options = { mcpServers: servers, env: { A: '1' } };

    secureMcpServersDelivery(options);

    expect(options.mcpServersDelivery).toBe('initialize');
    expect(options.mcpServers).toBe(servers);
    expect(options.env).toEqual({ A: '1' });
  });

  it('uses initialize for a launched Claude Code with a supported version', () => {
    const servers = ptahServers();
    const options: Options = {
      mcpServers: servers,
      pathToClaudeCodeExecutable: '/bin/claude',
    };

    secureMcpServersDelivery(options, { claudeVersion: NEW });

    expect(options.mcpServersDelivery).toBe('initialize');
    expect(options.mcpServers).toBe(servers);
    expect(options.env).toBeUndefined();
  });

  it('keeps an explicit initialize choice', () => {
    const options: Options = {
      mcpServers: ptahServers(),
      mcpServersDelivery: 'initialize',
      pathToClaudeCodeExecutable: '/bin/claude',
    };

    secureMcpServersDelivery(options, { claudeVersion: OLD, envLocked: true });

    expect(options.mcpServersDelivery).toBe('initialize');
  });

  it.each([
    ['unknown', undefined],
    ['old', OLD],
  ])(
    'moves header values into env refs for an %s version',
    (_label, claudeVersion) => {
      const servers = ptahServers();
      const before = JSON.stringify(servers);
      const options: Options = {
        mcpServers: servers,
        pathToClaudeCodeExecutable: '/bin/claude',
        env: { KEEP: 'yes' },
      };

      secureMcpServersDelivery(options, { claudeVersion });

      expect(options.mcpServersDelivery).toBe('argv');
      expect(argvJson(options)).not.toContain(TOKEN);
      const ptah = options.mcpServers?.['ptah'];
      expect(ptah).toEqual({
        type: 'http',
        url: 'http://localhost:51820/session/s1/workspace/w',
        headers: { Authorization: `\${${MCP_HEADER_ENV_PREFIX}0}` },
      });
      expect(
        options.env?.[`${MCP_HEADER_ENV_PREFIX}0`] === `Bearer ${TOKEN}`,
      ).toBe(true);
      expect(options.env?.['KEEP']).toBe('yes');
      // The caller's map and its entries are not touched.
      expect(JSON.stringify(servers)).toBe(before);
    },
  );

  it('starts from process.env when the options have no env', () => {
    const options: Options = {
      mcpServers: ptahServers(),
      pathToClaudeCodeExecutable: '/bin/claude',
    };

    secureMcpServersDelivery(options);

    expect(options.env?.['PATH']).toBe(process.env['PATH']);
    expect(
      options.env?.[`${MCP_HEADER_ENV_PREFIX}0`] === `Bearer ${TOKEN}`,
    ).toBe(true);
  });

  it('moves every header of every http and sse server, and leaves stdio alone', () => {
    const stdio: McpServerConfig = { command: 'node', args: ['server.js'] };
    const options: Options = {
      pathToClaudeCodeExecutable: '/bin/claude',
      env: {},
      mcpServers: {
        a: {
          type: 'http',
          url: 'http://a',
          headers: { Authorization: 'secret-a', 'X-Key': 'secret-b' },
        },
        b: {
          type: 'sse',
          url: 'http://b',
          headers: { Authorization: 'secret-c' },
        },
        c: stdio,
        d: { type: 'http', url: 'http://d' },
      },
    };

    secureMcpServersDelivery(options);

    const json = argvJson(options);
    for (const secret of ['secret-a', 'secret-b', 'secret-c']) {
      expect(json).not.toContain(secret);
    }
    const values = Object.entries(options.env ?? {})
      .filter(([key]) => key.startsWith(MCP_HEADER_ENV_PREFIX))
      .map(([, value]) => value)
      .sort();
    expect(values).toEqual(['secret-a', 'secret-b', 'secret-c']);
    expect(options.mcpServers?.['c']).toBe(stdio);
    expect(options.mcpServers?.['d']).toEqual({
      type: 'http',
      url: 'http://d',
    });
  });

  it('is idempotent on the same options', () => {
    const options: Options = {
      mcpServers: ptahServers(),
      pathToClaudeCodeExecutable: '/bin/claude',
      env: {},
    };

    secureMcpServersDelivery(options);
    const servers = options.mcpServers;
    const env = { ...options.env };
    secureMcpServersDelivery(options);

    expect(options.mcpServers).toBe(servers);
    expect(options.env).toEqual(env);
    expect(argvJson(options)).not.toContain(TOKEN);
  });

  it('does not reuse an env name the launch env already holds', () => {
    const options: Options = {
      mcpServers: ptahServers(),
      pathToClaudeCodeExecutable: '/bin/claude',
      env: { [`${MCP_HEADER_ENV_PREFIX}0`]: 'inherited' },
    };

    secureMcpServersDelivery(options);

    expect(options.env?.[`${MCP_HEADER_ENV_PREFIX}0`]).toBe('inherited');
    expect(
      options.env?.[`${MCP_HEADER_ENV_PREFIX}1`] === `Bearer ${TOKEN}`,
    ).toBe(true);
    expect(argvJson(options)).toContain(`\${${MCP_HEADER_ENV_PREFIX}1}`);
  });

  it.each<[string, Partial<Options>]>([
    ['an extraArgs key', { extraArgs: { 'sdk-url': 'ws://remote' } }],
    ['an inline extraArgs key', { extraArgs: { 'sdk-url=ws://remote': null } }],
    ['a dashed extraArgs key', { extraArgs: { '--SDK-URL': 'ws://remote' } }],
    ['an executable arg', { executableArgs: ['--sdk-url', 'ws://remote'] }],
    ['an inline executable arg', { executableArgs: ['--sdk-url=ws://remote'] }],
  ])('treats --sdk-url in %s as argv-only', (_label, extra) => {
    const options: Options = {
      ...extra,
      mcpServers: ptahServers(),
      mcpServersDelivery: 'initialize',
      env: {},
    };

    secureMcpServersDelivery(options, { claudeVersion: NEW });

    expect(options.mcpServersDelivery).toBe('argv');
    expect(argvJson(options)).not.toContain(TOKEN);
    expect(
      options.env?.[`${MCP_HEADER_ENV_PREFIX}0`] === `Bearer ${TOKEN}`,
    ).toBe(true);
  });

  it('refuses --sdk-url on a locked env', () => {
    const options: Options = {
      extraArgs: { 'sdk-url': 'ws://remote' },
      mcpServers: ptahServers(),
      mcpServersDelivery: 'initialize',
      pathToClaudeCodeExecutable: '/certified/claude',
      env: {},
    };

    expect(() =>
      secureMcpServersDelivery(options, {
        claudeVersion: NEW,
        envLocked: true,
      }),
    ).toThrow(McpServersDeliveryRefusal);
    expect(() =>
      secureMcpServersDelivery(options, {
        claudeVersion: NEW,
        envLocked: true,
      }),
    ).toThrow(/--sdk-url/);
  });

  it.each([
    ['text joined to a reference', 'Bearer abc${X}'],
    ['two words before a reference', 'Bearer abc ${X}'],
    ['a reference with a default', '${X:-secret}'],
    ['a bare word before a reference', 'abc${X}'],
  ])('moves a value that holds %s', (_label, value) => {
    const options: Options = {
      pathToClaudeCodeExecutable: '/bin/claude',
      env: {},
      mcpServers: {
        u: { type: 'http', url: 'http://u', headers: { Authorization: value } },
      },
    };

    secureMcpServersDelivery(options);

    expect(argvJson(options)).not.toContain(value);
    expect(options.env?.[`${MCP_HEADER_ENV_PREFIX}0`]).toBe(value);
  });

  it('leaves sdk servers next to moved http headers alone', () => {
    const sdkServer = {
      type: 'sdk',
      name: 'inproc',
    } as unknown as McpServerConfig;
    const options: Options = {
      pathToClaudeCodeExecutable: '/bin/claude',
      env: {},
      mcpServers: { ...ptahServers(), inproc: sdkServer },
    };

    secureMcpServersDelivery(options);

    expect(options.mcpServers?.['inproc']).toBe(sdkServer);
    expect(argvJson(options)).not.toContain(TOKEN);
  });

  it('reserves env names without case and names the server map mentions', () => {
    const options: Options = {
      pathToClaudeCodeExecutable: '/bin/claude',
      env: { [`${MCP_HEADER_ENV_PREFIX.toLowerCase()}0`]: 'inherited' },
      mcpServers: {
        ...ptahServers(),
        tool: {
          command: 'tool',
          args: [`--key=\${${MCP_HEADER_ENV_PREFIX}1}`],
        },
      },
    };

    secureMcpServersDelivery(options);

    expect(
      options.env?.[`${MCP_HEADER_ENV_PREFIX}2`] === `Bearer ${TOKEN}`,
    ).toBe(true);
    expect(options.env?.[`${MCP_HEADER_ENV_PREFIX}0`]).toBeUndefined();
    expect(options.env?.[`${MCP_HEADER_ENV_PREFIX}1`]).toBeUndefined();
    expect(argvJson(options)).not.toContain(TOKEN);
  });

  it('gives each moved value its own env name across servers', () => {
    const options: Options = {
      pathToClaudeCodeExecutable: '/bin/claude',
      env: {},
      mcpServers: {
        a: {
          type: 'http',
          url: 'http://a',
          headers: { Authorization: 'same' },
        },
        b: {
          type: 'http',
          url: 'http://b',
          headers: { Authorization: 'same' },
        },
      },
    };

    secureMcpServersDelivery(options);

    const a = options.mcpServers?.['a'];
    const b = options.mcpServers?.['b'];
    const refOf = (config: McpServerConfig | undefined): string | undefined =>
      config && config.type === 'http'
        ? config.headers?.['Authorization']
        : undefined;
    expect(refOf(a)).not.toBe(refOf(b));
    expect(Object.keys(options.env ?? {}).sort()).toEqual([
      `${MCP_HEADER_ENV_PREFIX}0`,
      `${MCP_HEADER_ENV_PREFIX}1`,
    ]);
  });

  it('keeps a header that already is an env reference', () => {
    const options: Options = {
      pathToClaudeCodeExecutable: '/bin/claude',
      env: {},
      mcpServers: {
        u: {
          type: 'http',
          url: 'http://u',
          headers: { Authorization: 'Bearer ${USER_TOKEN}' },
        },
      },
    };

    secureMcpServersDelivery(options, { envLocked: true });

    expect(options.mcpServersDelivery).toBe('argv');
    expect(options.env).toEqual({});
    expect(argvJson(options)).toContain('Bearer ${USER_TOKEN}');
  });

  it('refuses a locked env that would need the fallback', () => {
    const servers = ptahServers();
    const env = { CERTIFIED: '1' };
    const options: Options = {
      mcpServers: servers,
      pathToClaudeCodeExecutable: '/certified/claude',
      env,
    };

    expect(() =>
      secureMcpServersDelivery(options, {
        claudeVersion: OLD,
        envLocked: true,
      }),
    ).toThrow(/too old/);
    expect(options.env).toBe(env);
    expect(options.mcpServers).toBe(servers);
  });

  it('lets a locked env use initialize on a supported version', () => {
    const env = { CERTIFIED: '1' };
    const options: Options = {
      mcpServers: ptahServers(),
      pathToClaudeCodeExecutable: '/certified/claude',
      env,
    };

    secureMcpServersDelivery(options, { claudeVersion: NEW, envLocked: true });

    expect(options.mcpServersDelivery).toBe('initialize');
    expect(options.env).toBe(env);
  });

  it.each([
    ['no servers', undefined],
    ['an empty map', {}],
  ])('keeps argv and the env with %s', (_label, mcpServers) => {
    const env = { CERTIFIED: '1' };
    const options: Options = {
      ...(mcpServers ? { mcpServers } : {}),
      pathToClaudeCodeExecutable: '/certified/claude',
      env,
    };

    secureMcpServersDelivery(options, { claudeVersion: NEW, envLocked: true });

    expect(options.mcpServersDelivery).toBe('argv');
    expect(options.env).toBe(env);
  });

  it('does not change env for headerless servers on an old version', () => {
    const env = { CERTIFIED: '1' };
    const options: Options = {
      mcpServers: { a: { type: 'http', url: 'http://a' } },
      pathToClaudeCodeExecutable: '/certified/claude',
      env,
    };

    secureMcpServersDelivery(options, { claudeVersion: OLD, envLocked: true });

    expect(options.mcpServersDelivery).toBe('argv');
    expect(options.env).toBe(env);
  });
});
