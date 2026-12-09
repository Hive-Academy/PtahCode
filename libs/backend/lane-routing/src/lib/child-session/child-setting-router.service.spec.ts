import { container } from 'tsyringe';
import { PLATFORM_TOKENS, type IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  createMockFileSystemProvider,
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { passThroughGuard } from '../decision-model/__fixtures__/pass-through-guard';
import { DecisionCaller } from '../decision-model/decision-caller';
import { registerLaneRoutingServices } from '../di/register';
import { LANE_ROUTING_TOKENS } from '../di/tokens';
import { runFixedRequest } from '../pipeline/model-refine';
import {
  replaceProviderContextWindows,
  type RoutingRule,
  type ScheduledModelCapPort,
} from '@ptah-extension/shared';
import { ChildKeywordPromotionSetting } from '../scope/routing-toggle-settings';
import { rankChildSettings } from './child-setting-rule';
import { clampChildSettingDecision, ChildSettingRouterService } from './child-setting-router.service';

jest.mock('../pipeline/model-refine', () => ({
  ...jest.requireActual('../pipeline/model-refine'),
  runFixedRequest: jest.fn(),
}));

const run = jest.mocked(runFixedRequest);
const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};
const input = {
  brief: 'Coordinate CI',
  workKind: 'coordination' as const,
  models: ['claude-haiku-4', 'claude-opus-4'],
};

function outcome(model?: string, effort?: string) {
  return {
    sent: true,
    succeeded: true,
    requestCause: null,
    notFoundDetail: null,
    answers: new Map([
      ['model', { choice: model, cause: null }],
      ['effort', { choice: effort, cause: null }],
    ]),
    offered: new Map(),
    inputTokens: null,
    outputTokens: null,
  };
}

describe('ChildSettingRouterService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(DecisionCaller.prototype, 'openCaller')
      .mockResolvedValue({ kind: 'structured', providerId: 'p', model: 'm' });
    jest.spyOn(DecisionCaller.prototype, 'dispatchFor').mockReturnValue({
      kind: 'structured',
      providerId: 'p',
      model: 'm',
      signal: AbortSignal.timeout(3000),
      completer: { isReady: jest.fn(), complete: jest.fn() },
    });
    jest.spyOn(DecisionCaller.prototype, 'noteLive').mockResolvedValue();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const router = (
    rules?: readonly RoutingRule[],
    keywordPromotion?: boolean,
  ) =>
    new ChildSettingRouterService(
      {} as never,
      logger,
      undefined,
      passThroughGuard(),
      rules ? { read: jest.fn().mockResolvedValue({ rules, diagnostics: [] }) } : undefined,
      keywordPromotion !== undefined ? { keywordPromotion: () => keywordPromotion } : undefined,
    );

  it.each(['o99', 'x1'])(
    'keeps the ranking result when the decision model returns an invalid label %s',
    async (label) => {
      run.mockResolvedValue(outcome(label, label) as never);
      await expect(router().route(input)).resolves.toMatchObject({
        model: 'claude-haiku-4',
        effort: 'low',
        modelSource: 'ranking',
        effortSource: 'ranking',
      });
    },
  );

  it('keeps the ranking result when the decision call exceeds 3000 ms', async () => {
    jest.useFakeTimers();
    jest
      .spyOn(DecisionCaller.prototype, 'openCaller')
      .mockImplementation(() => new Promise(() => undefined));
    const pending = router().route(input);
    await jest.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toMatchObject({
      modelSource: 'ranking',
      effortSource: 'ranking',
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('starts no decision request when openCaller resolves after the deadline', async () => {
    jest.useFakeTimers();
    let release: (value: {
      kind: 'structured';
      providerId: string;
      model: string;
    }) => void = () => undefined;
    jest.spyOn(DecisionCaller.prototype, 'openCaller').mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve as typeof release;
        }),
    );
    const pending = router().route(input);
    await jest.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toMatchObject({ modelSource: 'ranking' });
    release({ kind: 'structured', providerId: 'p', model: 'm' });
    await jest.advanceTimersByTimeAsync(0);
    expect(DecisionCaller.prototype.dispatchFor).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(DecisionCaller.prototype.noteLive).not.toHaveBeenCalled();
  });

  it('does not note live state when the deadline passes during the request', async () => {
    jest.useFakeTimers();
    let finish: (value: never) => void = () => undefined;
    run.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve as typeof finish;
        }),
    );
    const pending = router().route(input);
    await jest.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toMatchObject({ modelSource: 'ranking' });
    finish(outcome('o2', 'o3') as never);
    await jest.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    expect(DecisionCaller.prototype.noteLive).not.toHaveBeenCalled();
  });

  it('keeps the ranking result when the decision call throws', async () => {
    run.mockRejectedValue(new Error('offline'));
    await expect(router().route(input)).resolves.toMatchObject({
      modelSource: 'ranking',
      effortSource: 'ranking',
    });
  });

  it('uses a valid model label and reports source model', async () => {
    run.mockResolvedValue(outcome('o2', 'o1') as never);
    await expect(router().route(input)).resolves.toMatchObject({
      model: 'claude-opus-4',
      modelSource: 'model',
    });
  });

  it('uses a valid effort label and reports source model', async () => {
    run.mockResolvedValue(outcome('o1', 'o3') as never);
    await expect(router().route(input)).resolves.toMatchObject({
      effort: 'high',
      effortSource: 'model',
    });
  });

  it('routes only effort when model is explicit and calls the decision model once', async () => {
    run.mockResolvedValue(outcome(undefined, 'o3') as never);
    await expect(
      router().route({ ...input, model: 'claude-opus-4' }),
    ).resolves.toMatchObject({
      model: 'claude-opus-4',
      modelSource: 'pin',
      effort: 'high',
      effortSource: 'model',
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0].questions).toHaveLength(1);
  });

  it('accepts a brief longer than 8000 characters', async () => {
    run.mockResolvedValue(outcome('o2', 'o3') as never);
    await expect(
      router().route({ ...input, workKind: undefined, brief: `security ${'x'.repeat(20_000)}` }),
    ).resolves.toMatchObject({ modelSource: 'ranking' });
    expect(run.mock.calls[0][0].request).toHaveLength(8000);
  });
  it('offers only models and efforts at or above the code floor', async () => {
    run.mockResolvedValue(outcome('o1', 'o1') as never);
    const result = await router().route({ ...input, workKind: 'code', models: ['claude-haiku-4', 'claude-sonnet-5-5', 'claude-opus-5-5', 'default', 'claude-fable-5-2'] });
    expect(result).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high', reason: { rule: 'code-work-kind' } });
    expect(run.mock.calls[0][0].questions.map((question) => Object.values(question.criteria))).toEqual([
      ['claude-sonnet-5-5', 'claude-opus-5-5'], ['high', 'xhigh', 'max'],
    ]);
  });
  it('does not offer a reserve 200k model to the decision model, but keeps it last for admission', async () => {
    // The 1M window comes from the live claude-cli catalogue.
    replaceProviderContextWindows('claude-cli', [{ id: 'claude-sonnet-5-5', contextLength: 1_000_000 }]);
    try {
      run.mockResolvedValue(outcome('o1', 'o1') as never);
      const result = await router().route({ ...input, workKind: 'code', models: ['claude-3-7-sonnet-20250219', 'claude-sonnet-5-5'] });
      expect(run.mock.calls[0][0].questions.map((question) => Object.values(question.criteria))[0]).toEqual(['claude-sonnet-5-5']);
      expect(result.candidates).toEqual(['claude-sonnet-5-5', 'claude-3-7-sonnet-20250219']);
    } finally {
      replaceProviderContextWindows('claude-cli', []);
    }
  });

  it('uses the full brief for ranking and cuts only the decision request when keywordPromotion is enabled', async () => {
    run.mockResolvedValue(outcome() as never);
    const result = await router(undefined, true).route({ ...input, workKind: undefined, brief: `${'x'.repeat(8001)} unknown cause` });
    expect(result).toMatchObject({ model: 'claude-opus-4', effort: 'high', reason: { rule: 'deep-work-text' } });
    expect(run.mock.calls[0][0].request).toHaveLength(8000);
  });

  it('does not escalate design/security briefs to Opus when keywordPromotion is off by default', async () => {
    run.mockResolvedValue(outcome() as never);
    const result = await router().route({
      brief: 'Review the security and design of this module',
      models: ['claude-haiku-4', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    });
    expect(result).toMatchObject({
      model: 'claude-sonnet-5-5',
      effort: 'high',
      reason: { rule: 'unknown-kind-floor' },
    });
  });

  it('caps deep work and decision-model options under a global maxTier rule', async () => {
    run.mockResolvedValue(outcome('o1', 'o1') as never);
    const rules: RoutingRule[] = [
      { id: 'cap-sonnet', match: {}, set: { maxTier: 'sonnet' } },
    ];
    const catalog = ['claude-haiku-4', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];
    const result = await router(rules).route({
      brief: 'Plan architecture',
      phaseKind: 'architecture',
      models: catalog,
    });
    expect(result).toMatchObject({
      model: 'claude-sonnet-5-5',
      effort: 'high',
      candidates: ['claude-sonnet-5-5', 'claude-haiku-4'],
    });
    expect(run.mock.calls[0][0].questions.map((question) => Object.values(question.criteria))).toEqual([
      ['claude-sonnet-5-5'],
      ['high', 'xhigh', 'max'],
    ]);
  });

  it('applies a global maxTier rule even when phaseKind is omitted or unknown', async () => {
    run.mockResolvedValue(outcome() as never);
    const rules: RoutingRule[] = [
      { id: 'design-haiku', match: { kind: 'design' }, set: { maxTier: 'haiku' } },
      { id: 'global-sonnet', match: {}, set: { maxTier: 'sonnet' } },
    ];
    const catalog = ['claude-haiku-4', 'claude-sonnet-5-5', 'claude-opus-5-5'];
    const noPhase = await router(rules).route({
      brief: 'Investigate failure',
      workKind: 'security',
      models: catalog,
    });
    expect(noPhase).toMatchObject({ model: 'claude-sonnet-5-5', candidates: ['claude-sonnet-5-5', 'claude-haiku-4'] });

    const unknownPhase = await router(rules).route({
      brief: 'Investigate failure',
      phaseKind: 'custom-unknown',
      workKind: 'security',
      models: catalog,
    });
    expect(unknownPhase).toMatchObject({ model: 'claude-sonnet-5-5', candidates: ['claude-sonnet-5-5', 'claude-haiku-4'] });
  });

  it('matches phase-kind rules and ignores rules scoped to shape, taskType, or role', async () => {
    run.mockResolvedValue(outcome() as never);
    const rules: RoutingRule[] = [
      { id: 'shape-scoped', match: { kind: 'design', shape: 'logic' }, set: { maxTier: 'opus' } },
      { id: 'task-scoped', match: { kind: 'design', taskType: 'BUGFIX' }, set: { maxTier: 'opus' } },
      { id: 'role-scoped', match: { kind: 'design', role: 'reviewer' }, set: { maxTier: 'opus' } },
      { id: 'design-haiku', match: { kind: 'design' }, set: { maxTier: 'haiku' } },
    ];
    const catalog = ['claude-haiku-4', 'claude-sonnet-5-5', 'claude-opus-5-5'];
    const design = await router(rules).route({
      brief: 'Design UI',
      phaseKind: 'design',
      models: catalog,
    });
    expect(design).toMatchObject({ model: 'claude-haiku-4', candidates: ['claude-haiku-4'] });

    const implement = await router(rules).route({
      brief: 'Build feature',
      phaseKind: 'implement',
      models: catalog,
    });
    expect(implement).toMatchObject({ model: 'claude-sonnet-5-5' });
  });

  it('keeps an explicit model pin untouched even under a global maxTier rule', async () => {
    run.mockResolvedValue(outcome(undefined, 'o2') as never);
    const rules: RoutingRule[] = [
      { id: 'cap-sonnet', match: {}, set: { maxTier: 'sonnet' } },
    ];
    const result = await router(rules).route({
      brief: 'Audit auth',
      phaseKind: 'review',
      model: 'claude-opus-5-5',
      models: ['claude-haiku-4', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    });
    expect(result).toMatchObject({
      model: 'claude-opus-5-5',
      modelSource: 'pin',
      effort: 'xhigh',
      effortSource: 'model',
    });
    expect(run.mock.calls[0][0].questions.map((q) => q.key)).toEqual(['effort']);
  });

  it('degrades to uncapped ranking when reading routing rules throws', async () => {
    run.mockResolvedValue(outcome() as never);
    const failingRules = { read: jest.fn().mockRejectedValue(new Error('disk offline')) };
    const service = new ChildSettingRouterService(
      {} as never,
      logger,
      undefined,
      passThroughGuard(),
      failingRules,
    );
    const result = await service.route({
      brief: 'Architecture pass',
      phaseKind: 'architecture',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5'],
    });
    expect(result).toMatchObject({ model: 'claude-opus-5-5', modelSource: 'ranking' });
    expect(logger.warn).toHaveBeenCalledWith(
      '[child-setting-router] routing rules read failed',
      { code: 'Error' },
    );
  });

  it('preserves both explicit pins including small/low and skips refinement', async () => {
    await expect(router().route({ ...input, workKind: 'code', model: 'claude-haiku-4', effort: 'low' })).resolves.toMatchObject({ model: 'claude-haiku-4', effort: 'low', modelSource: 'pin', effortSource: 'pin' });
    expect(run).not.toHaveBeenCalled();
  });

  it('preserves a model-only pin and applies the missing effort floor', async () => {
    run.mockResolvedValue(outcome() as never);
    await expect(router().route({ ...input, workKind: 'code', model: 'claude-haiku-4' })).resolves.toMatchObject({ model: 'claude-haiku-4', effort: 'high', modelSource: 'pin', effortSource: 'ranking' });
  });

  it('preserves effort-only low while ranking the unpinned model', async () => {
    run.mockResolvedValue(outcome() as never);
    await expect(router().route({ ...input, workKind: 'code', effort: 'low' })).resolves.toMatchObject({ model: 'claude-opus-4', effort: 'low', modelSource: 'ranking', effortSource: 'pin' });
  });

  it.each([
    { model: 'claude-haiku-4', effort: 'low' as const },
    { effort: 'low' as const },
    { model: 'claude-haiku-4' },
  ])('clamps a valid below-floor selection after refinement: %o', (selected) => {
    const catalog = ['claude-haiku-4', 'claude-sonnet-5-5'];
    const fallback = rankChildSettings({ brief: 'code', models: catalog, workKind: 'code' });
    expect(clampChildSettingDecision(fallback, selected, 1, catalog)).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high', modelSource: 'ranking', effortSource: 'ranking', reason: { rule: 'decision-model-below-floor' } });
  });

  it('clamps a decision-model selection that exceeds maxTier or picks a tier-3 pin-only model', () => {
    const catalog = ['claude-haiku-4', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];
    const fallback = rankChildSettings({
      brief: 'arch',
      models: catalog,
      phaseKind: 'architecture',
      maxTier: 1,
    });
    const clampedOpus = clampChildSettingDecision(
      fallback,
      { model: 'claude-opus-5-5', effort: 'high' },
      1,
      catalog,
      1,
    );
    expect(clampedOpus).toMatchObject({
      model: 'claude-sonnet-5-5',
      modelSource: 'ranking',
      effort: 'high',
      effortSource: 'model',
      candidates: ['claude-sonnet-5-5', 'claude-haiku-4'],
    });

    const clampedFable = clampChildSettingDecision(
      fallback,
      { model: 'claude-fable-5-2' },
      1,
      catalog,
      2,
    );
    expect(clampedFable).toMatchObject({
      model: 'claude-sonnet-5-5',
      modelSource: 'ranking',
    });

    // S2: clamp falls back downward to haiku when sonnet is absent under maxTier 1.
    const sparseCatalog = ['claude-haiku-4', 'claude-opus-5-5'];
    const uncappedFallback = rankChildSettings({
      brief: 'arch',
      models: sparseCatalog,
      phaseKind: 'architecture',
    });
    const clampedDownward = clampChildSettingDecision(
      uncappedFallback,
      { model: 'claude-opus-5-5' },
      2,
      sparseCatalog,
      1,
    );
    expect(clampedDownward).toMatchObject({
      model: 'claude-haiku-4',
      modelSource: 'ranking',
      candidates: ['claude-haiku-4'],
    });

    // S2: clamp reports cap-no-model when no model in catalog satisfies maxTier 0.
    const aboveCapCatalog = ['claude-sonnet-5-5', 'claude-opus-5-5'];
    const clampedEmpty = clampChildSettingDecision(
      uncappedFallback,
      { model: 'claude-opus-5-5' },
      2,
      aboveCapCatalog,
      0,
    );
    expect(clampedEmpty.model).toBeUndefined();
    expect(clampedEmpty).toMatchObject({
      modelSource: 'default',
      candidates: [],
      reason: { rule: 'cap-no-model' },
    });
  });

  it('S2: falls back downward under maxTier and warns with cap-no-model when no catalog model fits', async () => {
    run.mockResolvedValue(outcome() as never);
    const sonnetCap: RoutingRule[] = [
      { id: 'global-sonnet', match: {}, set: { maxTier: 'sonnet' } },
    ];
    const downward = await router(sonnetCap).route({
      brief: 'Implement fix',
      phaseKind: 'implement',
      models: ['claude-haiku-4', 'claude-opus-5-5'],
    });
    expect(downward).toMatchObject({
      model: 'claude-haiku-4',
      modelSource: 'ranking',
      candidates: ['claude-haiku-4'],
    });

    logger.warn.mockClear();
    const haikuCap: RoutingRule[] = [
      { id: 'global-haiku', match: {}, set: { maxTier: 'haiku' } },
    ];
    const noMatch = await router(haikuCap).route({
      brief: 'Implement fix',
      phaseKind: 'implement',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5'],
    });
    expect(noMatch.model).toBeUndefined();
    expect(noMatch).toMatchObject({
      modelSource: 'default',
      candidates: [],
      reason: { rule: 'cap-no-model', input: 'maxTier 0; phase.kind implement' },
    });
    expect(logger.warn).toHaveBeenCalledWith(
      '[child-setting-router] no catalog model satisfies maxTier cap',
      {
        maxTier: 0,
        phaseKind: 'implement',
        catalogSize: 2,
      },
    );
  });

  it('ranks balanced but offers no model options when deep work has no strong catalog entry', async () => {
    run.mockResolvedValue(outcome() as never);
    const result = await router().route({ brief: 'unknown cause', workKind: 'investigation', models: ['claude-haiku-4', 'claude-sonnet-5-5'] });
    expect(result.model).toBe('claude-sonnet-5-5');
    expect(result.effort).toBe('high');
    expect(run.mock.calls[0][0].questions.map((question) => question.key)).toEqual(['effort']);
  });

  it('wires RoutingRulesSetting, ChildKeywordPromotionSetting, and RoutingRulesModelCap via DI', async () => {
    run.mockResolvedValue(outcome() as never);
    const child = container.createChildContainer();
    const workspace = createMockWorkspaceProvider();
    jest.spyOn(workspace, 'getConfiguration').mockImplementation((_section: string, key: string) => {
      if (key === 'agentOrchestration.routingRules') {
        return [{ id: 'global-sonnet', match: {}, set: { maxTier: 'sonnet' } }];
      }
      if (key === 'agentOrchestration.childKeywordPromotion') {
        return false;
      }
      return undefined;
    });
    child.registerInstance(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, createMockFileSystemProvider());
    child.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, createMockStateStorage());
    child.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, createMockSecretStorage());
    child.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, workspace);
    registerLaneRoutingServices(child, logger);

    const diRouter = child.resolve<ChildSettingRouterService>(LANE_ROUTING_TOKENS.CHILD_SETTING_ROUTER);
    const diCap = child.resolve<ScheduledModelCapPort>(LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP);

    const routed = await diRouter.route({
      brief: 'Architecture review',
      phaseKind: 'architecture',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5'],
    });
    expect(routed.model).toBe('claude-sonnet-5-5');
    expect(await diCap.capModel('claude-opus-5-5')).toEqual({ model: 'sonnet', capped: true });
  });

});

describe('ChildKeywordPromotionSetting', () => {
  const makeWorkspace = (value: unknown): IWorkspaceProvider =>
    ({
      getConfiguration: jest.fn(() => value),
      getWorkspaceRoot: jest.fn(() => '/repo'),
    }) as unknown as IWorkspaceProvider;

  it('defaults off and turns on only when explicitly true', () => {
    expect(new ChildKeywordPromotionSetting(makeWorkspace(undefined), logger).keywordPromotion()).toBe(false);
    expect(new ChildKeywordPromotionSetting(makeWorkspace(false), logger).keywordPromotion()).toBe(false);
    expect(new ChildKeywordPromotionSetting(makeWorkspace('true'), logger).keywordPromotion()).toBe(false);
    expect(new ChildKeywordPromotionSetting(makeWorkspace(true), logger).keywordPromotion()).toBe(true);
  });

  it('degrades to false and warns when configuration throws', () => {
    const throwing = {
      getConfiguration: () => {
        throw new TypeError('broken');
      },
      getWorkspaceRoot: () => '/repo',
    } as unknown as IWorkspaceProvider;
    expect(new ChildKeywordPromotionSetting(throwing, logger).keywordPromotion()).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith('Routing toggle setting read failed', {
      key: 'agentOrchestration.childKeywordPromotion',
      code: 'TypeError',
    });
  });
});
