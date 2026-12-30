import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { workspacePluginsDir } from '@ptah-extension/shared';
jest.mock('@ptah-extension/memory-curator', () => ({
  deriveWorkspaceFingerprint: jest.fn(),
}));
jest.mock('@ptah-extension/agent-sdk', () => ({
  SDK_TOKENS: { SDK_PLUGIN_LOADER: Symbol('SDK_PLUGIN_LOADER') },
  PluginLoaderService: class PluginLoaderServiceStub {},
}));
jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  SkillsShApiClient: class SkillsShApiClientStub {},
}));
jest.mock('@ptah-extension/agent-generation', () => ({
  AGENT_GENERATION_TOKENS: {
    SKILL_CONSENT_SERVICE: Symbol.for('SkillConsentService'),
  },
  ProjectAnalysisZodSchema: require('zod').z.object({
    projectType: require('zod').z.string(),
  }),
  ProjectAnalysisResultSchema: require('zod').z.object({}),
  normalizeAgentOutput: (analysis: unknown) => analysis,
}));
import { SkillConsentService } from '../skills-sh/services/skill-consent.service';
import { Logger } from '@ptah-extension/vscode-core';
import { SetupRpcHandlers } from './setup-rpc.handlers';
import { stageSkillsInstall } from '../utils/skills-sh-cli';

jest.mock('../utils/skills-sh-cli', () => ({
  STAGED_SKILLS_REL: ['.claude', 'skills'],
  stageSkillsInstall: jest.fn(),
}));

const staged = stageSkillsInstall as jest.MockedFunction<
  typeof stageSkillsInstall
>;

describe('wizard skill installation', () => {
  const methods = new Map<string, (params: unknown) => Promise<unknown>>();
  const consent = {
    hasScripts: jest.fn(),
    inspectScripts: jest.fn((dir: string) =>
      new SkillConsentService({
        warn: jest.fn(),
      } as unknown as Logger).inspectScripts(dir),
    ),
    computeContentHash: jest.fn().mockReturnValue('a'.repeat(64)),
    canInstall: jest.fn().mockReturnValue(false),
    recordConsent: jest.fn(),
  };
  const install = jest.fn();
  const propagate = jest.fn();
  const keepSelected = jest.fn();
  const loggerError = jest.fn();
  const getWorkspaceRoot = jest.fn<string, []>();
  let workspaceRoot: string;
  let otherWorkspace: string;

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), 'ptah-consent-test-'),
    );
    jest.clearAllMocks();
    otherWorkspace = path.join(workspaceRoot, 'other-workspace');
    getWorkspaceRoot.mockReturnValue(workspaceRoot);
    consent.computeContentHash.mockReturnValue('a'.repeat(64));
    methods.clear();
    keepSelected.mockReturnValue(true);
    staged.mockImplementation(async (request, root) => {
      const skill = path.join(
        root,
        '.claude',
        'skills',
        request.skillId ?? 'example',
      );
      await fs.mkdir(skill, { recursive: true });
      await fs.writeFile(path.join(skill, 'SKILL.md'), '# Example');
      await fs.writeFile(path.join(skill, 'run.sh'), 'echo example');
      return { success: true };
    });
    install.mockImplementation(async (params, verifyStaged, pinnedRoot) => {
      const stagingDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'ptah-install-stage-'),
      );
      try {
        const result = await staged(params, stagingDir);
        if (!result.success) return { success: false };
        const dir = path.join(stagingDir, '.claude', 'skills', params.skillId);
        await verifyStaged([{ slug: params.skillId, dir }]);
        const root = workspacePluginsDir(
          pinnedRoot ?? getWorkspaceRoot(),
        ) as string;
        const skill = path.join(
          root,
          'ptah-skillssh-owner-repo',
          'skills',
          params.skillId,
        );
        await fs.mkdir(skill, { recursive: true });
        await fs.cp(dir, skill, { recursive: true, force: true });
        return { success: true };
      } finally {
        await fs.rm(stagingDir, { recursive: true, force: true });
      }
    });
  });

  afterEach(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  function method() {
    const handler = Object.create(
      SetupRpcHandlers.prototype,
    ) as SetupRpcHandlers;
    Object.assign(handler, {
      rpcHandler: {
        registerMethod: (
          name: string,
          fn: (params: unknown) => Promise<unknown>,
        ) => methods.set(name, fn),
      },
      workspaceProvider: {
        getWorkspaceRoot,
        getWorkspaceFolders: () => [workspaceRoot, otherWorkspace],
      },
      skillInstallRuns: new Map<string, AbortController>(),
      activeInstallWorkspaces: new Set<string>(),
      skillsShApi: { invalidateInstallCaches: jest.fn() },
      container: {
        resolve: (token: unknown) => {
          if (
            typeof token === 'function' &&
            token.name === 'SkillsShRpcHandlers'
          )
            return { install };
          if (String(token).includes('SkillConsent')) return consent;
          if (String(token).includes('SkillSyncGate')) return { keepSelected };
          return { propagate };
        },
      },
      logger: { debug: jest.fn(), error: loggerError },
    });
    handler.register();
    return methods.get('wizard:install-skills-with-consent') as (
      params: unknown,
    ) => Promise<unknown>;
  }

  it('installs approved script content and propagates the selected slug', async () => {
    consent.hasScripts.mockReturnValue(true);
    await expect(
      method()({
        skills: ['owner/repo/example'],
        consentRecords: [
          {
            skillName: 'owner/repo/example',
            contentHash: 'a'.repeat(64),
            consentDate: new Date().toISOString(),
          },
        ],
      }),
    ).resolves.toEqual({
      success: true,
      installed: ['owner/repo/example'],
      workspacePath: workspaceRoot,
      cancelled: false,
    });
    expect(consent.recordConsent).toHaveBeenCalledWith(
      'owner/repo/example',
      'a'.repeat(64),
    );
    expect(install).toHaveBeenCalledWith(
      { source: 'owner/repo', skillId: 'example', scope: 'workspace' },
      expect.any(Function),
      workspaceRoot,
    );
    expect(keepSelected).toHaveBeenCalledWith(workspaceRoot, ['example']);
    expect(propagate).toHaveBeenCalledTimes(1);
  });

  function pauseNextStage() {
    const stage = staged.getMockImplementation();
    if (!stage) throw new Error('The stage mock has no implementation.');
    let markStarted!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const paused = new Promise<void>((resolve) => (resume = resolve));
    staged.mockImplementationOnce(async (...args) => {
      markStarted();
      await paused;
      return stage(...args);
    });
    return { started, resume };
  }

  it.each([true, false])(
    'pins both writes through a workspace switch (explicit path: %s)',
    async (explicitPath) => {
      consent.hasScripts.mockReturnValue(false);
      const { started, resume } = pauseNextStage();
      const result = method()({
        skills: ['owner/repo/example', 'owner/repo/second'],
        consentRecords: [],
        workspacePath: explicitPath ? workspaceRoot : undefined,
      });

      await started;
      getWorkspaceRoot.mockReturnValue(otherWorkspace);
      resume();

      await expect(result).resolves.toEqual({
        success: true,
        workspacePath: workspaceRoot,
        installed: ['owner/repo/example', 'owner/repo/second'],
        cancelled: false,
      });
      expect(install.mock.calls.map(([, , root]) => root)).toEqual([
        workspaceRoot,
        workspaceRoot,
      ]);
      expect(getWorkspaceRoot).toHaveBeenCalledTimes(explicitPath ? 0 : 1);
      expect(keepSelected).toHaveBeenCalledWith(workspaceRoot, [
        'example',
        'second',
      ]);
      expect(propagate).toHaveBeenCalledWith(
        workspaceRoot,
        'wizard:install-skills-with-consent',
      );
      for (const slug of ['example', 'second']) {
        const skillFile = [
          'ptah-skillssh-owner-repo',
          'skills',
          slug,
          'SKILL.md',
        ];
        await expect(
          fs.readFile(
            path.join(
              workspacePluginsDir(workspaceRoot) as string,
              ...skillFile,
            ),
            'utf8',
          ),
        ).resolves.toBe('# Example');
        await expect(
          fs.access(
            path.join(
              workspacePluginsDir(otherWorkspace) as string,
              ...skillFile,
            ),
          ),
        ).rejects.toMatchObject({ code: 'ENOENT' });
      }
    },
  );

  it('rejects duplicate IDs and keeps the original run cancellable after its in-flight write', async () => {
    consent.hasScripts.mockReturnValue(false);
    getWorkspaceRoot.mockReturnValue(otherWorkspace);
    const { started, resume } = pauseNextStage();
    const installRunId = 'install-1';
    const installSkills = method();
    const cancel = methods.get('wizard:cancel-skill-install');
    if (!cancel) throw new Error('The cancel RPC was not registered.');
    const params = {
      skills: ['owner/repo/example', 'owner/repo/second'],
      consentRecords: [],
      workspacePath: workspaceRoot,
      installRunId,
    };
    const result = installSkills(params);
    await started;
    try {
      await expect(installSkills(params)).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
      });
      await expect(
        installSkills({ ...params, skills: [] }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
      await expect(cancel({ installRunId: 'other-run' })).resolves.toEqual({
        cancelled: false,
      });
      await expect(cancel({ installRunId })).resolves.toEqual({
        cancelled: true,
      });
    } finally {
      resume();
    }

    await expect(result).resolves.toEqual({
      success: false,
      workspacePath: workspaceRoot,
      installed: ['owner/repo/example'],
      cancelled: true,
    });
    expect(install).toHaveBeenCalledTimes(1);
    expect(keepSelected).toHaveBeenCalledWith(workspaceRoot, ['example']);
    expect(propagate).toHaveBeenCalledWith(
      workspaceRoot,
      'wizard:install-skills-with-consent',
    );
    await expect(cancel({ installRunId })).resolves.toEqual({
      cancelled: false,
    });
  });

  it('rejects a second install for the same workspace under a new run ID while one is active', async () => {
    consent.hasScripts.mockReturnValue(false);
    getWorkspaceRoot.mockReturnValue(workspaceRoot);
    const { started, resume } = pauseNextStage();
    const installSkills = method();
    const result = installSkills({
      skills: ['owner/repo/example'],
      consentRecords: [],
      workspacePath: workspaceRoot,
      installRunId: 'install-first',
    });
    await started;
    try {
      await expect(
        installSkills({
          skills: ['owner/repo/second'],
          consentRecords: [],
          workspacePath: workspaceRoot,
          installRunId: 'install-second',
        }),
      ).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
        message: expect.stringContaining('already running for this workspace'),
      });
    } finally {
      resume();
    }
    await expect(result).resolves.toMatchObject({ success: true });

    // The workspace is free again once the first install has finished.
    const { started: started2, resume: resume2 } = pauseNextStage();
    const second = installSkills({
      skills: ['owner/repo/third'],
      consentRecords: [],
      workspacePath: workspaceRoot,
      installRunId: 'install-third',
    });
    await started2;
    resume2();
    await expect(second).resolves.toMatchObject({ success: true });
  });

  it('treats the explicit path and the active root as the same workspace when their spelling differs', async () => {
    consent.hasScripts.mockReturnValue(false);
    const rootWithTrailingSep = workspaceRoot + path.sep;
    const { started, resume } = pauseNextStage();
    const handler = Object.create(
      SetupRpcHandlers.prototype,
    ) as SetupRpcHandlers;
    Object.assign(handler, {
      rpcHandler: {
        registerMethod: (
          name: string,
          fn: (params: unknown) => Promise<unknown>,
        ) => methods.set(name, fn),
      },
      workspaceProvider: {
        // The active root (used for an omitted `workspacePath`) and the
        // registered folder's original spelling (used to resolve an explicit
        // `workspacePath`) denote the same directory but differ as strings.
        getWorkspaceRoot: () => workspaceRoot,
        getWorkspaceFolders: () => [rootWithTrailingSep],
      },
      skillInstallRuns: new Map<string, AbortController>(),
      activeInstallWorkspaces: new Set<string>(),
      skillsShApi: { invalidateInstallCaches: jest.fn() },
      container: {
        resolve: (token: unknown) => {
          if (
            typeof token === 'function' &&
            token.name === 'SkillsShRpcHandlers'
          )
            return { install };
          if (String(token).includes('SkillConsent')) return consent;
          if (String(token).includes('SkillSyncGate')) return { keepSelected };
          return { propagate };
        },
      },
      logger: { debug: jest.fn(), error: loggerError },
    });
    handler.register();
    const installSkills = methods.get('wizard:install-skills-with-consent') as (
      params: unknown,
    ) => Promise<unknown>;

    const first = installSkills({
      skills: ['owner/repo/example'],
      consentRecords: [],
      workspacePath: rootWithTrailingSep,
      installRunId: 'install-first',
    });
    await started;
    try {
      await expect(
        installSkills({
          skills: ['owner/repo/second'],
          consentRecords: [],
          installRunId: 'install-second',
        }),
      ).rejects.toMatchObject({
        errorCode: 'INVALID_PARAMS',
        message: expect.stringContaining('already running for this workspace'),
      });
    } finally {
      resume();
    }
    await expect(first).resolves.toMatchObject({ success: true });
  });

  it.each([
    [
      'an unregistered child',
      (root: string) => path.join(root, 'unregistered-child'),
    ],
    [
      'a traversal outside the workspace',
      (root: string) => `${root}/../unregistered-sibling`,
    ],
  ])('rejects %s as the install root', async (_description, requestedRoot) => {
    await expect(
      method()({
        skills: ['owner/repo/example'],
        consentRecords: [],
        workspacePath: requestedRoot(workspaceRoot),
      }),
    ).rejects.toMatchObject({
      message: 'Access denied: workspace path is not an open folder.',
      errorCode: 'UNAUTHORIZED_WORKSPACE',
    });
    expect(install).not.toHaveBeenCalled();
  });

  it('requires an open workspace for a non-empty install', async () => {
    getWorkspaceRoot.mockReturnValue('');
    const installSkills = method();

    await expect(
      installSkills({ skills: ['owner/repo/example'], consentRecords: [] }),
    ).rejects.toMatchObject({ errorCode: 'WORKSPACE_NOT_OPEN' });
    await expect(
      installSkills({ skills: [], consentRecords: [] }),
    ).resolves.toEqual({ success: true, installed: [], cancelled: false });
    expect(install).not.toHaveBeenCalled();
  });

  it('clears the run registration when the installer throws', async () => {
    const installSkills = method();
    const cancel = methods.get('wizard:cancel-skill-install');
    if (!cancel) throw new Error('The cancel RPC was not registered.');
    const installRunId = 'failed-run';
    install.mockRejectedValueOnce(new Error('Installer failed'));

    await expect(
      installSkills({
        skills: ['owner/repo/example'],
        consentRecords: [],
        installRunId,
      }),
    ).resolves.toMatchObject({ success: false, installed: [] });
    await expect(cancel({ installRunId })).resolves.toEqual({
      cancelled: false,
    });
  });

  it('clears the run registration when install settlement rejects', async () => {
    consent.hasScripts.mockReturnValue(false);
    propagate.mockRejectedValueOnce(new Error('Propagation failed'));
    const installSkills = method();
    const cancel = methods.get('wizard:cancel-skill-install');
    if (!cancel) throw new Error('The cancel RPC was not registered.');
    const installRunId = 'rejected-run';
    const params = {
      skills: ['owner/repo/example'],
      consentRecords: [],
      installRunId,
    };

    await expect(installSkills(params)).rejects.toThrow('Propagation failed');
    await expect(cancel({ installRunId })).resolves.toEqual({
      cancelled: false,
    });
    await expect(installSkills(params)).resolves.toMatchObject({
      success: true,
    });
  });

  it.each(['returns false', 'throws'])(
    'reports confirmed writes when saving selection %s',
    async (outcome) => {
      consent.hasScripts.mockReturnValue(false);
      if (outcome === 'throws') {
        keepSelected.mockImplementationOnce(() => {
          throw new Error('Selection storage failed');
        });
      } else {
        keepSelected.mockReturnValueOnce(false);
      }

      await expect(
        method()({ skills: ['owner/repo/example'], consentRecords: [] }),
      ).resolves.toEqual({
        success: false,
        workspacePath: workspaceRoot,
        installed: ['owner/repo/example'],
        cancelled: false,
        reason: 'Could not save the skill selection.',
      });
      expect(propagate).not.toHaveBeenCalled();
    },
  );

  it('refuses unapproved scripts before install or propagation', async () => {
    consent.hasScripts.mockReturnValue(true);
    await expect(
      method()({ skills: ['owner/repo/example'], consentRecords: [] }),
    ).resolves.toEqual({
      success: false,
      installed: [],
      workspacePath: workspaceRoot,
      cancelled: false,
      failedSkill: 'owner/repo/example',
      reason: expect.stringContaining('requires consent'),
    });
    expect(install).toHaveBeenCalledTimes(1);
    expect(propagate).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'refuses a hash mismatch before install (scripts: %s)',
    async (hasScripts) => {
      consent.hasScripts.mockReturnValue(hasScripts);
      await expect(
        method()({
          skills: ['owner/repo/example'],
          consentRecords: [
            {
              skillName: 'owner/repo/example',
              contentHash: 'b'.repeat(64),
              consentDate: new Date().toISOString(),
            },
          ],
        }),
      ).resolves.toEqual({
        success: false,
        installed: [],
        workspacePath: workspaceRoot,
        cancelled: false,
        failedSkill: 'owner/repo/example',
        reason: expect.stringContaining('changed since preview'),
      });
      expect(install).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses changed bytes fetched during install', async () => {
    consent.hasScripts.mockReturnValue(true);
    consent.computeContentHash.mockReturnValue('b'.repeat(64));
    const installedPath = path.join(
      workspacePluginsDir(workspaceRoot) as string,
      'ptah-skillssh-owner-repo',
      'skills',
      'example',
    );
    await fs.mkdir(installedPath, { recursive: true });
    await fs.writeFile(path.join(installedPath, 'SKILL.md'), '# Old copy');
    const oldBytes = await fs.readFile(path.join(installedPath, 'SKILL.md'));
    await expect(
      method()({
        skills: ['owner/repo/example'],
        consentRecords: [
          {
            skillName: 'owner/repo/example',
            contentHash: 'a'.repeat(64),
            consentDate: new Date().toISOString(),
          },
        ],
      }),
    ).resolves.toEqual({
      success: false,
      installed: [],
      workspacePath: workspaceRoot,
      cancelled: false,
      failedSkill: 'owner/repo/example',
      reason: expect.stringContaining('changed since preview'),
    });
    expect(consent.recordConsent).not.toHaveBeenCalled();
    expect(keepSelected).not.toHaveBeenCalled();
    expect(propagate).not.toHaveBeenCalled();
    await expect(
      fs.readFile(path.join(installedPath, 'SKILL.md')),
    ).resolves.toEqual(oldBytes);
  });

  it('previews staged files and computes the consent hash', async () => {
    consent.hasScripts.mockReturnValue(false);
    method();
    const preview = methods.get('wizard:preview-skills-for-consent');
    await expect(
      preview?.({ skills: ['owner/repo/example'] }),
    ).resolves.toEqual({
      skills: [
        {
          skillName: 'owner/repo/example',
          files: ['SKILL.md', 'run.sh'],
          scriptFiles: ['run.sh'],
          hasScripts: true,
          contentHash: 'a'.repeat(64),
        },
      ],
    });
    expect(consent.computeContentHash).toHaveBeenCalledTimes(1);
  });

  it('stages the first skill alone, then up to four at a time, in deduplicated input order', async () => {
    method();
    const preview = methods.get('wizard:preview-skills-for-consent');
    const stage = staged.getMockImplementation();
    if (!stage) throw new Error('The stage mock has no implementation.');
    const skills = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'].map(
      (slug) => `owner/repo/${slug}`,
    );
    let active = 0;
    let peak = 0;
    let firstDone = false;
    const startedBeforeFirstDone: string[] = [];
    let releaseGroup!: () => void;
    const groupStarted = new Promise<void>(
      (resolve) => (releaseGroup = resolve),
    );
    // Release blocked mocks if a regression serializes staging; the test
    // then fails on `watchdogFired`.
    let watchdogFired = false;
    const watchdog = setTimeout(() => {
      watchdogFired = true;
      releaseGroup();
    }, 2_000);
    staged.mockImplementation(async (request, root) => {
      if (!firstDone) startedBeforeFirstDone.push(request.skillId ?? '');
      active++;
      peak = Math.max(peak, active);
      if (active === 4) releaseGroup();
      try {
        // The first skill warms the npx cache and must not wait for peers.
        if (request.skillId !== 'first') await groupStarted;
        return await stage(request, root);
      } finally {
        active--;
        if (request.skillId === 'first') firstDone = true;
      }
    });

    try {
      await expect(
        preview?.({ skills: [...skills, skills[0]] }),
      ).resolves.toEqual({
        skills: skills.map((skillName) =>
          expect.objectContaining({ skillName }),
        ),
      });
      expect(watchdogFired).toBe(false);
      expect(startedBeforeFirstDone).toEqual(['first']);
      expect(staged).toHaveBeenCalledTimes(skills.length);
      expect(peak).toBe(4);
    } finally {
      clearTimeout(watchdog);
    }
  });

  it('waits for staging cleanup and rethrows the first failure in input order', async () => {
    method();
    const preview = methods.get('wizard:preview-skills-for-consent');
    const stage = staged.getMockImplementation();
    if (!stage) throw new Error('The stage mock has no implementation.');
    const firstError = new Error('Could not hash the second skill');
    const laterError = new Error('Could not stage the third skill');
    let releasePeers!: () => void;
    const laterFailed = new Promise<void>(
      (resolve) => (releasePeers = resolve),
    );
    let watchdogFired = false;
    const watchdog = setTimeout(() => {
      watchdogFired = true;
      releasePeers();
    }, 2_000);
    // `warm` runs alone first; the next three run in parallel, and
    // `second` and `fourth` only finish after `third` has failed.
    staged.mockImplementation(async (request, root) => {
      if (request.skillId === 'third') {
        releasePeers();
        throw laterError;
      }
      if (request.skillId !== 'warm') await laterFailed;
      return stage(request, root);
    });
    consent.computeContentHash.mockImplementation((packagePath: string) => {
      if (path.basename(packagePath) === 'second') throw firstError;
      return 'a'.repeat(64);
    });

    try {
      await expect(
        preview?.({
          skills: [
            'owner/repo/warm',
            'owner/repo/second',
            'owner/repo/third',
            'owner/repo/fourth',
          ],
        }),
      ).rejects.toBe(firstError);
      expect(watchdogFired).toBe(false);
      expect(staged).toHaveBeenCalledTimes(4);
      for (const [, root] of staged.mock.calls) {
        await expect(fs.stat(root)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    } finally {
      clearTimeout(watchdog);
    }
  });

  it('stops claiming queued skills once a pooled skill fails', async () => {
    method();
    const preview = methods.get('wizard:preview-skills-for-consent');
    const stage = staged.getMockImplementation();
    if (!stage) throw new Error('The stage mock has no implementation.');
    const poolError = new Error('Could not stage the third skill');
    let releasePeers!: () => void;
    const thirdFailed = new Promise<void>(
      (resolve) => (releasePeers = resolve),
    );
    let watchdogFired = false;
    const watchdog = setTimeout(() => {
      watchdogFired = true;
      releasePeers();
    }, 2_000);
    // `warm` runs alone first; `second`, `third`, `fourth` and `fifth` fill
    // the 4-wide pool. `third` fails fast; `second`, `fourth` and `fifth`
    // only finish after it has, by which point the queued `sixth` and
    // `seventh` must never be claimed.
    staged.mockImplementation(async (request, root) => {
      if (request.skillId === 'third') {
        releasePeers();
        throw poolError;
      }
      if (request.skillId !== 'warm') await thirdFailed;
      return stage(request, root);
    });

    try {
      await expect(
        preview?.({
          skills: [
            'owner/repo/warm',
            'owner/repo/second',
            'owner/repo/third',
            'owner/repo/fourth',
            'owner/repo/fifth',
            'owner/repo/sixth',
            'owner/repo/seventh',
          ],
        }),
      ).rejects.toBe(poolError);
      expect(watchdogFired).toBe(false);
      expect(staged).toHaveBeenCalledTimes(5);
      const stagedIds = staged.mock.calls.map(([request]) => request.skillId);
      expect(stagedIds).not.toContain('sixth');
      expect(stagedIds).not.toContain('seventh');
    } finally {
      clearTimeout(watchdog);
    }
  });

  it('stops before any other skill starts when the first preview fails', async () => {
    method();
    const preview = methods.get('wizard:preview-skills-for-consent');
    const firstError = new Error('Could not hash the first skill');
    consent.computeContentHash.mockImplementation((packagePath: string) => {
      if (path.basename(packagePath) === 'first') throw firstError;
      return 'a'.repeat(64);
    });

    await expect(
      preview?.({
        skills: ['owner/repo/first', 'owner/repo/second', 'owner/repo/third'],
      }),
    ).rejects.toBe(firstError);
    expect(staged).toHaveBeenCalledTimes(1);
    const [[, root]] = staged.mock.calls;
    await expect(fs.stat(root)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not run the final propagation after a failed install', async () => {
    consent.hasScripts.mockReturnValue(false);
    install.mockResolvedValue({ success: false });
    await expect(
      method()({ skills: ['owner/repo/example'], consentRecords: [] }),
    ).resolves.toEqual({
      success: false,
      installed: [],
      workspacePath: workspaceRoot,
      cancelled: false,
      failedSkill: 'owner/repo/example',
      reason: 'Skill install failed.',
    });
    expect(keepSelected).not.toHaveBeenCalled();
    expect(propagate).not.toHaveBeenCalled();
  });

  it.each(['owner/repo', 'owner/repo/skill/extra'])(
    'refuses invalid name %s before installing or logging it',
    async (name) => {
      await expect(
        method()({ skills: [name], consentRecords: [] }),
      ).resolves.toEqual({
        success: false,
        installed: [],
        workspacePath: workspaceRoot,
        cancelled: false,
        failedSkill: name,
        reason: 'Invalid skill name. Expected owner/repo/skill.',
      });
      expect(install).not.toHaveBeenCalled();
      expect(loggerError).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['null', []],
    ['{"dependencies":"angular","devDependencies":{"jest":"1"}}', ['jest']],
  ])(
    'ignores non-object package dependency data in %s',
    async (contents, expected) => {
      await fs.writeFile(path.join(workspaceRoot, 'package.json'), contents);
      const recommend = jest.fn().mockResolvedValue([]);
      const handler = Object.create(
        SetupRpcHandlers.prototype,
      ) as SetupRpcHandlers;
      Object.assign(handler, {
        rpcHandler: {
          registerMethod: (
            name: string,
            fn: (params: unknown) => Promise<unknown>,
          ) => methods.set(name, fn),
        },
        workspaceProvider: { getWorkspaceRoot: () => workspaceRoot },
        container: {
          resolve: (token: unknown) =>
            String(token).includes('SkillRecommendation')
              ? { recommend }
              : { select: () => [] },
        },
        skillsShApi: { search: jest.fn() },
        logger: { debug: jest.fn(), error: loggerError },
      });
      handler.register();
      const fn = methods.get('wizard:recommend-skills');
      await fn?.({ analysis: { projectType: 'test', frameworks: [] } });
      expect(recommend).toHaveBeenCalledWith(
        expect.objectContaining({ dependencies: expected }),
      );
    },
  );

  it('reports partial progress and propagates earlier installs when a later skill throws', async () => {
    consent.hasScripts.mockReturnValue(false);
    staged.mockImplementation(async (request, root) => {
      const skill = path.join(
        root,
        '.claude',
        'skills',
        request.skillId ?? 'example',
      );
      await fs.mkdir(skill, { recursive: true });
      await fs.writeFile(path.join(skill, 'SKILL.md'), '# Example');
      return { success: true };
    });
    install.mockImplementation(async (params, verifyStaged) => {
      if (params.skillId === 'second')
        throw new Error('network failed at /private/path');
      const stagingDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'ptah-install-stage-'),
      );
      try {
        await staged(params, stagingDir);
        await verifyStaged([
          {
            slug: params.skillId,
            dir: path.join(stagingDir, '.claude', 'skills', params.skillId),
          },
        ]);
        const skill = path.join(
          workspacePluginsDir(workspaceRoot) as string,
          'ptah-skillssh-owner-repo',
          'skills',
          'example',
        );
        await fs.mkdir(skill, { recursive: true });
        await fs.writeFile(path.join(skill, 'SKILL.md'), '# Example');
        return { success: true };
      } finally {
        await fs.rm(stagingDir, { recursive: true, force: true });
      }
    });
    await expect(
      method()({
        skills: ['owner/repo/example', 'owner/repo/second'],
        consentRecords: [],
      }),
    ).resolves.toEqual({
      success: false,
      installed: ['owner/repo/example'],
      workspacePath: workspaceRoot,
      cancelled: false,
      failedSkill: 'owner/repo/second',
      reason: 'Skill install failed.',
    });
    expect(keepSelected).toHaveBeenCalledWith(workspaceRoot, ['example']);
    expect(propagate).toHaveBeenCalledTimes(1);
    expect(loggerError).toHaveBeenCalledWith(
      'Failed to install skill owner/repo/second',
      expect.any(Error),
    );
  });
});
