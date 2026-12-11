import type { RoutingRule } from '@ptah-extension/shared';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import { RoutingRulesModelCap } from './routing-rules-model-cap';

const makeLogger = (): LaneRoutingLogger => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
});

const makeRules = (rules: readonly RoutingRule[]) => ({
  read: jest.fn().mockResolvedValue({ rules, diagnostics: [] }),
});

describe('RoutingRulesModelCap', () => {
  it('caps Opus models down to sonnet under a global maxTier: sonnet rule', async () => {
    const cap = new RoutingRulesModelCap(
      makeRules([{ id: 'global-sonnet', match: {}, set: { maxTier: 'sonnet' } }]),
    );
    await expect(cap.capModel('claude-opus-5-5')).resolves.toEqual({
      model: 'sonnet',
      capped: true,
    });
    await expect(cap.capModel('opus')).resolves.toEqual({
      model: 'sonnet',
      capped: true,
    });
  });

  it('caps Sonnet and Opus models down to haiku under a global maxTier: haiku rule', async () => {
    const cap = new RoutingRulesModelCap(
      makeRules([{ id: 'global-haiku', match: {}, set: { maxTier: 'haiku' } }]),
    );
    await expect(cap.capModel('claude-sonnet-5-5')).resolves.toEqual({
      model: 'haiku',
      capped: true,
    });
    await expect(cap.capModel('claude-opus-5-5')).resolves.toEqual({
      model: 'haiku',
      capped: true,
    });
  });

  it('clamps tier-3 pin-only models (Fable, Astra) under opus or lower caps', async () => {
    const opusCap = new RoutingRulesModelCap(
      makeRules([{ id: 'global-opus', match: {}, set: { maxTier: 'opus' } }]),
    );
    await expect(opusCap.capModel('claude-fable-5-2')).resolves.toEqual({
      model: 'opus',
      capped: true,
    });
    await expect(opusCap.capModel('gpt-astra-1')).resolves.toEqual({
      model: 'opus',
      capped: true,
    });

    const sonnetCap = new RoutingRulesModelCap(
      makeRules([{ id: 'global-sonnet', match: {}, set: { maxTier: 'sonnet' } }]),
    );
    await expect(sonnetCap.capModel('claude-fable-5-2')).resolves.toEqual({
      model: 'sonnet',
      capped: true,
    });
  });

  it('clamps down only and never promotes models at or below the cap', async () => {
    const cap = new RoutingRulesModelCap(
      makeRules([
        { id: 'global-sonnet', match: {}, set: { minTier: 'sonnet', maxTier: 'sonnet' } },
      ]),
    );
    await expect(cap.capModel('claude-sonnet-5-5')).resolves.toEqual({
      model: 'claude-sonnet-5-5',
      capped: false,
    });
    await expect(cap.capModel('claude-haiku-4-5')).resolves.toEqual({
      model: 'claude-haiku-4-5',
      capped: false,
    });
    await expect(cap.capModel('default')).resolves.toEqual({
      model: 'default',
      capped: false,
    });
  });

  it('ignores rules with match.kind, match.shape, match.taskType, or match.role', async () => {
    const cap = new RoutingRulesModelCap(
      makeRules([
        { id: 'kind-only', match: { kind: 'implement' }, set: { maxTier: 'haiku' } },
        { id: 'shape-only', match: { shape: 'logic' }, set: { maxTier: 'haiku' } },
        { id: 'task-only', match: { taskType: 'FEATURE' }, set: { maxTier: 'haiku' } },
        { id: 'role-only', match: { role: 'coder' }, set: { maxTier: 'haiku' } },
      ]),
    );
    await expect(cap.capModel('claude-opus-5-5')).resolves.toEqual({
      model: 'claude-opus-5-5',
      capped: false,
    });
  });

  it('uses the first matching global rule (workspace override precedence)', async () => {
    const cap = new RoutingRulesModelCap(
      makeRules([
        { id: 'kind-specific', match: { kind: 'review' }, set: { maxTier: 'haiku' } },
        { id: 'workspace-allow-opus', match: {}, set: { maxTier: 'opus' } },
        { id: 'global-sonnet', match: {}, set: { maxTier: 'sonnet' } },
      ]),
    );
    await expect(cap.capModel('claude-opus-5-5')).resolves.toEqual({
      model: 'claude-opus-5-5',
      capped: false,
    });
  });

  it('forwards workspaceRoot to RoutingRulesSetting.read', async () => {
    const rules = makeRules([{ id: 'global-sonnet', match: {}, set: { maxTier: 'sonnet' } }]);
    const cap = new RoutingRulesModelCap(rules);
    await cap.capModel('claude-opus-5-5', '/workspace/repo-a');
    expect(rules.read).toHaveBeenCalledWith('/workspace/repo-a');
  });

  it('leaves the model uncapped and logs a warning if reading rules fails', async () => {
    const logger = makeLogger();
    const cap = new RoutingRulesModelCap(
      { read: jest.fn().mockRejectedValue(new Error('fs error')) },
      logger,
    );
    await expect(cap.capModel('claude-opus-5-5')).resolves.toEqual({
      model: 'claude-opus-5-5',
      capped: false,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      '[routing-rules-model-cap] routing rules read failed',
      { code: 'Error' },
    );
  });
});
