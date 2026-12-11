import { modelPoolKeyForGroup, modelPoolKeyForModel } from './model-pools';

describe('Antigravity model pools', () => {
  it.each([
    ['claude-sonnet-4-6', 'antigravity/claude-gpt'],
    ['gpt-5.4', 'antigravity/claude-gpt'],
    ['gemini-3.1-pro', 'antigravity/gemini'],
    [' Anthropic/CLAUDE-OPUS-4-6 ', 'antigravity/claude-gpt'],
    ['openai/gpt-5.4', 'antigravity/claude-gpt'],
    ['google/gemini-3-pro', 'antigravity/gemini'],
    ['unknown-model', undefined],
    ['other/gemini-3-pro', undefined],
    ['openai/claude-sonnet-4-6', undefined],
    ['claudette', undefined],
    // Forms a live Antigravity session carries (TASK_2026_2402 V1).
    ['gemini-4-hydrogen-low', 'antigravity/gemini'],
    ['Gemini 4 Hydrogen (Low)', 'antigravity/gemini'],
    ['antigravity/gemini-4-hydrogen-low', 'antigravity/gemini'],
    ['Claude Sonnet 4.6 (Thinking)', 'antigravity/claude-gpt'],
    ['GPT 5.4', 'antigravity/claude-gpt'],
    ['Geminix 1', undefined],
  ])('resolves %s to %s', (id, pool) => {
    expect(modelPoolKeyForModel('antigravity', id)).toBe(pool);
  });

  it('maps exact group names for the reporting provider', () => {
    expect(modelPoolKeyForGroup('antigravity', 'Claude and GPT models')).toBe('antigravity/claude-gpt');
    expect(modelPoolKeyForGroup('antigravity', 'Gemini Models')).toBe('antigravity/gemini');
    expect(modelPoolKeyForGroup('antigravity', 'Gemini models')).toBeUndefined();
    expect(modelPoolKeyForGroup('google', 'Gemini Models')).toBeUndefined();
  });
});
