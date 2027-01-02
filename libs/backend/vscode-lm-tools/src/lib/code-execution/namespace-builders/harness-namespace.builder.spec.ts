import 'reflect-metadata';
/**
 * Specs for buildHarnessNamespace.
 *
 * ptah.harness.* exposes six MCP-accessible methods used by the harness
 * builder agent. Tests cover:
 *   - shape
 *   - searchSkills — query filter across skillId/displayName/description and
 *     isDisabled flag propagation
 *   - createSkill — name sanitization, existing-skill guard, YAML frontmatter
 *     assembly, allowedTools serialization, return value
 *   - searchMcpRegistry — delegation with default limit
 *   - listInstalledMcpServers — reads .vscode/mcp.json and .mcp.json with
 *     tolerance for IO errors, plus the installer's Ptah install intents
 *   - installMcpServer — target/key defaulting, zod config validation, missing
 *     installer degradation, per-target failure warnings
 *   - proposeConfig — zod validation before broadcast
 */

// ---------------------------------------------------------------------------
// Module mocks — must be declared before importing the SUT
// ---------------------------------------------------------------------------

// The builder imports the desktop approval guard from vscode-core, whose
// barrel loads tsyringe.
import 'reflect-metadata';

jest.mock('fs', () => ({ existsSync: jest.fn() }));
jest.mock('fs/promises', () => ({
  mkdir: jest.fn(),
  writeFile: jest.fn(),
  readFile: jest.fn(),
  readdir: jest.fn(),
  stat: jest.fn(),
  rename: jest.fn(),
  unlink: jest.fn(),
  realpath: jest.fn(),
}));
jest.mock('os', () => ({ homedir: jest.fn(() => 'D:/home') }));

const { existsSync } = require('fs') as { existsSync: jest.Mock };

const fsp = require('fs/promises') as {
  mkdir: jest.Mock;
  writeFile: jest.Mock;
  readFile: jest.Mock;
  readdir: jest.Mock;
  stat: jest.Mock;
  rename: jest.Mock;
  unlink: jest.Mock;
  realpath: jest.Mock;
};

import * as path from 'path';
import {
  buildHarnessNamespace,
  resolveEffectivePluginPaths,
  type HarnessNamespaceDependencies,
  type HarnessSkillsDirectory,
  type HarnessMcpInstaller,
} from './harness-namespace.builder';
import {
  CAPABILITY_POLICY_UNKNOWN_ERROR_NAME,
  type HarnessProposal,
  type SkillShEntry,
} from '@ptah-extension/shared';
import { desktopApprovalGuard } from '@ptah-extension/vscode-core';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type DiscoveredSkill = {
  skillId: string;
  descriptorId: string;
  invocationName: string;
  displayName: string;
  description: string;
  pluginId: string;
  sourceId: string;
  invocability: 'invocable' | 'not-invocable' | 'unknown';
};

interface PluginLoaderMock {
  getEffectivePluginConfig: jest.Mock;
  discoverSkillsForPlugins: jest.Mock;
}

/** The error agent-sdk's loader throws on an unreadable policy, by name. */
function policyUnknownError(): Error {
  const error = new Error(
    "Ptah couldn't read the capability policy: ~/.ptah/capabilities.json (EACCES)",
  );
  error.name = CAPABILITY_POLICY_UNKNOWN_ERROR_NAME;
  return error;
}

interface McpRegistryMock {
  listServers: jest.Mock;
}

interface SkillsDirectoryMock extends HarnessSkillsDirectory {
  search: jest.Mock;
  searchPage?: jest.Mock;
}

interface McpInstallerMock extends HarnessMcpInstaller {
  install: jest.Mock;
}

function makeDeps(
  overrides: {
    skills?: DiscoveredSkill[];
    disabled?: string[];
    servers?: { servers: Array<{ name: string }>; next_cursor?: string };
    workspaceRoot?: string;
    /** Session root for the policy read; pass `undefined` explicitly for "none". */
    policyWorkspaceRoot?: string;
    skillsDirectory?: SkillsDirectoryMock;
    mcpInstaller?: McpInstallerMock;
    sessionId?: string;
    saveProposal?: jest.Mock;
    getProposingTurnStartedAt?: jest.Mock;
  } = {},
): {
  deps: HarnessNamespaceDependencies;
  pluginLoader: PluginLoaderMock;
  mcpRegistry: McpRegistryMock;
  skillsDirectory?: SkillsDirectoryMock;
  mcpInstaller?: McpInstallerMock;
  broadcast: jest.Mock;
  saveProposal: jest.Mock;
  getProposingTurnStartedAt: jest.Mock;
  logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock };
} {
  const skills = overrides.skills ?? [];
  const disabled = overrides.disabled ?? [];
  const servers = overrides.servers ?? { servers: [] };

  const pluginLoader: PluginLoaderMock = {
    getEffectivePluginConfig: jest.fn().mockResolvedValue({
      config: { enabledPluginIds: [], disabledSkillIds: disabled },
      fingerprint: 'fp',
      overlayPluginPaths: ['/p/one'],
    }),
    discoverSkillsForPlugins: jest.fn().mockReturnValue(skills),
  };
  const mcpRegistry: McpRegistryMock = {
    listServers: jest.fn().mockResolvedValue(servers),
  };
  const broadcast = jest.fn();
  const getProposingTurnStartedAt =
    overrides.getProposingTurnStartedAt ??
    jest.fn().mockReturnValue({ release: jest.fn() });
  const saveProposal =
    overrides.saveProposal ??
    jest.fn(
      async (sessionId: string, configUpdates, isConfigComplete) =>
        ({
          version: 1,
          workspaceRoot: 'D:/ws',
          sessionId: sessionId.trim(),
          configUpdates,
          isConfigComplete,
          updatedAt: '2026-10-13T00:00:00Z',
          revisions: [
            {
              id: 'revision-1',
              configUpdates,
              isConfigComplete,
              updatedAt: '2026-10-13T00:00:00Z',
            },
          ],
        }) satisfies HarnessProposal,
    );
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const deps: HarnessNamespaceDependencies = {
    pluginLoader,
    mcpRegistry,
    skillsDirectory: overrides.skillsDirectory,
    mcpInstaller: overrides.mcpInstaller,
    getWorkspaceRoot: () =>
      overrides.workspaceRoot === undefined ? 'D:/ws' : overrides.workspaceRoot,
    getPolicyWorkspaceRoot: () =>
      'policyWorkspaceRoot' in overrides
        ? overrides.policyWorkspaceRoot
        : 'D:/ws',
    broadcast,
    getCallerSdkSessionId: () => overrides.sessionId ?? 'sdk-1',
    getProposingTurnStartedAt,
    saveProposal,
    logger,
  };
  return {
    deps,
    pluginLoader,
    mcpRegistry,
    skillsDirectory: overrides.skillsDirectory,
    mcpInstaller: overrides.mcpInstaller,
    broadcast,
    saveProposal,
    getProposingTurnStartedAt,
    logger,
  };
}

function makeInstaller(
  results: Array<{
    target: string;
    success: boolean;
    configPath: string;
    deferred?: boolean;
    code?: string;
    error?: string;
  }> = [
    { target: 'claude', success: true, configPath: 'D:/ws/.mcp.json' },
    { target: 'vscode', success: true, configPath: 'D:/ws/.vscode/mcp.json' },
  ],
): McpInstallerMock {
  return { install: jest.fn().mockResolvedValue(results) };
}

function makeSkillShEntry(
  over: Partial<SkillShEntry> & { skillId: string },
): SkillShEntry {
  return {
    source: over.source ?? 'owner/repo',
    skillId: over.skillId,
    name: over.name ?? over.skillId,
    description: over.description ?? '',
    installs: over.installs ?? 0,
    isInstalled: over.isInstalled ?? false,
  };
}

function enoent(): NodeJS.ErrnoException {
  const err = new Error('ENOENT') as NodeJS.ErrnoException;
  err.code = 'ENOENT';
  return err;
}

beforeEach(() => {
  existsSync.mockReset();
  fsp.mkdir.mockReset().mockResolvedValue(undefined);
  fsp.writeFile.mockReset().mockResolvedValue(undefined);
  fsp.readFile.mockReset();
  fsp.readdir.mockReset().mockRejectedValue(enoent());
  fsp.stat.mockReset().mockResolvedValue({ isDirectory: () => true } as never);
  fsp.rename.mockReset().mockResolvedValue(undefined);
  fsp.unlink.mockReset().mockResolvedValue(undefined);
  fsp.realpath.mockReset().mockImplementation(async (p: string) => p);
});

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

/**
 * No folder open, as the real host reports it: `getWorkspaceRoot()` falls
 * back to the home directory and only the policy root says "none". A scope
 * decision that read the former would treat home as a workspace (#84).
 */
const NO_FOLDER_OPEN = {
  workspaceRoot: 'D:/home',
  policyWorkspaceRoot: undefined,
} as const;

describe('buildHarnessNamespace — shape', () => {
  it('exposes searchSkills/createSkill/searchMcpRegistry/listInstalledMcpServers/installMcpServer/proposeConfig', () => {
    const { deps } = makeDeps();
    const ns = buildHarnessNamespace(deps);
    expect(typeof ns.searchSkills).toBe('function');
    expect(typeof ns.createSkill).toBe('function');
    expect(typeof ns.searchMcpRegistry).toBe('function');
    expect(typeof ns.listInstalledMcpServers).toBe('function');
    expect(typeof ns.installMcpServer).toBe('function');
    expect(typeof ns.proposeConfig).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// Desktop grant
// ---------------------------------------------------------------------------

describe('buildHarnessNamespace — while an agent controls the desktop', () => {
  let active = true;
  let release: () => void;
  beforeEach(() => {
    active = true;
    release = desktopApprovalGuard.bindGrantActivity(() => active);
  });
  afterEach(() => release());

  it('refuses createSkill, installMcpServer and proposeConfig before any service runs', async () => {
    const mcpInstaller = makeInstaller();
    const { deps, saveProposal, broadcast } = makeDeps({ mcpInstaller });
    const ns = buildHarnessNamespace(deps);
    const refused = expect.objectContaining({
      errorCode: 'DESKTOP_GRANT_ACTIVE',
      message: expect.stringContaining('An agent controls the desktop'),
    });

    await expect(ns.createSkill('my-skill', 'd', 'body')).rejects.toEqual(
      refused,
    );
    await expect(
      ns.installMcpServer('io.github.owner/server', {
        type: 'stdio',
        command: 'npx',
      }),
    ).rejects.toEqual(refused);
    await expect(ns.proposeConfig({ name: 'X' })).rejects.toEqual(refused);

    expect(fsp.writeFile).not.toHaveBeenCalled();
    expect(fsp.mkdir).not.toHaveBeenCalled();
    expect(mcpInstaller.install).not.toHaveBeenCalled();
    expect(saveProposal).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('works as before when no grant is active', async () => {
    active = false;
    const { deps, saveProposal } = makeDeps();
    await expect(
      buildHarnessNamespace(deps).proposeConfig({ name: 'X' }),
    ).resolves.toEqual(expect.any(String));
    expect(saveProposal).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// installMcpServer
// ---------------------------------------------------------------------------

describe('buildHarnessNamespace — installMcpServer', () => {
  const stdio = {
    type: 'stdio' as const,
    command: 'npx',
    args: ['-y', 'server-github'],
  };

  it('defaults to claude+vscode targets and derives the server key from the registry name', async () => {
    const mcpInstaller = makeInstaller();
    const { deps } = makeDeps({ mcpInstaller });

    const out = await buildHarnessNamespace(deps).installMcpServer(
      'io.github.owner/Server-Name',
      stdio,
    );

    expect(mcpInstaller.install).toHaveBeenCalledWith(
      'io.github.owner/Server-Name',
      'server-name',
      stdio,
      ['claude', 'vscode'],
      'D:/ws',
      'workspace',
    );
    expect(out.scope).toBe('workspace');
    expect(out.serverKey).toBe('server-name');
    expect(out.targets).toEqual(['claude', 'vscode']);
    expect(out.recordedTargets).toEqual(['claude', 'vscode']);
    expect(out).not.toHaveProperty('installedPaths');
    expect(out.warnings).toEqual([]);
  });

  it('honours an explicit serverKey and target list', async () => {
    const mcpInstaller = makeInstaller([
      { target: 'cursor', success: true, configPath: 'D:/ws/.cursor/mcp.json' },
    ]);
    const { deps } = makeDeps({ mcpInstaller });

    const out = await buildHarnessNamespace(deps).installMcpServer(
      'io.github.owner/server',
      { type: 'http', url: 'https://example.com/mcp' },
      'GitHub',
      ['cursor'],
    );

    expect(mcpInstaller.install).toHaveBeenCalledWith(
      'io.github.owner/server',
      'github',
      { type: 'http', url: 'https://example.com/mcp' },
      ['cursor'],
      'D:/ws',
      'workspace',
    );
    expect(out.targets).toEqual(['cursor']);
  });

  it('reports failed targets as warnings without throwing', async () => {
    const mcpInstaller = makeInstaller([
      { target: 'claude', success: true, configPath: 'D:/ws/.mcp.json' },
      {
        target: 'vscode',
        success: false,
        configPath: '',
        error: 'permission denied',
      },
    ]);
    const { deps } = makeDeps({ mcpInstaller });

    const out = await buildHarnessNamespace(deps).installMcpServer(
      'owner/srv',
      stdio,
    );

    expect(out.recordedTargets).toEqual(['claude']);
    expect(out.warnings).toEqual([
      'Failed to install "owner/srv" to vscode: permission denied',
    ]);
  });

  it('names each recorded target once', async () => {
    const mcpInstaller = makeInstaller([
      { target: 'claude', success: true, configPath: 'D:/ws/.mcp.json' },
      { target: 'cursor', success: true, configPath: 'D:/ws/.mcp.json' },
    ]);
    const { deps } = makeDeps({ mcpInstaller });

    const out = await buildHarnessNamespace(deps).installMcpServer(
      'owner/srv',
      stdio,
      undefined,
      ['claude', 'cursor'],
    );

    expect(out.recordedTargets).toEqual(['claude', 'cursor']);
  });

  it('degrades with a clear error when no installer is wired', async () => {
    const { deps } = makeDeps();
    await expect(
      buildHarnessNamespace(deps).installMcpServer('owner/srv', stdio),
    ).rejects.toThrow(/no MCP installer is wired/);
  });

  it('rejects an empty serverName', async () => {
    const mcpInstaller = makeInstaller();
    const { deps } = makeDeps({ mcpInstaller });
    await expect(
      buildHarnessNamespace(deps).installMcpServer('   ', stdio),
    ).rejects.toThrow(/Invalid serverName/);
    expect(mcpInstaller.install).not.toHaveBeenCalled();
  });

  it('rejects a transport config that fails zod validation', async () => {
    const mcpInstaller = makeInstaller();
    const { deps } = makeDeps({ mcpInstaller });
    await expect(
      buildHarnessNamespace(deps).installMcpServer('owner/srv', {
        type: 'stdio',
      } as never),
    ).rejects.toThrow(/Invalid config/);
    await expect(
      buildHarnessNamespace(deps).installMcpServer('owner/srv', {
        type: 'ftp',
        url: 'ftp://x',
      } as never),
    ).rejects.toThrow(/Invalid config/);
    expect(mcpInstaller.install).not.toHaveBeenCalled();
  });

  it('rejects an unknown or empty target list', async () => {
    const mcpInstaller = makeInstaller();
    const { deps } = makeDeps({ mcpInstaller });
    await expect(
      buildHarnessNamespace(deps).installMcpServer('owner/srv', stdio, 'srv', [
        'zed',
      ] as never),
    ).rejects.toThrow(/Invalid targets/);
    await expect(
      buildHarnessNamespace(deps).installMcpServer(
        'owner/srv',
        stdio,
        'srv',
        [],
      ),
    ).rejects.toThrow(/Invalid targets/);
    expect(mcpInstaller.install).not.toHaveBeenCalled();
  });

  it('refuses a default (workspace) install when no folder is open and names the user scope', async () => {
    const mcpInstaller = makeInstaller();
    const { deps } = makeDeps({ mcpInstaller, ...NO_FOLDER_OPEN });
    const attempt = buildHarnessNamespace(deps).installMcpServer(
      'owner/srv',
      stdio,
    );
    await expect(attempt).rejects.toThrow(/No workspace folder is open/);
    await expect(attempt).rejects.toThrow(
      "or pass scope: 'user' to install for every workspace",
    );
    expect(mcpInstaller.install).not.toHaveBeenCalled();
  });

  it.each(['codex', 'copilot', 'antigravity'] as const)(
    'refuses the home target %s in workspace scope before any write',
    async (target) => {
      const mcpInstaller = makeInstaller();
      const { deps } = makeDeps({ mcpInstaller });
      await expect(
        buildHarnessNamespace(deps).installMcpServer(
          'owner/srv',
          stdio,
          undefined,
          ['claude', target],
        ),
      ).rejects.toThrow("Use scope 'user' to install for home-folder CLIs");
      expect(mcpInstaller.install).not.toHaveBeenCalled();
    },
  );

  it('maps explicit user scope to a global install, home targets allowed', async () => {
    const mcpInstaller = makeInstaller([
      {
        target: 'codex',
        success: true,
        configPath: 'D:/home/.codex/config.toml',
      },
    ]);
    const { deps } = makeDeps({ mcpInstaller });

    const out = await buildHarnessNamespace(deps).installMcpServer(
      'owner/srv',
      stdio,
      undefined,
      ['codex'],
      'user',
    );

    expect(mcpInstaller.install).toHaveBeenCalledWith(
      'owner/srv',
      'srv',
      stdio,
      ['codex'],
      'D:/ws',
      'global',
    );
    expect(out.scope).toBe('user');
    expect(out.recordedTargets).toEqual(['codex']);
  });

  it('records an explicit user-scope install with no folder open', async () => {
    const mcpInstaller = makeInstaller([
      {
        target: 'claude',
        success: false,
        configPath: '',
        deferred: true,
        code: 'deferred-no-workspace',
        error: 'Saved for all workspaces.',
      },
    ]);
    const { deps } = makeDeps({ mcpInstaller, ...NO_FOLDER_OPEN });

    const out = await buildHarnessNamespace(deps).installMcpServer(
      'owner/srv',
      stdio,
      undefined,
      ['claude'],
      'user',
    );

    expect(mcpInstaller.install).toHaveBeenCalledWith(
      'owner/srv',
      'srv',
      stdio,
      ['claude'],
      undefined,
      'global',
    );
    // Deferred, not failed: one note, no per-target failure warning.
    expect(out.warnings).toEqual([
      '"owner/srv" was saved for all workspaces. Ptah serves it in every workspace you open.',
    ]);
  });

  it('rejects an unknown scope before any write', async () => {
    const mcpInstaller = makeInstaller();
    const { deps } = makeDeps({ mcpInstaller });
    await expect(
      buildHarnessNamespace(deps).installMcpServer(
        'owner/srv',
        stdio,
        undefined,
        undefined,
        'global' as never,
      ),
    ).rejects.toThrow(/Invalid scope/);
    expect(mcpInstaller.install).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// proposeConfig
// ---------------------------------------------------------------------------

describe('buildHarnessNamespace — proposeConfig', () => {
  it('rejects invalid configUpdates without broadcasting', async () => {
    const { deps, broadcast } = makeDeps();
    const proposal = buildHarnessNamespace(deps).proposeConfig({
      persona: { goals: 'not-an-array' },
    } as never);
    await expect(proposal).rejects.toThrow(/Invalid configUpdates/);
    await expect(proposal).rejects.toMatchObject({
      name: 'HarnessConfigUpdatesError',
    });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('broadcasts validated config updates and returns an ack', async () => {
    const { deps, broadcast } = makeDeps();
    const result = await buildHarnessNamespace(deps).proposeConfig({
      persona: { label: 'Backend Dev', description: 'd', goals: ['ship'] },
    });
    expect(broadcast).toHaveBeenCalledWith(
      'harness:config-proposed',
      expect.objectContaining({
        configUpdates: expect.objectContaining({
          persona: expect.objectContaining({ label: 'Backend Dev' }),
        }),
        isConfigComplete: false,
      }),
    );
    expect(typeof result).toBe('string');
  });

  it('marks the configuration complete when isConfigComplete=true', async () => {
    const { deps, broadcast } = makeDeps();
    const result = await buildHarnessNamespace(deps).proposeConfig(
      { name: 'My Harness' },
      true,
    );
    expect(broadcast).toHaveBeenCalledWith(
      'harness:config-proposed',
      expect.objectContaining({ isConfigComplete: true }),
    );
    expect(result).toMatch(/complete/i);
  });

  it('rejects an unresolved session without saving or broadcasting', async () => {
    const { deps, saveProposal, broadcast, getProposingTurnStartedAt } =
      makeDeps();
    deps.getCallerSdkSessionId = () => undefined;
    const proposal = buildHarnessNamespace(deps).proposeConfig({ name: 'X' });
    await expect(proposal).rejects.toThrow(/no SDK session/);
    await expect(proposal).rejects.toMatchObject({
      name: 'HarnessProposalNoSessionError',
    });
    expect(saveProposal).not.toHaveBeenCalled();
    expect(getProposingTurnStartedAt).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('does not broadcast when persistence fails', async () => {
    const saveProposal = jest.fn().mockRejectedValue(new Error('disk full'));
    const release = jest.fn();
    const getProposingTurnStartedAt = jest.fn().mockReturnValue({
      turnStartedAt: '2026-10-13T00:00:00Z',
      release,
    });
    const { deps, broadcast } = makeDeps({
      saveProposal,
      getProposingTurnStartedAt,
    });
    await expect(
      buildHarnessNamespace(deps).proposeConfig({ name: 'X' }),
    ).rejects.toThrow('disk full');
    expect(broadcast).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('broadcasts only after saving and uses the stored session id', async () => {
    const order: string[] = [];
    const saveProposal = jest.fn(async (_id, update, complete) => {
      order.push('save');
      return {
        version: 1,
        workspaceRoot: 'D:/ws',
        sessionId: 'sdk-1',
        configUpdates: update,
        isConfigComplete: complete,
        updatedAt: 'now',
        revisions: [
          {
            id: 'revision-1',
            configUpdates: update,
            isConfigComplete: complete,
            updatedAt: 'now',
          },
        ],
      } as HarnessProposal;
    });
    const { deps, broadcast } = makeDeps({
      saveProposal,
      sessionId: ' sdk-1 ',
    });
    broadcast.mockImplementation(() => order.push('broadcast'));
    await buildHarnessNamespace(deps).proposeConfig({ name: 'X' });
    expect(saveProposal).toHaveBeenCalledWith(
      ' sdk-1 ',
      { name: 'X' },
      false,
      undefined,
      'D:/ws',
    );
    expect(order).toEqual(['save', 'broadcast']);
    expect(broadcast).toHaveBeenCalledWith(
      'harness:config-proposed',
      expect.objectContaining({ sessionId: 'sdk-1' }),
    );
  });

  it('freezes the invocation turn before an awaited save and broadcasts its saved revision', async () => {
    const order: string[] = [];
    const release = jest.fn(() => order.push('release'));
    let latestTurn = 'T1';
    const getProposingTurnStartedAt = jest.fn(() => {
      order.push('capture');
      return { turnStartedAt: latestTurn, release };
    });
    let finishSave: ((proposal: HarnessProposal) => void) | undefined;
    const saveProposal = jest.fn(
      () =>
        new Promise<HarnessProposal>((resolve) => {
          order.push('save');
          finishSave = resolve;
        }),
    );
    const { deps, broadcast } = makeDeps({
      getProposingTurnStartedAt,
      saveProposal,
    });
    const pending = buildHarnessNamespace(deps).proposeConfig({
      name: 'inbound',
    });
    expect(getProposingTurnStartedAt).toHaveBeenCalledWith('sdk-1', 'D:/ws');
    expect(saveProposal).toHaveBeenCalledWith(
      'sdk-1',
      { name: 'inbound' },
      false,
      'T1',
      'D:/ws',
    );
    expect(order).toEqual(['capture', 'save']);
    latestTurn = 'T3';
    const savedRevision = {
      id: 'saved-T1',
      configUpdates: { name: 'saved' },
      isConfigComplete: false,
      updatedAt: 'write-T1',
      turnStartedAt: 'T1',
    };
    finishSave?.({
      version: 1,
      workspaceRoot: 'D:/ws',
      sessionId: 'sdk-1',
      configUpdates: { name: 'newer-T3' },
      isConfigComplete: true,
      updatedAt: 'write-T1',
      revisions: [
        savedRevision,
        {
          id: 'newer-T3',
          configUpdates: { name: 'newer-T3' },
          isConfigComplete: true,
          updatedAt: 'write-T3',
          turnStartedAt: 'T3',
        },
      ],
    });
    await pending;
    expect(broadcast).toHaveBeenCalledWith('harness:config-proposed', {
      sessionId: 'sdk-1',
      configUpdates: savedRevision.configUpdates,
      isConfigComplete: false,
      revision: savedRevision,
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['capture', 'save', 'release']);
  });

  it('passes absent attribution through an ambiguous invocation', async () => {
    const release = jest.fn();
    const { deps, saveProposal } = makeDeps({
      getProposingTurnStartedAt: jest.fn().mockReturnValue({ release }),
    });
    await buildHarnessNamespace(deps).proposeConfig({ name: 'X' });
    expect(saveProposal).toHaveBeenCalledWith(
      'sdk-1',
      { name: 'X' },
      false,
      undefined,
      'D:/ws',
    );
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('logs once and uses the provider fallback when no caller root resolves', async () => {
    const { deps, saveProposal, logger } = makeDeps({
      policyWorkspaceRoot: undefined,
    });
    const namespace = buildHarnessNamespace(deps);
    await namespace.proposeConfig({ name: 'First' });
    await namespace.proposeConfig({ name: 'Second' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('active workspace'),
    );
    expect(saveProposal).toHaveBeenNthCalledWith(
      1,
      'sdk-1',
      { name: 'First' },
      false,
      undefined,
      undefined,
    );
    expect(saveProposal).toHaveBeenNthCalledWith(
      2,
      'sdk-1',
      { name: 'Second' },
      false,
      undefined,
      undefined,
    );
  });
});

// ---------------------------------------------------------------------------
// searchSkills
// ---------------------------------------------------------------------------

describe('buildHarnessNamespace — searchSkills', () => {
  const sample: DiscoveredSkill[] = [
    {
      skillId: 'lint',
      descriptorId: 'core:lint',
      invocationName: 'lint',
      displayName: 'Linter',
      description: 'runs lint',
      pluginId: 'core',
      sourceId: 'core',
      invocability: 'invocable',
    },
    {
      skillId: 'test',
      descriptorId: 'core:test',
      invocationName: 'test',
      displayName: 'Tester',
      description: 'runs jest tests',
      pluginId: 'core',
      sourceId: 'core',
      invocability: 'invocable',
    },
  ];

  it('returns all skills with isDisabled annotation when query is empty', async () => {
    const { deps } = makeDeps({ skills: sample, disabled: ['lint'] });
    const { skills: out } = await buildHarnessNamespace(deps).searchSkills();
    expect(out).toHaveLength(2);
    expect(out.find((s) => s.skillId === 'lint')?.isDisabled).toBe(true);
    expect(out.find((s) => s.skillId === 'test')?.isDisabled).toBe(false);
    expect(out.find((s) => s.skillId === 'lint')).toMatchObject({
      descriptorId: 'core:lint',
      invocationName: 'lint',
      sourceId: 'core',
      // Disabled by the layered policy, so it is not offered as invocable
      // even though the loader's workspace-only scan stamped it 'invocable'.
      invocability: 'not-invocable',
    });
    expect(out.find((s) => s.skillId === 'test')?.invocability).toBe(
      'invocable',
    );
  });

  it('filters results case-insensitively across id/name/description', async () => {
    const { deps } = makeDeps({ skills: sample });
    const { skills: out } =
      await buildHarnessNamespace(deps).searchSkills('JEST');
    expect(out.map((s) => s.skillId)).toEqual(['test']);
  });

  it('treats whitespace-only query as "all"', async () => {
    const { deps } = makeDeps({ skills: sample });
    const { skills: out } =
      await buildHarnessNamespace(deps).searchSkills('   ');
    expect(out).toHaveLength(2);
  });

  it('tags local skills with source="local"', async () => {
    const { deps } = makeDeps({ skills: sample });
    const { skills: out } = await buildHarnessNamespace(deps).searchSkills();
    expect(out.every((s) => s.source === 'local')).toBe(true);
  });

  it('discovers skills from the effective overlay without rescanning the plugins dir', async () => {
    // The effective overlay already unions enabled bundled plugins with the
    // harness-authored ptah-harness-* dirs, so the namespace must pass it
    // through verbatim rather than re-deriving harness paths from the fs.
    const { deps, pluginLoader } = makeDeps({ skills: sample });
    pluginLoader.getEffectivePluginConfig.mockResolvedValue({
      config: { enabledPluginIds: [], disabledSkillIds: [] },
      fingerprint: 'fp',
      overlayPluginPaths: ['/p/one', '/home/.ptah/plugins/ptah-harness-foo'],
    });

    await buildHarnessNamespace(deps).searchSkills();

    const passedPaths = pluginLoader.discoverSkillsForPlugins.mock
      .calls[0][0] as string[];
    expect(passedPaths).toEqual([
      '/p/one',
      '/home/.ptah/plugins/ptah-harness-foo',
    ]);
    expect(fsp.readdir).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------
  // TASK_2026_560 P9 G3: the layered policy (workspace ?? global ?? default)
  // governs the in-session skill list, read ONCE per call, and an unknown
  // policy lists no local skill while the marketplace half is untouched.
  // ---------------------------------------------------------------------

  it('reads the layered policy once, for the session workspace root', async () => {
    const { deps, pluginLoader } = makeDeps({
      skills: sample,
      workspaceRoot: 'D:/path-root',
      policyWorkspaceRoot: 'D:/session-ws',
    });

    await buildHarnessNamespace(deps).searchSkills();

    expect(pluginLoader.getEffectivePluginConfig).toHaveBeenCalledTimes(1);
    expect(pluginLoader.getEffectivePluginConfig).toHaveBeenCalledWith(
      'D:/session-ws',
    );
  });

  it('reads the ACTIVE workspace policy (undefined root), never the home fallback, when no session workspace resolves', async () => {
    // getWorkspaceRoot() falls back to the home directory, whose storage holds
    // no policy; the policy read must get `undefined` instead, the same root
    // source getPluginPaths uses.
    const { deps, pluginLoader } = makeDeps({
      skills: sample,
      workspaceRoot: 'D:/home',
      policyWorkspaceRoot: undefined,
    });

    await buildHarnessNamespace(deps).searchSkills();

    expect(pluginLoader.getEffectivePluginConfig).toHaveBeenCalledTimes(1);
    expect(pluginLoader.getEffectivePluginConfig).toHaveBeenCalledWith(
      undefined,
    );
    expect(pluginLoader.getEffectivePluginConfig).not.toHaveBeenCalledWith(
      'D:/home',
    );
  });

  it('does not offer a globally-OFF skill as invocable', async () => {
    // The workspace records nothing about 'lint'; the global OFF reaches only
    // the layered config's disabledSkillIds. The loader's own workspace-only
    // scan still stamps it 'invocable'.
    const { deps, pluginLoader } = makeDeps({ skills: sample });
    pluginLoader.getEffectivePluginConfig.mockResolvedValue({
      config: { enabledPluginIds: [], disabledSkillIds: ['lint'] },
      fingerprint: 'fp-global-off',
      overlayPluginPaths: ['/p/one'],
    });

    const { skills: out } = await buildHarnessNamespace(deps).searchSkills();

    expect(out.find((s) => s.skillId === 'lint')).toMatchObject({
      isDisabled: true,
      invocability: 'not-invocable',
    });
    expect(out.find((s) => s.skillId === 'test')).toMatchObject({
      isDisabled: false,
      invocability: 'invocable',
    });
  });

  it('lists none of the skills of a globally-OFF opt-out plugin', async () => {
    // A global OFF on an opt-out (harness-authored) plugin drops it from the
    // effective overlay, so its directory is never scanned.
    const harnessSkill: DiscoveredSkill = {
      skillId: 'deploy',
      descriptorId: 'ptah-harness-ops:deploy',
      invocationName: 'deploy',
      displayName: 'Deploy',
      description: 'ships it',
      pluginId: 'ptah-harness-ops',
      sourceId: 'ptah-harness-ops',
      invocability: 'invocable',
    };
    const { deps, pluginLoader } = makeDeps();
    pluginLoader.getEffectivePluginConfig.mockResolvedValue({
      config: {
        enabledPluginIds: [],
        disabledPluginIds: ['ptah-harness-ops'],
        disabledSkillIds: [],
      },
      fingerprint: 'fp-plugin-off',
      overlayPluginPaths: ['/p/one'],
    });
    pluginLoader.discoverSkillsForPlugins.mockImplementation(
      (paths: string[]) => [
        ...(paths.includes('/p/one') ? sample : []),
        ...(paths.includes('/home/.ptah/plugins/ptah-harness-ops')
          ? [harnessSkill]
          : []),
      ],
    );

    const { skills: out } = await buildHarnessNamespace(deps).searchSkills();

    expect(pluginLoader.discoverSkillsForPlugins).toHaveBeenCalledWith([
      '/p/one',
    ]);
    expect(out.some((s) => s.pluginId === 'ptah-harness-ops')).toBe(false);
    expect(out.map((s) => s.skillId)).toEqual(['lint', 'test']);
  });

  it('lists no local skill on an unknown policy, logs why, and leaves the marketplace results unchanged', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => [
        makeSkillShEntry({
          skillId: 'lint-pro',
          name: 'Lint Pro',
          source: 'acme/skills',
          installs: 7,
        }),
      ]),
    };
    const { deps, pluginLoader, logger } = makeDeps({
      skills: sample,
      skillsDirectory,
    });
    pluginLoader.getEffectivePluginConfig.mockRejectedValue(
      policyUnknownError(),
    );

    const result = await buildHarnessNamespace(deps).searchSkills('lint');

    // No local skill, and no workspace-only fallback scan.
    expect(result.skills.some((s) => s.source === 'local')).toBe(false);
    expect(pluginLoader.discoverSkillsForPlugins).not.toHaveBeenCalled();
    expect(result.sources).toContainEqual(
      expect.objectContaining({
        source: 'local',
        status: 'failed',
        count: 0,
        error: expect.stringContaining('Capability policy is unknown'),
      }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Capability policy is unknown'),
    );
    // The marketplace half is exactly what it would be with a readable policy.
    expect(skillsDirectory.search).toHaveBeenCalledWith('lint', 50);
    expect(result.skills).toEqual([
      expect.objectContaining({
        skillId: 'lint-pro',
        source: 'skills.sh',
        installSource: 'acme/skills',
        installs: 7,
      }),
    ]);
    expect(result.sources).toContainEqual(
      expect.objectContaining({ source: 'skills.sh', status: 'ok', count: 1 }),
    );
    // Withheld local skills are a failure, never a clean empty answer.
    expect(result.status).toBe('degraded');
  });

  it('marks the empty-query answer degraded when an unknown policy withholds local skills', async () => {
    const { deps, pluginLoader } = makeDeps({ skills: sample });
    pluginLoader.getEffectivePluginConfig.mockRejectedValue(
      policyUnknownError(),
    );

    const result = await buildHarnessNamespace(deps).searchSkills();

    expect(result.skills).toEqual([]);
    expect(result.status).toBe('degraded');
  });

  it('treats any other policy read failure restrictively: no local skill, logged, marketplace untouched', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => [makeSkillShEntry({ skillId: 'lint-pro' })]),
    };
    const { deps, pluginLoader, logger } = makeDeps({
      skills: sample,
      skillsDirectory,
    });
    pluginLoader.getEffectivePluginConfig.mockRejectedValue(
      new Error('storage disposed'),
    );

    const result = await buildHarnessNamespace(deps).searchSkills('lint');

    expect(result.skills.map((s) => `${s.source}:${s.skillId}`)).toEqual([
      'skills.sh:lint-pro',
    ]);
    expect(pluginLoader.discoverSkillsForPlugins).not.toHaveBeenCalled();
    expect(result.sources).toContainEqual(
      expect.objectContaining({
        source: 'local',
        status: 'failed',
        error: expect.stringContaining('storage disposed'),
      }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Capability policy could not be read'),
    );
    expect(result.status).toBe('degraded');
  });

  it('merges skills.sh results tagged source="skills.sh" with install metadata', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => [
        makeSkillShEntry({
          skillId: 'react-best-practices',
          name: 'React Best Practices',
          source: 'vercel-labs/agent-skills',
          installs: 1000,
        }),
      ]),
    };
    const { deps } = makeDeps({ skills: sample, skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('react');
    const out = result.skills;

    const remote = out.find((s) => s.source === 'skills.sh');
    expect(remote).toBeDefined();
    expect(remote?.skillId).toBe('react-best-practices');
    expect(remote).toMatchObject({
      descriptorId: 'vercel-labs/agent-skills:react-best-practices',
      invocationName: 'react-best-practices',
      sourceId: 'vercel-labs/agent-skills',
      // A marketplace row is not installed, so it cannot be invoked. The old
      // 'unknown' was on every single result and therefore carried nothing.
      invocability: 'not-invocable',
    });
    expect(remote?.installSource).toBe('vercel-labs/agent-skills');
    expect(remote?.installs).toBe(1000);
    expect(out.some((s) => s.source === 'local')).toBe(false);
    expect(skillsDirectory.search).toHaveBeenCalledWith('react', 50);
    expect(result.status).toBe('ok');
  });

  it('does not call skills.sh when query is empty', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => []),
    };
    const { deps } = makeDeps({ skills: sample, skillsDirectory });

    await buildHarnessNamespace(deps).searchSkills();

    expect(skillsDirectory.search).not.toHaveBeenCalled();
  });

  it('forwards an explicit limit and caps it at the upstream 200-row ceiling', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => []),
    };
    const { deps } = makeDeps({ skills: sample, skillsDirectory });
    const ns = buildHarnessNamespace(deps);

    await ns.searchSkills('lint', 5);
    expect(skillsDirectory.search).toHaveBeenLastCalledWith('lint', 5);

    // 200 is the marketplace's own per-query ceiling, so a bigger page could
    // never be filled.
    await ns.searchSkills('lint', 500);
    expect(skillsDirectory.search).toHaveBeenLastCalledWith('lint', 200);
  });

  // ---------------------------------------------------------------------
  // The three-state contract. A caught upstream failure that came back as a
  // clean empty list was indistinguishable from "the marketplace has nothing",
  // and an agent acted on it: it told the user no Three.js skills existed and
  // authored replacements for four that did.
  // ---------------------------------------------------------------------

  it('marks the result degraded and names the failing source when skills.sh throws', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => {
        throw new Error('network down');
      }),
    };
    const { deps, logger } = makeDeps({ skills: sample, skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('lint');

    expect(result.status).toBe('degraded');
    expect(result.skills.map((s) => s.skillId)).toEqual(['lint']);
    expect(result.sources).toContainEqual({
      source: 'skills.sh',
      status: 'failed',
      count: 0,
      error: 'network down',
    });
    expect(logger.warn).toHaveBeenCalled();
  });

  it('never reports an upstream failure as a clean empty result', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => {
        throw new Error('upstream 503');
      }),
    };
    const { deps } = makeDeps({ skills: [], skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('threejs');

    expect(result.skills).toEqual([]);
    expect(result.count).toBe(0);
    // The list is empty either way — `status` is the only thing that tells a
    // caller which of the two it is looking at.
    expect(result.status).toBe('degraded');
  });

  it('reports status "ok" for a genuinely empty marketplace answer', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => []),
    };
    const { deps } = makeDeps({ skills: [], skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('threejs');

    expect(result.skills).toEqual([]);
    expect(result.status).toBe('ok');
    expect(result.sources).toContainEqual(
      expect.objectContaining({
        source: 'skills.sh',
        status: 'ok',
        count: 0,
      }),
    );
  });

  it('reports skills.sh as unavailable, not failed, when no client is wired', async () => {
    const { deps } = makeDeps({ skills: sample });

    const result = await buildHarnessNamespace(deps).searchSkills('lint');

    expect(result.status).toBe('ok');
    expect(result.sources.find((s) => s.source === 'skills.sh')?.status).toBe(
      'unavailable',
    );
  });

  // ---------------------------------------------------------------------
  // Paging. Every response used to carry exactly `count: 50` with no total
  // and no cursor, so a caller could not tell a complete answer from the
  // first sixth of one.
  // ---------------------------------------------------------------------

  it('pages the marketplace through searchPage and echoes the window', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => []),
      searchPage: jest.fn(async () => ({
        skills: [makeSkillShEntry({ skillId: 'b' })],
        offset: 25,
        limit: 25,
        hasMore: true,
        limitedByUpstream: false,
      })),
    };
    const { deps } = makeDeps({ skills: [], skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('x', 25, 25);

    expect(skillsDirectory.searchPage).toHaveBeenCalledWith('x', 25, 25);
    expect(skillsDirectory.search).not.toHaveBeenCalled();
    expect(result).toMatchObject({ offset: 25, limit: 25, hasMore: true });
    expect(result.total).toBeUndefined();
  });

  it('reports a total only when the marketplace ran out', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => []),
      searchPage: jest.fn(async () => ({
        skills: [makeSkillShEntry({ skillId: 'a' })],
        offset: 0,
        limit: 25,
        hasMore: false,
        total: 3,
        limitedByUpstream: false,
      })),
    };
    const { deps } = makeDeps({ skills: [], skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('x', 25);

    expect(result.total).toBe(3);
    expect(result.hasMore).toBe(false);
    expect(result.sources).toContainEqual(
      expect.objectContaining({
        source: 'skills.sh',
        total: 3,
        limitedByUpstream: false,
      }),
    );
  });

  it('surfaces the upstream ceiling on the source report', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => []),
      searchPage: jest.fn(async () => ({
        skills: [makeSkillShEntry({ skillId: 'a' })],
        offset: 175,
        limit: 25,
        hasMore: false,
        limitedByUpstream: true,
      })),
    };
    const { deps } = makeDeps({ skills: [], skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('x', 25, 175);

    expect(result.total).toBeUndefined();
    expect(result.sources).toContainEqual(
      expect.objectContaining({
        source: 'skills.sh',
        limitedByUpstream: true,
      }),
    );
  });

  it('falls back to the unpaged client and claims no further pages', async () => {
    const skillsDirectory: SkillsDirectoryMock = {
      search: jest.fn(async () => [makeSkillShEntry({ skillId: 'a' })]),
    };
    const { deps } = makeDeps({ skills: [], skillsDirectory });

    const result = await buildHarnessNamespace(deps).searchSkills('x', 25, 50);

    expect(skillsDirectory.search).toHaveBeenCalledWith('x', 25);
    expect(result.hasMore).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// resolveEffectivePluginPaths — the body of PtahAPIBuilder's `getPluginPaths`,
// the plugin paths handed to a spawned agent (TASK_2026_560 P9 G4)
// ---------------------------------------------------------------------------

describe('resolveEffectivePluginPaths (spawned-agent getPluginPaths)', () => {
  function makeLoader(effective: {
    enabledPluginIds: string[];
    disabledPluginIds?: string[];
  }) {
    return {
      getEffectivePluginConfig: jest.fn().mockResolvedValue({
        config: { ...effective, disabledSkillIds: [] },
        fingerprint: 'fp',
        overlayPluginPaths: [],
      }),
      resolvePluginPaths: jest.fn((ids: string[]) =>
        ids.map((id) => `/plugins/${id}`),
      ),
    };
  }

  it("passes a globally-ON opt-in plugin's path to the spawned agent", async () => {
    // The workspace records nothing about 'ptah-angular'; only the global ON
    // puts it in the layered enabledPluginIds.
    const loader = makeLoader({ enabledPluginIds: ['ptah-angular'] });
    const logger = { warn: jest.fn() };

    const paths = await resolveEffectivePluginPaths(loader, 'D:/ws', logger);

    expect(loader.getEffectivePluginConfig).toHaveBeenCalledWith('D:/ws');
    expect(loader.resolvePluginPaths).toHaveBeenCalledWith(
      ['ptah-angular'],
      'D:/ws',
    );
    expect(paths).toEqual(['/plugins/ptah-angular']);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('keeps a plugin the layered config also disables out of the agent', async () => {
    const loader = makeLoader({
      enabledPluginIds: ['ptah-angular', 'ptah-react'],
      disabledPluginIds: ['ptah-react'],
    });

    const paths = await resolveEffectivePluginPaths(loader, 'D:/ws', {
      warn: jest.fn(),
    });

    expect(paths).toEqual(['/plugins/ptah-angular']);
  });

  it('returns undefined when no plugin is enabled', async () => {
    const loader = makeLoader({ enabledPluginIds: [] });

    const paths = await resolveEffectivePluginPaths(loader, 'D:/ws', {
      warn: jest.fn(),
    });

    expect(paths).toBeUndefined();
    expect(loader.resolvePluginPaths).not.toHaveBeenCalled();
  });

  it('returns undefined (restrictive) and logs when the policy is unknown', async () => {
    const loader = makeLoader({ enabledPluginIds: ['ptah-angular'] });
    loader.getEffectivePluginConfig.mockRejectedValue(policyUnknownError());
    const logger = { warn: jest.fn() };

    const paths = await resolveEffectivePluginPaths(loader, 'D:/ws', logger);

    expect(paths).toBeUndefined();
    expect(loader.resolvePluginPaths).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Capability policy is unknown'),
    );
  });

  it('returns undefined and logs when path resolution throws, never failing the spawn', async () => {
    const loader = makeLoader({ enabledPluginIds: ['ptah-angular'] });
    loader.resolvePluginPaths.mockImplementation(() => {
      throw new Error('EPERM');
    });
    const logger = { warn: jest.fn() };

    await expect(
      resolveEffectivePluginPaths(loader, undefined, logger),
    ).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('EPERM'));
  });
});

// ---------------------------------------------------------------------------
// createSkill
// ---------------------------------------------------------------------------

describe('buildHarnessNamespace — createSkill', () => {
  it('saves a pending draft without writing SKILL.md and broadcasts harness:skill-drafts-changed', async () => {
    existsSync.mockReturnValue(false);
    const { deps, broadcast, logger } = makeDeps({ sessionId: 'sdk-42' });

    const result = await buildHarnessNamespace(deps).createSkill(
      'Code Review Helper',
      'Reviews code',
      '# Body',
      ['mcp__ptah__execute_code'],
      'user',
    );

    expect(result).toEqual({
      status: 'pending-review',
      draftId: expect.any(String),
      skillId: 'code-review-helper',
      scope: 'user',
      destination: 'all projects on this computer',
      message: expect.stringContaining('Skill draft saved.'),
    });

    const draftsDir = path.join('D:/home', '.ptah', 'skill-drafts');
    expect(fsp.mkdir).toHaveBeenCalledWith(draftsDir, {
      recursive: true,
      mode: 0o700,
    });

    const [tempPath, serializedDraft, writeOpts] = fsp.writeFile.mock.calls[0];
    expect(tempPath).toContain(draftsDir);
    expect(tempPath).not.toContain('SKILL.md');
    expect(writeOpts).toEqual({ encoding: 'utf8', mode: 0o600 });

    const [, finalPath] = fsp.rename.mock.calls[0];
    expect(finalPath).toBe(path.join(draftsDir, `${result.draftId}.json`));

    const parsedDraft = JSON.parse(serializedDraft);
    expect(parsedDraft).toMatchObject({
      draftId: result.draftId,
      skillId: 'code-review-helper',
      name: 'Code Review Helper',
      description: 'Reviews code',
      allowedTools: ['mcp__ptah__execute_code'],
      scope: 'user',
      workspaceRoot: null,
      pluginId: 'ptah-harness-code-review-helper',
      proposedBy: { kind: 'agent', sessionId: 'sdk-42' },
    });
    expect(parsedDraft.destinationPath).toContain(
      path.join('D:/home', '.ptah', 'plugins'),
    );
    expect(parsedDraft.content).toContain('name: "Code Review Helper"');
    expect(parsedDraft.content).toContain('description: "Reviews code"');
    expect(parsedDraft.content).toContain('source: harness');
    expect(parsedDraft.content).toContain(
      'allowed_tools:\n  - "mcp__ptah__execute_code"',
    );
    expect(parsedDraft.content).toContain('# Body');

    expect(broadcast).toHaveBeenCalledWith('harness:skill-drafts-changed', {
      draftId: result.draftId,
    });
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Saved user-scoped skill draft'),
    );
  });

  it('throws when the sanitized name is empty', async () => {
    const { deps } = makeDeps();
    await expect(
      buildHarnessNamespace(deps).createSkill('!!!', 'd', 'c'),
    ).rejects.toThrow(/Invalid skill name/);
  });

  it('rejects invalid allowedTools entries with newlines or disallowed characters', async () => {
    existsSync.mockReturnValue(false);
    const { deps } = makeDeps();

    await expect(
      buildHarnessNamespace(deps).createSkill('my-skill', 'd', '# Body', [
        'Read\nevil: true',
      ]),
    ).rejects.toThrow(/Invalid allowedTools entry/);
    expect(fsp.writeFile).not.toHaveBeenCalled();
  });

  it('throws and skips draft write when the skill already exists', async () => {
    const skillPath = path.join(
      'D:/ws',
      '.ptah',
      'plugins',
      'ptah-harness-my-skill',
      'skills',
      'my-skill',
      'SKILL.md',
    );
    existsSync.mockImplementation(
      (candidate: string) => candidate === skillPath,
    );
    const { deps } = makeDeps();
    await expect(
      buildHarnessNamespace(deps).createSkill('my-skill', 'd', 'c'),
    ).rejects.toThrow(/already exists/);
    expect(fsp.writeFile).not.toHaveBeenCalled();
  });

  it('defaults to a workspace-scoped draft targeting {ws}/.ptah/plugins', async () => {
    existsSync.mockReturnValue(false);
    const { deps, logger } = makeDeps();

    const result = await buildHarnessNamespace(deps).createSkill(
      'House Style',
      'This repo only',
      '# Body',
    );

    expect(result.status).toBe('pending-review');
    expect(result.scope).toBe('workspace');
    expect(result.destination).toBe('this workspace');
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Saved workspace-scoped skill draft'),
    );

    const parsedDraft = JSON.parse(fsp.writeFile.mock.calls[0][1]);
    expect(parsedDraft.pluginId).toBe('ptah-harness-house-style');
    expect(parsedDraft.workspaceRoot).toBe('D:/ws');
    expect(parsedDraft.destinationPath).toBe(
      path.join(
        'D:/ws',
        '.ptah',
        'plugins',
        'ptah-harness-house-style',
        'skills',
        'house-style',
        'SKILL.md',
      ),
    );
  });

  it('refuses a default (workspace) skill when no folder is open and names the user scope', async () => {
    existsSync.mockReturnValue(false);
    const { deps } = makeDeps(NO_FOLDER_OPEN);

    const attempt = buildHarnessNamespace(deps).createSkill(
      'house-style',
      'd',
      'c',
    );
    await expect(attempt).rejects.toThrow(/no workspace folder is open/i);
    await expect(attempt).rejects.toThrow(
      "or pass scope: 'user' to install for every workspace",
    );
    expect(fsp.writeFile).not.toHaveBeenCalled();
  });

  it('saves an explicit user-scoped draft with no folder open', async () => {
    existsSync.mockReturnValue(false);
    const { deps } = makeDeps(NO_FOLDER_OPEN);

    const result = await buildHarnessNamespace(deps).createSkill(
      'house-style',
      'd',
      'c',
      undefined,
      'user',
    );

    expect(result.scope).toBe('user');
    expect(result.destination).toBe('all projects on this computer');
    const parsedDraft = JSON.parse(fsp.writeFile.mock.calls[0][1]);
    expect(parsedDraft.destinationPath).toContain(
      path.join('D:/home', '.ptah', 'plugins'),
    );
  });

  it('refuses a slug already taken in the other scope rather than shadowing it', async () => {
    // Both roots produce the plugin id `ptah-harness-house-style`, and the
    // loader resolves that clash workspace-wins — so writing the second copy
    // would silently stop the first from loading.
    const userSkillMd = path.join(
      'D:/home',
      '.ptah',
      'plugins',
      'ptah-harness-house-style',
      'skills',
      'house-style',
      'SKILL.md',
    );
    existsSync.mockImplementation((p: string) => p === userSkillMd);
    const { deps } = makeDeps();

    await expect(
      buildHarnessNamespace(deps).createSkill(
        'house-style',
        'd',
        'c',
        undefined,
        'workspace',
      ),
    ).rejects.toThrow(/already exists in the user scope/);
    expect(fsp.writeFile).not.toHaveBeenCalled();
  });

  it('broadcasts harness:skill-drafts-changed for both removed and replacement drafts when a newer draft replaces an older one', async () => {
    existsSync.mockReturnValue(false);
    const draftsDir = path.join('D:/home', '.ptah', 'skill-drafts');
    const oldDraft = {
      draftId: 'old-draft-id',
      skillId: 'house-style',
      name: 'House Style',
      description: 'Old',
      allowedTools: [],
      scope: 'workspace',
      workspaceRoot: 'D:/ws',
      destinationPath: path.join(
        'D:/ws',
        '.ptah',
        'plugins',
        'ptah-harness-house-style',
        'skills',
        'house-style',
        'SKILL.md',
      ),
      pluginId: 'ptah-harness-house-style',
      content: '---\nname: "House Style"\n---\n\n# Old\n',
      proposedBy: { kind: 'agent', sessionId: 'sdk-1' },
      createdAt: '2026-01-01T00:00:00.000Z',
      contentHash: 'a'.repeat(64),
    };
    fsp.readdir.mockResolvedValue(['old-draft-id.json']);
    fsp.readFile.mockResolvedValue(JSON.stringify(oldDraft));

    const { deps, broadcast } = makeDeps({ sessionId: 'sdk-99' });
    const result = await buildHarnessNamespace(deps).createSkill(
      'House Style',
      'New',
      '# New Body',
    );

    expect(fsp.unlink).toHaveBeenCalledWith(
      path.join(draftsDir, 'old-draft-id.json'),
    );
    expect(broadcast).toHaveBeenNthCalledWith(
      1,
      'harness:skill-drafts-changed',
      { draftId: 'old-draft-id' },
    );
    expect(broadcast).toHaveBeenNthCalledWith(
      2,
      'harness:skill-drafts-changed',
      { draftId: result.draftId },
    );
    const savedDraft = JSON.parse(fsp.writeFile.mock.calls[0][1]);
    expect(savedDraft.proposedBy).toEqual({
      kind: 'agent',
      sessionId: 'sdk-99',
    });
  });

  it('rejects an unknown scope', async () => {
    existsSync.mockReturnValue(false);
    const { deps } = makeDeps();

    await expect(
      buildHarnessNamespace(deps).createSkill(
        'x-skill',
        'd',
        'c',
        undefined,
        'global' as never,
      ),
    ).rejects.toThrow(/Invalid scope/);
    expect(fsp.writeFile).not.toHaveBeenCalled();
  });

  it('caps normalized skill slugs at 64 characters', async () => {
    existsSync.mockReturnValue(false);
    const { deps } = makeDeps();

    await expect(
      buildHarnessNamespace(deps).createSkill('a'.repeat(65), 'd', '# Body'),
    ).rejects.toThrow(
      'Skill name is too long (max 64 characters after normalisation).',
    );
    expect(fsp.writeFile).not.toHaveBeenCalled();

    const okResult = await buildHarnessNamespace(deps).createSkill(
      'a'.repeat(64),
      'd',
      '# Body',
    );
    expect(okResult.skillId).toBe('a'.repeat(64));
  });
});

// ---------------------------------------------------------------------------
// searchMcpRegistry
// ---------------------------------------------------------------------------

describe('buildHarnessNamespace — searchMcpRegistry', () => {
  it('forwards query + limit with default=10 and tags official source', async () => {
    const { deps, mcpRegistry } = makeDeps({
      servers: { servers: [{ name: 'a' }] },
    });
    const out = await buildHarnessNamespace(deps).searchMcpRegistry('a');
    expect(mcpRegistry.listServers).toHaveBeenCalledWith({
      query: 'a',
      limit: 10,
    });
    expect(out.servers[0].name).toBe('a');
    expect(out.servers[0].source).toBe('official');
  });

  it('respects explicit limit', async () => {
    const { deps, mcpRegistry } = makeDeps();
    await buildHarnessNamespace(deps).searchMcpRegistry('a', 25);
    expect(mcpRegistry.listServers).toHaveBeenCalledWith({
      query: 'a',
      limit: 25,
    });
  });

  it('reports the official registry as its one source, with its row count', async () => {
    const { deps } = makeDeps({
      servers: { servers: [{ name: 'off/1' }, { name: 'off/2' }] },
    });

    const out = await buildHarnessNamespace(deps).searchMcpRegistry('x');

    expect(out.status).toBe('ok');
    expect(out.count).toBe(2);
    expect(out.sources).toEqual([
      { source: 'official', status: 'ok', count: 2 },
    ]);
  });

  it('passes the registry next_cursor through', async () => {
    const { deps } = makeDeps({
      servers: { servers: [{ name: 'off/1' }], next_cursor: 'cursor-2' },
    });

    const out = await buildHarnessNamespace(deps).searchMcpRegistry('x');

    expect(out.next_cursor).toBe('cursor-2');
  });

  it('keeps registry order, drops repeated server names and caps at limit', async () => {
    const { deps } = makeDeps({
      servers: {
        servers: [
          { name: 'srv/a' },
          { name: 'srv/a' },
          { name: 'srv/b' },
          { name: 'srv/c' },
          { name: 'srv/d' },
        ],
      },
    });

    const out = await buildHarnessNamespace(deps).searchMcpRegistry('db', 3);

    expect(out.servers.map((s) => s.name)).toEqual(['srv/a', 'srv/b', 'srv/c']);
    expect(out.count).toBe(3);
    expect(out.sources[0].count).toBe(3);
  });

  it('reports a registry failure as degraded, never as an empty answer', async () => {
    const { deps, mcpRegistry, logger } = makeDeps();
    mcpRegistry.listServers.mockRejectedValue(new Error('registry 503'));

    const out = await buildHarnessNamespace(deps).searchMcpRegistry('db');

    expect(out).toEqual({
      servers: [],
      count: 0,
      status: 'degraded',
      sources: [
        {
          source: 'official',
          status: 'failed',
          count: 0,
          error: 'registry 503',
        },
      ],
    });
    expect(logger.warn).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// listInstalledMcpServers
// ---------------------------------------------------------------------------

describe('buildHarnessNamespace — listInstalledMcpServers', () => {
  it('collects servers from both .vscode/mcp.json and .mcp.json', async () => {
    existsSync.mockReturnValue(true);
    fsp.readFile
      .mockResolvedValueOnce(
        JSON.stringify({ servers: { filesystem: { type: 'stdio' } } }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          mcpServers: { github: { url: 'https://x.invalid' } },
        }),
      );

    const { deps } = makeDeps();
    const out = await buildHarnessNamespace(deps).listInstalledMcpServers();
    expect(out.map((s) => s.name).sort()).toEqual(['filesystem', 'github']);
    expect(out.map((s) => s.source).sort()).toEqual([
      '.mcp.json',
      '.vscode/mcp.json',
    ]);
  });

  it('logs a warning and returns partial results when a file is malformed', async () => {
    existsSync.mockReturnValue(true);
    fsp.readFile
      .mockResolvedValueOnce('not-json')
      .mockResolvedValueOnce(JSON.stringify({ servers: { x: { y: 1 } } }));

    const { deps, logger } = makeDeps();
    const out = await buildHarnessNamespace(deps).listInstalledMcpServers();

    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('x');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('returns [] when neither file exists', async () => {
    existsSync.mockReturnValue(false);
    const { deps } = makeDeps();
    const out = await buildHarnessNamespace(deps).listInstalledMcpServers();
    expect(out).toEqual([]);
  });

  // B24: an install through `ptah_harness_install_mcp_server` is recorded as
  // an intent the gateway serves; no file carries it, so the list reads the
  // installer's rows too and says where each came from.
  describe('Ptah install intents', () => {
    const stdio = { type: 'stdio' as const, command: 'node' };
    const intentRow = (
      serverKey: string,
      target: string,
      scope: 'global' | 'workspace',
      removal: 'ptah-managed' | 'none' = 'ptah-managed',
    ) => ({
      serverKey,
      target,
      configPath: 'D:/home/.ptah/mcp-installed.json',
      config: stdio,
      managedByPtah: true,
      origin: 'ptah-intent',
      originLabel: 'Ptah',
      removal,
      scope,
    });
    const withRows = (
      rows: unknown[] | Error,
    ): McpInstallerMock & {
      listInstalled: jest.Mock;
    } => ({
      install: jest.fn(),
      listInstalled:
        rows instanceof Error
          ? jest.fn().mockRejectedValue(rows)
          : jest.fn().mockResolvedValue(rows),
    });

    it('lists each recorded server once per scope with its targets, after the files', async () => {
      existsSync.mockImplementation((p: string) => p.endsWith('.mcp.json'));
      fsp.readFile.mockResolvedValueOnce(
        JSON.stringify({
          mcpServers: { github: { url: 'https://x.invalid' } },
        }),
      );
      const mcpInstaller = withRows([
        intentRow('g', 'codex', 'global'),
        intentRow('k', 'claude', 'workspace'),
        intentRow('k', 'cursor', 'workspace'),
        intentRow('m', 'claude', 'workspace', 'none'),
        // A file row is already listed from the file itself.
        {
          ...intentRow('github', 'claude', 'workspace'),
          origin: 'harness-config',
        },
      ]);
      const { deps } = makeDeps({ mcpInstaller });

      const out = await buildHarnessNamespace(deps).listInstalledMcpServers();

      expect(mcpInstaller.listInstalled).toHaveBeenCalledWith('D:/ws');
      expect(out).toEqual([
        {
          name: 'github',
          config: { url: 'https://x.invalid' },
          source: '.mcp.json',
        },
        {
          name: 'g',
          config: stdio,
          source: 'ptah-intent (global)',
          targets: ['codex'],
        },
        {
          name: 'k',
          config: stdio,
          source: 'ptah-intent (workspace)',
          targets: ['claude', 'cursor'],
        },
        {
          name: 'm',
          config: stdio,
          source: 'ptah-intent (main checkout)',
          targets: ['claude'],
        },
      ]);
    });

    it('names variables and headers but returns no value', async () => {
      existsSync.mockImplementation((p: string) => p.endsWith('.mcp.json'));
      fsp.readFile.mockResolvedValueOnce(
        JSON.stringify({
          mcpServers: {
            file: {
              command: 'x',
              args: ['--key', 'fake-arg'],
              env: { TOKEN: 'fake-one' },
              other: 'fake-other',
            },
          },
        }),
      );
      const { deps } = makeDeps({
        mcpInstaller: withRows([
          {
            ...intentRow('g', 'codex', 'global'),
            config: {
              type: 'http',
              url: 'https://fake-user@example.invalid/fake-path?key=fake-query',
              headers: { Authorization: 'fake-two' },
              env: { KEY: 'fake-three' },
            },
          },
        ]),
      });

      const out = await buildHarnessNamespace(deps).listInstalledMcpServers();

      expect(JSON.stringify(out)).not.toContain('fake-');
      expect(out.map((s) => s.config)).toEqual([
        { command: 'x', env: { TOKEN: '' } },
        {
          type: 'http',
          url: 'https://example.invalid',
          headers: { Authorization: '' },
          env: { KEY: '' },
        },
      ]);
    });

    it('still lists the files, and logs, when the installer cannot list', async () => {
      existsSync.mockImplementation((p: string) => p.endsWith('.mcp.json'));
      fsp.readFile.mockResolvedValueOnce(
        JSON.stringify({
          mcpServers: { github: { url: 'https://x.invalid' } },
        }),
      );
      const { deps, logger } = makeDeps({
        mcpInstaller: withRows(new Error('store unreadable')),
      });

      const out = await buildHarnessNamespace(deps).listInstalledMcpServers();

      expect(out.map((s) => s.source)).toEqual(['.mcp.json']);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('store unreadable'),
      );
    });
  });
});
