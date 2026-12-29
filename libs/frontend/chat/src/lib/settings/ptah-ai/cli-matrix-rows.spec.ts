import { TestBed } from '@angular/core/testing';
import { CliLaneDefaultCellComponent } from './cli-lane-default-cell.component';
import type {
  CliDetectionResult,
  PtahCliSummary,
} from '@ptah-extension/shared';
import { lanePayerText } from '../../components/molecules/execution-header/execution-header.component';
import {
  AGY_SPAWN_CHOICES,
  cliMatrixRows,
  systemCliDisplayName,
  cliModelDisplay,
  cliVersionLabel,
  type CliMatrixRow,
  type CliMatrixSources,
  type InstanceCliMatrixRow,
  type SystemCliMatrixRow,
} from './cli-matrix-rows';

describe('systemCliDisplayName', () => {
  it('uses the existing system labels and leaves unknown IDs unresolved', () => {
    expect(systemCliDisplayName('codex')).toBe('Codex');
    expect(systemCliDisplayName('codex-api')).toBe('Codex (API)');
    expect(systemCliDisplayName('opencode')).toBe('OpenCode');
    expect(systemCliDisplayName('missing')).toBeNull();
  });
});
import { cliPermissionNote } from './cli-permission-notes';

type Orchestration = NonNullable<CliMatrixSources['orchestration']>;

const detected = (
  cli: CliDetectionResult['cli'],
  installed: boolean,
  extra: Partial<CliDetectionResult> = {},
): CliDetectionResult => ({
  cli,
  installed,
  messagingMode: 'none',
  ...extra,
});

const orchestration = (
  overrides: Partial<Orchestration> = {},
): Orchestration => ({
  detectedClis: [],
  disabledClis: [],
  preferredAgentOrder: [],
  codexModel: '',
  copilotModel: '',
  cursorModel: '',
  antigravityModel: '',
  opencodeModel: '',
  piModel: '',
  codexReasoningEffort: '',
  copilotReasoningEffort: '',
  piReasoningEffort: '',
  ...overrides,
});

const agent = (overrides: Partial<PtahCliSummary> = {}): PtahCliSummary => ({
  id: 'glm-1',
  name: 'Glm',
  providerName: 'Ollama Cloud',
  providerId: 'ollama-cloud',
  hasApiKey: true,
  hasStoredKey: true,
  status: 'available',
  enabled: true,
  modelCount: 12,
  ...overrides,
});

const EMPTY: CliMatrixSources = {
  orchestration: null,
  cliAgents: null,
  cliModels: null,
  cliTest: null,
};
const ids = (rows: readonly CliMatrixRow[]) => rows.map((row) => row.id);
const system = (row: CliMatrixRow | undefined): SystemCliMatrixRow => {
  if (row?.kind !== 'system') throw new Error('expected a system row');
  return row;
};
const instance = (row: CliMatrixRow | undefined): InstanceCliMatrixRow => {
  if (row?.kind !== 'instance') throw new Error('expected an instance row');
  return row;
};

/** The prototype data set (prototypes/final, BRIEF), minus the quota state (D11). */
const PROTOTYPE_ORCHESTRATION = orchestration({
  detectedClis: [
    detected('codex', true, { version: '1.4' }),
    detected('copilot', true, { version: '1.8' }),
    detected('cursor', false),
    detected('antigravity', true, { version: '2.0' }),
    detected('grok', true, { version: '1.0' }),
    detected('opencode', true, { version: '0.9' }),
    detected('pi', false),
    // The host also reports instances through detection; the matrix takes them from cliAgents().
    detected('ptah-cli', true, { ptahCliId: 'glm-1', ptahCliName: 'Glm' }),
  ],
  disabledClis: ['copilot'],
  preferredAgentOrder: ['codex', 'antigravity', 'glm-1', 'copilot'],
  codexModel: 'gpt-5.5-codex',
  codexReasoningEffort: 'medium',
  opencodeModel: 'opencode/nemotron-3-ultra-free',
});
const PROTOTYPE: CliMatrixSources = {
  orchestration: PROTOTYPE_ORCHESTRATION,
  cliAgents: [agent()],
  cliModels: {
    'glm-1': {
      selectedModel: 'glm-5.3:cloud',
      tierMappings: { sonnet: 'glm-5.3', opus: 'glm-4.7', haiku: 'glm-4.5' },
    },
  },
  cliTest: { id: 'glm-1', success: true, latencyMs: 112, reason: null },
};

describe('cliMatrixRows', () => {
  it('is empty while nothing has loaded', () => {
    expect(cliMatrixRows(EMPTY)).toEqual({
      installed: [],
      uninstalled: [],
      missing: [],
    });
  });

  it.each([
    ['needs-key', 'needs-key', true],
    ['unsupported', 'not-installed', false],
    [undefined, 'not-installed', false],
  ] as const)(
    'maps Codex API detection reason %s',
    (codexReason, kind, credentialAction) => {
      const rows = cliMatrixRows({
        ...EMPTY,
        orchestration: orchestration({
          detectedClis: [detected('codex-api', false, { codexReason })],
        }),
      });
      expect(rows.uninstalled[0]).toMatchObject({
        status: { kind },
        credentialAction,
      });
    },
  );

  it.each([
    ['v0.160.0', 'update-codex', false],
    ['codex-cli 0.177.2', 'update-codex', false],
    ['0.177.3', 'needs-key', true],
    ['1.0.0', 'needs-key', true],
  ] as const)(
    'prioritizes the Codex version gate at %s',
    (version, kind, credentialAction) => {
      const result = cliMatrixRows({
        ...EMPTY,
        orchestration: orchestration({
          detectedClis: [
            detected('codex-api', false, { codexReason: 'needs-key' }),
            detected('codex', true, { version }),
          ],
        }),
      });
      expect(result.uninstalled[0]).toMatchObject({
        status: { kind },
        credentialAction,
      });
    },
  );

  it('shares the missing executable between both Codex lanes', () => {
    const result = cliMatrixRows({
      ...EMPTY,
      orchestration: orchestration({
        detectedClis: [detected('codex-api', false), detected('codex', false)],
      }),
    });
    expect(ids(result.uninstalled)).toEqual(['codex']);
  });

  it('groups detected Codex lanes with shared settings and independent enablement', () => {
    const rows = cliMatrixRows({
      ...EMPTY,
      orchestration: orchestration({
        detectedClis: [
          detected('codex', true),
          detected('pi', true),
          detected('codex-api', true, {
            version: '0.177.3',
            codexSource: 'installed',
          }),
        ],
        disabledClis: ['codex'],
        codexModel: 'gpt-5.5-codex',
        codexReasoningEffort: 'medium',
      }),
    });
    expect(ids(rows.installed)).toEqual(['codex', 'codex-api', 'pi']);
    expect(rows.installed[1]).toMatchObject({
      name: 'Codex (API)',
      status: { kind: 'ready' },
      credentialAction: false,
      provider: 'Codex (API)',
      enabled: true,
      codexStatusLine: 'Installed Codex 0.177.3',
      model: { key: 'codexModel', value: 'gpt-5.5-codex' },
      effort: { key: 'codexReasoningEffort', value: 'medium' },
    });
  });

  it('shows the selected Codex executable and safe bundled reason', () => {
    const rows = cliMatrixRows({
      ...EMPTY,
      orchestration: orchestration({
        detectedClis: [
          detected('codex', true, {
            version: '0.165.0',
            codexSource: 'bundled',
            codexReason:
              'Installed Codex 0.160.0 is below the supported minimum 0.165.0; using bundled Codex 0.165.0.',
          }),
        ],
      }),
    });
    expect(system(rows.installed[0]).codexStatusLine).toBe(
      'Bundled Codex 0.165.0 — Installed Codex 0.160.0 is below the supported minimum 0.165.0',
    );
  });

  describe('order and grouping (#71)', () => {
    it('reproduces the prototype: ranked installed rows, then the uninstalled group', () => {
      const rows = cliMatrixRows(PROTOTYPE);
      expect(ids(rows.installed)).toEqual([
        'codex',
        'antigravity',
        'glm-1',
        'copilot',
        'grok',
        'opencode',
      ]);
      expect(ids(rows.uninstalled)).toEqual(['cursor', 'pi']);
    });

    it('skips detection rows that carry a ptahCliId; instances come only from cliAgents()', () => {
      const rows = cliMatrixRows({ ...PROTOTYPE, cliAgents: [] });
      expect(ids(rows.installed)).not.toContain('glm-1');
      expect(rows.installed.every((row) => row.kind === 'system')).toBe(true);
    });

    it('keeps input order (detection, then instances) without a preferred order', () => {
      const rows = cliMatrixRows({
        ...PROTOTYPE,
        orchestration: { ...PROTOTYPE_ORCHESTRATION, preferredAgentOrder: [] },
        cliAgents: [
          agent({ id: 'b', name: 'B' }),
          agent({ id: 'a', name: 'A' }),
        ],
      });
      expect(ids(rows.installed)).toEqual([
        'codex',
        'copilot',
        'antigravity',
        'grok',
        'opencode',
        'b',
        'a',
      ]);
    });

    it('puts unranked ids after ranked ones, keeps their input order and ignores unknown ids', () => {
      const rows = cliMatrixRows({
        ...PROTOTYPE,
        orchestration: {
          ...PROTOTYPE_ORCHESTRATION,
          preferredAgentOrder: ['gone', 'opencode', 'glm-1', 'opencode'],
        },
      });
      expect(ids(rows.installed)).toEqual([
        'opencode',
        'glm-1',
        'codex',
        'copilot',
        'antigravity',
        'grok',
      ]);
    });

    it('does not rank uninstalled CLIs into the installed list', () => {
      const rows = cliMatrixRows({
        ...PROTOTYPE,
        orchestration: {
          ...PROTOTYPE_ORCHESTRATION,
          preferredAgentOrder: ['pi', 'cursor'],
        },
      });
      expect(ids(rows.installed)).not.toContain('pi');
      expect(ids(rows.uninstalled)).toEqual(['cursor', 'pi']);
    });

    it('lists instances without system rows when orchestration has not loaded', () => {
      const rows = cliMatrixRows({ ...EMPTY, cliAgents: [agent()] });
      expect(ids(rows.installed)).toEqual(['glm-1']);
      expect(rows.uninstalled).toEqual([]);
    });

    it('lists a duplicated detection entry once', () => {
      const rows = cliMatrixRows({
        ...EMPTY,
        orchestration: orchestration({
          detectedClis: [detected('codex', true), detected('codex', false)],
        }),
      });
      expect(ids(rows.installed)).toEqual(['codex']);
      expect(rows.uninstalled).toEqual([]);
    });
  });

  describe('system rows (D11: only what detection reports)', () => {
    const rows = cliMatrixRows(PROTOTYPE);
    const row = (id: string) =>
      system(
        [...rows.installed, ...rows.uninstalled].find(
          (entry) => entry.id === id,
        ),
      );

    it('offers two explicit spawn bindings on one agy row with CLI sign-in by default', () => {
      expect(row('antigravity').provider).toBe('Antigravity (subscription)');
      expect(AGY_SPAWN_CHOICES).toEqual([
        {
          label: 'Antigravity (subscription)',
          args: { cli: 'antigravity', nativeConnectionId: 'antigravity-cli' },
        },
        {
          label: 'Antigravity (API)',
          args: { cli: 'antigravity', nativeConnectionId: 'gemini-api' },
        },
      ]);
      for (const choice of AGY_SPAWN_CHOICES) {
        expect(lanePayerText(choice.args)).toBe(choice.label);
      }
    });

    it('copies only explicit agy spawn fields and keeps clipboard errors private', async () => {
      const fixture = TestBed.createComponent(CliLaneDefaultCellComponent);
      fixture.componentRef.setInput('cli', 'antigravity');
      fixture.componentRef.setInput('name', 'Antigravity (subscription)');
      fixture.componentRef.setInput('field', 'permission');
      fixture.componentRef.setInput('showCaption', false);
      const selected = jest.fn();
      fixture.componentInstance.selected.subscribe(selected);
      const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      const writeText = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('sentinel-clipboard-error'));
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });
      try {
        fixture.detectChanges();
        fixture.nativeElement
          .querySelector('[aria-label^="Run payer"]')
          .click();
        fixture.detectChanges();
        await fixture.whenStable();
        for (const choice of AGY_SPAWN_CHOICES) {
          const button = document.querySelector<HTMLButtonElement>(
            `[aria-label="Copy spawn arguments for ${choice.label}"]`,
          );
          expect(button).toBeTruthy();
          button?.click();
          await fixture.whenStable();
          fixture.detectChanges();
          expect(writeText).toHaveBeenLastCalledWith(
            JSON.stringify(choice.args),
          );
        }
        expect(document.body.textContent).toContain('Clipboard unavailable');
        expect(document.body.textContent).not.toContain(
          'sentinel-clipboard-error',
        );
        expect(selected).not.toHaveBeenCalled();
      } finally {
        fixture.destroy();
        if (previous) Object.defineProperty(navigator, 'clipboard', previous);
        else Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    it('never guesses or echoes an unknown payer in a run header', () => {
      const sentinel = 'sentinel-invalid-key';
      for (const nativeConnectionId of [
        undefined,
        sentinel,
        'codex-api',
        'antigravity',
      ]) {
        const text = lanePayerText({ cli: 'antigravity', nativeConnectionId });
        expect(text).toBe('Payer unavailable · No verified connection');
        expect(text).not.toContain(sentinel);
      }
      expect(
        lanePayerText({ cli: 'codex', nativeConnectionId: 'gemini-api' }),
      ).toBeNull();
    });

    it('shows Installed for an installed, enabled CLI with its model, effort and version', () => {
      expect(row('codex')).toMatchObject({
        name: 'Codex',
        status: { kind: 'ready', label: 'Installed', tone: 'success' },
        enabled: true,
        interactive: true,
        version: '1.4',
        versionLabel: 'v1.4',
        codexStatusLine: null,
        provider: 'Codex (subscription)',
        model: { key: 'codexModel', value: 'gpt-5.5-codex' },
        effort: { key: 'codexReasoningEffort', value: 'medium' },
        credentialAction: false,
      });
    });

    it('shows Disabled for a CLI in disabledClis and makes its cells plain text', () => {
      expect(row('copilot')).toMatchObject({
        status: { kind: 'disabled', label: 'Disabled' },
        enabled: false,
        interactive: false,
      });
    });

    it('shows Not installed with no provider and no interactive cells', () => {
      expect(row('pi')).toMatchObject({
        status: { kind: 'not-installed', label: 'Not installed' },
        installed: false,
        interactive: false,
        provider: null,
      });
    });

    it('keeps Not installed for a CLI that is also in disabledClis', () => {
      const disabledPi = cliMatrixRows({
        ...PROTOTYPE,
        orchestration: { ...PROTOTYPE_ORCHESTRATION, disabledClis: ['pi'] },
      });
      expect(
        system(disabledPi.uninstalled.find((entry) => entry.id === 'pi')).status
          .kind,
      ).toBe('not-installed');
    });

    it('keeps Cursor actionable in the Uninstalled group with the Credentials action', () => {
      expect(row('cursor')).toMatchObject({
        status: { kind: 'needs-key', label: 'Needs key', tone: 'warning' },
        installed: false,
        interactive: false,
        credentialAction: true,
      });
    });

    it('shows Cursor Ready once a key resolves, without its "sdk" version', () => {
      const result = cliMatrixRows({
        ...EMPTY,
        orchestration: orchestration({
          detectedClis: [detected('cursor', true, { version: 'sdk' })],
        }),
      });
      expect(system(result.installed[0])).toMatchObject({
        status: { kind: 'ready' },
        version: null,
        credentialAction: true,
        provider: 'Cursor',
      });
    });

    it('exposes effort cells for Antigravity and Grok, while Cursor and opencode have none', () => {
      expect(row('antigravity').effort?.key).toBe('antigravityReasoningEffort');
      expect(row('grok').effort?.key).toBe('grokReasoningEffort');
      expect(row('opencode').effort).toBeNull();
      expect(row('cursor').effort).toBeNull();
      const pi = cliMatrixRows({
        ...EMPTY,
        orchestration: orchestration({
          detectedClis: [detected('pi', true)],
          piModel: 'openai/gpt-4o',
          piReasoningEffort: 'max',
        }),
      });
      expect(system(pi.installed[0])).toMatchObject({
        model: { key: 'piModel', value: 'openai/gpt-4o' },
        effort: { key: 'piReasoningEffort', value: 'max' },
        provider: 'openai',
      });
    });

    it('exposes a Ptah CLI instance effort from its persisted summary', () => {
      const rows = cliMatrixRows({
        ...PROTOTYPE,
        cliAgents: [agent({ reasoningEffort: 'xhigh' })],
      });
      expect(
        instance(rows.installed.find((candidate) => candidate.id === 'glm-1'))
          .effort,
      ).toBe('xhigh');
    });

    it('takes the opencode provider from its provider/model id, and none for the CLI default', () => {
      expect(row('opencode').provider).toBe('opencode');
      const unset = cliMatrixRows({
        ...EMPTY,
        orchestration: orchestration({
          detectedClis: [detected('opencode', true)],
        }),
      });
      expect(system(unset.installed[0]).provider).toBeNull();
    });

    it('treats missing optional model and effort fields as the CLI default', () => {
      const partial = orchestration({
        detectedClis: [detected('antigravity', true), detected('pi', true)],
      });
      const {
        antigravityModel: _a,
        piModel: _p,
        piReasoningEffort: _e,
        ...rest
      } = partial;
      const result = cliMatrixRows({
        ...EMPTY,
        orchestration: rest as Orchestration,
      });
      expect(system(result.installed[0]).model.value).toBe('');
      expect(system(result.installed[1]).effort?.value).toBe('');
    });

    it('never reports a quota or test state for a system CLI', () => {
      for (const entry of [...rows.installed, ...rows.uninstalled]) {
        if (entry.kind !== 'system') continue;
        expect(['ready', 'disabled', 'not-installed', 'needs-key']).toContain(
          entry.status.kind,
        );
        expect('lastTest' in entry).toBe(false);
      }
    });

    it('attaches the lane permission notes', () => {
      expect(row('codex').permission).toEqual(cliPermissionNote('codex'));
      expect(row('copilot').permission).toEqual(cliPermissionNote('copilot'));
    });
  });

  describe('Ptah instance rows', () => {
    const glm = (
      overrides: Partial<PtahCliSummary> = {},
      sources: Partial<CliMatrixSources> = {},
    ) =>
      instance(
        cliMatrixRows({
          ...PROTOTYPE,
          cliAgents: [agent(overrides)],
          ...sources,
        }).installed.find((row) => row.kind === 'instance'),
      );

    it.each(['available', 'error', 'initializing', 'unconfigured'] as const)(
      'shows install state for runtime %s',
      (status) => {
        expect(glm({ status }).status).toEqual({
          kind: 'ready',
          label: 'Installed',
          tone: 'success',
        });
      },
    );
    it('preserves error and initializing runtime states beside install status', () => {
      expect(glm({ status: 'error' }).runtimeStatus).toBe('Error');
      expect(glm({ status: 'initializing' }).runtimeStatus).toBe(
        'Initializing',
      );
      expect(glm({ status: 'available' }).runtimeStatus).toBeNull();
    });

    it('shows Disabled for a switched-off instance whatever its runtime status', () => {
      expect(glm({ enabled: false, status: 'error' })).toMatchObject({
        status: { kind: 'disabled', label: 'Disabled' },
        enabled: false,
        interactive: false,
      });
    });

    it('derives the key status from hasStoredKey and hasApiKey (#44)', () => {
      expect(glm({ hasStoredKey: true, hasApiKey: true }).keyStatus).toEqual({
        kind: 'key-set',
        label: 'Key set',
      });
      expect(glm({ hasStoredKey: false, hasApiKey: true }).keyStatus).toEqual({
        kind: 'keyless',
        label: 'Cloud sign-in',
      });
      expect(
        glm({ hasStoredKey: false, hasApiKey: true, providerId: 'ollama' })
          .keyStatus,
      ).toEqual({ kind: 'keyless', label: 'No key needed' });
      expect(
        glm({ hasStoredKey: false, hasApiKey: false, providerId: 'anthropic' })
          .keyStatus,
      ).toEqual({ kind: 'missing', label: 'No API key' });
    });

    it('shows tier badges in Sonnet, Opus, Haiku order (#54)', () => {
      expect(glm().tiers).toEqual([
        { tier: 'sonnet', label: 'Sonnet', model: 'glm-5.3' },
        { tier: 'opus', label: 'Opus', model: 'glm-4.7' },
        { tier: 'haiku', label: 'Haiku', model: 'glm-4.5' },
      ]);
    });

    it('drops blank tier mappings and keeps an empty list when none is mapped', () => {
      expect(
        glm(
          {},
          {
            cliModels: {
              'glm-1': { tierMappings: { sonnet: '  ', haiku: 'glm-4.5' } },
            },
          },
        ).tiers,
      ).toEqual([{ tier: 'haiku', label: 'Haiku', model: 'glm-4.5' }]);
      expect(glm({}, { cliModels: { 'glm-1': {} } })).toMatchObject({
        tiers: [],
        selectedModel: '',
      });
    });

    it('reports tiers and model as unknown while cliModels has not loaded or lacks the instance', () => {
      expect(glm({}, { cliModels: null })).toMatchObject({
        tiers: null,
        selectedModel: null,
      });
      expect(
        glm({}, { cliModels: { other: { selectedModel: 'x' } } }),
      ).toMatchObject({ tiers: null, selectedModel: null });
    });

    it('carries the saved direct model and the provider connection', () => {
      expect(glm()).toMatchObject({
        selectedModel: 'glm-5.3:cloud',
        provider: 'Ollama Cloud',
        providerId: 'ollama-cloud',
      });
    });

    it('carries the last test result (#52) only for the instance that was tested', () => {
      expect(glm().lastTest).toEqual({
        success: true,
        latencyMs: 112,
        reason: null,
      });
      expect(
        glm(
          {},
          {
            cliTest: {
              id: 'other',
              success: false,
              latencyMs: null,
              reason: 'Timed out.',
            },
          },
        ).lastTest,
      ).toBeNull();
      expect(glm({}, { cliTest: null }).lastTest).toBeNull();
      expect(
        glm(
          {},
          {
            cliTest: {
              id: 'glm-1',
              success: false,
              latencyMs: null,
              reason: 'Invalid API key.',
            },
          },
        ).lastTest,
      ).toEqual({
        success: false,
        latencyMs: null,
        reason: 'Invalid API key.',
      });
    });

    it('uses the Ptah instance permission note', () => {
      expect(glm().permission).toEqual(cliPermissionNote('ptah-cli'));
    });
  });
});

describe('Batch 52: live CLI values', () => {
  it.each([
    ['codex-cli 0.155.1', 'v0.155.1'],
    ['opencode v2.0.12', 'v2.0.12'],
    ['GitHub Copilot CLI 1.0.83.', 'v1.0.83'],
    ['1.2.14', 'v1.2.14'],
    ['pi 0.9.0-beta.2 (build 7)', 'v0.9.0-beta.2'],
    ['  2024 edition  ', '2024 edition'],
    ['grok 1.0.46\nUsage: grok models\nstdout follows', 'v1.0.46'],
    ['Usage: grok models\nlisted below', ''],
  ])(
    'cliVersionLabel(%j) is %j: one version token, never "v" + the CLI name',
    (raw, label) => {
      expect(cliVersionLabel(raw)).toBe(label);
    },
  );

  it('a row keeps the raw line (for the title) and shows the label', () => {
    const rows = cliMatrixRows({
      orchestration: orchestration({
        detectedClis: [
          detected('codex', true, { version: 'codex-cli 0.155.1' }),
        ],
      }),
      cliAgents: [],
      cliModels: null,
      cliTest: null,
    });
    expect(rows.installed[0]).toMatchObject({
      version: 'codex-cli 0.155.1',
      versionLabel: 'v0.155.1',
      codexStatusLine: null,
    });
  });

  it('cliModelDisplay shows the id of an "id<TAB>name" value, with the name in the title; a plain value is itself', () => {
    expect(
      cliModelDisplay('claude-sonnet-4-6	Claude Sonnet 4.6 (Thinking)'),
    ).toEqual({
      label: 'claude-sonnet-4-6',
      title: 'claude-sonnet-4-6 (Claude Sonnet 4.6 (Thinking))',
    });
    expect(cliModelDisplay('Gemini 3.1 Pro (High)')).toEqual({
      label: 'Gemini 3.1 Pro (High)',
      title: 'Gemini 3.1 Pro (High)',
    });
    expect(cliModelDisplay('')).toEqual({ label: '', title: '' });
    expect(cliModelDisplay('usage: grok models\nmodel-a\nmodel-b')).toEqual({
      label: 'Model unavailable',
      title: 'Model unavailable',
    });
  });
});

describe('partial orchestration arrays', () => {
  it.each([undefined, null, {}, 'codex'])(
    'keeps instance rows for detectedClis=%p',
    (value) => {
      const malformed = { ...PROTOTYPE_ORCHESTRATION };
      Object.defineProperty(malformed, 'detectedClis', { value });
      const rows = cliMatrixRows({ ...PROTOTYPE, orchestration: malformed });
      expect(rows.installed.map((row) => row.id)).toContain('glm-1');
      expect(rows.missing).toContain('detectedClis');
    },
  );
  it.each(['disabledClis', 'preferredAgentOrder'] as const)(
    'guards %s and keeps system rows',
    (field) => {
      const malformed = { ...PROTOTYPE_ORCHESTRATION };
      Object.defineProperty(malformed, field, { value: {} });
      const rows = cliMatrixRows({ ...PROTOTYPE, orchestration: malformed });
      expect(rows.installed.map((row) => row.id)).toContain('codex');
      expect(rows.missing).toContain(field);
    },
  );
  it('includes boundary validation failures without duplicate fields', () => {
    const rows = cliMatrixRows({
      ...PROTOTYPE,
      orchestration: {
        ...PROTOTYPE_ORCHESTRATION,
        missingFields: ['detectedClis', 'codexModel'],
      },
    });
    expect(rows.missing).toEqual(['detectedClis', 'codexModel']);
  });
});

describe('partial CLI summaries', () => {
  it('keeps system rows when the summary source is not an array', () => {
    const sources = { ...PROTOTYPE };
    Object.defineProperty(sources, 'cliAgents', { value: {} });
    const rows = cliMatrixRows(sources);
    expect(ids(rows.installed)).toContain('codex');
    expect(ids(rows.installed)).not.toContain('glm-1');
    expect(rows.missing).toEqual(['cliAgents']);
  });
  it('keeps system and retained instance rows when the boundary reports rejected summaries', () => {
    const cliAgents = Object.assign([agent()], {
      missingFields: ['cliAgents'],
    });
    const rows = cliMatrixRows({ ...PROTOTYPE, cliAgents });
    expect(ids(rows.installed)).toEqual(
      expect.arrayContaining(['codex', 'glm-1']),
    );
    expect(rows.missing).toEqual(['cliAgents']);
  });
});
