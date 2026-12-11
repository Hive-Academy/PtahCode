/**
 * `KNOWN_CONFIG_KEYS` — the enumerated config surface of a settings export.
 *
 * `SettingsExportService.collectConfigValues` (`../settings-export.service.ts:137-158`)
 * iterates this list and calls `getConfiguration('ptah', key)` with NO caller
 * default. `PtahFileSettingsManager.get` therefore falls through to the
 * registered `FILE_BASED_SETTINGS_DEFAULTS` entry
 * (`platform-core/src/file-settings-manager.ts:83-91`), so a key listed here
 * that carries a shipped default lands in EVERY export file — including one
 * taken from an install where the user never touched the setting.
 *
 * That is what made a dead key non-inert: membership of this list is not
 * passive documentation, it is a write into a user-facing artifact.
 */
import 'reflect-metadata';
import { DEFAULT_SPAWN_ROUTING_POLICY } from '@ptah-extension/lane-routing';
import { FILE_BASED_SETTINGS_DEFAULTS } from '@ptah-extension/platform-core';
import { KNOWN_CONFIG_KEYS } from './settings-export.types';
import { ADVANCED_SETTINGS } from '@ptah-extension/shared';

describe('KNOWN_CONFIG_KEYS', () => {
  describe('llm.vscode.model — removed dead key (TASK_2026_250 follow-up B)', () => {
    /**
     * The key selected a model for the VS Code Language Model API in
     * `vendor/family` form. Its only consumer, `VsCodeLmAdapter`, was deleted
     * in `096930b51`; the last reader anywhere in the product,
     * `skill-synthesis`'s `resolveJudgeModel`, was repointed in `8a578c124`.
     *
     * Removing it from this list is what stops the shipped
     * `'copilot/gpt-4o'` default being written into every export.
     */
    it('no longer enumerates the dead VS Code Language Model key', () => {
      expect(KNOWN_CONFIG_KEYS).not.toContain('llm.vscode.model');
    });

    /**
     * Scoped guard rather than an exact-list assertion: this list grows
     * legitimately and often (TASK_2026_160 added `piReasoningEffort`), so
     * pinning its full contents would be a maintenance tax that teaches
     * people to update the expectation without reading it. What must stay
     * true is narrower — no `ptah.llm.*` key survives except the live one.
     */
    it('keeps exactly one llm.* key, the live llm.defaultProvider', () => {
      const llmKeys = KNOWN_CONFIG_KEYS.filter((key) => key.startsWith('llm.'));
      expect(llmKeys).toEqual(['llm.defaultProvider']);
    });
  });

  describe('list hygiene', () => {
    it('exports the spawn routing policy key with the lane-routing default', () => {
      const key = 'agentOrchestration.spawnRoutingPolicy';
      expect(KNOWN_CONFIG_KEYS).toContain(key);
      expect(FILE_BASED_SETTINGS_DEFAULTS[key]).toBe(DEFAULT_SPAWN_ROUTING_POLICY);
    });

    it('exports every agent budget setting', () => {
      const keys = ADVANCED_SETTINGS.filter(({ key }) => key.startsWith('agentBudget.')).map(({ key }) => key);
      expect(keys).toHaveLength(4);
      expect(KNOWN_CONFIG_KEYS).toEqual(expect.arrayContaining(keys));
    });
    it('contains no duplicate keys', () => {
      expect([...new Set(KNOWN_CONFIG_KEYS)]).toHaveLength(
        KNOWN_CONFIG_KEYS.length,
      );
    });

    /**
     * The auth pair that decides which provider's credentials and selected
     * model are read. Both must keep travelling with an export or a restored
     * machine silently answers to a different provider than the source did.
     */
    it('still carries the auth routing pair', () => {
      expect(KNOWN_CONFIG_KEYS).toContain('authMethod');
      expect(KNOWN_CONFIG_KEYS).toContain('anthropicProviderId');
    });

    it('exports the Codex lane budget keys (TASK_2026_597)', () => {
      expect(KNOWN_CONFIG_KEYS).toEqual(
        expect.arrayContaining([
          'agentOrchestration.codexWebSearch',
        ]),
      );
    });

    it('exports the compaction budget keys, and keeps compaction.threshold (TASK_2026_597 Wave D)', () => {
      expect(KNOWN_CONFIG_KEYS).toEqual(
        expect.arrayContaining([
          'compaction.threshold',
          'compaction.toolOutputBudgetTokens',
          'compaction.rotationSuggestTokens',
        ]),
      );
      // TASK_2026_2423 removed the lane repeat-call guard setting.
      expect(KNOWN_CONFIG_KEYS).not.toContain('agentOrchestration.laneRepeatCallStopAt');
    });

    it('does not export the removed subagent compaction keys', () => {
      expect(KNOWN_CONFIG_KEYS).not.toContain('compaction.subagentHandoffTokens');
      expect(KNOWN_CONFIG_KEYS).not.toContain('compaction.subagentStopWeightedTokens');
    });

    it('exports both idle compaction settings', () => {
      expect(KNOWN_CONFIG_KEYS).toEqual(
        expect.arrayContaining([
          'compaction.idleCompactionEnabled',
          'compaction.idleCompactionMinTokens',
        ]),
      );
    });

    it('exports the lane rotation key', () => {
      expect(KNOWN_CONFIG_KEYS).toContain('agentOrchestration.laneRotation');
    });

    it('exports routingRules and decisionModelPrefillTokensPerSecond', () => {
      expect(KNOWN_CONFIG_KEYS).toEqual(
        expect.arrayContaining([
          'agentOrchestration.routingRules',
          'agentOrchestration.decisionModelPrefillTokensPerSecond',
        ]),
      );
    });

    it('exports the subagent prompt-cache TTL key (TASK_2026_597 N1)', () => {
      expect(KNOWN_CONFIG_KEYS).toContain(
        'agentOrchestration.subagentPromptCacheTtl',
      );
    });
  });
});
