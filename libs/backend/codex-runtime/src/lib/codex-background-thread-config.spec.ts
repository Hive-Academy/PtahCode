import { buildCodexBackgroundThreadConfig } from './codex-background-thread-config';
import {
  buildCodexExecutionProfile,
  type CodexBackgroundToolPolicy,
  type CodexExecutionProfileInput,
} from './codex-execution-profile';
import { buildCodexThreadConfig, mergeCodexApiProviderConfig } from './codex-mcp-config';
import { codexRequestSchemas } from './codex-protocol-methods';

const profileInput = {
  session: {
    contextId: 'job-1',
    providerId: 'openai',
    workspaceId: 'workspace',
    cwd: '/work',
    permissionLevel: 'ask',
  },
  defaultHome: '/home',
  paths: {
    platform: 'posix',
    baseDirectory: '/',
    entries: {
      '/work': { kind: 'directory', realpath: '/real/work' },
      '/home': { kind: 'directory', realpath: '/real/home' },
    },
  },
} satisfies CodexExecutionProfileInput;

const scopedPtah = {
  name: 'ptah',
  transport: 'http',
  url: 'http://localhost:3030/agent/job-1',
  toolTimeoutSec: 120,
  headerReferences: {},
  authReference: 'scoped-authorization',
} as const;
const secrets = new Map([['scoped-authorization', 'test-authorization']]);
const ptahOverride = {
  url: scopedPtah.url,
  tool_timeout_sec: 120,
  default_tools_approval_mode: 'approve',
  http_headers: { Authorization: 'Bearer test-authorization' },
};
const configuredNames = ['ptah', 'server.with.dot', 'quote"name', 'server.with.dot'];

function backgroundProfile(toolPolicy: CodexBackgroundToolPolicy, attachPtah: boolean) {
  return buildCodexExecutionProfile({
    ...profileInput,
    session: {
      ...profileInput.session,
      consumer: 'background',
      background: { toolPolicy, disabledUserMcpServers: configuredNames },
      mcpServers: attachPtah ? [scopedPtah] : [],
    },
  });
}

describe('buildCodexBackgroundThreadConfig', () => {
  it.each(['default', 'none'] as const)('preserves %s feature and MCP restrictions', (policy) => {
    const consumer = buildCodexThreadConfig(backgroundProfile(policy, true), secrets);
    const { config } = mergeCodexApiProviderConfig(consumer, {
      id: 'ptah-api', envKey: 'PTAH_CODEX_API_KEY', baseUrl: 'https://api.openai.com/v1',
    });
    expect(config['features']).toEqual({
      plugins: false, apps: false,
      ...(policy === 'none' && { shell_tool: false, unified_exec: false, apply_patch_freeform: false }),
    });
    expect(config['mcp_servers']).toBe(consumer['mcp_servers']);
    expect(config['mcp_servers']).toMatchObject({
      ptah: policy === 'none' ? { enabled: false } : ptahOverride,
    });
  });

  it('builds an ephemeral workspace-write thread with only the scoped Ptah override', () => {
    const profile = backgroundProfile('default', true);
    const thread = buildCodexBackgroundThreadConfig(profile, secrets);
    expect(thread).toStrictEqual({
      sandbox: 'workspace-write',
      ephemeral: true,
      config: {
        agents: { enabled: false },
        features: { plugins: false, apps: false },
        skills: { include_instructions: false },
        web_search: 'disabled',
        approval_policy: 'never',
        sandbox_workspace_write: {
          network_access: false,
          writable_roots: ['/real/work'],
          exclude_slash_tmp: true,
          exclude_tmpdir_env_var: true,
        },
        mcp_servers: { ptah: ptahOverride },
      },
    });
    expect(codexRequestSchemas['thread/start'].params.parse(thread)).toEqual(thread);
    expect(JSON.stringify(profile)).not.toContain('test-authorization');
  });

  it('leaves the MCP config alone when default has no scoped attachment', () => {
    const { config } = buildCodexBackgroundThreadConfig(backgroundProfile('default', false));
    expect(Object.keys(config).filter((key) => key.startsWith('mcp_servers'))).toEqual([]);
  });

  it('builds an ephemeral read-only thread that disables each named server and the tool switches', () => {
    const profile = backgroundProfile('none', true);
    const thread = buildCodexBackgroundThreadConfig(profile);
    expect(thread).toStrictEqual({
      sandbox: 'read-only',
      ephemeral: true,
      config: {
        agents: { enabled: false },
        features: {
          plugins: false,
          apps: false,
          shell_tool: false,
          unified_exec: false,
          apply_patch_freeform: false,
        },
        skills: { include_instructions: false },
        web_search: 'disabled',
        approval_policy: 'never',
        mcp_servers: {
          ptah: { enabled: false },
          'quote"name': { enabled: false },
          'server.with.dot': { enabled: false },
        },
      },
    });
    expect(codexRequestSchemas['thread/start'].params.parse(thread)).toEqual(thread);
  });

  it('rejects a missing scoped credential in default', () => {
    expect(() => buildCodexBackgroundThreadConfig(backgroundProfile('default', true)))
      .toThrow('Codex background Ptah MCP credential is unavailable');
  });
});

describe('existing thread-config wire output', () => {
  it('keeps the chat defaults and dotted Ptah config byte-identical', () => {
    const profile = buildCodexExecutionProfile({
      ...profileInput,
      session: { ...profileInput.session, consumer: 'chat', mcpServers: [scopedPtah] },
    });
    expect(JSON.stringify(buildCodexThreadConfig(profile, secrets))).toBe(JSON.stringify({
      'mcp_servers.ptah': {
        url: scopedPtah.url,
        http_headers: { Authorization: 'Bearer test-authorization' },
        tool_timeout_sec: 120,
      },
    }));
  });

  it('keeps scoped Ptah and sorted disabled names in the original lane config order', () => {
    const profile = buildCodexExecutionProfile({
      ...profileInput,
      session: {
        ...profileInput.session,
        consumer: 'lane',
        lane: {
          explicitFullAccess: false,
          suppressedTools: [],
          disabledUserMcpServers: configuredNames,
          autoCompactTokens: 1200,
          toolOutputTokenLimit: 300,
          webSearch: 'live',
        },
        mcpServers: [scopedPtah],
      },
    });
    expect(JSON.stringify(buildCodexThreadConfig(profile, secrets))).toBe(JSON.stringify({
      agents: { enabled: false },
      features: { plugins: false, apps: false },
      skills: { include_instructions: false },
      model_auto_compact_token_limit: 1200,
      tool_output_token_limit: 300,
      web_search: 'live',
      approval_policy: 'never',
      mcp_servers: {
        'quote"name': { enabled: false },
        'server.with.dot': { enabled: false },
        ptah: ptahOverride,
      },
    }));
  });
});
