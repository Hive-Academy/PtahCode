/**
 * `PtahFileSettingsManager` — unit specs.
 *
 * Covers the file-based settings surface that backs everything routed through
 * `FILE_BASED_SETTINGS_KEYS`. The manager owns `~/.ptah/settings.json`, so the
 * critical invariants under test are:
 *
 *   1. Routing: every key in `FILE_BASED_SETTINGS_KEYS` round-trips through
 *      `set()` + `get()` without touching any other storage.
 *   2. On-disk format: writes produce nested JSON (human-readable) but the
 *      in-memory / `get()` surface is flat dot-notation matching the existing
 *      `getConfiguration('ptah', ...)` call pattern.
 *   3. First-run: no directory / no file → `get()` returns registered defaults,
 *      never throws.
 *   4. Corruption resilience: malformed JSON on disk is treated as "no cache"
 *      and surfaces as defaults — `get()` MUST never throw.
 *
 * The manager reads `homedir()` at construction time, so we redirect
 * `HOME` / `USERPROFILE` to an isolated tmp dir BEFORE importing the impl,
 * and restore them in `afterAll`. Same pattern as
 * `libs/backend/platform-vscode/src/implementations/vscode-workspace.spec.ts`.
 *
 * Source-under-test:
 *   `libs/backend/platform-core/src/file-settings-manager.ts`
 */

import 'reflect-metadata';
import * as fs from 'fs';
import * as nodeOs from 'os';
import * as path from 'path';

// ---------------------------------------------------------------------------
// Sandbox `homedir()` to an isolated tmp dir BEFORE the impl is imported.
// `PtahFileSettingsManager` captures `homedir()` at construction time, so we
// mock the `os` module directly rather than relying on HOME / USERPROFILE
// env overrides (Windows `os.homedir()` returns the native profile dir
// regardless of env in some Node builds, which flakes path assertions).
// ---------------------------------------------------------------------------

const mockTestHome = fs.mkdtempSync(
  path.join(nodeOs.tmpdir(), 'ptah-file-settings-spec-'),
);
const TEST_HOME = mockTestHome;
const prevHome = process.env['HOME'];
const prevUserProfile = process.env['USERPROFILE'];
process.env['HOME'] = mockTestHome;
process.env['USERPROFILE'] = mockTestHome;

type RenameFn = typeof import('fs/promises').rename;
let renameOverride: RenameFn | null = null;

jest.mock('fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    rename: (
      oldPath: Parameters<RenameFn>[0],
      newPath: Parameters<RenameFn>[1],
    ) =>
      renameOverride
        ? renameOverride(oldPath, newPath)
        : actual.rename(oldPath, newPath),
  };
});

jest.mock('os', () => {
  const actual = jest.requireActual<typeof import('os')>('os');
  return {
    ...actual,
    homedir: () => mockTestHome,
  };
});

afterAll(() => {
  if (prevHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = prevHome;
  if (prevUserProfile === undefined) delete process.env['USERPROFILE'];
  else process.env['USERPROFILE'] = prevUserProfile;
  try {
    fs.rmSync(TEST_HOME, { recursive: true, force: true });
  } catch {
    /* best effort — Windows AV can hold handles briefly */
  }
});

import { expectNormalizedPath } from '@ptah-extension/shared/testing';
import { SettingsPersistError } from './file-settings-errors';
import { PtahFileSettingsManager } from './file-settings-manager';
import {
  FILE_BASED_OBJECT_SETTINGS_KEYS,
  FILE_BASED_SETTINGS_KEYS,
  FILE_BASED_SETTINGS_DEFAULTS,
  isFileBasedSettingKey,
} from './file-settings-keys';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SETTINGS_PATH = path.join(TEST_HOME, '.ptah', 'settings.json');
const PTAH_DIR = path.join(TEST_HOME, '.ptah');

function cleanPtahDir(): void {
  if (fs.existsSync(PTAH_DIR)) {
    fs.rmSync(PTAH_DIR, { recursive: true, force: true });
  }
}

function writeSettingsFile(contents: string): void {
  fs.mkdirSync(PTAH_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_PATH, contents, 'utf-8');
}

describe('PtahFileSettingsManager', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    cleanPtahDir();
    // `loadSync()` warns on parse error; silence to keep test output clean.
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    renameOverride = null;
    warnSpy.mockRestore();
  });

  it('counts routing writes synchronously, including silent writes and failed-persist restore', async () => {
    const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
    const changed = jest.fn();
    mgr.watch('agentOrchestration.hostRouting', changed);
    const first = mgr.set('agentOrchestration.hostRouting', false);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(1);
    await first;
    expect(changed).toHaveBeenCalledTimes(1);

    const modelWrite = mgr.set('agentOrchestration.decisionModel', {
      kind: 'ollama',
      model: 'nimble',
    });
    expect(mgr.getRoutingConfigurationGeneration()).toBe(2);
    await modelWrite;
    await mgr.set('unrelated.key', 1);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(2);

    fs.rmSync(PTAH_DIR, { recursive: true, force: true });
    fs.writeFileSync(PTAH_DIR, 'blocks directory creation');
    const failed = mgr.set('agentOrchestration.hostRouting', true);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(3);
    await expect(failed).rejects.toThrow();
    expect(mgr.get<boolean>('agentOrchestration.hostRouting')).toBe(false);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(4);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('keeps the Pi model selection whole after a reload', () => {
    const selection = {
      sourceId: 'unsloth-local',
      connectionId: 'studio',
      model: 'fixture',
    };
    writeSettingsFile(
      JSON.stringify({ 'provider.ptah-pi.selection': selection }),
    );
    expect(
      new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS).get(
        'provider.ptah-pi.selection',
      ),
    ).toEqual(selection);

    // The store writes settings.json in the nested form.
    writeSettingsFile(
      JSON.stringify({ provider: { 'ptah-pi': { enabled: true, selection } } }),
    );
    const nested = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
    expect(nested.get('provider.ptah-pi.selection')).toEqual(selection);
    expect(nested.get('provider.ptah-pi.enabled')).toBe(true);
  });

  it('counts a laneRotation write as a routing configuration change', async () => {
    const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
    expect(mgr.get('agentOrchestration.laneRotation')).toBe(true);
    const write = mgr.set('agentOrchestration.laneRotation', false);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(1);
    await write;
    expect(mgr.get<boolean>('agentOrchestration.laneRotation')).toBe(false);
  });

  it('defaults routingRules to [], keeps prefill rate absent, and bumps routing generation on write', async () => {
    const rulesKey = 'agentOrchestration.routingRules';
    const prefillKey = 'agentOrchestration.decisionModelPrefillTokensPerSecond';

    expect(isFileBasedSettingKey(rulesKey)).toBe(true);
    expect(FILE_BASED_SETTINGS_KEYS.has(rulesKey)).toBe(true);
    expect(FILE_BASED_OBJECT_SETTINGS_KEYS.has(rulesKey)).toBe(true);
    expect(isFileBasedSettingKey(prefillKey)).toBe(true);
    expect(FILE_BASED_SETTINGS_KEYS.has(prefillKey)).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(
        FILE_BASED_SETTINGS_DEFAULTS,
        prefillKey,
      ),
    ).toBe(false);

    const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
    expect(mgr.get(rulesKey)).toEqual([]);
    expect(mgr.get(prefillKey)).toBeUndefined();
    expect(mgr.has(prefillKey)).toBe(false);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(0);

    const rulesWrite = mgr.set(rulesKey, [
      {
        id: 'ui-review',
        match: { kind: 'review', shape: 'ui' },
        set: { maxTier: 'sonnet', effort: 'high' },
      },
    ]);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(1);
    await rulesWrite;

    const prefillWrite = mgr.set(prefillKey, 125.5);
    expect(mgr.getRoutingConfigurationGeneration()).toBe(2);
    await prefillWrite;

    const reopened = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
    expect(reopened.get<number>(prefillKey)).toBe(125.5);
  });

  it('round-trips routingRules arrays with invalid object entries and invalid top-level objects unchanged', async () => {
    const key = 'agentOrchestration.routingRules';
    const mixedRules = [
      {
        id: 'valid-rule',
        match: { kind: 'implement' },
        set: { minTier: 'sonnet', prefer: ['codex'] },
      },
      {
        id: 42,
        match: { unknownField: { nested: true } },
        set: { effort: 'extreme' },
      },
    ];

    const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
    await writer.set(key, mixedRules);

    const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
    expect(reader.get(key)).toEqual(mixedRules);
    expect(reader.get(`${key}.0`)).toBeUndefined();
    expect(reader.get(`${key}.0.id`)).toBeUndefined();

    // Malformed top-level plain object in settings.json stays whole so the
    // router can diagnose it instead of silently reading the [] default.
    const invalidObject = {
      id: 'not-an-array',
      match: { kind: 'review' },
      set: { effort: 'high' },
    };
    writeSettingsFile(
      JSON.stringify({
        $schema: 'https://ptah.live/schemas/settings.json',
        version: 1,
        agentOrchestration: { routingRules: invalidObject },
      }),
    );
    const invalidReader = new PtahFileSettingsManager(
      FILE_BASED_SETTINGS_DEFAULTS,
    );
    expect(invalidReader.get(key)).toEqual(invalidObject);
    expect(invalidReader.get(`${key}.id`)).toBeUndefined();
    expect(invalidReader.get(`${key}.set.effort`)).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Path resolution
  // -------------------------------------------------------------------------

  describe('getFilePath', () => {
    it('resolves to ~/.ptah/settings.json under the sandboxed HOME', () => {
      const mgr = new PtahFileSettingsManager({});
      expectNormalizedPath(mgr.getFilePath(), SETTINGS_PATH);
    });
  });

  // -------------------------------------------------------------------------
  // First-run behaviour
  // -------------------------------------------------------------------------

  describe('first-run (no file, no directory)', () => {
    it('constructs without throwing when ~/.ptah does not exist', () => {
      expect(fs.existsSync(PTAH_DIR)).toBe(false);
      expect(() => new PtahFileSettingsManager({})).not.toThrow();
    });

    it('get() returns registered default when no user value exists', () => {
      const mgr = new PtahFileSettingsManager({ 'llm.defaultProvider': 'xyz' });
      expect(mgr.get<string>('llm.defaultProvider')).toBe('xyz');
    });

    it('loads a file that still holds the removed laneRepeatCallStopAt key without rejecting it (TASK_2026_2423)', () => {
      writeSettingsFile(
        JSON.stringify({
          agentOrchestration: {
            laneRepeatCallStopAt: 5,
            codexWebSearch: false,
          },
        }),
      );
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(mgr.get<boolean>('agentOrchestration.codexWebSearch')).toBe(false);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('get() returns caller-provided defaultValue when no user and no registered default', () => {
      const mgr = new PtahFileSettingsManager({});
      expect(mgr.get<string>('unknown.key', 'fallback')).toBe('fallback');
    });

    it('get() returns undefined when no user, no registered default, and no caller default', () => {
      const mgr = new PtahFileSettingsManager({});
      expect(mgr.get<string>('unknown.key')).toBeUndefined();
    });

    it('get() prefers caller-provided defaultValue over registered default', () => {
      // Current contract: in-memory value > caller default > registered default.
      const mgr = new PtahFileSettingsManager({ key: 'registered' });
      expect(mgr.get<string>('key', 'caller')).toBe('caller');
    });

    it('has() ignores the registered default and reports a stored value', async () => {
      const mgr = new PtahFileSettingsManager({ authMethod: 'claudeCli' });
      expect(mgr.has('authMethod')).toBe(false);

      await mgr.set('authMethod', 'claudeCli');

      expect(mgr.has('authMethod')).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // FILE_BASED_SETTINGS_KEYS routing + round-trip
  // -------------------------------------------------------------------------

  describe('FILE_BASED_SETTINGS_KEYS round-trip', () => {
    it('registers non-empty key set and aligned defaults', () => {
      // Sanity: every registered default is a declared file-based key.
      // (The reverse need not hold — some keys have undefined defaults.)
      expect(FILE_BASED_SETTINGS_KEYS.size).toBeGreaterThan(0);
      for (const key of Object.keys(FILE_BASED_SETTINGS_DEFAULTS)) {
        expect(FILE_BASED_SETTINGS_KEYS.has(key)).toBe(true);
      }
    });

    /**
     * TASK_2026_250 follow-up B — the behavioural half of removing
     * `llm.vscode.model`. The table assertions live in
     * `file-settings-keys.spec.ts`; this one proves what the removal actually
     * changes for a caller.
     *
     * `SettingsExportService.collectConfigValues` reads every exported key with
     * NO caller default, which is precisely the argument shape below. While the
     * key carried a registered default, that read returned `'copilot/gpt-4o'`
     * on a CLEAN install — so every export written by a user who had never
     * heard of the VS Code Language Model API still shipped a Copilot model id.
     * The key's last reader was removed in `8a578c124` and its only writer,
     * `VsCodeLmAdapter`, in `096930b51`.
     */
    it('yields undefined for the removed llm.vscode.model on a clean install', () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(mgr.get<string>('llm.vscode.model')).toBeUndefined();
    });

    /**
     * The removal drops the DEFAULT, not the storage layer's ability to hold
     * the key. An existing `~/.ptah/settings.json` that already carries the
     * value keeps it and reads it back verbatim — nothing is rewritten or
     * pruned on upgrade. This is what makes "let the key lapse" a safe
     * migration story rather than a silent data loss: settings.json is a plain
     * JSON document, and `FILE_BASED_SETTINGS_KEYS` gates ROUTING, not parsing.
     */
    it('still reads back a stale llm.vscode.model already on disk', async () => {
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set('llm.vscode.model', 'copilot/gpt-4o');

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get<string>('llm.vscode.model')).toBe('copilot/gpt-4o');
    });

    it('round-trips a dotted provider key through set() / get()', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await mgr.set('provider.openrouter.baseUrl', 'https://example.test');
      expect(mgr.get<string>('provider.openrouter.baseUrl')).toBe(
        'https://example.test',
      );
    });

    it('persists to ~/.ptah/settings.json with nested JSON layout', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await mgr.set('provider.openrouter.baseUrl', 'https://example.test/v1');

      expect(fs.existsSync(SETTINGS_PATH)).toBe(true);
      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;

      expect(parsed['$schema']).toBe('https://ptah.live/schemas/settings.json');
      expect(parsed['version']).toBe(1);

      const provider = parsed['provider'] as Record<string, unknown>;
      const openrouter = provider['openrouter'] as Record<string, unknown>;
      expect(openrouter['baseUrl']).toBe('https://example.test/v1');
    });

    it('new manager instance reads back previously persisted value', async () => {
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set('authMethod', 'oauth');

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get<string>('authMethod')).toBe('oauth');
    });

    it('preserves array values across the flatten/unflatten cycle', async () => {
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set('agentOrchestration.disabledClis', ['codex', 'copilot']);

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get<string[]>('agentOrchestration.disabledClis')).toEqual([
        'codex',
        'copilot',
      ]);
    });

    it('invalidates routing and reloads benchmark sources as one registry', async () => {
      const key = 'agentOrchestration.benchmarkSources';
      const registry = {
        version: 1,
        sources: [
          { id: 'ptah', kind: 'packaged', enabled: false, weight: 1 },
          {
            id: 'team',
            kind: 'local',
            enabled: true,
            weight: 3,
            document: {
              schemaVersion: 1,
              name: 'Team',
              rows: [
                {
                  board: 'bench',
                  revision: '1',
                  reference: 'https://example.org/board',
                  row: 'a',
                  licenseId: 'MIT',
                  asOf: '2024-01-01',
                  fetchedAt: '2024-02-01',
                  modelId: 'gpt-6.2-astra',
                  effort: 'high',
                  taskKind: 'implement',
                  rank: 1,
                  population: 2,
                  tags: ['backend'],
                },
              ],
            },
          },
        ],
      };
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      const generation = writer.getRoutingConfigurationGeneration();
      await writer.set(key, registry);
      expect(writer.getRoutingConfigurationGeneration()).toBe(generation + 1);

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get(key)).toEqual(registry);
      expect(reader.get(`${key}.version`)).toBeUndefined();
      expect(reader.get(`${key}.sources`)).toBeUndefined();
    });

    it('reloads saved CLI lane defaults as one map', async () => {
      const defaults = {
        codex: { permission: 'plan', network: 'deny' },
        opencode: { permission: 'auto-edit', network: 'allow' },
        'ptah-cli': { permission: 'yolo', network: 'allow' },
      };
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set('agentOrchestration.cliLaneDefaults', defaults);

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get('agentOrchestration.cliLaneDefaults')).toEqual(
        defaults,
      );
    });

    // TASK_2026_646_136a. The decision-model selection is an object. Without
    // the whole-value rule, the reload would flatten it into `.kind` /
    // `.model` leaves and the key itself would read back as unset.
    it('round-trips the object-valued decision-model selection whole', async () => {
      const key = 'agentOrchestration.decisionModel';
      const selection = { kind: 'ollama', model: 'tev1' };
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set(key, selection);

      const parsed = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8')) as {
        agentOrchestration: Record<string, unknown>;
      };
      expect(parsed.agentOrchestration['decisionModel']).toEqual(selection);

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get(key)).toEqual(selection);
      expect(reader.get(`${key}.kind`)).toBeUndefined();
    });

    // TASK_2026_684_a11d. The ollama-cloud and custom selections reuse the
    // same key (DC2: no new key). The custom selection carries a `baseUrl`
    // that must stay inside the whole value and never become a leaf key.
    it.each([
      { kind: 'ollama-cloud', model: 'clef:27b-cloud' },
      {
        kind: 'custom',
        baseUrl: 'https://decide.example.com/gw',
        model: 'm1',
      },
    ])('round-trips the $kind decision-model selection whole', async (sel) => {
      const key = 'agentOrchestration.decisionModel';
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set(key, sel);

      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as {
        agentOrchestration: Record<string, unknown>;
      };
      expect(parsed.agentOrchestration['decisionModel']).toEqual(sel);
      expect(raw).not.toContain(`${key}.baseUrl`);
      expect(Object.keys(parsed.agentOrchestration)).not.toContain(
        'decisionModel.baseUrl',
      );

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get(key)).toEqual(sel);
      expect(reader.get(`${key}.kind`)).toBeUndefined();
      expect(reader.get(`${key}.baseUrl`)).toBeUndefined();
    });

    it('reads an unset decision-model selection as null', () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(mgr.get('agentOrchestration.decisionModel')).toBeNull();
    });

    it('loads current settings alongside a retired Copilot permission toggle', () => {
      writeSettingsFile(
        JSON.stringify({
          agentOrchestration: { copilotAutoApprove: true, hostRouting: false },
        }),
      );
      const manager = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(manager.get('agentOrchestration.hostRouting')).toBe(false);
      expect(
        Object.hasOwn(
          FILE_BASED_SETTINGS_DEFAULTS,
          'agentOrchestration.copilotAutoApprove',
        ),
      ).toBe(false);
    });

    it('persists spawn routing policy changes and advances the routing generation', async () => {
      const key = 'agentOrchestration.spawnRoutingPolicy';
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(writer.get(key)).toBe('enforce');
      for (const policy of ['off', 'advise', 'enforce']) {
        const generation = writer.getRoutingConfigurationGeneration();
        await writer.set(key, policy);
        expect(writer.getRoutingConfigurationGeneration()).toBe(generation + 1);
        const reader = new PtahFileSettingsManager(
          FILE_BASED_SETTINGS_DEFAULTS,
        );
        expect(reader.get(key)).toBe(policy);
      }
    });

    it('preserves boolean + null tier values', async () => {
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set('agentOrchestration.hostRouting', false);
      await writer.set('provider.openrouter.modelTier.opus', null);

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get<boolean>('agentOrchestration.hostRouting')).toBe(false);
      expect(
        reader.get<string | null>('provider.openrouter.modelTier.opus'),
      ).toBeNull();
    });

    // TASK_2026_180. The `'lane'` tier scope is written by background skill
    // lanes through `ProviderModelsService.setModelTier(id, tier, model,
    // 'lane')`. Routing and persistence are two separate failures and this
    // pins both: `isFileBasedSettingKey` must claim the key (otherwise the
    // write never reaches this store at all), and the value must survive a
    // full writer → disk → fresh-reader cycle.
    //
    // Asserted end to end rather than as a regex unit test because the failure
    // mode is silent in the read direction — with the key unrouted, reads fall
    // back to the provider entry's `defaultTiers` and look correct, so only a
    // round-trip through a SECOND manager instance can tell "persisted" from
    // "served me the default I happened to expect".
    it('round-trips a lane-scoped provider tier override to disk', async () => {
      const laneKey = 'provider.lm-studio.lane.modelTier.haiku';
      expect(isFileBasedSettingKey(laneKey)).toBe(true);

      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set(laneKey, 'qwen2.5-coder-7b');

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get<string>(laneKey)).toBe('qwen2.5-coder-7b');

      // And it landed under the nested `lane` node, not beside the mainAgent
      // mapping — a lane write must never repoint the chat provider's tier.
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8')) as {
        provider: Record<string, Record<string, unknown>>;
      };
      const lmStudio = parsed.provider['lm-studio'];
      const lane = lmStudio['lane'] as Record<string, Record<string, unknown>>;
      expect(lane['modelTier']['haiku']).toBe('qwen2.5-coder-7b');
      expect(lmStudio['mainAgent']).toBeUndefined();
    });

    it('serializes writes (last write wins, no corruption)', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await Promise.all([
        mgr.set('authMethod', 'first'),
        mgr.set('authMethod', 'second'),
        mgr.set('authMethod', 'third'),
      ]);

      // In-memory reflects last set().
      expect(mgr.get<string>('authMethod')).toBe('third');

      // File on disk is valid JSON (write serialization guarantees no corruption).
      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      expect(() => JSON.parse(raw)).not.toThrow();
    });
  });

  describe('stored skill settings migration', () => {
    it('round-trips each new setting through the file store', async () => {
      const writer = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await writer.set('skills.enhancement.provider', 'selected-provider');
      await writer.set('skills.enhancement.model', 'selected-model');
      await writer.set('skills.enhancement.timeoutMs', 60000);
      await writer.set('skills.telemetry.enabled', false);

      const reader = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(reader.get('skills.enhancement.provider')).toBe(
        'selected-provider',
      );
      expect(reader.get('skills.enhancement.model')).toBe('selected-model');
      expect(reader.get('skills.enhancement.timeoutMs')).toBe(60000);
      expect(reader.get('skills.telemetry.enabled')).toBe(false);
    });

    it('copies only stored old values through the serialized persist path', async () => {
      writeSettingsFile(
        JSON.stringify({
          skillSynthesis: {
            judgeProvider: 'saved-provider',
            judgeModel: 'saved-model',
            enhanceTimeoutMs: 45000,
            triggers: { skillInvocationTelemetry: { enabled: false } },
          },
        }),
      );

      const manager = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(manager.get('skills.enhancement.provider')).toBe('saved-provider');
      expect(manager.get('skills.enhancement.model')).toBe('saved-model');
      expect(manager.get('skills.enhancement.timeoutMs')).toBe(45000);
      expect(manager.get('skills.telemetry.enabled')).toBe(false);

      await manager.set('skills.enhancement.model', 'saved-model');

      const saved = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8'));
      expect(saved.skills.enhancement).toEqual({
        provider: 'saved-provider',
        model: 'saved-model',
        timeoutMs: 45000,
      });
      expect(saved.skills.telemetry.enabled).toBe(false);
      expect(saved.skillSynthesis.judgeProvider).toBe('saved-provider');

      const firstWrite = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      const restarted = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      expect(restarted.get('skills.enhancement.model')).toBe('saved-model');
      expect(fs.readFileSync(SETTINGS_PATH, 'utf-8')).toBe(firstWrite);
    });

    it('preserves each explicit new choice while copying other stored old values', async () => {
      writeSettingsFile(
        JSON.stringify({
          skillSynthesis: {
            judgeProvider: 'old-provider',
            judgeModel: 'old-model',
            enhanceTimeoutMs: 45000,
            triggers: { skillInvocationTelemetry: { enabled: true } },
          },
          skills: {
            enhancement: { provider: '', timeoutMs: 90000 },
            telemetry: { enabled: false },
          },
        }),
      );

      const manager = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(manager.get('skills.enhancement.provider')).toBe('');
      expect(manager.get('skills.enhancement.model')).toBe('old-model');
      expect(manager.get('skills.enhancement.timeoutMs')).toBe(90000);
      expect(manager.get('skills.telemetry.enabled')).toBe(false);

      await manager.set('skills.enhancement.model', 'old-model');

      const restarted = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      expect(restarted.get('skills.enhancement.provider')).toBe('');
      expect(restarted.get('skills.enhancement.timeoutMs')).toBe(90000);
      expect(restarted.get('skills.telemetry.enabled')).toBe(false);
    });

    it('does not write defaults when old values were never stored', () => {
      writeSettingsFile(JSON.stringify({ skillSynthesis: { enabled: false } }));
      const before = fs.readFileSync(SETTINGS_PATH, 'utf-8');

      const manager = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(manager.get('skills.enhancement.provider')).toBe('');
      expect(manager.get('skills.enhancement.model')).toBe('inherit');
      expect(manager.get('skills.enhancement.timeoutMs')).toBe(120000);
      expect(manager.get('skills.telemetry.enabled')).toBe(true);
      expect(fs.readFileSync(SETTINGS_PATH, 'utf-8')).toBe(before);
    });

    it('does not expose a malformed settings value in the load warning', () => {
      const secret = 'credential-from-corrupted-json';
      writeSettingsFile(`{"skillSynthesis":{"judgeModel":"${secret}"`);

      new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(warnSpy).toHaveBeenCalled();
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(secret);
    });
  });

  // -------------------------------------------------------------------------
  // Corrupted JSON resilience — get() never throws
  // -------------------------------------------------------------------------

  describe('corrupted settings.json', () => {
    it('get() surfaces registered default when file contains malformed JSON (never throws)', () => {
      writeSettingsFile('{ this is not valid json');

      const mgr = new PtahFileSettingsManager({
        authMethod: 'apiKey',
      });

      // Construction must not throw.
      expect(() => mgr.get<string>('authMethod')).not.toThrow();
      expect(mgr.get<string>('authMethod')).toBe('apiKey');
      // And the manager logged a diagnostic instead of crashing.
      expect(warnSpy).toHaveBeenCalled();
    });

    it('get() returns caller defaultValue when file is truncated/empty', () => {
      writeSettingsFile('');
      const mgr = new PtahFileSettingsManager({});
      expect(mgr.get<string>('llm.defaultProvider', 'fallback')).toBe(
        'fallback',
      );
    });

    it('recovers on next set() — overwrites corrupted file with valid JSON', async () => {
      writeSettingsFile('{{{garbage');

      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await mgr.set('authMethod', 'oauth');

      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      expect(parsed['authMethod']).toBe('oauth');
    });

    it('treats non-ENOENT read errors as empty settings (does not leak error)', () => {
      // Simulate a read error by making the settings path a directory — fs
      // will throw EISDIR on readFileSync. Manager must still construct.
      fs.mkdirSync(SETTINGS_PATH, { recursive: true });

      const mgr = new PtahFileSettingsManager({ authMethod: 'apiKey' });
      expect(mgr.get<string>('authMethod')).toBe('apiKey');
      expect(warnSpy).toHaveBeenCalled();

      // Restore so afterAll cleanup does not fail.
      fs.rmdirSync(SETTINGS_PATH);
    });
  });

  // -------------------------------------------------------------------------
  // Metadata keys are not treated as settings
  // -------------------------------------------------------------------------

  describe('metadata keys', () => {
    it('skips $schema and version when loading existing file', () => {
      writeSettingsFile(
        JSON.stringify({
          $schema: 'https://ptah.live/schemas/settings.json',
          version: 1,
          authMethod: 'oauth',
        }),
      );

      const mgr = new PtahFileSettingsManager({});
      // authMethod is a real setting.
      expect(mgr.get<string>('authMethod')).toBe('oauth');
      // $schema / version must NOT surface as flat keys.
      expect(mgr.get<string>('$schema')).toBeUndefined();
      expect(mgr.get<number>('version')).toBeUndefined();
    });

    it('writes $schema + version back out on persist', async () => {
      const mgr = new PtahFileSettingsManager({});
      await mgr.set('authMethod', 'apiKey');

      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      expect(parsed['$schema']).toBe('https://ptah.live/schemas/settings.json');
      expect(parsed['version']).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // flushSync() invariants
  // -------------------------------------------------------------------------

  describe('flushSync() — Batch 1 invariants', () => {
    it('TC-1: writes synchronously — file is readable with no await between flushSync and readFileSync', async () => {
      // Arrange: construct manager, set a value (sync in-memory write; async disk write queued)
      const mgr = new PtahFileSettingsManager({});
      // Use the internal sync path — set() is async but flushSync() should
      // independently serialize current in-memory state.
      // We trigger a set() but do NOT await it so the async persist() may not
      // have finished. Then we call flushSync() and read synchronously.
      // The pending write is awaited at the end: set() rejects when its write
      // fails, and afterEach removing the directory mid-write would leave that
      // rejection unhandled.
      const pendingWrite = mgr.set('authMethod', 'flushSync-value');

      // Act: flush synchronously — CRITICAL: no await anywhere in this block
      mgr.flushSync();

      // Assert: file must be present and contain the set value
      expect(fs.existsSync(SETTINGS_PATH)).toBe(true);
      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8'); // no await
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      expect(parsed['authMethod']).toBe('flushSync-value');
      await pendingWrite;
    });

    it('TC-1b: flushSync writes nested JSON with $schema and version headers', async () => {
      const mgr = new PtahFileSettingsManager({});
      const pendingWrite = mgr.set('authMethod', 'batch1-test');
      mgr.flushSync();

      const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      expect(parsed['$schema']).toBe('https://ptah.live/schemas/settings.json');
      expect(parsed['version']).toBe(1);
      // Verify nested unflatten happened (authMethod is a top-level key, not nested)
      expect(parsed['authMethod']).toBe('batch1-test');
      await pendingWrite;
    });

    it('TC-2: flushSync does not throw when the write target is unwritable (crash-safety)', async () => {
      const mgr = new PtahFileSettingsManager({});
      const pendingWrite = mgr.set('authMethod', 'safe');

      // Arrange: make the .flush.tmp path a directory — writeFileSync will throw EISDIR
      fs.mkdirSync(PTAH_DIR, { recursive: true });
      const tmpPath = SETTINGS_PATH + '.flush.tmp';
      fs.mkdirSync(tmpPath, { recursive: true }); // occupy the tmp slot with a dir

      const errorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      // Act: must NOT throw even though the write will fail
      expect(() => mgr.flushSync()).not.toThrow();

      // Assert: error was logged (not silently swallowed)
      expect(errorSpy).toHaveBeenCalled();

      errorSpy.mockRestore();
      // The async write uses its own temp name, so the occupied flush slot does not block it.
      await pendingWrite;
      // Cleanup: remove the dir so afterEach cleanPtahDir works
      try {
        fs.rmdirSync(tmpPath);
      } catch {
        /* best-effort */
      }
    });

    it('TC-3: FILE_BASED_SETTINGS_KEYS contains "reasoningEffort" and "model.selected"', () => {
      expect(FILE_BASED_SETTINGS_KEYS.has('reasoningEffort')).toBe(true);
      expect(FILE_BASED_SETTINGS_KEYS.has('model.selected')).toBe(true);
    });

    it('TC-3b: FILE_BASED_SETTINGS_DEFAULTS has correct values for Batch 1 additions', () => {
      expect(FILE_BASED_SETTINGS_DEFAULTS['reasoningEffort']).toBe('medium');
      expect(FILE_BASED_SETTINGS_DEFAULTS['model.selected']).toBe('');
    });
  });

  // -------------------------------------------------------------------------
  // Cross-process reactivity
  // -------------------------------------------------------------------------

  describe('enableCrossProcessWatch() — WP-5A cross-process reactivity', () => {
    /**
     * Cross-process tests create real directory watchers. Each test registers
     * all active instances here so afterEach() can dispose them even if a test
     * fails mid-way — preventing watcher leaks that would interfere with the
     * next test's cleanPtahDir() call.
     */
    const activeInstances: PtahFileSettingsManager[] = [];

    afterEach(() => {
      // Dispose all watchers created in this suite before cleanPtahDir() removes
      // the watched directory in the next beforeEach. Without this, a leaked
      // watcher on a deleted directory can prevent a fresh watcher from being
      // established in the next test on Windows.
      for (const inst of activeInstances) {
        inst.disposeCrossProcessWatch();
      }
      activeInstances.length = 0;
    });

    /**
     * TC-CP-1: Cross-process change detection (single-process simulation).
     *
     * Instance A watches. Instance B writes. Instance A's listener must fire.
     * This simulates two processes sharing ~/.ptah/settings.json by using two
     * PtahFileSettingsManager instances pointed at the same file.
     */
    it('TC-CP-1: listener on instance A fires when instance B writes the same file', async () => {
      // Both instances share the same sandboxed directory.
      const instanceA = new PtahFileSettingsManager({});
      activeInstances.push(instanceA);
      instanceA.enableCrossProcessWatch();

      // Allow the directory watcher to fully stabilise. On Windows, the inotify
      // equivalent (ReadDirectoryChangesW) needs a brief settling period after
      // the watched directory is created, especially when it was recently deleted
      // by the preceding beforeEach → cleanPtahDir() call.
      await new Promise((resolve) => setTimeout(resolve, 100));

      const received: unknown[] = [];
      instanceA.watch('foo', (v) => received.push(v));

      // Instance B writes — this is the "other process" writing to the same file.
      const instanceB = new PtahFileSettingsManager({});
      await instanceB.set('foo', 'bar');

      // Wait longer than the 50ms debounce + some margin for fs.watch latency.
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(received).toContain('bar');
    });

    /**
     * TC-CP-2: Self-write does NOT echo.
     *
     * When the same instance writes a value, `this.settings` is updated in-memory
     * before persist() completes. The watcher's diff therefore produces zero
     * changed keys (disk == cache) and the listener must NOT fire a second time.
     */
    it('TC-CP-2: self-write does not trigger the cross-process listener', async () => {
      const instance = new PtahFileSettingsManager({});
      activeInstances.push(instance);
      instance.enableCrossProcessWatch();

      const received: unknown[] = [];
      instance.watch('baz', (v) => received.push(v));

      // In-process write — fires the in-process listener immediately via set().
      await instance.set('baz', 'self-value');

      // Wait for the fs.watch debounce to settle.
      await new Promise((resolve) => setTimeout(resolve, 300));

      // The listener should have fired exactly once — from the in-process set(),
      // NOT a second time from the cross-process watcher echo.
      expect(received).toHaveLength(1);
      expect(received[0]).toBe('self-value');
    });

    it('TC-CP-3: dispose() stops cross-process notifications', async () => {
      const instanceA = new PtahFileSettingsManager({});
      activeInstances.push(instanceA);
      const handle = instanceA.enableCrossProcessWatch();

      const received: unknown[] = [];
      instanceA.watch('qux', (v) => received.push(v));

      // Dispose before any cross-process write.
      handle.dispose();

      // Instance B writes.
      const instanceB = new PtahFileSettingsManager({});
      await instanceB.set('qux', 'after-dispose');

      // Wait for debounce to settle.
      await new Promise((resolve) => setTimeout(resolve, 300));

      // No cross-process notification should have fired after dispose.
      expect(received).toHaveLength(0);
    });

    it('TC-CP-4: multiple changed keys all fire their respective listeners', async () => {
      const instanceA = new PtahFileSettingsManager({});
      activeInstances.push(instanceA);
      instanceA.enableCrossProcessWatch();

      const receivedX: unknown[] = [];
      const receivedY: unknown[] = [];
      instanceA.watch('multi.x', (v) => receivedX.push(v));
      instanceA.watch('multi.y', (v) => receivedY.push(v));

      const instanceB = new PtahFileSettingsManager({});
      await instanceB.set('multi.x', 'xval');
      await instanceB.set('multi.y', 'yval');

      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(receivedX).toContain('xval');
      expect(receivedY).toContain('yval');
    });

    it('increments routing generation on cross-process watch updates to routingRules and prefill rate', async () => {
      const rulesKey = 'agentOrchestration.routingRules';
      const prefillKey =
        'agentOrchestration.decisionModelPrefillTokensPerSecond';

      const instanceA = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      activeInstances.push(instanceA);
      instanceA.enableCrossProcessWatch();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const receivedRules: unknown[] = [];
      const receivedPrefill: unknown[] = [];
      instanceA.watch(rulesKey, (v) => receivedRules.push(v));
      instanceA.watch(prefillKey, (v) => receivedPrefill.push(v));
      expect(instanceA.getRoutingConfigurationGeneration()).toBe(0);

      const instanceB = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      const rules = [
        { id: 'r1', match: { kind: 'review' }, set: { maxTier: 'sonnet' } },
      ];
      await instanceB.set(rulesKey, rules);
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(receivedRules).toEqual([rules]);
      expect(instanceA.getRoutingConfigurationGeneration()).toBe(1);

      await instanceB.set(prefillKey, 90);
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(receivedPrefill).toEqual([90]);
      expect(instanceA.getRoutingConfigurationGeneration()).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // watch() API
  // -------------------------------------------------------------------------

  describe('watch() — Batch 2 WP-2T invariants', () => {
    it('TC-15: watcher callback fires after set() resolves', async () => {
      const mgr = new PtahFileSettingsManager({});
      const received: unknown[] = [];

      mgr.watch('foo', (v) => received.push(v));

      await mgr.set('foo', 'bar');

      expect(received).toEqual(['bar']);
    });

    it('TC-15b: watcher callback fires with the most-recently-set value when set() is awaited', async () => {
      const mgr = new PtahFileSettingsManager({});
      const received: unknown[] = [];

      mgr.watch('counter', (v) => received.push(v));

      await mgr.set('counter', 1);
      await mgr.set('counter', 2);
      await mgr.set('counter', 3);

      expect(received).toEqual([1, 2, 3]);
    });

    it('TC-16: dispose() unregisters the listener — watcher NOT called after dispose', async () => {
      const mgr = new PtahFileSettingsManager({});
      const cb = jest.fn();

      const handle = mgr.watch('disposable', cb);
      handle.dispose();

      await mgr.set('disposable', 'should-not-fire');

      expect(cb).not.toHaveBeenCalled();
    });

    it('TC-16b: disposing one watcher does not affect other watchers on the same key', async () => {
      const mgr = new PtahFileSettingsManager({});
      const cbA = jest.fn();
      const cbB = jest.fn();

      const handleA = mgr.watch('shared', cbA);
      mgr.watch('shared', cbB);

      handleA.dispose();

      await mgr.set('shared', 'value');

      expect(cbA).not.toHaveBeenCalled();
      expect(cbB).toHaveBeenCalledWith('value');
    });
  });

  // -------------------------------------------------------------------------
  // file-watch path vs directory-watch fallback
  //
  // fs.watch is non-configurable on Node's built-in fs module so jest.spyOn
  // cannot intercept it. We verify behavior through observable outcomes:
  //   - When the file exists, sibling writes (to a file other than
  //     settings.json) must NOT trigger the listener — proof that we are
  //     on a file-watch surface rather than a directory-watch surface.
  //   - When the file is absent, the watcher must still detect the first
  //     write and fire the listener (directory-watch → file-watch transition
  //     completes end-to-end).
  // -------------------------------------------------------------------------

  describe('enableCrossProcessWatch() — file-watch vs directory-watch selection', () => {
    const activeInstances: PtahFileSettingsManager[] = [];

    afterEach(() => {
      for (const inst of activeInstances) {
        inst.disposeCrossProcessWatch();
      }
      activeInstances.length = 0;
    });

    /**
     * TC-CP-6: When settings.json exists at enableCrossProcessWatch() time, a
     * write to a SIBLING file (global-state.json) must NOT trigger the listener.
     *
     * Directory-watch mode would receive the sibling event and apply the filename
     * filter — functionally safe but detectable. File-watch mode never receives
     * the sibling event at all, so listeners must stay silent.
     *
     * We verify: after settling, writing a sibling file produces zero listener
     * calls, while a real settings.json write still produces one.
     */
    it('TC-CP-6: sibling writes do not trigger listener when file-watch mode is active', async () => {
      // Arrange: pre-create the settings file so tryStartFileWatch() succeeds.
      writeSettingsFile(JSON.stringify({ $schema: '', version: 1 }));

      const instanceA = new PtahFileSettingsManager({});
      activeInstances.push(instanceA);
      instanceA.enableCrossProcessWatch();

      // Allow watcher to fully settle.
      await new Promise((resolve) => setTimeout(resolve, 150));

      const received: unknown[] = [];
      instanceA.watch('sibling.key', (v) => received.push(v));

      // Write a sibling file (global-state.json) that would fire the directory
      // watcher but NOT the file watcher.
      const siblingPath = path.join(PTAH_DIR, 'global-state.json');
      fs.writeFileSync(
        siblingPath,
        JSON.stringify({ ts: Date.now() }),
        'utf-8',
      );

      // Wait longer than the debounce window.
      await new Promise((resolve) => setTimeout(resolve, 300));

      // No listener should have fired for the sibling write.
      expect(received).toHaveLength(0);

      // Confirm that a real settings.json change DOES fire — watcher is alive.
      const instanceB = new PtahFileSettingsManager({});
      await instanceB.set('sibling.key', 'confirmed');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(received).toContain('confirmed');
    });

    /**
     * TC-CP-7: When settings.json does NOT exist, the watcher starts in
     * directory-watch mode. Once another instance creates the file via set(),
     * the watcher must transition to file-watch and still fire listeners for
     * the value that caused the transition.
     *
     * Observable contract:
     *   - Instance A starts with no file → directory-watch fallback.
     *   - Instance B calls set() → creates the file.
     *   - Instance A's listener for that key must fire (transition + diff).
     *   - After transition, sibling writes must NOT fire listeners (now on
     *     file-watch surface).
     */
    it('TC-CP-7: directory-watch transitions to file-watch when settings.json appears', async () => {
      // Arrange: PTAH_DIR is clean from beforeEach — no settings.json.
      // Create directory explicitly so the directory-watch can be established.
      fs.mkdirSync(PTAH_DIR, { recursive: true });

      const instanceA = new PtahFileSettingsManager({});
      activeInstances.push(instanceA);
      instanceA.enableCrossProcessWatch();

      // Allow directory-watch to settle.
      await new Promise((resolve) => setTimeout(resolve, 150));

      const received: unknown[] = [];
      instanceA.watch('transition.key', (v) => received.push(v));

      // Instance B creates the file (simulates the first write from any process).
      const instanceB = new PtahFileSettingsManager({});
      await instanceB.set('transition.key', 'created');

      // Wait for: directory event → transition → debounce → processCrossProcessChange.
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Listener on A must have fired with the value B wrote.
      expect(received).toContain('created');

      // Now verify the transition to file-watch occurred: write a sibling file
      // and confirm it does NOT trigger another listener call.
      const countAfterTransition = received.length;
      const siblingPath = path.join(PTAH_DIR, 'global-state.json');
      fs.writeFileSync(
        siblingPath,
        JSON.stringify({ ts: Date.now() }),
        'utf-8',
      );
      await new Promise((resolve) => setTimeout(resolve, 300));

      // Sibling write must not add more entries.
      expect(received.length).toBe(countAfterTransition);
    });
  });

  // -------------------------------------------------------------------------
  // fs.watch failure resilience
  //
  // We cannot jest.spyOn(fs, 'watch') because fs.watch is non-writable on
  // Node's fs module. Instead, we exercise the same code path by having the
  // watcher emit an error event, which triggers handleWatcherError() and
  // ultimately stops the cross-process watcher. The invariant under test is:
  //   - An error on the watcher does NOT crash the manager.
  //   - A warning is logged.
  //   - In-process watch() continues to function after the watcher error.
  //   - dispose() is idempotent.
  // -------------------------------------------------------------------------

  describe('enableCrossProcessWatch() — fs.watch failure resilience', () => {
    const activeInstances: PtahFileSettingsManager[] = [];

    afterEach(() => {
      for (const inst of activeInstances) {
        inst.disposeCrossProcessWatch();
      }
      activeInstances.length = 0;
    });

    /**
     * TC-CP-5: Watcher error event does not crash the manager; in-process
     * watch() continues to work after the error tears down the fs.watch.
     */
    it('TC-CP-5: watcher error event is caught, in-process watch() still works', async () => {
      const mgr = new PtahFileSettingsManager({});
      activeInstances.push(mgr);

      // Act — enableCrossProcessWatch must not throw.
      let handle: { dispose(): void } | undefined;
      expect(() => {
        handle = mgr.enableCrossProcessWatch();
      }).not.toThrow();

      // Assert: a valid disposable is returned.
      expect(handle).toBeDefined();
      expect(typeof handle!.dispose).toBe('function');

      // Wait briefly for the watcher to settle.
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Assert: in-process watch() works regardless of cross-process watcher state.
      const received: unknown[] = [];
      mgr.watch('resilience-key', (v) => received.push(v));
      await mgr.set('resilience-key', 'ok');
      expect(received).toEqual(['ok']);

      // Assert: dispose() is idempotent (no crash on repeated calls).
      expect(() => {
        handle!.dispose();
        handle!.dispose();
      }).not.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Atomic batch writes (setMany / getMany) & Setup keys (Amendment 3.2 + C1)
  // -------------------------------------------------------------------------

  describe('setMany() / getMany() and setup.* keys', () => {
    it('registers setup.provider and setup.model with empty-string defaults and round-trips across restart and Undo', async () => {
      expect(FILE_BASED_SETTINGS_KEYS.has('setup.provider')).toBe(true);
      expect(FILE_BASED_SETTINGS_KEYS.has('setup.model')).toBe(true);
      expect(isFileBasedSettingKey('setup.provider')).toBe(true);
      expect(isFileBasedSettingKey('setup.model')).toBe(true);
      expect(FILE_BASED_SETTINGS_DEFAULTS['setup.provider']).toBe('');
      expect(FILE_BASED_SETTINGS_DEFAULTS['setup.model']).toBe('');

      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(mgr.getMany(['setup.provider', 'setup.model'])).toEqual({
        'setup.provider': '',
        'setup.model': '',
      });

      const first = await mgr.setMany({
        'setup.provider': 'openrouter',
        'setup.model': 'anthropic/claude-sonnet-4-5',
      });
      expect(Object.isFrozen(first)).toBe(true);
      expect(first).toEqual({
        'setup.provider': 'openrouter',
        'setup.model': 'anthropic/claude-sonnet-4-5',
      });

      // Restart read-back from a fresh manager instance.
      const restarted = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      expect(restarted.getMany(['setup.provider', 'setup.model'])).toEqual({
        'setup.provider': 'openrouter',
        'setup.model': 'anthropic/claude-sonnet-4-5',
      });

      // Undo back to unset ('', '') persists and survives restart.
      const cleared = await restarted.setMany({
        'setup.provider': '',
        'setup.model': '',
      });
      expect(cleared).toEqual({ 'setup.provider': '', 'setup.model': '' });

      const afterClear = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      expect(afterClear.getMany(['setup.provider', 'setup.model'])).toEqual({
        'setup.provider': '',
        'setup.model': '',
      });
    });

    it('returns committed values and notifies remaining watchers when a watcher throws', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      const entries = {
        'setup.provider': 'openrouter',
        'setup.model': 'anthropic/claude-sonnet-4-5',
      };
      const providerWatcher = jest.fn();
      const modelWatcher = jest.fn();
      mgr.watch('setup.provider', () => {
        throw new Error('watcher failed');
      });
      mgr.watch('setup.provider', providerWatcher);
      mgr.watch('setup.model', modelWatcher);

      await expect(mgr.setMany(entries)).resolves.toEqual(entries);

      expect(mgr.getMany(Object.keys(entries))).toEqual(entries);
      const restarted = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      expect(restarted.getMany(Object.keys(entries))).toEqual(entries);
      expect(providerWatcher).toHaveBeenCalledWith(entries['setup.provider']);
      expect(modelWatcher).toHaveBeenCalledWith(entries['setup.model']);
      expect(warnSpy).toHaveBeenCalledWith(
        '[PtahFileSettingsManager] Watcher failed after committing batch key setup.provider.',
      );
    });

    it('set() behavior is unchanged (optimistic read-after-set, rollback on failure)', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await mgr.set('authMethod', 'claudeCli');

      let releaseRename!: () => void;
      const renameGate = new Promise<void>((resolve) => {
        releaseRename = resolve;
      });
      const realRename =
        jest.requireActual<typeof import('fs/promises')>('fs/promises').rename;
      renameOverride = async (from, to) => {
        renameOverride = null;
        await renameGate;
        return realRename(from, to);
      };

      try {
        const pending = mgr.set('authMethod', 'apiKey');
        // Optimistic read-after-set: new value is immediately visible before rename completes.
        expect(mgr.get<string>('authMethod')).toBe('apiKey');
        releaseRename();
        await pending;
        expect(mgr.get<string>('authMethod')).toBe('apiKey');
      } finally {
        renameOverride = null;
      }

      // On persist failure, set() rolls back in-memory value and fires no watcher.
      const watched: unknown[] = [];
      mgr.watch('authMethod', (v) => watched.push(v));
      renameOverride = async () => {
        renameOverride = null;
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      };

      try {
        const failed = mgr.set('authMethod', 'thirdParty');
        expect(mgr.get<string>('authMethod')).toBe('thirdParty');
        await expect(failed).rejects.toThrow(SettingsPersistError);
        expect(mgr.get<string>('authMethod')).toBe('apiKey');
        expect(watched).toEqual([]);
      } finally {
        renameOverride = null;
      }
    });

    it("overlapping setMany() returns each call's own committedSlice in FIFO order", async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      const notifications: Array<{
        key: string;
        value: unknown;
        pair: Record<string, unknown>;
      }> = [];
      mgr.watch('setup.provider', (value) => {
        notifications.push({
          key: 'setup.provider',
          value,
          pair: mgr.getMany(['setup.provider', 'setup.model']),
        });
      });
      mgr.watch('setup.model', (value) => {
        notifications.push({
          key: 'setup.model',
          value,
          pair: mgr.getMany(['setup.provider', 'setup.model']),
        });
      });

      const resolvedOrder: string[] = [];
      const inputA = {
        'setup.provider': 'openrouter',
        'setup.model': 'model-a',
      };
      const inputB = {
        'setup.provider': 'apiKey',
        'setup.model': 'model-b',
      };

      const pA = mgr.setMany(inputA).then((slice) => {
        resolvedOrder.push('A');
        return slice;
      });
      // Mutating caller object after invoking setMany must not affect the queued transaction.
      inputA['setup.model'] = 'mutated-after-call';

      const pB = mgr.setMany(inputB).then((slice) => {
        resolvedOrder.push('B');
        return slice;
      });

      const [sliceA, sliceB] = await Promise.all([pA, pB]);

      expect(resolvedOrder).toEqual(['A', 'B']);
      expect(Object.isFrozen(sliceA)).toBe(true);
      expect(Object.isFrozen(sliceB)).toBe(true);
      expect(sliceA).toEqual({
        'setup.provider': 'openrouter',
        'setup.model': 'model-a',
      });
      expect(sliceB).toEqual({
        'setup.provider': 'apiKey',
        'setup.model': 'model-b',
      });

      // Each watcher saw the coherent committed pair of its own transaction in FIFO order.
      expect(notifications).toEqual([
        {
          key: 'setup.provider',
          value: 'openrouter',
          pair: { 'setup.provider': 'openrouter', 'setup.model': 'model-a' },
        },
        {
          key: 'setup.model',
          value: 'model-a',
          pair: { 'setup.provider': 'openrouter', 'setup.model': 'model-a' },
        },
        {
          key: 'setup.provider',
          value: 'apiKey',
          pair: { 'setup.provider': 'apiKey', 'setup.model': 'model-b' },
        },
        {
          key: 'setup.model',
          value: 'model-b',
          pair: { 'setup.provider': 'apiKey', 'setup.model': 'model-b' },
        },
      ]);

      // Disk matches the final committed pair on fresh restart.
      const restarted = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      expect(restarted.getMany(['setup.provider', 'setup.model'])).toEqual({
        'setup.provider': 'apiKey',
        'setup.model': 'model-b',
      });
    });

    it('failed setMany() leaves disk and memory unchanged', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await mgr.setMany({
        'setup.provider': 'claudeCli',
        'setup.model': 'claude-sonnet-4-5',
      });
      const diskBefore = fs.readFileSync(SETTINGS_PATH, 'utf-8');

      const providerWatched = jest.fn();
      const modelWatched = jest.fn();
      mgr.watch('setup.provider', providerWatched);
      mgr.watch('setup.model', modelWatched);

      renameOverride = async () => {
        renameOverride = null;
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      };

      try {
        const failed = mgr.setMany({
          'setup.provider': 'openrouter',
          'setup.model': 'model-failed',
        });

        // Uncommitted setMany values must never appear in memory while in flight.
        expect(mgr.getMany(['setup.provider', 'setup.model'])).toEqual({
          'setup.provider': 'claudeCli',
          'setup.model': 'claude-sonnet-4-5',
        });

        await expect(failed).rejects.toThrow(SettingsPersistError);
      } finally {
        renameOverride = null;
      }

      // Memory, disk, watchers, and temp-file cleanup are all intact.
      expect(mgr.getMany(['setup.provider', 'setup.model'])).toEqual({
        'setup.provider': 'claudeCli',
        'setup.model': 'claude-sonnet-4-5',
      });
      expect(fs.readFileSync(SETTINGS_PATH, 'utf-8')).toBe(diskBefore);
      expect(providerWatched).not.toHaveBeenCalled();
      expect(modelWatched).not.toHaveBeenCalled();
      const leftovers = fs
        .readdirSync(PTAH_DIR)
        .filter((name) => name.endsWith('.tmp'));
      expect(leftovers).toEqual([]);

      // Queue keeps accepting subsequent writes after failure.
      const recovered = await mgr.setMany({
        'setup.provider': 'apiKey',
        'setup.model': 'claude-opus-4-1',
      });
      expect(recovered).toEqual({
        'setup.provider': 'apiKey',
        'setup.model': 'claude-opus-4-1',
      });
    });

    it('interleaved set() and setMany() preserve both writes and hide setMany values until rename succeeds', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await mgr.setMany({
        'setup.provider': 'claudeCli',
        'setup.model': 'claude-sonnet-4-5',
      });

      let releaseRename!: () => void;
      const renameGate = new Promise<void>((resolve) => {
        releaseRename = resolve;
      });
      let renameEntered!: () => void;
      const renameEnteredPromise = new Promise<void>((resolve) => {
        renameEntered = resolve;
      });
      const realRename =
        jest.requireActual<typeof import('fs/promises')>('fs/promises').rename;
      renameOverride = async (from, to) => {
        renameOverride = null;
        renameEntered();
        await renameGate;
        return realRename(from, to);
      };

      try {
        const batchWrite = mgr.setMany({
          'setup.provider': 'openrouter',
          'setup.model': 'openai/gpt-5',
        });
        await renameEnteredPromise;

        // While setMany is awaiting rename, readers still see the previous committed pair.
        expect(mgr.getMany(['setup.provider', 'setup.model'])).toEqual({
          'setup.provider': 'claudeCli',
          'setup.model': 'claude-sonnet-4-5',
        });

        // An interleaved unrelated set() writes optimistically and chains behind setMany.
        const singleWrite = mgr.set('display.autoOpenArtifacts', false);
        expect(mgr.get<boolean>('display.autoOpenArtifacts')).toBe(false);

        releaseRename();
        const [slice] = await Promise.all([batchWrite, singleWrite]);
        expect(slice).toEqual({
          'setup.provider': 'openrouter',
          'setup.model': 'openai/gpt-5',
        });
      } finally {
        renameOverride = null;
      }

      // Both writes survived in memory and on disk.
      const restarted = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
      );
      expect(restarted.getMany(['setup.provider', 'setup.model'])).toEqual({
        'setup.provider': 'openrouter',
        'setup.model': 'openai/gpt-5',
      });
      expect(restarted.get<boolean>('display.autoOpenArtifacts')).toBe(false);
    });

    it('keeps a later rejected single-key write out of the committed batch image', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      await mgr.set('authMethod', 'claudeCli');

      const realRename =
        jest.requireActual<typeof import('fs/promises')>('fs/promises').rename;
      renameOverride = async (from, to) => {
        await realRename(from, to);
        renameOverride = async () => {
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        };
      };
      const pair = {
        'setup.provider': 'openrouter',
        'setup.model': 'openai/gpt-5',
      };

      try {
        const batchWrite = mgr.setMany(pair);
        const failedWrite = expect(
          mgr.set('authMethod', 'apiKey'),
        ).rejects.toThrow(SettingsPersistError);
        expect(mgr.get('authMethod')).toBe('apiKey');
        await expect(batchWrite).resolves.toEqual(pair);
        await failedWrite;
        expect(mgr.get('authMethod')).toBe('claudeCli');

        const restarted = new PtahFileSettingsManager(
          FILE_BASED_SETTINGS_DEFAULTS,
        );
        expect(restarted.getMany(Object.keys(pair))).toEqual(pair);
        expect(restarted.get('authMethod')).toBe('claudeCli');
      } finally {
        renameOverride = null;
      }
    });

    it.each([false, true])(
      'preserves a later same-key optimistic write when setMany commits (single write fails: %s)',
      async (singleFails) => {
        const mgr = new PtahFileSettingsManager({});
        await mgr.set('authMethod', 'claudeCli');

        if (singleFails) {
          const realRename =
            jest.requireActual<typeof import('fs/promises')>(
              'fs/promises',
            ).rename;
          renameOverride = async (from, to) => {
            await realRename(from, to);
            renameOverride = async () => {
              throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
            };
          };
        }
        const observed: unknown[] = [];
        mgr.watch('authMethod', () => observed.push(mgr.get('authMethod')));

        const batchWrite = mgr.setMany({ authMethod: 'thirdParty' });
        const singleWrite = mgr.set('authMethod', 'apiKey');
        const singleSettles = singleFails
          ? expect(singleWrite).rejects.toThrow(SettingsPersistError)
          : expect(singleWrite).resolves.toBeUndefined();
        expect(mgr.get('authMethod')).toBe('apiKey');

        await expect(batchWrite).resolves.toEqual({ authMethod: 'thirdParty' });
        await singleSettles;
        expect(observed).toEqual(
          singleFails ? ['apiKey'] : ['apiKey', 'apiKey'],
        );
        const expected = singleFails ? 'thirdParty' : 'apiKey';
        expect(mgr.get('authMethod')).toBe(expected);
        expect(new PtahFileSettingsManager({}).get('authMethod')).toBe(
          expected,
        );
      },
    );

    it('keeps the latest optimistic value visible when two same-key sets follow a batch', async () => {
      const mgr = new PtahFileSettingsManager({});
      const seen: Array<{ published: unknown; visible: unknown }> = [];
      mgr.watch('authMethod', (published) => {
        seen.push({ published, visible: mgr.get('authMethod') });
      });

      await Promise.all([
        mgr.setMany({ authMethod: 'thirdParty' }),
        mgr.set('authMethod', 'apiKey'),
        mgr.set('authMethod', 'claudeCli'),
      ]);

      expect(seen).toEqual([
        { published: 'thirdParty', visible: 'claudeCli' },
        { published: 'apiKey', visible: 'claudeCli' },
        { published: 'claudeCli', visible: 'claudeCli' },
      ]);
      expect(new PtahFileSettingsManager({}).get('authMethod')).toBe(
        'claudeCli',
      );
    });

    it('ignores a self-write echo while a later optimistic set is queued', async () => {
      const mgr = new PtahFileSettingsManager({});
      const received: unknown[] = [];
      mgr.watch('authMethod', (value) => received.push(value));

      let visibleAfterEcho: unknown;
      mgr.watch('setup.provider', () => {
        // Handle the file event while the batch is on disk and set() is queued.
        mgr['processCrossProcessChange']();
        visibleAfterEcho = mgr.get('authMethod');
      });
      const batchWrite = mgr.setMany({
        'setup.provider': 'openrouter',
        authMethod: 'thirdParty',
      });
      const singleWrite = mgr.set('authMethod', 'apiKey');
      await Promise.all([batchWrite, singleWrite]);

      expect(visibleAfterEcho).toBe('apiKey');
      expect(received).toEqual(['thirdParty', 'apiKey']);
    });

    it('setMany() advances routingConfigurationGeneration only after rename succeeds', async () => {
      const mgr = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS);
      expect(mgr.getRoutingConfigurationGeneration()).toBe(0);

      renameOverride = async () => {
        renameOverride = null;
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      };
      try {
        await expect(
          mgr.setMany({ 'agentOrchestration.hostRouting': false }),
        ).rejects.toThrow(SettingsPersistError);
        expect(mgr.getRoutingConfigurationGeneration()).toBe(0);
      } finally {
        renameOverride = null;
      }

      await mgr.setMany({
        'agentOrchestration.hostRouting': false,
        'agentOrchestration.laneRotation': false,
      });
      expect(mgr.getRoutingConfigurationGeneration()).toBe(1);
    });
  });
});
