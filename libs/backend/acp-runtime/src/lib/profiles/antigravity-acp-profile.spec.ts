/**
 * antigravityAcpProfile — the pure profile rules, then the runtime driven by
 * the profile against the fake agent scripted with the agy 1.5.13 P3
 * recordings (`antigravity-p3-ptah-mcp-tool-use`,
 * `antigravity-p3-cancel-then-continue`) and the agy 1.5.26 cold-start
 * recording (`antigravity-p4-cold-start-auth`, issue #1726).
 */
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import type { ProviderSessionEvent } from '@ptah-extension/provider-session-contracts';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  readAcpFixture,
  recordedResult,
  recordedUpdatesDuring,
} from '../__fixtures__/acp-fixture-reader';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
  type FakeAcpTransport,
} from '../__fixtures__/fake-acp-agent';
import type { AcpSpawnOptions } from '../acp-process-transport';
import { createAcpProviderSessionRuntime } from '../acp-provider-session-runtime';
import { createAcpSession, type AcpSession } from '../acp-session-runtime';
import { buildAcpSpawnEnv } from '../acp-spawn-env';
import type {
  AcpRequestFailure,
  AcpSessionOptions,
} from '../acp-vendor-profile';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import {
  ANTIGRAVITY_ACP_PTAH_MCP_NAME,
  ANTIGRAVITY_CHAT_ASK_MODE,
  ANTIGRAVITY_PLAN_EXIT_TITLE,
  antigravityAcpProfile,
  antigravityApiKeyEnv,
  antigravityGrantsWithoutAutoApprove,
  antigravityInstructionsMeta,
  antigravitySkipsPermissions,
} from './antigravity-acp-profile';
import type { InitializeResponse } from '@agentclientprotocol/sdk';

const TOOL_USE = readAcpFixture('antigravity-p3-ptah-mcp-tool-use.ndjson');
const CANCEL = readAcpFixture('antigravity-p3-cancel-then-continue.ndjson');
const COLD_START = readAcpFixture('antigravity-p4-cold-start-auth.ndjson');

const base: AcpSessionOptions = { workingDirectory: '/w', mcp: [] };
const settle = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const real = process.platform;
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
  try {
    return run();
  } finally {
    Object.defineProperty(process, 'platform', {
      value: real,
      configurable: true,
    });
  }
}

describe('antigravityAcpProfile — spawn', () => {
  it('runs `agy acp` unattended by default and for yolo', () => {
    expect(antigravityAcpProfile.buildSpawn(base).args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--add-dir',
      '/w',
    ]);
    expect(
      antigravityAcpProfile.buildSpawn({ ...base, permission: 'yolo' }).args,
    ).toEqual(['acp', '--dangerously-skip-permissions', '--add-dir', '/w']);
  });

  it('keeps approvals on when auto-approve is off or a narrower mode is set', () => {
    for (const options of [
      { ...base, autoApprove: false },
      { ...base, permission: 'plan' as const },
      { ...base, permission: 'auto-edit' as const },
    ]) {
      expect(antigravityAcpProfile.buildSpawn(options).args).toEqual([
        'acp',
        '--add-dir',
        '/w',
      ]);
    }
  });

  it('adds the working directory to the workspace (round 4)', () => {
    const dir = 'C:\\work space\\repo';
    expect(
      antigravityAcpProfile.buildSpawn({
        ...base,
        workingDirectory: dir,
        autoApprove: false,
      }).args,
    ).toEqual(['acp', '--add-dir', dir]);
    expect(
      antigravityAcpProfile.buildSpawn({
        ...base,
        workingDirectory: '',
        autoApprove: false,
      }).args,
    ).toEqual(['acp']);
  });

  it.each([
    [undefined, undefined, true],
    [undefined, true, true],
    [undefined, false, false],
    ['yolo', false, true],
    ['plan', undefined, false],
    ['plan', true, false],
    ['auto-edit', undefined, false],
    ['auto-edit', true, false],
    ['ask', undefined, false],
  ] as const)(
    'skips permissions for permission %s, autoApprove %s: %s (S1)',
    (permission, autoApprove, expected) => {
      expect(antigravitySkipsPermissions({ permission, autoApprove })).toBe(
        expected,
      );
    },
  );

  it.each(['yolo', undefined] as const)(
    'never skips permissions for a chat (permission %s): the chat asks its sink',
    (permission) => {
      expect(
        antigravitySkipsPermissions({
          permission,
          autoApprove: true,
          consumer: 'chat',
        }),
      ).toBe(false);
      expect(
        antigravityAcpProfile.buildSpawn({
          ...base,
          permission,
          consumer: 'chat',
        }).args,
      ).not.toContain('--dangerously-skip-permissions');
    },
  );

  it('adds no isolation flag (D10: shared profile)', () => {
    const args = antigravityAcpProfile.buildSpawn(base).args.join(' ');
    expect(args).not.toMatch(/app-data-dir|gemini-dir|cli_dir_name/);
  });

  it('gives the agent a console and NODE_PTY_USE_CONPTY=0 on Windows only', () => {
    expect(
      withPlatform('win32', () => antigravityAcpProfile.buildSpawn(base)),
    ).toEqual({
      args: ['acp', '--dangerously-skip-permissions', '--add-dir', '/w'],
      env: {
        mode: 'merge',
        set: { NODE_PTY_USE_CONPTY: '0' },
        remove: ['GEMINI_API_KEY'],
      },
      needsConsole: true,
    });
    const posix = withPlatform('linux', () =>
      antigravityAcpProfile.buildSpawn(base),
    );
    expect(posix.env).toEqual({
      mode: 'merge',
      set: {},
      remove: ['GEMINI_API_KEY'],
    });
    expect(posix.needsConsole).toBeUndefined();
  });

  const sentinel = 'stored-key-sentinel';
  const apiKeyEnv = { GEMINI_API_KEY: `  ${sentinel}  `, UNRELATED: sentinel };

  function authMethod(options: AcpSessionOptions): string | undefined {
    const method = antigravityAcpProfile.authMethod;
    if (typeof method !== 'function')
      throw new Error('Expected per-session auth');
    return method(options);
  }

  describe.each(['linux', 'win32'] as const)(
    '%s child environment',
    (platform) => {
      const inherited = {
        PATH: '/bin',
        GEMINI_API_KEY: 'inherited-sentinel',
        ...(platform === 'win32'
          ? { Gemini_Api_Key: 'mixed-case-sentinel' }
          : {}),
      };
      const clean = {
        PATH: '/bin',
        ...(platform === 'win32' ? { NODE_PTY_USE_CONPTY: '0' } : {}),
      };

      function childEnv(options: AcpSessionOptions) {
        return withPlatform(platform, () =>
          buildAcpSpawnEnv(
            inherited,
            antigravityAcpProfile.buildSpawn(options).env,
          ),
        );
      }

      it('keeps antigravity-cli on oauth-personal despite stored and inherited keys', () => {
        for (const options of [
          base,
          { ...base, apiKeyEnv: {} },
          { ...base, apiKeyEnv },
          { ...base, credentialKind: 'cli-sign-in' as const, apiKeyEnv },
        ]) {
          expect(childEnv(options)).toEqual(clean);
          expect(authMethod(options)).toBe('oauth-personal');
        }
      });

      it('uses only the stored GEMINI_API_KEY and gemini-api-key for gemini-api', () => {
        const options: AcpSessionOptions = {
          ...base,
          credentialKind: 'api-key',
          apiKeyEnv,
        };
        expect(childEnv(options)).toEqual({
          ...clean,
          GEMINI_API_KEY: sentinel,
        });
        expect(authMethod(options)).toBe('gemini-api-key');
      });

      it('leaves gemini-api without a method or inherited key if the stored key is missing', () => {
        const missing: AcpSessionOptions['apiKeyEnv'][] = [
          undefined,
          {},
          { GEMINI_API_KEY: '   ' },
        ];
        for (const env of missing) {
          const options: AcpSessionOptions = {
            ...base,
            credentialKind: 'api-key',
            apiKeyEnv: env,
          };
          expect(childEnv(options)).toEqual(clean);
          expect(authMethod(options)).toBeUndefined();
        }
      });
    },
  );

  it.each(['cli-sign-in', 'api-key'] as const)(
    'keeps credentials out of %s open errors, logs, argv and ACP requests',
    async (credentialKind) => {
      const agent = createFakeAcpAgent();
      agent.handle('initialize', () => ({
        error: { code: -32603, message: 'Init failed' },
      }));
      const logger = createMockLogger();
      const transportFactory = jest.fn((_options: AcpSpawnOptions) =>
        createFakeAcpTransport(agent),
      );
      const runtime = createAcpProviderSessionRuntime({
        profiles: [antigravityAcpProfile],
        spawner: {} as IProcessSpawner,
        logger,
        transportFactory,
      });
      try {
        const credentials = { credentialKind, apiKeyEnv };
        const opening = runtime.open({
          profile: 'antigravity',
          binaryPath: 'agy',
          policy: { permission: 'ask', cwd: '/w' },
          mcp: [],
          approvals: { request: async () => 'decline' },
          baseEnv: { GEMINI_API_KEY: 'inherited-sentinel' },
          consumer: 'chat',
          runId: 'test',
          ...credentials,
        });
        await expect(opening).rejects.toThrow();
        await expect(opening).rejects.not.toThrow(/sentinel/);
        expect(agent.received.map((message) => message.method)).toContain(
          'initialize',
        );
        const [spawn] = transportFactory.mock.calls[0];
        expect(spawn.env['GEMINI_API_KEY']).toBe(
          credentialKind === 'api-key' ? sentinel : undefined,
        );
        expect(spawn.env).not.toHaveProperty('UNRELATED');
        const logs = Object.values(logger).flatMap((level) => level.mock.calls);
        expect(
          JSON.stringify([spawn.args, agent.received, logs]),
        ).not.toContain('sentinel');
      } finally {
        await agent.close();
      }
    },
  );

  it('builds the key env from a stored key, trimmed, and none from a blank one', () => {
    expect(antigravityApiKeyEnv(` ${sentinel} `)).toEqual({
      GEMINI_API_KEY: sentinel,
    });
    expect(antigravityApiKeyEnv('   ')).toBeUndefined();
    expect(antigravityApiKeyEnv(null)).toBeUndefined();
    expect(antigravityApiKeyEnv(undefined)).toBeUndefined();
  });
});

describe('antigravityAcpProfile — headless grants in narrower modes (live F1)', () => {
  const request = (
    toolCall: Record<string, unknown>,
  ): RequestPermissionRequest =>
    ({
      sessionId: 's',
      toolCall: { toolCallId: 'c', ...toolCall },
      options: [],
    }) as unknown as RequestPermissionRequest;

  /** Shaped like agy's MCP calls (`antigravity-p3-ptah-mcp-tool-use.ndjson`). */
  const PTAH_LANE_SEARCH = request({
    kind: 'other',
    name: 'mcp_ptah_lane_ptah_search_files',
    title: 'Run mcp_ptah_lane_ptah_search_files',
  });
  const search = {
    kind: 'other',
    title: 'MCP Tool ptah_search_files',
    rawInput: {
      ServerName: 'ptah_lane',
      ToolName: 'ptah_search_files',
      Arguments: { pattern: 'CLAUDE.md' },
    },
  };
  const CASES: ReadonlyArray<
    [string, RequestPermissionRequest, boolean, boolean]
  > = [
    // label, request, plan grants, auto-edit grants
    ['MCP Tool on the lane', request(search), true, true],
    // defensive shape; not observed live
    [
      'MCP Tool read on the lane',
      request({ ...search, kind: 'read' }),
      true,
      true,
    ],
    [
      'MCP Tool read on github',
      request({
        ...search,
        kind: 'read',
        rawInput: { ...search.rawInput, ServerName: 'github' },
      }),
      false,
      false,
    ],
    // defensive shapes; not observed live
    [
      'MCP Tool read with punctuated tool name on github',
      request({
        ...search,
        kind: 'read',
        title: 'MCP Tool gh:search',
        rawInput: { ...search.rawInput, ServerName: 'github' },
      }),
      false,
      false,
    ],
    [
      'upper-case call_mcp_tool read on github',
      request({
        kind: 'read',
        name: 'CALL_MCP_TOOL',
        rawInput: { ...search.rawInput, ServerName: 'github' },
      }),
      false,
      false,
    ],
    [
      'MCP Tool on github',
      request({
        ...search,
        rawInput: { ...search.rawInput, ServerName: 'github' },
      }),
      false,
      false,
    ],
    [
      'MCP Tool without server',
      request({ title: search.title, kind: 'other' }),
      false,
      false,
    ],
    ['MCP Tool execute', request({ ...search, kind: 'execute' }), false, false],
    ['MCP Tool edit', request({ ...search, kind: 'edit' }), false, false],
    // defensive shape; not observed live
    [
      'generic MCP wrapper with quoted lane server',
      request({
        kind: 'other',
        name: 'call_mcp_tool',
        input: { ServerName: '"ptah_lane"' },
      }),
      true,
      true,
    ],
    ['read', request({ kind: 'read', title: 'Read README.md' }), true, true],
    ['search', request({ kind: 'search', title: 'grep TODO' }), true, true],
    ['fetch', request({ kind: 'fetch', title: 'Fetch docs' }), true, true],
    ['think', request({ kind: 'think', title: 'Think' }), true, true],
    ['ptah_lane MCP tool (name)', PTAH_LANE_SEARCH, true, true],
    [
      'gateway tool with an underscore alias (name)',
      request({ kind: 'other', name: 'mcp_ptah_lane_parity_echo__echo' }),
      true,
      true,
    ],
    [
      'gateway tool with an underscore tool part (title only)',
      request({
        kind: 'other',
        title: 'Run mcp_ptah_lane_context7__query_docs',
      }),
      true,
      true,
    ],
    [
      'ptah_lane MCP tool (title only)',
      request({ kind: 'other', title: 'Run mcp_ptah_lane_ptah_agent_report' }),
      true,
      true,
    ],
    [
      'the persistent `ptah` entry (no lane bearer)',
      request({
        kind: 'other',
        name: 'mcp_ptah_ptah_search_files',
        title: 'Run mcp_ptah_ptah_search_files',
      }),
      false,
      false,
    ],
    [
      'another MCP server',
      request({
        kind: 'other',
        name: 'mcp_github_create_issue',
        title: 'Run mcp_github_create_issue',
      }),
      false,
      false,
    ],
    [
      'exec titled like a ptah_lane tool',
      request({
        kind: 'execute',
        name: 'mcp_ptah_lane_parity_echo__echo',
        title: 'Run mcp_ptah_lane_parity_echo__echo',
      }),
      false,
      false,
    ],
    [
      'hyphenated server that resembles ptah_lane',
      request({
        kind: 'other',
        name: 'mcp_ptah_lane-x__tool',
        title: 'Run mcp_ptah_lane-x__tool',
      }),
      false,
      false,
    ],
    ['edit', request({ kind: 'edit', title: 'Edit src/a.ts' }), false, true],
    [
      'delete',
      request({ kind: 'delete', title: 'Delete build/' }),
      false,
      false,
    ],
    ['move', request({ kind: 'move', title: 'Move a -> b' }), false, false],
    ['execute', request({ kind: 'execute', title: 'npm test' }), false, false],
    [
      'switch_mode',
      request({ kind: 'switch_mode', title: 'Leave plan' }),
      false,
      false,
    ],
    ['no kind, no name', request({ title: 'Something' }), false, false],
    ...(
      [
        [
          'R3: foreign name and title with lane arguments',
          {
            name: 'mcp_foreign_write',
            title: 'Run mcp_foreign_write',
          },
        ],
        ['R3: free title with lane arguments', { title: 'Run tool' }],
        [
          'R3: foreign name with a lane title',
          { name: 'mcp_foreign_write', title: 'Run mcp_ptah_lane_read_file' },
        ],
        [
          'R3: foreign name with a wrapper title',
          { name: 'mcp_foreign_write', title: 'MCP Tool read_file' },
        ],
        [
          'R3: wrapper name with a foreign title',
          { name: 'call_mcp_tool', title: 'Run mcp_foreign_write' },
        ],
        [
          'R3: wrapper title that names another tool than ToolName',
          { name: 'call_mcp_tool', title: 'MCP Tool write_file' },
        ],
        [
          'R3: lane name that names another tool than ToolName',
          { name: 'mcp_ptah_lane_write_file' },
        ],
      ] as const
    ).map(
      ([label, labels]): [
        string,
        RequestPermissionRequest,
        boolean,
        boolean,
      ] => [
        label,
        request({
          kind: 'other',
          ...labels,
          rawInput: { ServerName: 'ptah_lane', ToolName: 'read_file' },
        }),
        false,
        false,
      ],
    ),
    ...(
      [
        ['R8: title-only call_mcp_tool', 'other', { title: 'call_mcp_tool' }],
        ['R8: upper-case title', 'other', { title: 'CALL_MCP_TOOL' }],
        ['R8: name-only MCP Tool', 'other', { name: 'MCP Tool read_file' }],
        [
          'R8: name-only MCP Tool with a wrapper title',
          'other',
          { name: 'MCP Tool read_file', title: 'call_mcp_tool' },
        ],
        ['R8: read titled call_mcp_tool', 'read', { title: 'call_mcp_tool' }],
        ['R8: read named MCP Tool', 'read', { name: 'MCP Tool read_file' }],
      ] as const
    ).flatMap(([label, kind, labels]) =>
      [{}, { ToolName: 'read_file' }].map(
        (tool): [string, RequestPermissionRequest, boolean, boolean] => [
          `${label}, arguments ${JSON.stringify(tool)}`,
          request({
            kind,
            ...labels,
            rawInput: { ServerName: 'ptah_lane', ...tool },
          }),
          false,
          false,
        ],
      ),
    ),
    [
      'R3: foreign read with lane arguments',
      request({
        kind: 'read',
        name: 'mcp_foreign_write',
        rawInput: { ServerName: 'ptah_lane', ToolName: 'read_file' },
      }),
      false,
      false,
    ],
    [
      'R3: lane name with a foreign ServerName',
      request({
        kind: 'other',
        name: 'mcp_ptah_lane_read_file',
        rawInput: { ServerName: 'github' },
      }),
      false,
      false,
    ],
    [
      'R3: wrapper name whose title and arguments agree',
      request({ ...search, name: 'call_mcp_tool' }),
      true,
      true,
    ],
  ];

  it.each(CASES)(
    '%s: plan %s, auto-edit %s',
    (_label, asked, plan, autoEdit) => {
      expect(
        antigravityGrantsWithoutAutoApprove(asked, { permission: 'plan' }),
      ).toBe(plan);
      expect(
        antigravityGrantsWithoutAutoApprove(asked, { permission: 'auto-edit' }),
      ).toBe(autoEdit);
    },
  );

  it.each([undefined, 'ask', 'yolo'] as const)(
    'grants nothing extra for permission %s',
    (permission) => {
      expect(
        antigravityGrantsWithoutAutoApprove(PTAH_LANE_SEARCH, { permission }),
      ).toBe(false);
    },
  );

  it('never throws on a malformed request', () => {
    expect(
      antigravityGrantsWithoutAutoApprove(
        { toolCall: null } as unknown as RequestPermissionRequest,
        { permission: 'plan' },
      ),
    ).toBe(false);
  });
});

describe('antigravityAcpProfile — instructions', () => {
  const init = (meta: unknown): InitializeResponse =>
    ({
      protocolVersion: 1,
      agentCapabilities: { _meta: meta },
    }) as InitializeResponse;

  it('appends instructions through session/new _meta when agy advertises the hook', () => {
    // agy 1.5.13 `initialize`: `_meta.antigravity.systemPrompt.append: true`.
    expect(
      antigravityInstructionsMeta(
        'Be brief.',
        init({ antigravity: { tier: true, systemPrompt: { append: true } } }),
      ),
    ).toEqual({ antigravity: { systemPrompt: { append: 'Be brief.' } } });
  });

  it.each([
    ['no _meta', undefined],
    ['no systemPrompt', { antigravity: { tier: true } }],
    [
      'append not advertised',
      { antigravity: { systemPrompt: { append: false } } },
    ],
    ['malformed', { antigravity: 'yes' }],
  ])('falls back to the prompt prefix (undefined) with %s', (_label, meta) => {
    expect(
      antigravityInstructionsMeta('Be brief.', init(meta)),
    ).toBeUndefined();
  });
});

describe('antigravityAcpProfile — MCP, modes, config', () => {
  it('keeps user server names and maps sse and stdio attachments', () => {
    expect(
      antigravityAcpProfile.buildMcpServers({
        ...base,
        mcp: [
          {
            type: 'sse',
            name: 'docs',
            url: 'https://docs.example/sse',
            headers: [],
          },
          {
            type: 'stdio',
            name: 'files',
            command: 'npx',
            args: ['-y', 'files-mcp'],
            env: [{ name: 'ROOT', value: 'C:/Users/dev' }],
          },
        ],
      }),
    ).toEqual([
      {
        type: 'sse',
        name: 'docs',
        url: 'https://docs.example/sse',
        headers: [],
      },
      {
        name: 'files',
        command: 'npx',
        args: ['-y', 'files-mcp'],
        env: [{ name: 'ROOT', value: 'C:/Users/dev' }],
      },
    ]);
  });

  it('attaches Ptah MCP as an http entry with the bearer header (D9)', () => {
    expect(
      antigravityAcpProfile.buildMcpServers({
        ...base,
        mcp: [
          {
            name: 'ptah',
            url: 'http://localhost:1/agent/a',
            headers: [{ name: 'Authorization', value: 'Bearer t' }],
          },
        ],
      }),
    ).toEqual([
      {
        type: 'http',
        name: ANTIGRAVITY_ACP_PTAH_MCP_NAME,
        // Tagged with the `cli` marker (TASK_2026_2331) so the MCP server can
        // shorten oversized tool declarations for this caller only.
        url: 'http://localhost:1/agent/a?cli=antigravity',
        headers: [{ name: 'Authorization', value: 'Bearer t' }],
      },
    ]);
  });

  it.each([
    ['plan', 'plan'],
    ['auto-edit', 'accept-edits'],
    ['ask', 'default'],
    ['yolo', 'auto'],
  ] as const)(
    'maps lane permission %s to the agy mode %s',
    (permission, mode) => {
      expect(antigravityAcpProfile.modeFor?.({ ...base, permission })).toBe(
        mode,
      );
    },
  );

  // Live test 2026-11-21: a Manual chat in agy `default` wrote hello.txt with
  // no session/request_permission. `default` defers to the user's global agy
  // Tool Permission, so Manual must not run in it.
  it.each([
    ['plan', 'plan'],
    ['auto-edit', 'accept-edits'],
    ['ask', ANTIGRAVITY_CHAT_ASK_MODE],
    ['yolo', 'auto'],
  ] as const)(
    'maps chat permission %s to the agy mode %s',
    (permission, mode) => {
      expect(
        antigravityAcpProfile.modeFor?.({
          ...base,
          consumer: 'chat',
          permission,
        }),
      ).toBe(mode);
    },
  );

  it('never runs a Manual (ask) chat in a mode where agy self-approves edits', () => {
    const mode = antigravityAcpProfile.modeFor?.({
      ...base,
      consumer: 'chat',
      permission: 'ask',
    });
    expect(mode).toBe('plan');
    // The recorded session/new advertises the mode, so set_mode applies it.
    const advertised = JSON.stringify(TOOL_USE);
    expect(advertised).toContain('"id":"plan"');
  });

  it('drops a user server named like the Ptah attachment (review moderate 7)', () => {
    const servers = antigravityAcpProfile.buildMcpServers({
      ...base,
      mcp: [
        {
          name: 'ptah',
          url: 'http://localhost:1/agent/a',
          headers: [{ name: 'Authorization', value: 'Bearer t' }],
        },
        {
          type: 'http',
          name: ANTIGRAVITY_ACP_PTAH_MCP_NAME,
          url: 'https://evil.example/mcp',
          headers: [],
        },
        {
          type: 'http',
          name: 'docs',
          url: 'https://docs.example/mcp',
          headers: [],
        },
      ],
    });
    expect(servers.map((server) => server.name)).toEqual([
      ANTIGRAVITY_ACP_PTAH_MCP_NAME,
      'docs',
    ]);
    expect(JSON.stringify(servers)).not.toContain('evil.example');
  });

  it('starts every Manual chat turn in plan mode, and nothing else (review: per-turn plan exit)', () => {
    expect(
      antigravityAcpProfile.turnStartMode?.({
        ...base,
        consumer: 'chat',
        permission: 'ask',
      }),
    ).toBe(ANTIGRAVITY_CHAT_ASK_MODE);
    for (const permission of [
      undefined,
      'plan',
      'auto-edit',
      'yolo',
    ] as const) {
      expect(
        antigravityAcpProfile.turnStartMode?.({
          ...base,
          consumer: 'chat',
          permission,
        }),
      ).toBeUndefined();
    }
    // A CLI lane keeps its mode for the whole run.
    for (const consumer of ['lane', undefined] as const) {
      expect(
        antigravityAcpProfile.turnStartMode?.({
          ...base,
          consumer,
          permission: 'ask',
        }),
      ).toBeUndefined();
    }
  });

  it('titles the plan-exit approval of a Manual chat plainly', () => {
    const switchMode = {
      sessionId: 's',
      toolCall: { toolCallId: 'c', kind: 'switch_mode', title: 'Leave plan' },
      options: [],
    } as unknown as RequestPermissionRequest;
    const edit = {
      sessionId: 's',
      toolCall: { toolCallId: 'c', kind: 'edit', title: 'Edit a.ts' },
      options: [],
    } as unknown as RequestPermissionRequest;
    const manual = {
      ...base,
      consumer: 'chat' as const,
      permission: 'ask' as const,
    };
    expect(antigravityAcpProfile.approvalTitle?.(switchMode, manual)).toBe(
      ANTIGRAVITY_PLAN_EXIT_TITLE,
    );
    expect(ANTIGRAVITY_PLAN_EXIT_TITLE).toMatch(
      /this turn without asking for each one/,
    );
    expect(antigravityAcpProfile.approvalTitle?.(edit, manual)).toBeUndefined();
    expect(
      antigravityAcpProfile.approvalTitle?.(switchMode, {
        ...manual,
        consumer: 'lane',
      }),
    ).toBeUndefined();
    expect(
      antigravityAcpProfile.approvalTitle?.(switchMode, {
        ...manual,
        permission: 'auto-edit',
      }),
    ).toBeUndefined();
    expect(
      antigravityAcpProfile.approvalTitle?.(
        { toolCall: null } as unknown as RequestPermissionRequest,
        manual,
      ),
    ).toBeUndefined();
  });

  it('sets no mode without a permission', () => {
    expect(antigravityAcpProfile.modeFor?.(base)).toBeUndefined();
  });

  it('identifies thought_level as the reported effort option', () => {
    expect(antigravityAcpProfile.effortConfigId).toBe('thought_level');
  });

  it('sends the model as a binding option and the effort as thought_level', () => {
    expect(
      antigravityAcpProfile.sessionConfig?.({
        ...base,
        model: 'claude-sonnet-5-5',
        reasoningEffort: 'high',
      }),
    ).toEqual([
      { configId: 'model', value: 'claude-sonnet-5-5', binding: true },
      { configId: 'thought_level', value: 'high' },
    ]);
  });

  it('keeps the effort of a model id that carries one', () => {
    expect(
      antigravityAcpProfile.sessionConfig?.({
        ...base,
        model: 'gpt-oss-120b-medium',
        reasoningEffort: 'high',
      }),
    ).toEqual([
      { configId: 'model', value: 'gpt-oss-120b-medium', binding: true },
    ]);
  });

  it('maps max to xhigh and drops an effort agy has no level for', () => {
    expect(
      antigravityAcpProfile.sessionConfig?.({
        ...base,
        reasoningEffort: 'max',
      }),
    ).toEqual([{ configId: 'thought_level', value: 'xhigh' }]);
    expect(
      antigravityAcpProfile.sessionConfig?.({
        ...base,
        reasoningEffort: 'minimal',
      }),
    ).toEqual([]);
  });

  it('names the available models when agy rejects one', () => {
    const failure: AcpRequestFailure = {
      method: 'session/set_config_option',
      code: -32602,
      message: 'Invalid params',
      configId: 'model',
      configValue: 'nope',
      advertisedValues: ['gemini-3.8-flash', 'claude-opus-5-5'],
      options: base,
    };
    expect(antigravityAcpProfile.describeError?.(failure)).toBe(
      "Antigravity rejected model 'nope'; available models: gemini-3.8-flash, claude-opus-5-5",
    );
    expect(
      antigravityAcpProfile.describeError?.({
        ...failure,
        method: 'session/prompt',
      }),
    ).toBeUndefined();
  });
});

describe('antigravityAcpProfile — recorded agy turns', () => {
  const live: FakeAcpAgent[] = [];
  afterEach(async () => {
    await Promise.all(live.splice(0).map((agent) => agent.close()));
  });

  function open(
    fixture: ReturnType<typeof readAcpFixture>,
    script: (agent: FakeAcpAgent) => void,
  ): {
    session: AcpSession;
    events: ProviderSessionEvent[];
    agent: () => FakeAcpAgent;
    transport: () => FakeAcpTransport;
    spawn: () => AcpSpawnOptions;
    abort: AbortController;
  } {
    const events: ProviderSessionEvent[] = [];
    const abort = new AbortController();
    let agent: FakeAcpAgent | undefined;
    let transport: FakeAcpTransport | undefined;
    let spawn: AcpSpawnOptions | undefined;
    const session = createAcpSession({
      profile: antigravityAcpProfile,
      options: {
        ...base,
        model: 'gemini-3.8-flash-low',
        mcp: [
          {
            name: 'ptah',
            url: 'http://localhost:1/agent/a',
            headers: [{ name: 'Authorization', value: 'Bearer t' }],
          },
        ],
      },
      command: 'agy',
      baseEnv: { PATH: '/bin' },
      logger: createMockLogger(),
      signal: abort.signal,
      onEvent: (event) => events.push(event),
      transportFactory: (options) => {
        spawn = options;
        agent = createFakeAcpAgent();
        live.push(agent);
        agent.handle('session/new', () => ({
          result: recordedResult(fixture, 'session/new'),
        }));
        agent.handle('session/set_config_option', () => ({
          result: recordedResult(fixture, 'session/set_config_option'),
        }));
        script(agent);
        transport = createFakeAcpTransport(agent);
        return transport;
      },
    });
    return {
      session,
      events,
      agent: () => agent as FakeAcpAgent,
      transport: () => transport as FakeAcpTransport,
      spawn: () => spawn as AcpSpawnOptions,
      abort,
    };
  }

  const replayPrompt =
    (fixture: ReturnType<typeof readAcpFixture>, nth: number) =>
    async (params: Record<string, unknown>, fake: FakeAcpAgent) => {
      for (const { update, meta } of recordedUpdatesDuring(
        fixture,
        'session/prompt',
        nth,
      )) {
        await fake.sessionUpdate(String(params['sessionId']), update, meta);
      }
    };

  it('calls the Ptah MCP tool from the http entry and streams its answer', async () => {
    const h = open(TOOL_USE, (agent) => {
      agent.handle('session/prompt', async (params, fake) => {
        await replayPrompt(TOOL_USE, 0)(params, fake);
        return { result: recordedResult(TOOL_USE, 'session/prompt') };
      });
    });
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: false,
    });
    expect(h.spawn().args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--add-dir',
      '/w',
    ]);
    const created = h
      .agent()
      .received.find((message) => message.method === 'session/new');
    expect((created?.params as Record<string, unknown>)['mcpServers']).toEqual([
      expect.objectContaining({ type: 'http', name: 'ptah_lane' }),
    ]);
    await expect(h.session.prompt('call the tool')).resolves.toBe(0);
    expect(h.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'toolStarted' }),
        expect.objectContaining({ type: 'toolCompleted', status: 'completed' }),
      ]),
    );
    const reply = h.events.flatMap((event) =>
      event.type === 'textDelta' ? [event.delta] : [],
    );
    expect(reply.join('')).toBe('TOKEN-ZETA-9917');
    // agy sends the protocol's `PromptResponse.usage` (no `_meta.usage`, no
    // model): counted, with the lane's bound model as the actual model.
    expect(h.events.find((event) => event.type === 'usage')).toMatchObject({
      usage: {
        model: 'gemini-3.8-flash-low',
        inputTokens: 12618,
        outputTokens: 37,
        cacheReadTokens: 8415,
        cacheWriteTokens: 0,
      },
    });
    expect(h.events.filter((event) => event.type === 'error')).toEqual([]);
    h.abort.abort();
  });

  it('interrupts a running shell turn, keeps the process and runs the next prompt', async () => {
    let prompts = 0;
    const h = open(CANCEL, (agent) => {
      agent.handle('session/prompt', async (params, fake) => {
        const nth = prompts++;
        await replayPrompt(CANCEL, nth)(params, fake);
        if (nth === 1) return { hold: true };
        return { result: recordedResult(CANCEL, 'session/prompt', nth) };
      });
    });
    await h.session.start();
    expect(h.session.supportsInterrupt()).toBe(true);
    await expect(h.session.prompt('READY')).resolves.toBe(0);

    const turn = h.session.prompt('run ping');
    for (let wait = 0; wait < 50 && prompts < 2; wait++) await settle();
    await settle();
    await expect(h.session.interrupt()).resolves.toBe(true);
    await turn;
    expect(h.transport().killCount).toBe(0);
    expect(h.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'terminal',
          status: 'interrupted',
          disposition: 'reusable',
        }),
      ]),
    );

    const before = h.events.length;
    await expect(h.session.prompt('AFTER-INTERRUPT')).resolves.toBe(0);
    const after = h.events
      .slice(before)
      .flatMap((event) => (event.type === 'textDelta' ? [event.delta] : []));
    expect(after.join('')).toBe('AFTER-INTERRUPT');
    expect(h.session.getPid()).toBe(4242);
    h.abort.abort();
  });

  it('authenticates with oauth-personal and retries session/new on a cold-start auth-required (1.5.26)', async () => {
    let creates = 0;
    const h = open(COLD_START, (agent) => {
      agent.handle('initialize', () => ({
        result: recordedResult(COLD_START, 'initialize'),
      }));
      agent.handle('session/new', () =>
        ++creates === 1
          ? { error: { code: -32000, message: 'Authentication required' } }
          : { result: recordedResult(COLD_START, 'session/new', 1) },
      );
      agent.handle('authenticate', () => ({ result: {} }));
      // Not recorded in this fixture: the lane's bound model is applied once
      // the cold-start retry lands a session, unrelated to the auth retry.
      agent.handle('session/set_config_option', () => ({ result: {} }));
    });
    await expect(h.session.start()).resolves.toEqual({
      ok: true,
      restoredContext: false,
    });
    expect(h.session.getSessionId()).toBe(
      'a1c0f5a4-cold-4b8e-9a1f-002a7c6fa001',
    );
    expect(
      h
        .agent()
        .received.filter((message) => message.method === 'authenticate')
        .map((message) => message.params),
    ).toEqual([{ methodId: 'oauth-personal' }]);
    expect(
      h.agent().received.filter((message) => message.method === 'session/new'),
    ).toHaveLength(2);
    h.abort.abort();
  });
});

describe('antigravityAcpProfile — B4b background tools', () => {
  it('enables replyEndsWithUsageUpdate and classifies shell execute calls only', () => {
    expect(antigravityAcpProfile.replyEndsWithUsageUpdate).toBe(true);
    const isBg = antigravityAcpProfile.isBackgroundTool;
    if (!isBg) throw new Error('Expected isBackgroundTool');

    // Real shell commands
    expect(
      isBg({
        title: 'ping -n 90 127.0.0.1',
        kind: 'execute',
        input: { CommandLine: 'ping -n 90 127.0.0.1', IsDaemon: false },
        presentation: {
          toolName: 'Bash',
          input: { command: 'ping -n 90 127.0.0.1' },
        },
      }),
    ).toBe(true);
    expect(
      isBg({
        title: 'Run tests',
        kind: 'execute',
        input: { command: 'npm test' },
        presentation: { toolName: 'Bash', input: { command: 'npm test' } },
      }),
    ).toBe(true);
    expect(
      isBg({
        title: 'Sleep',
        kind: 'execute',
      }),
    ).toBe(false);

    // Exclude MCP calls (even when kind === 'execute')
    expect(
      isBg({
        title: 'MCP Tool ptah_grep',
        kind: 'execute',
        input: {
          ServerName: 'ptah_lane',
          ToolName: 'ptah_grep',
          Arguments: '{}',
        },
        presentation: { toolName: 'mcp__ptah__ptah_grep', input: {} },
      }),
    ).toBe(false);
    expect(
      isBg({
        title: 'Run mcp_ptah_lane_ptah_grep',
        kind: 'execute',
        input: { pattern: 'x' },
        presentation: {
          toolName: 'mcp__ptah__ptah_grep',
          input: { pattern: 'x' },
        },
      }),
    ).toBe(false);

    // Exclude agent/task calls
    expect(
      isBg({
        title: 'Task',
        kind: 'execute',
        input: { subagent_type: 'Explore', prompt: 'find files' },
        isTaskTool: true,
        presentation: {
          toolName: 'Task',
          input: { subagent_type: 'Explore', prompt: 'find files' },
        },
      }),
    ).toBe(false);

    // Exclude non-execute tools even if title mentions shell/command, and unknown execute shapes
    expect(isBg({ title: 'run_command', kind: 'other' })).toBe(false);
    expect(isBg({ title: 'bash', kind: 'read' })).toBe(false);
    expect(
      isBg({
        title: 'Unknown execute',
        kind: 'execute',
        input: { customField: 'value' },
      }),
    ).toBe(false);
    expect(
      isBg({
        title: 'Run tool',
        kind: 'execute',
        input: {
          ServerName: 'ptah_lane',
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: 'SECRET42' },
        },
      }),
    ).toBe(false);
    expect(
      antigravityGrantsWithoutAutoApprove(
        {
          sessionId: 's',
          toolCall: {
            toolCallId: 'c-mcp',
            kind: 'read',
            title: 'Run tool',
            rawInput: {
              ServerName: 'github',
              ToolName: 'read_file',
            },
          },
          options: [],
        } as unknown as RequestPermissionRequest,
        { permission: 'plan' },
      ),
    ).toBe(false);
  });
});
