import { replaceProviderContextWindows } from '@ptah-extension/shared';
import { rankChildSettings } from './child-setting-rule';

const models = ['default', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-haiku-4-5', 'claude-sonnet-5', 'claude-sonnet-5-5'];
describe('rankChildSettings', () => {
  it.each(['You coordinate task 2281; implement code; git commit and CI', 'Coordinate CI and git changes', '', 'Write a summary'])(
    'defaults to balanced/high for %s', (brief) => {
      expect(rankChildSettings({ brief, models })).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high', reason: { rule: 'unknown-kind-floor' } });
    },
  );
  it('requires explicit coordination for small/low', () => {
    expect(rankChildSettings({ brief: 'Git status', models, workKind: 'coordination' })).toMatchObject({ model: 'claude-haiku-4-5', effort: 'low', reason: { rule: 'coordination-only', input: 'workKind coordination' } });
  });
  it.each(['implement', 'tests', 'docs', 'research'])('enforces the code phase %s over coordination', (phaseKind) => {
    expect(rankChildSettings({ brief: 'coordinate git CI', models, phaseKind, workKind: 'coordination' })).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high', reason: { rule: 'code-work-kind', input: `phase.kind ${phaseKind}` } });
  });
  it.each(['plan', 'architecture', 'design', 'review', 'document-review', 'visual-review', 'batch', 'completion'])('uses strong/high for %s', (phaseKind) => {
    expect(rankChildSettings({ brief: '', models, phaseKind, workKind: 'coordination' })).toMatchObject({ model: 'claude-opus-5-5', effort: 'high', reason: { rule: 'deep-work-kind' } });
  });
  it.each(['investigation', 'design', 'security'] as const)('uses strong/high for workKind %s', (workKind) => {
    expect(rankChildSettings({ brief: '', models, workKind })).toMatchObject({ model: 'claude-opus-5-5', effort: 'high', reason: { rule: 'deep-work-kind', input: `workKind ${workKind}` } });
  });
  it.each(['unknown cause', 'root cause', 'security', 'architecture', 'design', 'investigate'])('keeps untyped %s at balanced when keywordPromotion is off by default', (brief) => {
    expect(rankChildSettings({ brief, models })).toMatchObject({ model: 'claude-sonnet-5-5', reason: { rule: 'unknown-kind-floor' } });
  });
  it.each(['unknown cause', 'root cause', 'security', 'architecture', 'design', 'investigate'])('escalates untyped %s when keywordPromotion is true', (brief) => {
    expect(rankChildSettings({ brief, models, keywordPromotion: true })).toMatchObject({ model: 'claude-opus-5-5', reason: { rule: 'deep-work-text' } });
  });
  it('does not use text in preference to explicit code kind even when keywordPromotion is true', () => {
    expect(rankChildSettings({ brief: 'design', models, workKind: 'code', keywordPromotion: true }).reason.rule).toBe('code-work-kind');
  });
  it('orders the real mixed-generation catalog newest first, then the strong fallback, then the 200k reserve', () => {
    // The 1M window comes from the live claude-cli catalogue.
    replaceProviderContextWindows('claude-cli', [{ id: 'claude-sonnet-5-5', contextLength: 1_000_000 }]);
    try {
      const catalog = [...models, 'claude-sonnet-4-6', 'claude-sonnet-4-5-20250929', 'claude-3-7-sonnet-20250219'];
      expect(rankChildSettings({ brief: '', models: catalog }).candidates).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-sonnet-4-5-20250929', 'claude-opus-5-5', 'claude-3-7-sonnet-20250219']);
    } finally {
      replaceProviderContextWindows('claude-cli', []);
    }
  });
  it('uses the old generation when it is the only admitted balanced candidate', () => {
    expect(rankChildSettings({ brief: '', models: ['claude-sonnet-5', 'claude-haiku-4-5'] }).model).toBe('claude-sonnet-5');
  });
  it('promotes missing balanced to strong, never small or Fable', () => {
    expect(rankChildSettings({ brief: '', models: ['claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-5'] }).model).toBe('claude-opus-5-5');
    expect(rankChildSettings({ brief: '', models: ['default', 'claude-haiku-5-5', 'claude-fable-5-2'] }).model).toBeUndefined();
  });
  it('falls back from strong to balanced for deep work, never to small', () => {
    const deep = rankChildSettings({ brief: '', models: ['claude-haiku-5-5', 'claude-sonnet-5-5'], phaseKind: 'architecture' });
    expect(deep).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high', reason: { rule: 'deep-work-kind' } });
    expect(rankChildSettings({ brief: '', models: ['glm-4.6-flash', 'glm-4.6'], workKind: 'security' }).model).toBe('glm-4.6');
    expect(rankChildSettings({ brief: '', models: ['claude-haiku-5-5'], phaseKind: 'review' }).model).toBeUndefined();
  });
  it('does not report an empty catalog for a pinned model', () => {
    expect(rankChildSettings({ brief: '', models: [], model: 'claude-opus-5-5', phaseKind: 'implement' }).reason).toEqual({ rule: 'code-work-kind', input: 'phase.kind implement' });
  });
  it('keeps the effort floor with an empty catalog', () => {
    expect(rankChildSettings({ brief: '', models: [] })).toEqual({ effort: 'high', modelSource: 'default', effortSource: 'ranking', candidates: [], reason: { rule: 'catalog-empty', input: 'no explicit kind' } });
  });
  it('sees deep-work text beyond 8000 characters when keywordPromotion is true', () => {
    expect(rankChildSettings({ brief: `${'x'.repeat(8001)} unknown cause`, models, keywordPromotion: true }).reason.rule).toBe('deep-work-text');
    expect(rankChildSettings({ brief: `${'x'.repeat(8001)} unknown cause`, models }).reason.rule).toBe('unknown-kind-floor');
  });
  it('clamps deep work and candidates to maxTier with downward fallback', () => {
    const cappedSonnet = rankChildSettings({ brief: '', models, phaseKind: 'architecture', maxTier: 1 });
    expect(cappedSonnet).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high', reason: { rule: 'deep-work-kind' } });
    expect(cappedSonnet.candidates).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-4-5']);

    const cappedHaiku = rankChildSettings({ brief: '', models, workKind: 'security', maxTier: 0 });
    expect(cappedHaiku).toMatchObject({ model: 'claude-haiku-4-5', effort: 'high', reason: { rule: 'deep-work-kind' } });
    expect(cappedHaiku.candidates).toEqual(['claude-haiku-4-5']);

    const cappedKeyword = rankChildSettings({ brief: 'design review', models, keywordPromotion: true, maxTier: 1 });
    expect(cappedKeyword).toMatchObject({ model: 'claude-sonnet-5-5', reason: { rule: 'deep-work-text' } });
    expect(cappedKeyword.candidates).not.toContain('claude-opus-5-5');
  });
  it('S2: falls back downward under maxTier and reports cap-no-model when no allowed model exists', () => {
    const noSonnet = ['claude-haiku-4-5', 'claude-opus-5-5', 'claude-fable-5-2', 'gpt-astra-1'];
    const capped = rankChildSettings({ brief: '', models: noSonnet, workKind: 'code', maxTier: 1 });
    expect(capped).toMatchObject({
      model: 'claude-haiku-4-5',
      modelSource: 'ranking',
      candidates: ['claude-haiku-4-5'],
      reason: { rule: 'code-work-kind' },
    });

    const noAllowedForHaikuCap = rankChildSettings({
      brief: '',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5'],
      phaseKind: 'implement',
      maxTier: 0,
    });
    expect(noAllowedForHaikuCap.model).toBeUndefined();
    expect(noAllowedForHaikuCap).toMatchObject({
      modelSource: 'default',
      candidates: [],
      reason: { rule: 'cap-no-model', input: 'maxTier 0; phase.kind implement' },
    });

    const pinOnlyCatalog = rankChildSettings({
      brief: '',
      models: ['claude-fable-5-2', 'gpt-astra-1'],
      phaseKind: 'design',
      maxTier: 2,
    });
    expect(pinOnlyCatalog.model).toBeUndefined();
    expect(pinOnlyCatalog).toMatchObject({
      modelSource: 'default',
      candidates: [],
      reason: { rule: 'cap-no-model', input: 'maxTier 2; phase.kind design' },
    });
  });
  it('keeps other provider family words', () => {
    expect(rankChildSettings({ brief: '', models: ['gemini-2.5-pro', 'gemini-2.5-flash'] }).model).toBe('gemini-2.5-pro');
    expect(rankChildSettings({ brief: '', models: ['gpt-5-mini', 'gpt-5'], workKind: 'coordination' }).model).toBe('gpt-5-mini');
  });
});
