/**
 * The display of a found server and the "holds a secret" answer (issue #1503).
 * Every token here is an invented test value.
 */

import { MCP_IMPORT_MASK, type McpServerConfig } from '@ptah-extension/shared';

import { displayOf, holdsVisibleSecret } from './secret-shapes';

const stdio = (command: string, ...args: string[]): McpServerConfig => ({
  type: 'stdio',
  command,
  args,
});
const http = (url: string): McpServerConfig => ({ type: 'http', url });

/** 24 characters that switch between the classes like a generated key. */
const RANDOM = 'aB3dE5fG7hJ9kL1mN3pQ5rS7';

/**
 * Token-shaped fixtures are put together at run time, so no complete token
 * shape stands in the source of this spec.
 */
const join = (...parts: string[]): string => parts.join('');

describe('displayOf', () => {
  it('shows a command line as written and env names without values', () => {
    expect(
      displayOf({
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@scope/pkg@1.2.3'],
        env: { API_KEY: 'value' },
      }),
    ).toEqual({
      command: 'npx',
      args: ['-y', '@scope/pkg@1.2.3'],
      envNames: ['API_KEY'],
      headerNames: [],
    });
  });

  it('shows a URL as written and header names without values', () => {
    expect(
      displayOf({
        type: 'http',
        url: 'https://a.example.com/mcp?version=1',
        headers: { Authorization: 'Bearer value' },
      }),
    ).toEqual({
      url: 'https://a.example.com/mcp?version=1',
      envNames: [],
      headerNames: ['Authorization'],
    });
  });

  it.each([
    [
      ['--token', 'abc'],
      ['--token', MCP_IMPORT_MASK],
    ],
    [['--api-key=abc'], [`--api-key=${MCP_IMPORT_MASK}`]],
    [['postgres://me:abc@host/db'], [`postgres://${MCP_IMPORT_MASK}@host/db`]],
  ])('masks only the secret part of %j', (args, shown) => {
    expect(displayOf(stdio('x', ...args)).args).toEqual(shown);
  });

  it('masks userinfo, secret parameters and token-like path parts', () => {
    expect(
      displayOf(
        http(`https://me:abc@a.example.com/s/${RANDOM}/mcp?v=1&api_key=abc`),
      ).url,
    ).toBe(
      `https://${MCP_IMPORT_MASK}@a.example.com/s/${MCP_IMPORT_MASK}/mcp?v=1&api_key=${MCP_IMPORT_MASK}`,
    );
  });
});

describe('holdsVisibleSecret', () => {
  it.each([
    ['--key', 'abc'],
    ['--token', 'abc'],
    ['--password', 'abc'],
    ['--api-key', 'abc'],
    ['--apiKey', 'abc'],
    ['--secret', 'abc'],
    ['--auth', 'me:abc'],
    ['--header', 'X-Any: abc'],
    ['--key=abc'],
    ['--password=abc'],
    ['--header=X-Any: abc'],
    ['-H', 'Authorization: Bearer abcdef'],
    ['-H', 'X-Api-Key: abc'],
    ['-e', 'API_KEY=abc'],
    ['--env=API_KEY=abc'],
    ['-c', 'server --token abc'],
    ['--config', '{"apiKey":"abc"}'],
    ['--api-key=${KEY:-abc}'],
    [join('sk-', 'ant-api03-abcdefgh')],
    [join('ghp_', 'abcdefgh1234')],
    [join('gho_', 'abcdefgh1234')],
    [join('github_pat_', '11ABCDEFG')],
    [join('xoxb-', '12345678-abc')],
    [join('AKIA', 'ABCDEFGHIJKLMNOP')],
    [join('AIza', 'SyA1234567890abc')],
    [join('glpat-', 'abcdefgh1234')],
    [join('npm_', 'abcdefghijklmnopqrstuvwx')],
    [join('pypi-', 'AgEIcHlwaS5vcmcCJ')],
    ['Bearer abcdefgh'],
    [join('Basic ', 'dXNlcjpwYXNz')],
    [RANDOM],
    ['0a1b2c3d4e5f60718293a4b5c6d7e8f9'],
    ['https://a.example.com/mcp?token=abc'],
  ])('finds the secret in %s %s', (...args: string[]) => {
    expect(holdsVisibleSecret(stdio('x', ...args))).toBe(true);
  });

  it.each([
    'https://me:abc@a.example.com/mcp',
    'https://abc@a.example.com/mcp',
    'https:///me:abc@a.example.com/mcp',
    'https://a.example.com/mcp?key=abc',
    'https://a.example.com/mcp?access_token=abc',
    'https://a.example.com/mcp?%74oken=abc',
    'https://a.example.com/mcp?X-Amz-Signature=abc',
    'https://a.example.com/mcp?sig=abc',
    'https://a.example.com/mcp#access_token=abc',
    `https://a.example.com/s/${RANDOM}/mcp`,
    'https://a.example.com/3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b/mcp',
  ])('finds the secret in %s', (url) => {
    expect(holdsVisibleSecret(http(url))).toBe(true);
  });

  it.each([
    ['npx', '-y', '@scope/pkg@1.2.3'],
    ['npx', '-y', '@modelcontextprotocol/server-filesystem@2025.12.18'],
    ['node', '/home/dev/Projects/MyApp-v2/node_modules/server/index.js'],
    ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\dev\\AppData\\x.js'],
    ['uvx', 'mcp-server-linux-x86-64-py310-cu121-rc1'],
    ['uvx', `git+https://github.com/o/r@${'0123456789'.repeat(4)}`],
    ['git+ssh://git@github.com/o/r'],
    // Docker's `-e NAME` names a variable and holds no value.
    ['docker', 'run', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/o/r:v1'],
    ['docker', 'run', `ghcr.io/o/auth@sha256:${'a1b2c3d4'.repeat(8)}`],
    ['x', '-H', 'tcp://127.0.0.1:2375'],
    ['x', '--no-auth', '--max-tokens', '100', '--token-file', '/etc/x'],
    ['x', '--keyboard', 'us', '--author', 'me'],
    ['x', 'https://a.example.com/v1/MyCompanyWorkspace/mcp?region=eu'],
  ])('leaves %s %s %s alone', (command, ...args) => {
    expect(holdsVisibleSecret(stdio(command, ...args))).toBe(false);
  });

  it('leaves a plain variable reference to its own blocker', () => {
    expect(
      holdsVisibleSecret(
        stdio('x', '--api-key=${KEY}', '--header', 'A: Bearer ${TOKEN}'),
      ),
    ).toBe(false);
  });
});
