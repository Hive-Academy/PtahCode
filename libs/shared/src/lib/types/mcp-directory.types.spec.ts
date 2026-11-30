/**
 * The approval helpers of the MCP install gate (#1506, #1569).
 *
 * `mcpApprovalVariables` has to see exactly what the gateway expands
 * (`expandEnv` in `server-sources.ts`), because a form the gateway expands but
 * this function does not see would be sent with no approval. The grammar of
 * both is `${VAR}` and `${VAR:-default}`.
 */

import {
  mcpApprovalFingerprint,
  mcpApprovalKindCopy,
  mcpApprovalNeeded,
  mcpApprovalVariables,
} from './mcp-directory.types';
import type {
  McpHttpConfig,
  McpServerConfig,
  McpStdioConfig,
} from './mcp-directory.types';

const stdio: McpStdioConfig = {
  type: 'stdio',
  command: 'npx',
  args: ['-y', 'acme-mcp'],
  env: { TOKEN: 'a-value' },
};

const remote: McpHttpConfig = {
  type: 'http',
  url: 'https://acme.test/mcp',
  headers: { Authorization: 'Bearer plain' },
};

describe('mcpApprovalVariables', () => {
  it('reads the names the URL and the header values reference, sorted and deduplicated', () => {
    expect(
      mcpApprovalVariables({
        type: 'http',
        url: 'https://acme.test/in?k=${Z_KEY}&j=${A_KEY}',
        headers: {
          Authorization: 'Bearer ${A_KEY}',
          'X-Trace': '${m_lower}-${_UNDER9}',
        },
      }),
    ).toEqual(['A_KEY', 'Z_KEY', '_UNDER9', 'm_lower']);
  });

  it('reads the `${VAR:-default}` form, and never the default', () => {
    expect(
      mcpApprovalVariables({
        type: 'sse',
        url: 'https://acme.test/${HOST_PART:-fallback}/sse',
      }),
    ).toEqual(['HOST_PART']);
  });

  it('ignores a form the gateway does not expand', () => {
    expect(
      mcpApprovalVariables({
        type: 'http',
        // `$VAR`, `%VAR%` and `${1BAD}` are not expanded, and a header NAME is
        // never a reference: only values are.
        url: 'https://acme.test/$PLAIN/%WINDOWS%/${1BAD}',
        headers: { '${NOT_A_NAME}': 'literal' },
      }),
    ).toEqual([]);
  });

  it('is empty for an stdio config, whose fields the prompt shows one by one', () => {
    expect(
      mcpApprovalVariables({
        type: 'stdio',
        command: '${SHELL}',
        args: ['${HOME}'],
        env: { A: '${B}' },
      }),
    ).toEqual([]);
  });
});

describe('mcpApprovalNeeded', () => {
  it('is true for every stdio config', () => {
    expect(mcpApprovalNeeded({ type: 'stdio', command: 'node' })).toBe(true);
    expect(mcpApprovalNeeded(stdio)).toBe(true);
  });

  it('is true for a remote config that references a host variable', () => {
    expect(
      mcpApprovalNeeded({ ...remote, headers: { A: 'Bearer ${T}' } }),
    ).toBe(true);
    expect(
      mcpApprovalNeeded({ type: 'sse', url: 'https://acme.test/?k=${T}' }),
    ).toBe(true);
  });

  it('is false for a remote config that references none', () => {
    expect(mcpApprovalNeeded(remote)).toBe(false);
    expect(mcpApprovalNeeded({ type: 'http', url: 'https://acme.test' })).toBe(
      false,
    );
  });
});

describe('mcpApprovalFingerprint', () => {
  it('is never empty, for any transport', () => {
    const configs: McpServerConfig[] = [
      stdio,
      remote,
      { type: 'sse', url: 'https://acme.test/sse' },
    ];
    for (const config of configs) {
      expect(mcpApprovalFingerprint(config).length).toBeGreaterThan(0);
    }
  });

  it('separates the transports, so no two kinds can collide', () => {
    const asHttp = mcpApprovalFingerprint({
      type: 'http',
      url: 'https://acme.test/mcp',
    });
    const asSse = mcpApprovalFingerprint({
      type: 'sse',
      url: 'https://acme.test/mcp',
    });
    expect(asHttp).not.toBe(asSse);
    expect(mcpApprovalFingerprint(stdio)).not.toBe(asHttp);
  });

  /**
   * COMPATIBILITY: `isMcpIntentServable` compares a STORED fingerprint with a
   * freshly computed one and migrates nothing. A changed stdio shape would
   * stop serving every command the user has already approved and ask again,
   * so the three elements are pinned here by value (#1506). The transport is
   * deliberately absent; the remote array carries one and is longer, which is
   * what keeps the two kinds apart.
   */
  it('keeps the stored stdio shape: command, args and environment NAMES', () => {
    expect(
      mcpApprovalFingerprint({
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { TOKEN: 'secret', ALPHA: 'x' },
      }),
    ).toBe(JSON.stringify(['node', ['server.js'], ['ALPHA', 'TOKEN']]));
  });

  it('ignores an environment value and a header value', () => {
    expect(mcpApprovalFingerprint({ ...stdio, env: { TOKEN: 'other' } })).toBe(
      mcpApprovalFingerprint(stdio),
    );
    expect(
      mcpApprovalFingerprint({
        ...remote,
        headers: { Authorization: 'Bearer other' },
      }),
    ).toBe(mcpApprovalFingerprint(remote));
  });

  it('does not depend on the order the keys were written in', () => {
    expect(
      mcpApprovalFingerprint({
        type: 'http',
        url: 'https://acme.test/mcp',
        headers: { B: '', A: '' },
      }),
    ).toBe(
      mcpApprovalFingerprint({
        type: 'http',
        url: 'https://acme.test/mcp',
        headers: { A: '', B: '' },
      }),
    );
  });

  it('changes with the URL, a header NAME and a referenced variable', () => {
    const base = mcpApprovalFingerprint({
      ...remote,
      headers: { Authorization: 'Bearer ${T}' },
    });
    expect(
      mcpApprovalFingerprint({
        ...remote,
        url: 'https://elsewhere.test/mcp',
        headers: { Authorization: 'Bearer ${T}' },
      }),
    ).not.toBe(base);
    expect(
      mcpApprovalFingerprint({
        ...remote,
        headers: { 'X-Other': 'Bearer ${T}' },
      }),
    ).not.toBe(base);
    expect(
      mcpApprovalFingerprint({
        ...remote,
        headers: { Authorization: 'Bearer ${OTHER}' },
      }),
    ).not.toBe(base);
  });

  it('changes with the command, an argument and an environment KEY', () => {
    const base = mcpApprovalFingerprint(stdio);
    expect(mcpApprovalFingerprint({ ...stdio, command: 'uvx' })).not.toBe(base);
    expect(mcpApprovalFingerprint({ ...stdio, args: ['-y'] })).not.toBe(base);
    expect(
      mcpApprovalFingerprint({ ...stdio, env: { OTHER: 'a-value' } }),
    ).not.toBe(base);
  });
});

describe('mcpApprovalKindCopy', () => {
  it('names the reason in the words of the kind', () => {
    expect(mcpApprovalKindCopy(stdio)).toBe('runs a local command');
    expect(mcpApprovalKindCopy(remote)).toBe(
      'sends values of this computer to its address',
    );
  });
});
