import { appliesLowConfidenceFallback } from '../reasons/confidence';
import type { FallbackCause } from '../reasons/compile-reasons';

/**
 * One validated choice (Requirements 2.6, 4.3, 11.4).
 *
 * An accepted answer names an offered label. Anything else is `bad-output`
 * and the raw text is dropped, so an invented lane or model id cannot
 * appear in the result. A reported confidence below the threshold keeps
 * the offered label as the proposal and falls back.
 */
export interface ChoiceValidation {
  /** Null when the offered label is accepted. */
  readonly cause: FallbackCause | null;
  /** Provider probability for accepted answers. Rejected proposals use lift above chance. */
  readonly confidence: number | null;
  /**
   * The offered label when the model named one (`accepted` or
   * `low-confidence`). Null when the text was not an offered label, so an
   * invented id is not kept.
   */
  readonly choice: string | null;
  readonly probabilities?: Readonly<Record<string, number>>;
  /**
   * Set only for `low-confidence`, and only to an offered label.
   * Invented ids are not copied here.
   */
  readonly proposal: {
    readonly option: string;
    readonly confidence: number | null;
  } | null;
}

export function validateChoiceAnswer(input: {
  readonly choice: string | undefined;
  readonly confidence: number | null;
  readonly probabilities?: Readonly<Record<string, number>>;
  readonly offered: ReadonlySet<string>;
}): ChoiceValidation {
  const choice = input.choice;
  if (choice === undefined || !input.offered.has(choice)) {
    return {
      cause: 'bad-output',
      confidence: null,
      choice: null,
      proposal: null,
    };
  }
  const probabilities = input.probabilities;
  const distribution = probabilities && validDistribution(
    choice, probabilities, input.offered, input.confidence,
  ) ? probabilities : undefined;
  const reported = input.confidence ?? distribution?.[choice] ?? null;
  const confidence = normalizedConfidence(reported, input.offered.size);
  if (confidence === 'invalid') {
    return {
      cause: 'bad-output',
      confidence: null,
      choice: null,
      proposal: null,
    };
  }
  if (appliesLowConfidenceFallback(confidence)) {
    return {
      cause: 'low-confidence',
      confidence,
      choice,
      proposal: { option: choice, confidence },
    };
  }
  return {
    cause: null, confidence: confidence === null ? null : reported, choice, proposal: null,
    ...(distribution ? { probabilities: distribution } : {}),
  };
}

/** `null` when the provider reported none. `'invalid'` when the number is unusable. */
function normalizedConfidence(value: number | null, count: number): number | null | 'invalid' {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0 || value > 1) return 'invalid';
  if (count <= 1) return null;
  // Clamp sub-uniform reports from older endpoints to zero evidence.
  return Math.max(0, (value * count - 1) / (count - 1));
}

export function validDistribution(
  choice: string,
  probabilities: Readonly<Record<string, number>>,
  offered: ReadonlySet<string>,
  confidence: number | null,
): boolean {
  const values = Object.values(probabilities);
  const selected = probabilities[choice];
  const tolerance = 1e-5;
  return (
    values.length === offered.size &&
    [...offered].every((label) => Object.hasOwn(probabilities, label)) &&
    values.every((p) => Number.isFinite(p) && p >= 0 && p <= 1) &&
    Math.abs(values.reduce((sum, p) => sum + p, 0) - 1) <= tolerance &&
    selected === Math.max(...values) &&
    (confidence === null || Math.abs(confidence - selected) <= tolerance)
  );
}
