import 'reflect-metadata';
import { app, ipcMain, safeStorage } from 'electron';
import { resolve } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import { LANE_ROUTING_TOKENS } from '@ptah-extension/lane-routing';
import { registerOutputStyleServices } from '@ptah-extension/output-styles';
import {
  PLATFORM_TOKENS,
  type IOutputChannel,
} from '@ptah-extension/platform-core';
import {
  MachineSecurityStore,
  MachinesRpcHandlers,
  MachinesService,
  SshHostTrust,
  SshTunnelKeyProvisioner,
} from '@ptah-extension/remote-machines';
import { MACHINES_RPC_METHOD_NAMES } from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';
import { registerPhase0Platform } from './phase-0-platform';
import { registerPhase4Handlers } from './phase-4-handlers';
import {
  ELECTRON_CODEX_BOUND_TOKENS,
  ELECTRON_NATIVE_CHAT_CORE_TOKENS,
  EXPECTED_RUNTIME_TOKENS,
  EXPECTED_RESOLVABLE_TOKENS,
} from './expected-resolvable';
/**
 * RPC surface baseline — Electron desktop host (reference implementation).
 *
 * Electron serves the entire RPC registry, so its derived exclusion set is
 * empty. If a method is excluded, a capability was switched off.
 */

import {
  AuthRpcHandlers,
  PI_SETTINGS_PORT,
  runWithRpcSource,
  deriveRpcSurface,
  resolveRpcHandlerPlan,
  RPC_HANDLER_MANIFEST,
} from '@ptah-extension/rpc-handlers';

import { createElectronRpcHostProfile } from '../rpc-host-profile';
import { KNOWLEDGE_COMPOSED } from './knowledge-composed';

describe('Electron RPC surface', () => {
  const container = {
    isRegistered: jest.fn((token: unknown) => token === KNOWLEDGE_COMPOSED),
    resolve: jest.fn(),
  } as unknown as Parameters<typeof createElectronRpcHostProfile>[0];
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  } as unknown as Parameters<typeof createElectronRpcHostProfile>[1];

  const surface = deriveRpcSurface(
    createElectronRpcHostProfile(container, logger),
  );
  const manifestMethods = RPC_HANDLER_MANIFEST.flatMap((entry) => [
    ...entry.methods,
  ]).sort();
  it('excludes nothing', () => {
    expect(surface.excluded).toEqual([]);
  });

  it('turns knowledge off for the run when it was not composed', () => {
    const failed = {
      isRegistered: jest.fn(() => false),
      resolve: jest.fn(),
    } as unknown as Parameters<typeof createElectronRpcHostProfile>[0];
    const failedSurface = deriveRpcSurface(
      createElectronRpcHostProfile(failed, logger),
    );
    expect(
      failedSurface.registered.some((m) => m.startsWith('knowledge:')),
    ).toBe(false);
    expect(surface.registered.some((m) => m.startsWith('knowledge:'))).toBe(
      true,
    );
  });

  it('serves the routing evidence RPC on Electron', () => {
    expect(surface.registered).toContain('agent:getRoutingEvidence');
    expect(
      EXPECTED_RESOLVABLE_TOKENS.some(
        ([name]) => name === 'ROUTING_EVIDENCE_SERVICE',
      ),
    ).toBe(true);
  });

  it('serves bound guidance and generation recovery methods', () => {
    expect(surface.registered).toEqual(
      expect.arrayContaining([
        'attention:getSnapshot',
        'usage:getDimensionTotals',
        'enhancedPrompts:cancel',
        'enhancedPrompts:getRunState',
        'wizard:get-generation-run-state',
        'wizard:get-setup-model',
        'wizard:set-setup-model',
        'wizard:generate-skill-draft',
        'wizard:recommend-skills',
        'wizard:recommend-analysis-skills',
        'wizard:get-skill-review',
        'wizard:search-skills',
        'wizard:get-project-guidance',
        'wizard:preview-skills-for-consent',
        'wizard:install-skills-with-consent',
        'wizard:cancel-skill-install',
      ]),
    );
  });

  it('serves lane permission response and replay methods', () => {
    expect(surface.registered).toEqual(
      expect.arrayContaining([
        'agent:permissionResponse',
        'agent:pendingPermissions',
      ]),
    );
  });

  it('does not advertise retired setup and agent methods', () => {
    expect(surface.registered).not.toContain('setup-wizard:launch');
    expect(surface.registered).not.toContain('wizard:recommend-agents');
    expect(surface.registered).not.toContain('wizard:list-agent-packs');
    expect(surface.registered).not.toContain('wizard:plan-pack-install');
    expect(surface.registered).not.toContain('wizard:install-pack-agents');
  });

  it('serves the plugin kept-item and config-home methods (TASK_2026_701 B12)', () => {
    expect(surface.registered).toEqual(
      expect.arrayContaining([
        'plugins:replace-kept-items',
        'plugins:resolve-config-home',
      ]),
    );
    expect(surface.excluded).not.toContain('plugins:replace-kept-items');
    expect(surface.excluded).not.toContain('plugins:resolve-config-home');
  });

  it('serves the capability matrix read on every host that loads the manifest', () => {
    expect(surface.registered).toContain('agent:getCapabilityMatrix');
    expect(surface.excluded).not.toContain('agent:getCapabilityMatrix');
  });

  it('serves every method owned by the live manifest', () => {
    expect(surface.registered).toEqual(
      expect.arrayContaining([
        'agent:previewMessage',
        'agent:sendMessage',
        'agent:getMessageReceipt',
        'agent:listMessageReceipts',
        'agent:getQueuedMessageBody',
        'agent:getLaneComposerOptions',
        'agent:retryMessage',
        'agent:cancelMessage',
        'agent:listParentDeliveries',
        'agent:retryParentDelivery',
        'agent:cancelParentDelivery',
      ]),
    );
    expect(surface.registered).toEqual(manifestMethods);
    expect(surface.registered.length + surface.excluded.length).toBe(
      manifestMethods.length,
    );
  });

  it.each([false, true])(
    'registers the Machines and Pi settings handlers through Electron DI (packaged=%s)',
    async (isPackaged) => {
      const scoped = rootContainer.createChildContainer();
      const resourcesPath = '/opt/Ptah resources/resources';
      const originalResourcesPath = Object.getOwnPropertyDescriptor(
        process,
        'resourcesPath',
      );
      const packaged = jest.replaceProperty(app, 'isPackaged', isPackaged);
      Object.defineProperty(process, 'resourcesPath', {
        configurable: true,
        value: resourcesPath,
      });
      const on = jest.spyOn(ipcMain, 'on');
      const handle = jest.spyOn(ipcMain, 'handle');
      try {
        const { logger: runtimeLogger } = registerPhase0Platform(scoped, {
          appPath: app.getAppPath(),
          userDataPath: app.getPath('userData'),
          logsPath: app.getPath('logs'),
          safeStorage,
          dialog: {
            showMessageBox: jest.fn(),
            showOpenDialog: jest.fn(),
          },
          getWindow: () => null,
        });
        registerOutputStyleServices(scoped, runtimeLogger);
        for (const token of [
          LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING,
          LANE_ROUTING_TOKENS.SCOPE_CHECK_SERVICE,
          LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
          LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG,
          SDK_TOKENS.SDK_NEXT_TURN_REMINDER_QUEUE,
          TOKENS.PTAH_API_BUILDER,
        ]) {
          scoped.register(token, { useValue: {} });
        }
        const registerMethod = jest.fn();
        scoped.register(TOKENS.RPC_HANDLER, { useValue: { registerMethod } });
        scoped.register(TOKENS.WEBVIEW_MANAGER, {
          useValue: { broadcastMessage: jest.fn() },
        });
        registerPhase4Handlers(scoped, runtimeLogger);
        const profile = createElectronRpcHostProfile(scoped, runtimeLogger);
        const step = resolveRpcHandlerPlan(profile).find(
          ({ key }) => key === 'host.remoteMachines',
        );
        expect(step?.ctor).toBe(MachinesRpcHandlers);
        expect(scoped.isRegistered(MachinesRpcHandlers)).toBe(true);
        if (!step) throw new Error('Missing Machines handler');
        scoped.resolve(step.ctor).register();

        const methods = [...MACHINES_RPC_METHOD_NAMES].sort();
        expect(
          registerMethod.mock.calls.map(([method]) => method).sort(),
        ).toEqual(methods);
        expect(
          surface.registered.filter((method) => method.startsWith('machines:')),
        ).toEqual(methods);
        expect(scoped.resolve(MachinesService)).toBe(
          scoped.resolve(MachinesService),
        );
        expect(scoped.resolve(MachineSecurityStore)).toBeInstanceOf(
          MachineSecurityStore,
        );
        expect(scoped.resolve(SshTunnelKeyProvisioner)).toBeInstanceOf(
          SshTunnelKeyProvisioner,
        );
        expect(scoped.resolve(PLATFORM_TOKENS.SECRET_STORAGE)).toEqual(
          expect.objectContaining({ get: expect.any(Function) }),
        );
        expect(scoped.resolve(SshHostTrust)).toHaveProperty('reporter', {
          executable: process.execPath,
          script: isPackaged
            ? resolve(resourcesPath, 'ssh-host-key-candidate.cjs')
            : resolve(
                'apps/ptah-electron/src/activation/ssh-host-key-candidate.cjs',
              ),
        });
        const pi = resolveRpcHandlerPlan(profile).find(
          ({ key }) => key === 'host.piSettings',
        );
        if (!pi) throw new Error('Missing Pi settings handler');
        registerMethod.mockClear();
        scoped.resolve(pi.ctor).register();
        expect(registerMethod).toHaveBeenCalledTimes(1);
        const [[method, invokeSettings]] = registerMethod.mock.calls;
        expect(method).toBe('provider:piSettings');
        const read = () => invokeSettings({ action: 'read' });
        await expect(
          runWithRpcSource({ kind: 'desktop' }, read),
        ).resolves.toMatchObject({
          status: 'unavailable',
          consent: false,
        });
        const settings = jest.fn().mockResolvedValue({ status: 'ready' });
        scoped.register(PI_SETTINGS_PORT, { useValue: settings });
        await expect(read()).rejects.toThrow('desktop window');
        await expect(
          runWithRpcSource(
            { kind: 'remote', deviceId: 'device', clientId: 'client' },
            read,
          ),
        ).resolves.toEqual({ status: 'ready' });
        expect(settings).toHaveBeenCalledTimes(1);
        await expect(
          runWithRpcSource({ kind: 'desktop' }, read),
        ).resolves.toEqual({ status: 'ready' });
        const invalidate = jest.fn();
        scoped.register(AuthRpcHandlers, {
          useValue: {
            invalidateAuthStatusCache: invalidate,
          } as unknown as AuthRpcHandlers,
        });
        const run = (action: string) =>
          runWithRpcSource({ kind: 'desktop' }, () =>
            invokeSettings({ action }),
          );
        await run('read');
        await run('models');
        expect(invalidate).not.toHaveBeenCalled();
        await run('save');
        await run('withdraw');
        expect(invalidate).toHaveBeenCalledTimes(2);
        settings.mockRejectedValueOnce(new Error('reply lost'));
        await expect(run('save')).rejects.toThrow('reply lost');
        expect(invalidate).toHaveBeenCalledTimes(3);
        settings.mockRejectedValueOnce(new Error('invalid request'));
        await expect(
          runWithRpcSource({ kind: 'desktop' }, () => invokeSettings(null)),
        ).rejects.toThrow('invalid request');
        expect(invalidate).toHaveBeenCalledTimes(3);
        expect(on).not.toHaveBeenCalled();
        expect(handle).not.toHaveBeenCalled();
      } finally {
        if (scoped.isRegistered(PLATFORM_TOKENS.OUTPUT_CHANNEL)) {
          scoped
            .resolve<IOutputChannel>(PLATFORM_TOKENS.OUTPUT_CHANNEL)
            .dispose();
        }
        on.mockRestore();
        handle.mockRestore();
        packaged.restore();
        Reflect.deleteProperty(process, 'resourcesPath');
        if (originalResourcesPath)
          Object.defineProperty(
            process,
            'resourcesPath',
            originalResourcesPath,
          );
      }
    },
  );

  it('serves all sixteen review methods', () => {
    const methods =
      RPC_HANDLER_MANIFEST.find((entry) => entry.key === 'review')?.methods ??
      [];
    expect(methods).toHaveLength(16);
    expect(methods).toContain('review:respondToFinding');
    expect(methods).toContain('review:listLanes');
    expect(surface.registered).toEqual(expect.arrayContaining(methods));
    expect(surface.excluded).toEqual(expect.not.arrayContaining(methods));
  });

  it('serves git:watchRoots behind the gitRootWatch capability (TASK_2026_855 D20)', () => {
    expect(surface.registered).toContain('git:watchRoots');
    expect(surface.excluded).not.toContain('git:watchRoots');
  });

  it('serves the session handoff chain (TASK_2026_876)', () => {
    expect(surface.registered).toEqual(
      expect.arrayContaining(['session:handoffChain', 'session:handoffStatus']),
    );
  });

  it('serves the backend-owned follow-up queue methods (TASK_2026_884)', () => {
    const queueMethods = [
      'chat:queued-list',
      'chat:queued-withdraw',
      'chat:queued-steer',
    ];
    expect(surface.registered).toEqual(expect.arrayContaining(queueMethods));
    for (const method of queueMethods) {
      expect(surface.excluded).not.toContain(method);
    }
  });

  it('serves artifact listing and external link opening', () => {
    expect(surface.registered).toEqual(
      expect.arrayContaining(['artifacts:list', 'artifacts:openLink']),
    );
  });

  it('serves file:viewBinary for the display panel (TASK_2026_879)', () => {
    expect(surface.registered).toContain('file:viewBinary');
    expect(surface.excluded).not.toContain('file:viewBinary');
  });

  it('serves the detached Display window methods (TASK_2026_853)', () => {
    expect(surface.registered).toEqual(
      expect.arrayContaining([
        'displayWindow:open',
        'displayWindow:close',
        'displayWindow:status',
        'displayWindow:publishState',
        'displayWindow:getState',
        'displayWindow:action',
      ]),
    );
  });

  it('serves exactly the Space connection and runtime methods', () => {
    expect(
      surface.registered.filter((method) => method.startsWith('space:')).sort(),
    ).toEqual([
      'space:appRequest',
      'space:bindSession',
      'space:close',
      'space:list',
      'space:listConnections',
      'space:navigateResult',
      'space:open',
      'space:removeConnection',
      'space:reportState',
      'space:saveConnection',
    ]);
  });

  it('serves exactly the six Git window methods', () => {
    const methods = [
      'gitWindow:open',
      'gitWindow:close',
      'gitWindow:status',
      'gitWindow:publishScope',
      'gitWindow:getScope',
      'gitWindow:setMode',
    ];
    expect(
      surface.registered
        .filter((method) => method.startsWith('gitWindow:'))
        .sort(),
    ).toEqual([...methods].sort());
    expect(
      surface.excluded.some((method) => method.startsWith('gitWindow:')),
    ).toBe(false);
  });
});

it('includes the complete Electron runtime binding in the DI census', () => {
  expect(EXPECTED_RUNTIME_TOKENS).toEqual(
    expect.arrayContaining([
      ...ELECTRON_NATIVE_CHAT_CORE_TOKENS,
      ...ELECTRON_CODEX_BOUND_TOKENS.slice(1),
    ]),
  );
  expect(new Set(ELECTRON_CODEX_BOUND_TOKENS).size).toBe(5);
  expect(new Set(ELECTRON_NATIVE_CHAT_CORE_TOKENS).size).toBe(3);
});

it('includes all shared skill service tokens in the DI census', () => {
  for (const name of [
    'SKILL_RECOMMENDATION_SERVICE',
    'SKILL_JUDGE_SERVICE',
    'SKILL_DRAFT_GENERATION_SERVICE',
    'SKILL_PROJECT_GUIDANCE_SERVICE',
    'SKILL_SELECTION_SERVICE',
    'SKILL_CONSENT_SERVICE',
  ]) {
    expect(EXPECTED_RESOLVABLE_TOKENS.some(([entry]) => entry === name)).toBe(
      true,
    );
  }
});
