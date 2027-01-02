import {
  CUSTOM_ACP_ENTRIES_SETTING_KEY,
  CUSTOM_ACP_MAX_ARGS,
  CUSTOM_ACP_MAX_ARG_LENGTH,
  CUSTOM_ACP_MAX_NAME_LENGTH,
  CustomAcpAgentEntrySchema,
  customAcpProviderId,
  customAcpSecretKey,
  isCustomAcpProviderId,
  isDeniedCustomAcpEnvName,
  parseCustomAcpProviderId,
} from './custom-acp-agent';
import {
  clearCustomProviderEntries,
  getAllAnthropicProviders,
  getAnthropicProvider,
  getProviderSessionProfile,
  getPtahCliLaneProvider,
  isProviderSessionProviderId,
  planOwnerProviderId,
  providerRuntimeFor,
  setCustomAcpAgentEntries,
  setCustomProviderEntries,
  signsInThroughProviderCli,
} from './provider-registry';
import { getBackgroundRoleCell } from './background-role-matrix';

const minimal = { id: 'my-agent', name: 'My agent', command: 'my-agent' };
const accepts = (over: Record<string, unknown>): boolean =>
  CustomAcpAgentEntrySchema.safeParse({ ...minimal, ...over }).success;

describe('CustomAcpAgentEntrySchema', () => {
  it('fills the defaults, with background use and Ptah tools off', () => {
    expect(CustomAcpAgentEntrySchema.parse(minimal)).toEqual({
      ...minimal,
      args: [],
      env: {},
      secretEnvNames: [],
      backgroundUse: 'off',
      ptahTools: 'off',
    });
  });

  it.each(['agent', '/opt/my agent/bin', 'C:\\Tools\\a.exe', '\\\\srv\\a.exe'])(
    'accepts the command %s',
    (command) => expect(accepts({ command })).toBe(true),
  );

  it.each([
    '',
    '  ',
    './agent',
    '../agent',
    'bin/agent',
    '..',
    'a\0b',
    'C:agent.exe',
  ])('refuses the command %j', (command) =>
    expect(accepts({ command })).toBe(false),
  );

  it.each(['', 'My-Agent', 'a.b', '-a'])('refuses the id %j', (id) =>
    expect(accepts({ id })).toBe(false),
  );

  it('bounds the name and the arguments', () => {
    const arg = 'a'.repeat(CUSTOM_ACP_MAX_ARG_LENGTH);
    expect(accepts({ args: Array(CUSTOM_ACP_MAX_ARGS).fill(arg) })).toBe(true);
    expect(accepts({ args: Array(CUSTOM_ACP_MAX_ARGS + 1).fill('') })).toBe(
      false,
    );
    expect(accepts({ args: [`${arg}a`] })).toBe(false);
    expect(accepts({ name: 'n'.repeat(CUSTOM_ACP_MAX_NAME_LENGTH + 1) })).toBe(
      false,
    );
  });

  it.each(['PATH', 'Path', 'DYLD_INSERT_LIBRARIES', '1A', 'A-B', 'A=B', ''])(
    'refuses the variable name %j in both lists',
    (name) => {
      expect(accepts({ env: { [name]: 'x' } })).toBe(false);
      expect(accepts({ secretEnvNames: [name] })).toBe(false);
    },
  );

  it('refuses a name that is in both lists, or twice in one', () => {
    expect(accepts({ env: { A: 'x' }, secretEnvNames: ['B'] })).toBe(true);
    expect(accepts({ env: { A: 'x' }, secretEnvNames: ['A'] })).toBe(false);
    expect(accepts({ secretEnvNames: ['A', 'A'] })).toBe(false);
  });

  it('compares the names without case, as Windows does', () => {
    expect(accepts({ env: { Key: 'x', KEY: 'y' } })).toBe(false);
    expect(accepts({ secretEnvNames: ['Key', 'KEY'] })).toBe(false);
    expect(accepts({ env: { key: 'x' }, secretEnvNames: ['KEY'] })).toBe(false);
  });
});

describe('isDeniedCustomAcpEnvName', () => {
  it.each([
    'PATH',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'DYLD_LIBRARY_PATH',
    'ELECTRON_RUN_AS_NODE',
    'electron_run_as_node',
    'LD_AUDIT',
    'NODE_PATH',
    'PYTHONPATH',
    'PYTHONSTARTUP',
    'PYTHONHOME',
    'BASH_ENV',
    'BASHOPTS',
    'SHELLOPTS',
    'PROMPT_COMMAND',
    'ZDOTDIR',
    'GLIBC_TUNABLES',
    'GIT_SSH_COMMAND',
    'GIT_EXTERNAL_DIFF',
    'DOTNET_STARTUP_HOOKS',
    'CORECLR_PROFILER',
    'COR_ENABLE_PROFILING',
    'JDK_JAVA_OPTIONS',
    'PERL5OPT',
    'PERL5LIB',
    'RUBYOPT',
    'RUBYLIB',
    'JAVA_TOOL_OPTIONS',
    '_JAVA_OPTIONS',
    'PATHEXT',
    'ComSpec',
    ' PATH ',
  ])('denies %s', (name) => expect(isDeniedCustomAcpEnvName(name)).toBe(true));

  it.each([
    'API_KEY',
    'MY_PATH',
    'NODE_ENV',
    'ENV',
    'HOME',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'GIT_AUTHOR_NAME',
    'CORRELATION_ID',
  ])('allows %s', (name) => expect(isDeniedCustomAcpEnvName(name)).toBe(false));
});

describe('ids and keys', () => {
  it('maps an agent id to a provider id and back', () => {
    expect(customAcpProviderId('my-agent')).toBe('acp-my-agent');
    expect(parseCustomAcpProviderId('acp-my-agent')).toBe('my-agent');
    expect(isCustomAcpProviderId('acp-my-agent')).toBe(true);
  });

  it.each(['my-agent', 'acp-', 'acp-A', 'acp--x', ''])(
    'does not read %j as a custom agent',
    (id) => expect(isCustomAcpProviderId(id)).toBe(false),
  );

  it('names the settings key and the secret slot', () => {
    expect(CUSTOM_ACP_ENTRIES_SETTING_KEY).toBe('provider.customAcp.entries');
    expect(customAcpSecretKey('my-agent', 'API_KEY')).toBe(
      'ptah.acpAgents.env.my-agent.API_KEY',
    );
  });
});

describe('registry lookups of custom ACP agents', () => {
  const providerId = 'acp-my-agent';
  const customProvider = {
    id: providerId,
    name: 'Gateway',
    baseUrl: 'https://gateway.example.com',
    lane: 'anthropic',
    authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
    keyPrefix: '',
    helpUrl: '',
  } as const;

  afterEach(() => {
    setCustomAcpAgentEntries([]);
    clearCustomProviderEntries();
  });

  it('resolves a published agent as a chat-only provider session', () => {
    setCustomAcpAgentEntries([CustomAcpAgentEntrySchema.parse(minimal)]);
    expect(getAnthropicProvider(providerId)).toMatchObject({
      id: providerId,
      name: 'My agent',
      baseUrl: '',
      providerSession: 'custom-acp',
    });
    expect(providerRuntimeFor(providerId)).toBe('provider-session');
    expect(getPtahCliLaneProvider(providerId)).toBeUndefined();
    expect(planOwnerProviderId(providerId)).toBe(providerId);
    expect(signsInThroughProviderCli(providerId)).toBe(false);
    expect(getBackgroundRoleCell('memory-curator', providerId)).toBeUndefined();
    expect(getAllAnthropicProviders().map((p) => p.id)).not.toContain(
      providerId,
    );
  });

  it('never sends a deleted agent to the Claude SDK', () => {
    expect(getAnthropicProvider(providerId)).toBeUndefined();
    expect(getProviderSessionProfile(providerId)).toBe('custom-acp');
    expect(isProviderSessionProviderId(providerId)).toBe(true);
    expect(providerRuntimeFor(providerId)).toBe('provider-session');
  });

  it('keeps an existing custom provider that has such an id', () => {
    setCustomProviderEntries([customProvider]);
    expect(getAnthropicProvider(providerId)?.name).toBe('Gateway');
    expect(providerRuntimeFor(providerId)).toBe('claude-sdk');
  });

  it('does not let a custom provider replace a published agent', () => {
    setCustomAcpAgentEntries([minimal]);
    setCustomProviderEntries([customProvider]);
    expect(getAnthropicProvider(providerId)?.name).toBe('My agent');
    expect(providerRuntimeFor(providerId)).toBe('provider-session');
  });
});
