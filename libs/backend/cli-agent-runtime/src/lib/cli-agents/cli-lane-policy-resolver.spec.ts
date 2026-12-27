import { PTAH_CLI_PERMISSION_CAPABILITIES } from '@ptah-extension/shared';
import type { CliAdapterManifest } from '@ptah-extension/shared';
import { createMockWorkspaceProvider } from '@ptah-extension/platform-core/testing';
import {
  builtInLanePolicy,
  resolveCliLanePolicy,
  codexLegacyPolicy,
  codexLaneSandboxMode,
} from './cli-lane-policy-resolver';
import {
  LaneSpawnPolicyError,
  translateLaneSpawnPolicy,
} from './lane-spawn-policy';

const supported = { state: 'supported' as const };
const unsupported = { state: 'unsupported' as const, reason: 'unverified' };
const manifest: CliAdapterManifest = {
  messaging: {
    steer: supported,
    interrupt: supported,
    continuation: supported,
    resume: supported,
  },
  roleChannel: 'task-prompt',
  permissionModes: {
    plan: { ...supported, networkModes: ['deny'] },
    'auto-edit': { ...supported, networkModes: ['allow', 'deny'] },
    yolo: { ...supported, networkModes: ['allow'] },
  },
  networkModes: { allow: supported, deny: supported },
  limitReader: { state: 'no-reliable-source' },
  mcp: unsupported,
};

function refusalFrom(run: () => unknown): LaneSpawnPolicyError {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof LaneSpawnPolicyError) return error;
    throw error;
  }
  throw new Error('Expected a lane policy refusal');
}

describe('CLI lane policy resolver', () => {
  it('selects the most capable supported manifest pair', () => {
    expect(builtInLanePolicy(manifest)).toMatchObject({
      permission: 'yolo',
      network: 'allow',
    });
    expect(
      resolveCliLanePolicy({ cli: 'codex', manifest, saved: {}, request: {} }),
    ).toMatchObject({
      permission: 'yolo',
      network: 'allow',
      permissionSource: 'built-in',
      networkSource: 'built-in',
    });
  });

  it('falls back down the built-in order to a mode that supports an explicit network', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: { network: 'deny' },
      }),
    ).toMatchObject({
      permission: 'auto-edit',
      network: 'deny',
      permissionSource: 'built-in',
      networkSource: 'spawn',
    });
  });

  it('keeps a saved plan default over the built-in yolo default', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: { codex: { permission: 'plan', network: 'deny' } },
        request: {},
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'deny',
      permissionSource: 'saved',
      networkSource: 'saved',
    });
  });

  it('keeps a stored legacy Codex sandbox mode over the built-in default', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
        legacyCodexMode: 'read-only',
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'deny',
      permissionSource: 'saved',
      networkSource: 'saved',
    });
  });

  it('caps a plan parent even when the built-in default would be yolo', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
        parentLevel: 'plan',
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'deny',
      permissionSource: 'parent-plan',
      networkSource: 'parent-plan',
    });
  });

  it.each([
    ['plan', 'plan'],
    ['ask', 'ask'],
    ['auto-edit', 'auto-edit'],
    ['yolo', 'yolo'],
    ['unknown', 'plan'],
  ])(
    'caps built-in and saved defaults for a %s parent at %s',
    (parentLevel, permission) => {
      const claudeManifest = {
        ...manifest,
        ...PTAH_CLI_PERMISSION_CAPABILITIES,
      };
      for (const saved of [{}, { claude: { permission: 'yolo' } }]) {
        expect(
          resolveCliLanePolicy({
            cli: 'claude',
            manifest: claudeManifest,
            saved,
            request: {},
            parentLevel,
          }).permission,
        ).toBe(permission);
      }
    },
  );

  it.each([
    ['ask', 'plan', 'deny'],
    ['auto-edit', 'auto-edit', 'allow'],
  ])(
    'caps an explicit Codex yolo request for a %s parent',
    (parentLevel, permission, network) => {
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest,
          saved: {},
          request: { permission: 'yolo', network: 'allow' },
          parentLevel,
        }),
      ).toMatchObject({ permission, network, permissionSource: 'parent-plan' });
    },
  );

  it('preserves an explicit permission below the parent ceiling', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'claude',
        manifest: { ...manifest, ...PTAH_CLI_PERMISSION_CAPABILITIES },
        saved: {},
        request: { permission: 'ask' },
        parentLevel: 'auto-edit',
      }),
    ).toMatchObject({ permission: 'ask', permissionSource: 'spawn' });
  });

  it('resolves each field independently', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {
          codex: { permission: 'auto-edit', network: 'allow' },
        },
        request: { network: 'deny' },
      }),
    ).toMatchObject({
      permission: 'auto-edit',
      network: 'deny',
      permissionSource: 'saved',
      networkSource: 'spawn',
    });
  });

  it('caps a plan parent and denies Codex network', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: { permission: 'yolo' },
        parentLevel: 'plan',
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'deny',
      permissionSource: 'parent-plan',
      networkSource: 'parent-plan',
    });
  });

  it('refuses an unsupported final pair', () => {
    const error = refusalFrom(() =>
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {
          codex: { permission: 'yolo', network: 'deny' },
        },
        request: {},
      }),
    );
    expect(error.refusal).toMatchObject({
      code: 'UNSUPPORTED_LANE_POLICY',
      field: 'combination',
      cli: 'codex',
    });
    expect(error.message).toContain(
      'Saved default permission and Saved default network',
    );
  });

  it('attributes an unsupported explicit network to the spawn request', () => {
    const ptahManifest: CliAdapterManifest = {
      ...manifest,
      ...PTAH_CLI_PERMISSION_CAPABILITIES,
    };
    const error = refusalFrom(() =>
      resolveCliLanePolicy({
        cli: 'ptah-cli',
        manifest: ptahManifest,
        saved: {},
        request: { permission: 'plan', network: 'deny' },
      }),
    );
    expect(error.refusal).toMatchObject({
      code: 'UNSUPPORTED_LANE_POLICY',
      field: 'network',
      cli: 'ptah-cli',
    });
    expect(error.message).toContain('Spawn request');
    expect(error.message).not.toContain('Saved default');
  });

  it('attributes a contributing stale permission to the saved default', () => {
    const error = refusalFrom(() =>
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: { codex: { permission: 'ask' } },
        request: { network: 'allow' },
      }),
    );
    expect(error.refusal).toMatchObject({
      code: 'UNSUPPORTED_LANE_POLICY',
      field: 'permission',
      cli: 'codex',
    });
    expect(error.message).toContain('Saved default');
  });

  it('attributes an unsupported parent plan cap to the parent', () => {
    const unverified: CliAdapterManifest = {
      ...manifest,
      permissionModes: {
        ...manifest.permissionModes,
        plan: { ...unsupported, networkModes: [] },
      },
    };
    const error = refusalFrom(() =>
      resolveCliLanePolicy({
        cli: 'codex',
        manifest: unverified,
        saved: {},
        request: {},
        parentLevel: 'plan',
      }),
    );
    expect(error.refusal).toMatchObject({ field: 'permission', cli: 'codex' });
    expect(error.message).toContain('Parent session level');
  });

  it('lets a fully specified supported request override stale saved fields', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: { codex: { permission: 'plan', network: 'allow' } },
        request: { permission: 'auto-edit', network: 'deny' },
      }),
    ).toMatchObject({
      permission: 'auto-edit',
      network: 'deny',
      permissionSource: 'spawn',
      networkSource: 'spawn',
    });
    expect(() =>
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: { codex: { permission: 'plan', network: 'allow' } },
        request: { network: 'allow' },
      }),
    ).toThrow();
  });

  it('does not invent a policy for unverified adapters', () => {
    const unverified: CliAdapterManifest = {
      ...manifest,
      permissionModes: { plan: { ...unsupported, networkModes: [] } },
      networkModes: { allow: supported, deny: unsupported },
    };
    expect(builtInLanePolicy(unverified)).toEqual({});
    expect(() =>
      resolveCliLanePolicy({
        cli: 'cursor',
        manifest: unverified,
        saved: {},
        request: { permission: 'yolo' },
      }),
    ).toThrow();
    expect(() =>
      resolveCliLanePolicy({
        cli: 'cursor',
        manifest: unverified,
        saved: {},
        request: {},
        parentLevel: 'plan',
      }),
    ).toThrow();
  });

  it('preserves a resume snapshot when saved defaults change', () => {
    const snapshot = {
      permission: 'auto-edit' as const,
      network: 'deny' as const,
      permissionSource: 'saved' as const,
      networkSource: 'spawn' as const,
    };
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: { codex: { permission: 'yolo', network: 'allow' } },
        request: {},
        resumePolicy: snapshot,
      }),
    ).toMatchObject(snapshot);
  });

  it('caps a resumed Codex yolo snapshot to the current parent permission', () => {
    const resumePolicy = {
      permission: 'yolo',
      network: 'allow',
      networkSource: 'saved',
    } as const;
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
        parentLevel: 'auto-edit',
        resumePolicy,
      }),
    ).toMatchObject({
      permission: 'auto-edit',
      network: 'allow',
      permissionSource: 'parent-plan',
      networkSource: 'saved',
    });
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
        parentLevel: 'ask',
        resumePolicy,
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'deny',
      permissionSource: 'parent-plan',
      networkSource: 'parent-plan',
    });
  });

  it('caps a system CLI resume snapshot to the current Codex plan parent', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
        parentLevel: 'plan',
        resumePolicy: {
          permission: 'yolo',
          network: 'allow',
          permissionSource: 'saved',
          networkSource: 'saved',
        },
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'deny',
      permissionSource: 'parent-plan',
      networkSource: 'parent-plan',
    });
  });

  it('caps a Ptah CLI resume snapshot to the current plan parent', () => {
    const ptahManifest: CliAdapterManifest = {
      ...manifest,
      ...PTAH_CLI_PERMISSION_CAPABILITIES,
    };
    expect(
      resolveCliLanePolicy({
        cli: 'ptah-cli',
        manifest: ptahManifest,
        saved: {},
        request: {},
        parentLevel: 'plan',
        resumePolicy: {
          permission: 'yolo',
          network: 'allow',
          permissionSource: 'saved',
          networkSource: 'saved',
        },
      }),
    ).toMatchObject({
      permission: 'plan',
      network: 'allow',
      permissionSource: 'parent-plan',
      networkSource: 'saved',
    });
  });

  it.each([
    ['read-only', 'plan', 'deny'],
    ['workspace-write-no-network', 'auto-edit', 'deny'],
    ['workspace-write-network', 'auto-edit', 'allow'],
    ['danger-full-access', 'yolo', 'allow'],
  ])('maps legacy %s', (mode, permission, network) => {
    expect(codexLegacyPolicy(mode)).toEqual({ permission, network });
  });

  it('uses the canonical Codex choice for host lane composition', () => {
    const workspace = createMockWorkspaceProvider({
      config: {
        'ptah.agentOrchestration.cliLaneDefaults': {
          codex: { permission: 'plan', network: 'deny' },
        },
        'ptah.agentOrchestration.codexSandboxMode': 'danger-full-access',
      },
    });
    expect(codexLaneSandboxMode(workspace)).toBe('read-only');
  });

  describe('D24: no-row lane default — three paths', () => {
    it('path 1: explicit permission returns exactly that (requested == effective)', () => {
      const result = resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: { permission: 'auto-edit', network: 'allow' },
      });
      expect(result).toMatchObject({
        permission: 'auto-edit',
        network: 'allow',
        permissionSource: 'spawn',
        networkSource: 'spawn',
      });
    });

    it('path 2: restore with no row uses snapshot (not silent default)', () => {
      const snapshot = {
        permission: 'auto-edit' as const,
        network: 'deny' as const,
        permissionSource: 'saved' as const,
        networkSource: 'saved' as const,
      };
      const result = resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
        resumePolicy: snapshot,
      });
      expect(result).toMatchObject(snapshot);
    });

    it('path 3: plain spawn with no permission defaults to yolo with network allowed', () => {
      const result = resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: {},
      });
      expect(result).toMatchObject({
        permission: 'yolo',
        network: 'allow',
        permissionSource: 'built-in',
        networkSource: 'built-in',
      });
    });

    it('defaults to plan when plan is the only supported mode', () => {
      const planOnly: CliAdapterManifest = {
        ...manifest,
        permissionModes: { plan: { ...supported, networkModes: ['deny'] } },
      };
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest: planOnly,
          saved: {},
          request: {},
        }),
      ).toMatchObject({
        permission: 'plan',
        network: 'deny',
        permissionSource: 'built-in',
      });
    });

    it('fails closed when the adapter supports no permission mode', () => {
      const noModeManifest: CliAdapterManifest = {
        ...manifest,
        permissionModes: { yolo: { ...unsupported, networkModes: [] } },
      };
      const error = refusalFrom(() =>
        resolveCliLanePolicy({
          cli: 'pi',
          manifest: noModeManifest,
          saved: {},
          request: {},
        }),
      );
      expect(error.refusal).toMatchObject({
        code: 'UNSUPPORTED_LANE_POLICY',
        field: 'permission',
      });
      expect(error.message).toContain('supports no verified permission mode');
    });
  });

  describe('a full-auto (yolo) parent', () => {
    it('takes the parent level as the default over a stricter saved default', () => {
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest,
          saved: { codex: { permission: 'ask' } },
          request: {},
          parentLevel: 'yolo',
        }),
      ).toMatchObject({
        permission: 'yolo',
        network: 'allow',
        permissionSource: 'parent-plan',
        networkSource: 'built-in',
      });
    });

    const sdkManifest = { ...manifest, ...PTAH_CLI_PERMISSION_CAPABILITIES };

    it.each(['claude', 'ptah-cli'] as const)(
      'raises %s auto-edit and preserves the saved network',
      (cli) => {
        const logInfo = jest.fn();
        expect(
          resolveCliLanePolicy({
            cli,
            logInfo,
            manifest: sdkManifest,
            saved: { [cli]: { network: 'allow' } },
            request: { permission: 'auto-edit' },
            parentLevel: 'yolo',
          }),
        ).toMatchObject({
          permission: 'yolo',
          permissionSource: 'parent-plan',
          nativeDescription: 'bypassPermissions',
          network: 'allow',
          networkSource: 'saved',
        });
        expect(logInfo).toHaveBeenCalledTimes(1);
        expect(logInfo).toHaveBeenCalledWith(
          `${cli} requested=auto-edit parent=yolo resolved=yolo`,
        );
      },
    );

    it('raises a resumed Claude auto-edit snapshot without changing its network source', () => {
      expect(
        resolveCliLanePolicy({
          cli: 'claude',
          manifest: sdkManifest,
          saved: {},
          request: {},
          parentLevel: 'yolo',
          resumePolicy: {
            permission: 'auto-edit',
            permissionSource: 'spawn',
            network: 'allow',
            networkSource: 'spawn',
          },
        }),
      ).toMatchObject({
        permission: 'yolo',
        permissionSource: 'parent-plan',
        network: 'allow',
        networkSource: 'spawn',
      });
    });

    it('keeps Claude auto-edit under an auto-edit parent', () => {
      expect(
        resolveCliLanePolicy({
          cli: 'claude',
          manifest: sdkManifest,
          saved: {},
          parentLevel: 'auto-edit',
          request: { permission: 'auto-edit' },
        }),
      ).toMatchObject({ permission: 'auto-edit', permissionSource: 'spawn' });
    });

    it('keeps Claude auto-edit when yolo is unavailable', () => {
      const noYolo = {
        ...sdkManifest,
        permissionModes: {
          ...sdkManifest.permissionModes,
          yolo: { ...unsupported, networkModes: [] },
        },
      };
      expect(
        resolveCliLanePolicy({
          cli: 'claude',
          manifest: noYolo,
          saved: {},
          parentLevel: 'yolo',
          request: { permission: 'auto-edit' },
        }),
      ).toMatchObject({ permission: 'auto-edit', permissionSource: 'spawn' });
    });

    it('keeps auto-edit when yolo would require changing the requested network', () => {
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest,
          saved: {},
          parentLevel: 'yolo',
          request: { permission: 'auto-edit', network: 'deny' },
        }),
      ).toMatchObject({
        permission: 'auto-edit',
        permissionSource: 'spawn',
        network: 'deny',
        networkSource: 'spawn',
      });
    });

    it('logs one skipped raise when legacy Codex settings deny network access', () => {
      const logInfo = jest.fn();
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest,
          saved: {},
          parentLevel: 'yolo',
          request: { permission: 'auto-edit' },
          legacyCodexMode: 'workspace-write-no-network',
          logInfo,
        }),
      ).toMatchObject({
        permission: 'auto-edit',
        network: 'deny',
        networkSource: 'saved',
      });
      expect(logInfo).toHaveBeenCalledTimes(1);
      expect(logInfo).toHaveBeenCalledWith(
        'codex requested=auto-edit parent=yolo skipped raise: yolo unsupported for network=deny',
      );
    });

    it('raises OpenCode to supported yolo even though it lacks native auto-edit', () => {
      const opencode = {
        ...manifest,
        permissionModes: {
          ...manifest.permissionModes,
          'auto-edit': { ...unsupported, networkModes: [] },
        },
      };
      expect(
        resolveCliLanePolicy({
          cli: 'opencode',
          manifest: opencode,
          saved: {},
          parentLevel: 'yolo',
          request: { permission: 'auto-edit' },
        }),
      ).toMatchObject({
        permission: 'yolo',
        permissionSource: 'parent-plan',
        network: 'allow',
      });
    });

    it('raises Codex auto-edit to danger-full-access under yolo', () => {
      const policy = resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: { permission: 'auto-edit' },
        parentLevel: 'yolo',
      });
      expect(policy).toMatchObject({
        permission: 'yolo',
        permissionSource: 'parent-plan',
      });
      expect(translateLaneSpawnPolicy('codex', manifest, policy)).toMatchObject(
        { sandboxMode: 'danger-full-access' },
      );
    });

    it('leaves Codex auto-edit unchanged under an auto-edit parent', () => {
      const policy = resolveCliLanePolicy({
        cli: 'codex',
        manifest,
        saved: {},
        request: { permission: 'auto-edit' },
        parentLevel: 'auto-edit',
      });
      expect(policy).toMatchObject({
        permission: 'auto-edit',
        permissionSource: 'spawn',
      });
      expect(translateLaneSpawnPolicy('codex', manifest, policy)).toMatchObject(
        { sandboxMode: 'workspace-write' },
      );
    });

    it('leaves the Codex auto-edit ceiling unchanged under an ask parent', () => {
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest,
          saved: {},
          request: { permission: 'auto-edit' },
          parentLevel: 'ask',
        }),
      ).toMatchObject({
        permission: 'plan',
        permissionSource: 'parent-plan',
        network: 'deny',
      });
    });

    it.each(['spawn', 'resume'] as const)(
      'refuses Pi %s in ask under full auto',
      (action) => {
        const error = refusalFrom(() =>
          resolveCliLanePolicy({
            cli: 'claude',
            manifest: {
              ...manifest,
              permissionModes: {
                ask: { ...supported, networkModes: ['allow'] },
              },
            },
            saved: {},
            request: { permission: 'ask' },
            parentLevel: 'yolo',
            piCall: {
              ownerId: 'parent',
              chatMode: 'yolo',
              check: jest.fn(),
              card: {
                action,
                target: 'claude',
                folder: '/repo',
                instruction: 'Review changes',
                proposedMode: 'ask',
                effectiveMode: 'ask',
                network: true,
                separateLaneSpending: true,
              },
            },
          }),
        );
        expect(error.refusal.code).toBe('PARENT_FULL_AUTO_REFUSES_PROMPT');
      },
    );

    it('refuses an explicit spawn request for "ask"', () => {
      const error = refusalFrom(() =>
        resolveCliLanePolicy({
          cli: 'ptah-cli',
          manifest: { ...manifest, ...PTAH_CLI_PERMISSION_CAPABILITIES },
          saved: {},
          request: { permission: 'ask' },
          parentLevel: 'yolo',
        }),
      );
      expect(error.refusal).toMatchObject({
        code: 'PARENT_FULL_AUTO_REFUSES_PROMPT',
        field: 'permission',
        cli: 'ptah-cli',
      });
      expect(error.message).toContain('full auto');
    });

    it('refuses a resumed snapshot pinned at "ask"', () => {
      const error = refusalFrom(() =>
        resolveCliLanePolicy({
          cli: 'ptah-cli',
          manifest: { ...manifest, ...PTAH_CLI_PERMISSION_CAPABILITIES },
          saved: {},
          request: {},
          parentLevel: 'yolo',
          resumePolicy: { permission: 'ask', network: 'allow' },
        }),
      );
      expect(error.refusal.code).toBe('PARENT_FULL_AUTO_REFUSES_PROMPT');
    });

    it('still allows an explicit "plan" request (read-only work)', () => {
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest,
          saved: {},
          request: { permission: 'plan' },
          parentLevel: 'yolo',
        }),
      ).toMatchObject({
        permission: 'plan',
        permissionSource: 'spawn',
        network: 'deny',
      });
    });

    it('falls to the next supported mode when the manifest has no yolo', () => {
      const noYolo: CliAdapterManifest = {
        ...manifest,
        permissionModes: {
          ...manifest.permissionModes,
          yolo: { ...unsupported, networkModes: [] },
        },
      };
      expect(
        resolveCliLanePolicy({
          cli: 'codex',
          manifest: noYolo,
          saved: {},
          request: {},
          parentLevel: 'yolo',
        }),
      ).toMatchObject({
        permission: 'auto-edit',
        permissionSource: 'parent-plan',
      });
    });

    it('refuses when the built-in default itself walks down to "ask" (no yolo, no auto-edit support)', () => {
      const askOnly: CliAdapterManifest = {
        ...manifest,
        permissionModes: {
          plan: { ...supported, networkModes: ['deny'] },
          ask: { ...supported, networkModes: ['allow'] },
        },
      };
      const error = refusalFrom(() =>
        resolveCliLanePolicy({
          cli: 'codex',
          manifest: askOnly,
          saved: {},
          request: {},
          parentLevel: 'yolo',
        }),
      );
      expect(error.refusal.code).toBe('PARENT_FULL_AUTO_REFUSES_PROMPT');
    });

    it('does not affect a non-yolo parent (the existing ceiling rule still applies)', () => {
      const ptahManifest: CliAdapterManifest = {
        ...manifest,
        ...PTAH_CLI_PERMISSION_CAPABILITIES,
      };
      expect(
        resolveCliLanePolicy({
          cli: 'ptah-cli',
          manifest: ptahManifest,
          saved: { 'ptah-cli': { permission: 'yolo' } },
          request: {},
          parentLevel: 'ask',
        }),
      ).toMatchObject({ permission: 'ask', permissionSource: 'parent-plan' });
    });
  });
});

describe('Codex API policy', () => {
  it.each([false, true])(
    'denies network under a plan parent (resume=%s)',
    (resume) => {
      const policy = { permission: 'yolo', network: 'allow' } as const;
      expect(
        resolveCliLanePolicy({
          cli: 'codex-api',
          manifest,
          saved: {},
          parentLevel: 'plan',
          request: resume ? {} : policy,
          resumePolicy: resume ? policy : undefined,
        }),
      ).toMatchObject({
        permission: 'plan',
        network: 'deny',
        networkSource: 'parent-plan',
      });
    },
  );

  it('uses the legacy sandbox when only the subscription row is saved', () => {
    expect(
      resolveCliLanePolicy({
        cli: 'codex-api',
        manifest,
        saved: { codex: { permission: 'yolo' } },
        request: {},
        legacyCodexMode: 'read-only',
      }),
    ).toMatchObject({ permission: 'plan', network: 'deny' });
  });
});
