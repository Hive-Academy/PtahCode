import { callGeminiDecision } from '../decision-model/gemini-decision';
import { liftAboveChance, validateChoiceAnswer } from './answer-validation';

const offered = new Set(['o1', 'o2', 'o3']);

describe('validateChoiceAnswer confidence scale', () => {
  // The response example published for Ollama's POST /v1/systemone:
  // confidence = 1 - H(p) / ln(N), not the top probability.
  it('decides the documented answer by its map, rounded to four decimals', () => {
    const probabilities = { o1: 0.0125, o2: 0.9781, o3: 0.0093 };
    expect(
      validateChoiceAnswer({ choice: 'o2', probabilities, confidence: 0.8906, offered }),
    ).toMatchObject({ cause: null, choice: 'o2', confidence: 0.9781, probabilities });
  });

  it('compares the reported concentration when the map is unusable', () => {
    const result = validateChoiceAnswer({
      choice: 'o2', confidence: 0.8906, offered, probabilities: { o1: 0.01, o2: 0.9781 },
    });
    expect(result).toEqual({ cause: null, choice: 'o2', confidence: 0.8906, proposal: null });
  });

  it('gives a rounded map the same decision as the exact one', () => {
    for (const o3 of [0.05, 0.0499]) {
      expect(validateChoiceAnswer({
        choice: 'o1', probabilities: { o1: 0.8, o2: 0.15, o3 }, confidence: 0.4422, offered,
      })).toMatchObject({ cause: null, confidence: 0.8 });
    }
  });

  it('does not collapse a moderate Ollama answer to zero', () => {
    // Entropy concentration 0.2702 is below 1/3. The old second rescale gave 0.
    const result = validateChoiceAnswer({
      choice: 'o1', probabilities: { o1: 0.7, o2: 0.2, o3: 0.1 }, confidence: 0.2702, offered,
    });
    expect(result).toMatchObject({ cause: null, confidence: 0.7 });
  });

  it('rejects a weak answer with its real lift, not zero', () => {
    const result = validateChoiceAnswer({
      choice: 'o1', probabilities: { o1: 0.5, o2: 0.3, o3: 0.2 }, confidence: 0.0627, offered,
    });
    expect(result.cause).toBe('low-confidence');
    expect(result.proposal?.confidence).toBeCloseTo(0.25);
  });

  it.each([
    [0.5, null],
    [0.49, 'low-confidence'],
    [0, 'low-confidence'],
  ])('compares a reported concentration of %s without rescaling it', (confidence, cause) => {
    const result = validateChoiceAnswer({ choice: 'o1', confidence, offered });
    expect(result).toMatchObject({ cause, confidence });
  });

  it('accepts an answer without any confidence and reports none', () => {
    expect(validateChoiceAnswer({ choice: 'o1', confidence: null, offered })).toEqual({
      cause: null, choice: 'o1', confidence: null, proposal: null,
    });
  });

  it.each([-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects the unusable confidence %s', (confidence) => {
      expect(validateChoiceAnswer({ choice: 'o1', confidence, offered }).cause).toBe('bad-output');
    },
  );

  it('converts the Gemini top probability to the shared scale', async () => {
    const result = await callGeminiDecision(
      { baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-decision-2', apiKey: 'test' },
      { build: { type: 'choice', instructions: 'Pick', criteria: { o1: 'a', o2: 'b' } } },
      '{}',
      new AbortController().signal,
      async () => new Response(JSON.stringify({
        answers: { build: { type: 'choice', choice: 'o1', confidence: 0.6 } },
      }), { status: 200 }),
    );
    expect(result.ok && result.result.answers['build'].confidence).toBeCloseTo(0.2);
  });

  it('measures lift from chance to certainty', () => {
    expect(liftAboveChance(1 / 3, 3)).toBeCloseTo(0);
    expect(liftAboveChance(0.75, 2)).toBeCloseTo(0.5);
    expect(liftAboveChance(1, 4)).toBe(1);
    expect(liftAboveChance(0.1, 4)).toBe(0);
    expect(liftAboveChance(-0.1, 4)).toBeLessThan(0);
  });
});
